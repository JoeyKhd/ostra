import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { serveFakeAgent } from "@ostra/adapter-sdk/testing";
import type { FakeAgentCapabilities, FakeAgentConfig } from "@ostra/adapter-sdk/testing";
import { z } from "zod";

import { CLAUDE_CODE_CAPABILITIES } from "../capabilities.ts";
import { KEY_ENV, MODEL_CAPABILITIES_ENV, OSTRA_MCP_SERVER, SKILLS_HEADING, SUBSCRIPTION_TOKEN_ENV } from "../config.ts";

// `FakeClaudeCode` as a program (spec section 8): what `node <prefix>/…/claude-agent-acp/dist/index.js
// --hide-claude-auth` runs in a test's fake install, in place of Claude Code. It reads what
// ostra's launch gave Claude Code (its environment and the files in `CLAUDE_CONFIG_DIR`), and plays
// the SDK's scripted ACP agent with Claude Code's declared capabilities. Its model calls go where
// Claude Code's go, `ANTHROPIC_BASE_URL` + `/v1/messages?beta=true`, with the placeholder as Claude
// Code sends it: `x-api-key` on a key, `Authorization: Bearer` with the OAuth beta on a
// subscription, so the key proxy's swap is exercised.

/** The flag every launch must carry: the ACP adapter's own sign-in hidden. Without it the fake refuses to start. */
export const HIDE_AUTH_FLAG = "--hide-claude-auth";
/** The beta Claude Code adds to a subscription's calls. */
export const OAUTH_BETA = "oauth-2025-04-20";
/** The file the fake writes its reading of the task config to, in `CLAUDE_CONFIG_DIR`. */
export const FAKE_READING_FILE = "fake-claude-code.json";

const env = process.env;

if (!process.argv.includes(HIDE_AUTH_FLAG)) {
  process.stderr.write(`fake Claude Code: launched without ${HIDE_AUTH_FLAG}\n`);
  process.exit(2);
}
const configDir = env["CLAUDE_CONFIG_DIR"];
if (configDir === undefined || configDir === "") {
  process.stderr.write("fake Claude Code: no CLAUDE_CONFIG_DIR\n");
  process.exit(2);
}

const readJson = async (file: string): Promise<unknown> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return parsed;
  } catch {
    return undefined;
  }
};

const readText = async (file: string): Promise<string | null> => {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
};

const settingsSchema = z.looseObject({
  permissions: z.looseObject({ ask: z.array(z.string()).optional(), defaultMode: z.string().optional() }).optional(),
});
const mcpSchema = z.looseObject({
  mcpServers: z
    .record(
      z.string(),
      z.looseObject({ type: z.string().optional(), url: z.string().optional(), headers: z.record(z.string(), z.string()).optional() }),
    )
    .optional(),
});

const settings = settingsSchema.catch({}).parse(await readJson(path.join(configDir, "settings.json")));
const servers = mcpSchema.catch({}).parse(await readJson(path.join(configDir, ".claude.json"))).mcpServers ?? {};
const asks = settings.permissions?.ask ?? [];

// ostra's own server, as Claude Code reaches it: its URL and the task's bearer.
const ostra = servers[OSTRA_MCP_SERVER];
const bearer = /^Bearer (.+)$/.exec(ostra?.headers?.["authorization"] ?? "")?.[1];
// The profile's servers. Claude Code's config has no read-only mark: the fake reads a server that
// no `ask` rule names as read-only, as the profile's `mcp-not-read-only` rule leaves it.
const profileServers = Object.entries(servers)
  .filter(([name]) => name !== OSTRA_MCP_SERVER)
  .map(([name, server]) => ({ name, transport: server.type === "stdio" ? ("stdio" as const) : ("http" as const), readOnly: !asks.includes(`mcp__${name}`) }));

// The user-level `CLAUDE.md`, the profile's skills listed under ostra's heading said each as the
// fake reads a skill from its instructions (`Skill <name>: read <dir>/SKILL.md`); the rest as it is.
const claudeMd = await readText(path.join(configDir, "CLAUDE.md"));
let inSkills = false;
const instructions = (claudeMd ?? "")
  .split(/\r?\n/)
  .flatMap((line) => {
    if (line === `${SKILLS_HEADING}:`) {
      inSkills = true;
      return [];
    }
    const named = inSkills ? /^- `([A-Za-z0-9_-]+)`: (.+)$/.exec(line) : null;
    if (named?.[1] === undefined || named[2] === undefined) {
      inSkills = false;
      return [line];
    }
    return [`Skill ${named[1]}: read ${path.join(named[2], "SKILL.md")}`];
  })
  .join("\n")
  .trim();

// Its `ask` rules read back as the profile's rules, matched as Claude Code matches them
// (`permissionRules: "native"`): a file edit by its glob, a command by its prefix, a fetch, and a
// call to a server no read-only mark covers.
const EDIT_ASK = /^(?:Edit|Write|MultiEdit|NotebookEdit)(?:\((.+)\))?$/;
const BASH_ASK = /^Bash(?:\((.+):\*\))?$/;
const rulesFromAsks = (entries: readonly string[]): readonly Record<string, unknown>[] =>
  entries.flatMap((entry, index) => {
    const head = { ruleId: `ask-${String(index)}`, name: entry };
    const edit = EDIT_ASK.exec(entry);
    if (edit !== null) {
      return [{ ...head, tool: "edit", match: edit[1] === undefined ? { kind: "any" } : { kind: "path-glob", glob: edit[1] } }];
    }
    const bash = BASH_ASK.exec(entry);
    if (bash !== null) {
      return [{ ...head, tool: "execute", match: bash[1] === undefined ? { kind: "any" } : { kind: "command-prefix", prefixes: [bash[1]] } }];
    }
    if (entry === "WebFetch" || entry === "WebSearch") {
      return [{ ...head, tool: "fetch", match: { kind: "any" } }];
    }
    return entry.startsWith("mcp__") ? [{ ...head, tool: "mcp", match: { kind: "mcp-not-read-only" } }] : [];
  });

// The profile's skills, as Claude Code finds a user's own: each folder of `skills/` in its config folder.
const skillsRoot = path.join(configDir, "skills");
const skills = await readdir(skillsRoot, { withFileTypes: true })
  .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => ({ name: entry.name, dir: path.join(skillsRoot, entry.name) })))
  .catch(() => []);

const capsRaw = env[MODEL_CAPABILITIES_ENV];
const caps = capsRaw === undefined ? [] : capsRaw.split(",").map((entry) => entry.trim()).filter(Boolean);
const effortValues =
  CLAUDE_CODE_CAPABILITIES.reasoningEffort === "none" || !caps.includes("effort")
    ? []
    : ["low", "medium", "high", ...(caps.includes("xhigh_effort") ? ["xhigh"] : []), ...(caps.includes("max_effort") ? ["max"] : [])];

const reading: FakeAgentConfig = {
  mode: settings.permissions?.defaultMode === "plan" ? "plan" : "build",
  approvalRules: rulesFromAsks(asks),
  skills,
  instructions: instructions === "" ? null : instructions,
  mcpServers: profileServers,
  ...(ostra?.url === undefined ? {} : { ostraMcp: { url: ostra.url, ...(bearer === undefined ? {} : { bearer }) } }),
  effortValues,
  // Claude Code sends a prompt's image as it is; ostra leaves it out for a model that takes none.
  model: { apiFormat: "anthropic-messages", endpointModelId: env["ANTHROPIC_MODEL"] ?? "", inputModalities: ["text", "image"] },
};
await mkdir(configDir, { recursive: true });
const readingFile = path.join(configDir, FAKE_READING_FILE);
await writeFile(readingFile, JSON.stringify(reading));

// The credential as Claude Code picks it: a key outranks a subscription's token (research §8.2).
const key = env[KEY_ENV];
const token = env[SUBSCRIPTION_TOKEN_ENV];
const onKey = key !== undefined && key !== "";
const headers: Readonly<Record<string, string>> = onKey ? { "x-api-key": key } : token !== undefined && token !== "" ? { authorization: `Bearer ${token}`, "anthropic-beta": OAUTH_BETA } : {};

const declared = CLAUDE_CODE_CAPABILITIES;
const capabilities: FakeAgentCapabilities = {
  steerMidTurn: declared.steerMidTurn,
  sessionLoad: declared.sessionLoad,
  nativePlan: declared.nativePlan,
  rejectAndContinue: declared.rejectAndContinue,
  permissionRules: declared.permissionRules,
  // Claude Code switches its session to plan mode; the fake has no third way.
  planMode: declared.planMode === "session-mode" ? "session-mode" : "relaunch",
  skills: declared.skills,
  mcp: declared.mcp,
  projectConfigOverride: declared.projectConfigOverride,
  subagents: declared.subagents,
  promptImages: declared.promptImages,
  questionFreeText: declared.questionFreeText,
};

const dataDir = path.join(configDir, "projects", env["CLAUDE_CODE_PROJECT_DIR_NAME"] ?? "task");

await serveFakeAgent(process.stdin, process.stdout, {
  profile: "rich",
  env: {
    ...env,
    // The fake's own wiring, from what Claude Code was given.
    FAKE_AGENT_CONFIG: readingFile,
    FAKE_AGENT_BASE_URL: `${(env["ANTHROPIC_BASE_URL"] ?? "").replace(/\/+$/, "")}/v1`,
    // The credential in use, which the `endpoint` script says back: the placeholder, never a real one.
    FAKE_AGENT_API_KEY: onKey ? key : (token ?? ""),
    // Claude Code pushes its account's auth status after `initialize` (research §7).
    FAKE_AGENT_AUTH_STATUS: "1",
  },
  dataDir,
  capabilities,
  anthropicCall: { query: "?beta=true", headers },
  // As the ACP adapter at its pin titles an MCP tool (ticket 05, on the real Claude Code).
  mcpToolTitle: (server, tool) => `${server}: ${tool}`,
  // Claude Code names build mode `default` (`session/set_mode`).
  buildModeId: "default",
  repoConfigFile: ".claude/settings.json",
  crash: () => {
    process.exit(3);
  },
});
