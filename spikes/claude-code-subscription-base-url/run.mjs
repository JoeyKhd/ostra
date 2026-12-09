// The spike's driver: runs Claude Code (the binary of the pinned Agent SDK) headless, and through
// the ACP adapter, against the recorder, with a made-up placeholder credential, and writes what the
// recorder saw to results/. Throwaway spike code (AGENTS.md).
//
//   node run.mjs --install <dir with node_modules/@agentclientprotocol/claude-agent-acp> --work <empty scratch dir> [--case <name>]
//
// Safety: every child gets an environment built from an allowlist, never this process's own.
// HOME, USERPROFILE, APPDATA, LOCALAPPDATA, TEMP and CLAUDE_CONFIG_DIR point into a fresh folder
// under --work, so the machine's ~/.claude, its stored login and %APPDATA%\Anthropic are never
// read. No real credential exists anywhere in this script: each placeholder is random.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startRecorder } from "./recorder.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const resultsDir = join(here, "results");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []),
);
if (!args.install || !args.work) {
  console.error("usage: node run.mjs --install <dir> --work <dir> [--case <name>]");
  process.exit(2);
}
const installDir = resolve(args.install);
const workRoot = resolve(args.work);
const adapterEntry = join(installDir, "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js");
const cliBinary = join(
  installDir,
  "node_modules/@anthropic-ai",
  `claude-agent-sdk-${process.platform}-${process.arch}`,
  process.platform === "win32" ? "claude.exe" : "claude",
);
for (const path of [adapterEntry, cliBinary]) {
  if (!existsSync(path)) {
    console.error(`missing: ${path}`);
    process.exit(2);
  }
}

const fake = (prefix) => `${prefix}${randomBytes(24).toString("base64url")}`;

/** The spike's cases. `proxy: false` leaves HTTPS_PROXY unset, so only the TCP watch sees other hosts. */
const CASES = {
  "cli-oauth": { via: "cli", credentials: { oauth: "ostra-fake-" }, proxy: true },
  "cli-oauth-noproxy": { via: "cli", credentials: { oauth: "ostra-fake-" }, proxy: false },
  "cli-oauth-shaped": { via: "cli", credentials: { oauth: "sk-ant-oat01-spike-placeholder-" }, proxy: true },
  "cli-apikey": { via: "cli", credentials: { apiKey: "ostra-fake-" }, proxy: true },
  "cli-both": { via: "cli", credentials: { oauth: "ostra-fake-", apiKey: "ostra-fake-" }, proxy: true },
  "acp-oauth": { via: "acp", credentials: { oauth: "ostra-fake-" }, proxy: true },
  "acp-apikey": { via: "acp", credentials: { apiKey: "ostra-fake-" }, proxy: true },
  // A made-up near-limit header set on the 200s, and a made-up 429 at the 5-hour limit: how Claude
  // Code and the ACP adapter report what the rate-limit headers say.
  "acp-oauth-near-limit": { via: "acp", credentials: { oauth: "ostra-fake-" }, proxy: true, answer: "ok-unified" },
  "acp-oauth-limit": { via: "acp", credentials: { oauth: "ostra-fake-" }, proxy: true, answer: "limit" },
  "cli-oauth-limit": { via: "cli", credentials: { oauth: "ostra-fake-" }, proxy: true, answer: "limit" },
};

const ENV_NAME = { oauth: "CLAUDE_CODE_OAUTH_TOKEN", apiKey: "ANTHROPIC_API_KEY" };

/** Replace each placeholder in captured text with its label, so no value lands in results/. */
const redact = (text, placeholders) =>
  Object.entries(placeholders)
    .reduce((out, [label, value]) => out.split(value).join(`<placeholder:${label}>`), text)
    // Claude Code prints a reset as the machine's local time and zone: neither belongs in results/.
    .replace(/resets \d{1,2}(?::\d{2})?\s?[ap]m \([^)]*\)/gi, "resets <local time> (<machine time zone>)");

const listFiles = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(dir, full).replaceAll("\\", "/"));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
};

const buildEnv = ({ caseDir, port, placeholders, proxy }) => {
  const home = join(caseDir, "home");
  const dirs = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    TEMP: join(caseDir, "tmp"),
    TMP: join(caseDir, "tmp"),
    CLAUDE_CONFIG_DIR: join(caseDir, "claude-config"),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const env = {};
  // The platform's own variables: no credential among them.
  for (const name of ["SystemRoot", "windir", "ComSpec", "PATHEXT", "PATH", "OS", "SystemDrive", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  Object.assign(env, dirs);
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  if (process.platform === "win32" && existsSync(gitBash)) env.CLAUDE_CODE_GIT_BASH_PATH = gitBash;
  Object.assign(env, {
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    DISABLE_TELEMETRY: "1",
    DISABLE_ERROR_REPORTING: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  });
  if (proxy) {
    const proxyUrl = `http://127.0.0.1:${port}`;
    Object.assign(env, { HTTPS_PROXY: proxyUrl, HTTP_PROXY: proxyUrl, https_proxy: proxyUrl, http_proxy: proxyUrl, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" });
  }
  for (const [label, value] of Object.entries(placeholders)) env[ENV_NAME[label]] = value;
  return env;
};

/**
 * Starts the TCP watch on this driver's own process tree, and resolves once its first poll is
 * done, so the child the driver spawns next is watched from its first moment.
 */
const startNetWatch = async (caseDir, outFile) => {
  if (process.platform !== "win32") return { stop: async () => {} };
  const stopFile = join(caseDir, "net-watch.stop");
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(here, "net-watch.ps1"), "-RootPid", String(process.pid), "-OutFile", outFile, "-StopFile", stopFile],
    { stdio: "ignore" },
  );
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !(existsSync(outFile) && readFileSync(outFile, "utf8").includes('"ready"'))) {
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    stop: () =>
      new Promise((done) => {
        writeFileSync(stopFile, "");
        const timer = setTimeout(() => {
          child.kill();
          done();
        }, 5000);
        child.on("exit", () => {
          clearTimeout(timer);
          done();
        });
      }),
  };
};

const waitExit = (child, ms) =>
  new Promise((done) => {
    const timer = setTimeout(() => {
      child.kill();
      done({ code: null, timedOut: true });
    }, ms);
    child.on("exit", (code) => {
      clearTimeout(timer);
      done({ code, timedOut: false });
    });
  });

const runCli = async ({ env, workspace, placeholders, caseDir, netFile }) => {
  const watch = await startNetWatch(caseDir, netFile);
  const child = spawn(cliBinary, ["-p", "hi", "--output-format", "json"], { cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const exit = await waitExit(child, 120_000);
  await new Promise((r) => setTimeout(r, 500));
  await watch.stop();
  let result = null;
  try {
    const parsed = JSON.parse(stdout);
    result = {
      type: parsed.type,
      subtype: parsed.subtype,
      is_error: parsed.is_error,
      result: typeof parsed.result === "string" ? redact(parsed.result, placeholders).slice(0, 400) : null,
      stop_reason: parsed.stop_reason ?? null,
      terminal_reason: parsed.terminal_reason ?? null,
      num_turns: parsed.num_turns ?? null,
      model: parsed.modelUsage ? Object.keys(parsed.modelUsage) : null,
    };
  } catch {
    result = { unparsedStdout: redact(stdout, placeholders).slice(0, 400) };
  }
  return { exit, result, stderr: redact(stderr, placeholders).slice(0, 1500) };
};

const runAcp = async ({ env, workspace, placeholders, caseDir, netFile }) => {
  const watch = await startNetWatch(caseDir, netFile);
  const child = spawn(process.execPath, [adapterEntry, "--hide-claude-auth"], {
    cwd: workspace,
    env: { ...env, CLAUDE_AGENT_ACP_PROTOCOL: "v1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const steps = [];
  const notifications = [];
  const pending = new Map();
  let nextId = 0;
  let buffer = "";
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = (method, params, ms = 120_000) =>
    new Promise((done) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        done({ timedOut: true });
      }, ms);
      pending.set(id, (reply) => {
        clearTimeout(timer);
        done(reply);
      });
      send({ id, method, params });
    });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        notifications.push({ unparsed: true });
        continue;
      }
      if (msg.id !== undefined && msg.method === undefined) {
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
      } else if (msg.id !== undefined) {
        // A request from the agent: refuse permission asks, and answer anything else as unknown.
        notifications.push({ request: msg.method });
        if (msg.method === "session/request_permission") send({ id: msg.id, result: { outcome: { outcome: "cancelled" } } });
        else send({ id: msg.id, error: { code: -32601, message: "spike client: not supported" } });
      } else if (msg.method === "session/update") {
        const update = msg.params?.update;
        const rateLimit = update?._meta?.["_claude/rateLimit"];
        notifications.push({
          method: msg.method,
          sessionUpdate: update?.sessionUpdate,
          ...(rateLimit !== undefined ? { claudeRateLimit: rateLimit } : {}),
          ...(update?.sessionUpdate === "agent_message_chunk" && update?.content?.type === "text" ? { text: redact(String(update.content.text), placeholders).slice(0, 200) } : {}),
        });
      } else if (msg.method === "_auth/status_update" || msg.method === "auth/status_update") {
        // The identity's kind and label only: no email or organisation (there is none for a placeholder anyway).
        const status = msg.params?.authStatus ?? msg.params;
        notifications.push({ method: msg.method, kind: status?.kind ?? status?.state ?? null, label: status?.label ?? null, detail: status?.detail ?? null });
      } else {
        notifications.push({ method: msg.method });
      }
    }
  });
  const errorOf = (reply) =>
    reply.error
      ? {
          code: reply.error.code,
          message: redact(String(reply.error.message), placeholders),
          data: reply.error.data === undefined ? null : JSON.parse(redact(JSON.stringify(reply.error.data), placeholders)),
        }
      : null;

  const init = await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  steps.push({
    step: "initialize",
    error: init.timedOut ? "timeout" : errorOf(init),
    protocolVersion: init.result?.protocolVersion ?? null,
    authMethods: init.result?.authMethods?.map((m) => m.id) ?? null,
    agentCapabilities: init.result ? Object.keys(init.result.agentCapabilities ?? {}).sort() : null,
    agentInfo: init.result?.agentInfo ?? null,
  });
  if (init.result) {
    const created = await request("session/new", { cwd: workspace, mcpServers: [] });
    steps.push({ step: "session/new", error: created.timedOut ? "timeout" : errorOf(created), sessionId: created.result?.sessionId ? "<present>" : null });
    if (created.result?.sessionId) {
      const prompted = await request("session/prompt", { sessionId: created.result.sessionId, prompt: [{ type: "text", text: "hi" }] });
      steps.push({ step: "session/prompt", error: prompted.timedOut ? "timeout" : errorOf(prompted), stopReason: prompted.result?.stopReason ?? null });
    }
  }
  child.stdin.end();
  const exit = await waitExit(child, 20_000);
  await new Promise((r) => setTimeout(r, 500));
  await watch.stop();
  return { exit, steps, notifications, stderr: redact(stderr, placeholders).slice(0, 3000) };
};

const runCase = async (name) => {
  const spec = CASES[name];
  const caseDir = join(workRoot, name);
  rmSync(caseDir, { recursive: true, force: true });
  const workspace = join(caseDir, "workspace");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });
  const requestsFile = join(resultsDir, `${name}.requests.jsonl`);
  const netFile = join(resultsDir, `${name}.net.jsonl`);
  rmSync(requestsFile, { force: true });
  rmSync(netFile, { force: true });
  const placeholders = Object.fromEntries(Object.entries(spec.credentials).map(([label, prefix]) => [label, fake(prefix)]));
  // Model answers are held 3 s, so a connection the CLI opens beside its first call is still open
  // when the TCP watch polls.
  const recorder = await startRecorder({ logFile: requestsFile, placeholders, holdMs: 3000, answer: spec.answer ?? "ok" });
  const env = buildEnv({ caseDir, port: recorder.port, placeholders, proxy: spec.proxy });
  const startedAt = new Date().toISOString();
  const outcome = spec.via === "cli" ? await runCli({ env, workspace, placeholders, caseDir, netFile }) : await runAcp({ env, workspace, placeholders, caseDir, netFile });
  await recorder.close();
  const requests = existsSync(requestsFile) ? readFileSync(requestsFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const summary = {
    case: name,
    startedAt,
    via: spec.via === "cli" ? `${relative(installDir, cliBinary).replaceAll("\\", "/")} -p hi --output-format json` : `node ${relative(installDir, adapterEntry).replaceAll("\\", "/")} --hide-claude-auth`,
    credentialEnv: Object.keys(placeholders).map((label) => `${ENV_NAME[label]}=<placeholder:${label}>`),
    placeholderShapes: Object.fromEntries(Object.entries(spec.credentials).map(([label, prefix]) => [label, `${prefix}<32 random base64url chars>`])),
    proxyEnv: spec.proxy,
    recorderAnswer: spec.answer ?? "ok",
    envNames: Object.keys(env).sort(),
    requests: requests.length,
    requestsByKind: requests.reduce((acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] ?? 0) + 1 }), {}),
    // The transcript folder's name is the workspace path, encoded: replaced, so no machine path lands in results/.
    configDirFiles: listFiles(env.CLAUDE_CONFIG_DIR).map((f) => f.replace(/^projects\/[^/]+\//, "projects/<encoded workspace path>/")),
    homeFiles: listFiles(env.HOME).filter((f) => !f.startsWith("AppData/Local/Temp")),
    ...outcome,
  };
  writeFileSync(join(resultsDir, `${name}.summary.json`), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`${name}: exit ${outcome.exit.code}${outcome.exit.timedOut ? " (timed out)" : ""}, ${requests.length} request(s) recorded`);
};

// The machine's own login file: its modification time only, before and after, never its content.
const realCredentials = join(homedir(), ".claude", ".credentials.json");
const mtime = () => (existsSync(realCredentials) ? statSync(realCredentials).mtimeMs : null);
const before = mtime();

const version = await new Promise((done) => {
  const home = join(workRoot, "version", "home");
  const versionEnv = { SystemRoot: process.env.SystemRoot ?? "", PATH: process.env.PATH ?? "", HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), LOCALAPPDATA: join(home, "AppData", "Local"), CLAUDE_CONFIG_DIR: join(workRoot, "version", "claude-config"), DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  for (const dir of [versionEnv.APPDATA, versionEnv.LOCALAPPDATA, versionEnv.CLAUDE_CONFIG_DIR]) mkdirSync(dir, { recursive: true });
  const child = spawn(cliBinary, ["--version"], { env: versionEnv, stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.on("exit", () => done(out.trim()));
});
console.log(`claude --version: ${version}`);

const names = args.case ? [args.case] : Object.keys(CASES);
for (const name of names) await runCase(name);

const after = mtime();
writeFileSync(
  join(resultsDir, "run.json"),
  `${JSON.stringify(
    {
      at: new Date().toISOString(),
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      adapterVersion: JSON.parse(readFileSync(join(installDir, "node_modules/@agentclientprotocol/claude-agent-acp/package.json"), "utf8")).version,
      sdkVersion: JSON.parse(readFileSync(join(installDir, "node_modules/@anthropic-ai/claude-agent-sdk/package.json"), "utf8")).version,
      claudeVersion: version,
      cases: names,
      machineLoginFileUntouched: before === after,
    },
    null,
    2,
  )}\n`,
);
console.log(`machine login file untouched: ${before === after}`);
