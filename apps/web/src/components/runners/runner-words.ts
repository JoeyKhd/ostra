import { formatAge } from "@/lib/format";
import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

// A runner's state in the panel's words (domain-model.md). The type comes from the database enum
// through the API, so a new state fails the typecheck here until it has a word and a dot.

export type RunnerState = RouterOutputs["runners"]["mine"][number]["state"];

export const runnerStateText = (state: RunnerState): string => {
  switch (state) {
    case "joining":
      return t("runners.state.joining");
    case "online":
      return t("runners.state.online");
    case "offline":
      return t("runners.state.offline");
    case "draining":
      return t("runners.state.draining");
    case "revoked":
      return t("runners.state.revoked");
    default:
      return state satisfies never;
  }
};

/** The state's dot (runners.md): green online, a grey half dot draining, a grey ring joining, grey otherwise. Never amber. */
export type RunnerDot = "green" | "half" | "ring" | "grey";

export const runnerDot = (state: RunnerState): RunnerDot => {
  switch (state) {
    case "online":
      return "green";
    case "draining":
      return "half";
    case "joining":
      return "ring";
    case "offline":
    case "revoked":
      return "grey";
    default:
      return state satisfies never;
  }
};

/** The row's right-hand age: `just now` while joining, `seen {age} ago` when offline, nothing otherwise. */
export const runnerAge = (state: RunnerState, lastSeenAt: number | null, now: number = Date.now()): string => {
  if (state === "joining") return t("runners.justNow");
  if (state !== "offline" || lastSeenAt === null) return "";
  const age = formatAge(lastSeenAt, now);
  return age === "now" ? t("runners.seenJustNow") : t("runners.seenAgo", { age });
};

/** A pool's runner versions as one cell: `—`, `v0.4.2`, or the range `v0.4.1–v0.4.2` (already sorted). */
export const versionRange = (versions: readonly string[]): string => {
  const first = versions[0];
  const last = versions.at(-1);
  if (first === undefined || last === undefined) return "—";
  return first === last ? `v${first}` : `v${first}–v${last}`;
};

type Counted = { readonly state: RunnerState; readonly capacity: number; readonly busy: number };

/**
 * The admin lede's numbers: runners online of all listed, and boxes busy of the slots of runners
 * that take work (online or draining).
 */
export const runnerTotals = (runners: readonly Counted[]): { readonly online: number; readonly total: number; readonly busy: number; readonly slots: number } => {
  const working = runners.filter((runner) => runner.state === "online" || runner.state === "draining");
  return {
    online: runners.filter((runner) => runner.state === "online").length,
    total: runners.length,
    busy: working.reduce((sum, runner) => sum + runner.busy, 0),
    slots: working.reduce((sum, runner) => sum + runner.capacity, 0),
  };
};

/** The admin's lede: `Where tasks run. 4 of 8 runners online, 7 of 14 boxes busy, across 2 pools and your machine.` */
export const adminLede = (runners: readonly Counted[], pools: number, ownMachine: boolean): string => {
  const totals = runnerTotals(runners);
  const across =
    pools === 1
      ? ownMachine ? t("runners.acrossPoolAndMachine") : t("runners.acrossPool")
      : ownMachine ? t("runners.acrossPoolsAndMachine", { pools }) : t("runners.acrossPools", { pools });
  return t("runners.ledeAdmin", { online: totals.online, total: totals.total, busy: totals.busy, slots: totals.slots, across });
};

/**
 * The line under Your machine (runners.md, F-014, Q126): it adds that a detached process isn't
 * contained when one of the member's runners reports `process-tree` containment, whatever its
 * system: macOS, Linux without a cgroup of its own, Windows when its job object couldn't be made.
 */
export const hostNote = (mine: readonly Pick<RouterOutputs["runners"]["mine"][number], "processContainment">[] | undefined): string =>
  `${t("runners.hostNote")}${mine?.some((runner) => runner.processContainment === "process-tree") === true ? t("runners.hostNoteTreeOnly") : ""}`;

/** `2026-12-19`: a token's expiry in its list. */
export const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `12 Nov`. */
export const shortDate = (ms: number): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(new Date(ms));

/** `19 Dec 2026`: when a token shown once expires. */
export const longDate = (ms: number): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(ms));

// ── A runner's agents (milestone 12, F-018/c3, ticket 21) ───────────────────────────────────────
// The plain words the Agents section leads with, then each row's facts. The types come from
// `runners.get`, so a new state or failure reason fails the typecheck here until it has words.

type RunnerPage = RouterOutputs["runners"]["get"];
export type RunnerAgentView = RunnerPage["agents"][number];
export type RunnerAgentState = RunnerAgentView["state"];
export type AgentFailureReason = NonNullable<RunnerAgentView["failure"]>["reason"];
export type RunnerExecutor = RunnerPage["executor"];

/** The state's word in the table: `Ready`, `Getting ready`, `Couldn't set up`, `Not set up yet`. */
export const agentStateText = (state: RunnerAgentState): string => {
  switch (state) {
    case "ready":
      return t("runner.agents.state.ready");
    case "preparing":
      return t("runner.agents.state.preparing");
    case "failed":
      return t("runner.agents.state.failed");
    case "available":
      return t("runner.agents.state.available");
    default:
      return state satisfies never;
  }
};

/** Why setting an agent up failed, under its row: the reason in words, then the runner's own line. */
export const agentFailureText = (reason: AgentFailureReason, detail: string, agent: string): string => {
  switch (reason) {
    case "checksum":
      return t("runner.agents.failure.checksum");
    case "install":
      return t("runner.agents.failure.install", { detail });
    case "build":
      return t("runner.agents.failure.build", { detail });
    case "registry":
      return t("runner.agents.failure.registry", { detail });
    case "unsupported":
      return t("runner.agents.failure.unsupported", { agent });
    default:
      return reason satisfies never;
  }
};

/** The same reason, short, after History's `couldn't be set up:`. */
export const agentFailureShort = (reason: AgentFailureReason): string => {
  switch (reason) {
    case "checksum":
      return t("runner.agents.reason.checksum");
    case "install":
      return t("runner.agents.reason.install");
    case "build":
      return t("runner.agents.reason.build");
    case "registry":
      return t("runner.agents.reason.registry");
    case "unsupported":
      return t("runner.agents.reason.unsupported");
    default:
      return reason satisfies never;
  }
};

/** Whether `Try again` can help: not when the runner's settings or the machine's policy refuse the agent. */
export const agentCanRetry = (reason: AgentFailureReason): boolean => {
  switch (reason) {
    case "checksum":
    case "install":
    case "build":
    case "registry":
      return true;
    case "unsupported":
      return false;
    default:
      return reason satisfies never;
  }
};

/** What an agent's row offers: set it up, try again, or nothing (ready, getting ready, or it can't be). */
export type AgentAction = "set-up" | "try-again" | null;

export const agentAction = (agent: Pick<RunnerAgentView, "state" | "failure">): AgentAction => {
  switch (agent.state) {
    case "ready":
    case "preparing":
      return null;
    case "available":
      return "set-up";
    case "failed":
      return agent.failure === null || agentCanRetry(agent.failure.reason) ? "try-again" : null;
    default:
      return agent.state satisfies never;
  }
};

const andList = (names: readonly string[]): string => new Intl.ListFormat("en-GB", { type: "conjunction" }).format(names);

/** The worst state among the agents, for the lead line's mark: a failure, then getting ready, then not set up. */
export type AgentLeadTone = "ready" | "preparing" | "failed" | "available";

/**
 * The one plain line the Agents section leads with (the m12 targets' README, "A runner's Agents"):
 * `Ready for OpenCode and Claude Code.`, `Ready for OpenCode. Getting Claude Code ready: step 4 of 6.`
 */
export const agentLead = (agents: readonly Pick<RunnerAgentView, "displayName" | "state" | "progress" | "failure">[]): { readonly text: string; readonly tone: AgentLeadTone } => {
  const ready = agents.filter((agent) => agent.state === "ready").map((agent) => agent.displayName);
  const rest = agents.flatMap((agent): readonly string[] => {
    switch (agent.state) {
      case "ready":
        return [];
      case "preparing":
        return [agent.progress === null ? t("runner.agents.lead.preparing", { agent: agent.displayName }) : t("runner.agents.lead.preparingStep", { agent: agent.displayName, step: agent.progress.step, of: agent.progress.of })];
      case "failed":
        return [agent.failure?.reason === "unsupported" ? t("runner.agents.lead.unsupported", { agent: agent.displayName }) : t("runner.agents.lead.failed", { agent: agent.displayName })];
      case "available":
        return [t("runner.agents.lead.available", { agent: agent.displayName })];
      default:
        return agent.state satisfies never;
    }
  });
  const tone: AgentLeadTone = agents.some((agent) => agent.state === "failed")
    ? "failed"
    : agents.some((agent) => agent.state === "preparing")
      ? "preparing"
      : agents.some((agent) => agent.state === "available")
        ? "available"
        : "ready";
  return { text: [...(ready.length === 0 ? [] : [t("runner.agents.lead.ready", { agents: andList(ready) })]), ...rest].join(" "), tone };
};

/** What the Image column says of an agent: where it runs from on this runner. */
export type AgentImageWord =
  | { readonly kind: "bundled" }
  | { readonly kind: "image"; readonly digest: string; readonly name: string | null }
  | { readonly kind: "given"; readonly digest: string }
  | { readonly kind: "building" }
  | { readonly kind: "installing" }
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "none" };

/** An image the runner keeps, as the Image column matches it to an agent. */
type KeptImage = Pick<RunnerPage["agentImages"][number], "digest" | "name" | "given">;

export const agentImageWord = (agent: Pick<RunnerAgentView, "name" | "version" | "state" | "imageDigest" | "bundled">, executor: RunnerExecutor, images: readonly KeptImage[]): AgentImageWord => {
  if (agent.bundled) return { kind: "bundled" };
  const host = executor === "host";
  switch (agent.state) {
    case "ready": {
      // On `host` it's an install in the runner's data folder, relative to it: never an absolute path.
      if (host || agent.imageDigest === null) return host ? { kind: "folder", path: `${t("runner.agents.folderPath")}/${agent.name}/${agent.version}` } : { kind: "none" };
      const kept = images.find((image) => image.digest === agent.imageDigest);
      return kept?.given === true ? { kind: "given", digest: agent.imageDigest } : { kind: "image", digest: agent.imageDigest, name: kept?.name ?? null };
    }
    case "preparing":
      return host ? { kind: "installing" } : { kind: "building" };
    case "failed":
    case "available":
      return { kind: "none" };
    default:
      return agent.state satisfies never;
  }
};

/** `sha256:9c41e2a…`: a digest's first 7 hex characters. */
export const shortDigest = (digest: string): string => `${digest.slice(0, "sha256:".length + 7)}…`;

/** The version's tooltip: the packages at the pin, by their short names (`claude-agent-acp 0.116.0 · …`). */
export const agentPinText = (packages: RunnerAgentView["packages"]): string =>
  packages.map((one) => `${one.name.slice(one.name.lastIndexOf("/") + 1)} ${one.version}`).join(" · ");

/** Where an agent's terms are, for the note under its row; `null` for one that comes with the runner. */
const AGENT_TERMS: Readonly<Record<string, string>> = { "claude-code": "https://code.claude.com/docs/en/legal-and-compliance" };

export const agentNote = (agent: Pick<RunnerAgentView, "name" | "bundled">, executor: RunnerExecutor): { readonly text: string; readonly terms: string } | null => {
  const terms = AGENT_TERMS[agent.name];
  if (agent.bundled || terms === undefined) return null;
  return { text: executor === "host" ? t("runner.agents.noteHost") : t("runner.agents.note"), terms };
};

/** History's line for an agent's audit entry (`agent.prepared`, `agent.prepare_failed`), naming the agent and its version. */
export const agentHistoryText = (action: "agent.prepared" | "agent.prepare_failed", agent: RunnerPage["audit"][number]["agent"]): string => {
  switch (action) {
    case "agent.prepared":
      return agent === null ? t("runner.agents.history.preparedUnknown") : t("runner.agents.history.prepared", { agent: agent.displayName, version: agent.version });
    case "agent.prepare_failed":
      return agent === null
        ? t("runner.agents.history.failedUnknown")
        : agent.reason === null
          ? t("runner.agents.history.failedNoReason", { agent: agent.displayName, version: agent.version })
          : t("runner.agents.history.failed", { agent: agent.displayName, version: agent.version, reason: agentFailureShort(agent.reason) });
    default:
      return action satisfies never;
  }
};
