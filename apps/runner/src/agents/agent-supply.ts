import type { Logger, SnapshotAgentBase } from "@ostra/adapter-sdk";
import { agentNameSchema, RUNNER_AGENTS_MAX } from "@ostra/protocol";
import type { AgentFailedReason, CommandOf, DispatchDeclineReason, RunnerAgent, RunnerAgentEvent } from "@ostra/protocol";
import type { CommandOutcome } from "../connection/peer.ts";

/** An image's digest, `sha256:<hex>` (`imageDigestSchema`). */
export type ImageDigest = string;

// The agents a runner has, or can prepare (F-018, ADR 0062, spec sections 4 and 5.5): each one's
// state, reported in `hello` and `status`; its preparation, one at a time per agent, with the
// `agent.*` runner events; and the offer's answer, so a task whose agent isn't ready here is
// declined `agent-missing` before the runner takes it. A bundled agent (OpenCode) is always ready.
//
// `OSTRA_AGENT_PREPARE`:
//   auto    an offer for an agent not ready starts its preparation (and is declined meanwhile, so
//           core offers it again once `agent.ready` says so); `agent.prepare` prepares it
//   manual  only `agent.prepare` (the panel's Prepare now) or `ostra agents install`
//   off     never: an agent not already there is `failed: unsupported`

/** How a preparation ended: ready (its image's digest on `docker`; how big it is on disk), or why not. */
export type AgentPrepared = {
  readonly ok: true;
  readonly digest: ImageDigest | null;
  /** The base the agent image was built on (an image given ready-made is its own); `null` on `host`. */
  readonly baseDigest: ImageDigest | null;
  readonly sizeBytes: number | null;
  /** Made now, rather than found from before: the first preparation says what it downloaded. */
  readonly fresh: boolean;
  /**
   * Where a project's snapshot of this agent's tasks is built from (ticket 10, F-018): its image on
   * `docker`, its image's base and lines on `kubernetes`; `null` on `host` and for a bundled agent.
   */
  readonly snapshotBase: SnapshotAgentBase | null;
};
export type AgentPrepareFailed = { readonly ok: false; readonly reason: AgentFailedReason; readonly detail: string };
export type AgentPrepareOutcome = AgentPrepared | AgentPrepareFailed;

export type AgentPrepareMode = "auto" | "manual" | "off";

/** One agent this runner can run, and how its executor prepares it. */
export type AgentSource = {
  readonly name: string;
  readonly version: string;
  /**
   * The agent as it is here before any preparation: ready (an install or an image from before),
   * failed (this runner can't run it: a managed policy, an executor that can't build its image), or
   * `null` (not there yet). A bundled agent answers ready.
   */
  readonly find: () => Promise<AgentPrepareOutcome | null>;
  /** Prepares it: the install at its pins, or its agent image. `null` for a bundled agent. */
  readonly prepare: (() => Promise<AgentPrepareOutcome>) | null;
  /** The line the first preparation prints and logs: the package, its version and its size. */
  readonly describe: (prepared: AgentPrepared) => string;
};

type AgentState =
  | { readonly kind: "available" }
  | { readonly kind: "preparing"; readonly done: Promise<AgentPrepareOutcome> }
  | { readonly kind: "ready"; readonly digest: ImageDigest | null; readonly baseDigest: ImageDigest | null; readonly snapshotBase: SnapshotAgentBase | null }
  | { readonly kind: "failed"; readonly reason: AgentFailedReason; readonly detail: string };

export type AgentSupplyOptions = {
  readonly sources: readonly AgentSource[];
  readonly mode: AgentPrepareMode;
  /** Sends a runner event up: the connection's `sendRunnerEvent`. */
  readonly report: (event: RunnerAgentEvent) => void;
  /** The agents' report changed: send a `status`. */
  readonly statusChanged: () => void;
  /** The runner's terminal: the first preparation's line. */
  readonly say: (line: string) => void;
  readonly logger: Logger;
};

export type AgentSupply = {
  /** Looks at what's there already, before `hello`. */
  readonly start: () => Promise<void>;
  /** What `hello` and `status` carry. */
  readonly agents: () => readonly RunnerAgent[];
  /** Says, once connected, why each agent that can't run here can't: core shows it. */
  readonly announce: () => void;
  /** Prepares an agent (the command, the CLI, or an offer on `auto`): its outcome once it's over. */
  readonly prepare: (name: string) => Promise<AgentPrepareOutcome>;
  /** The offer's answer for a task's agent: `null` to take it, or `agent-missing`. Missing means OpenCode. */
  readonly offer: (name: string | undefined) => DispatchDeclineReason | null;
  /** The `agent.prepare` command: accepted at once, its result in the agent events. */
  readonly command: (command: CommandOf<"agent.prepare">) => Promise<CommandOutcome>;
  /** A ready agent's image on `docker`: what its task's box starts from. `null` when it has none. */
  readonly imageOf: (name: string) => ImageDigest | null;
  /**
   * Ticket 10 (F-018): what a project's snapshot of this agent's tasks is built from, while the agent
   * is ready here at `version` (the one core planned the build for); `null` otherwise.
   */
  readonly snapshotBaseOf: (name: string, version: string) => SnapshotAgentBase | null;
};

/**
 * A snapshot build's failure when this runner hasn't the build's agent ready at the version core
 * planned it for (ticket 10): its image changed since, or it went. Core plans it again on the next
 * trigger, for a runner that has it.
 */
export const snapshotAgentNotReadyDetail = (agent: { readonly name: string; readonly version: string } | undefined): string =>
  `This runner has no image of ${agent === undefined ? "the agent" : `${agent.name} ${agent.version}`} ready, so it couldn't build the snapshot on it.`;

/** What a task host or a box dispatcher reads of the supply. */
export type AgentOffers = Pick<AgentSupply, "offer" | "command" | "agents" | "imageOf" | "snapshotBaseOf">;

/** An agent name as the protocol has it: a source's name is always one. */
const nameOf = (name: string): RunnerAgent["name"] => agentNameSchema.parse(name);

const OFF_DETAIL = "OSTRA_AGENT_PREPARE is off on this runner";

export const createAgentSupply = (options: AgentSupplyOptions): AgentSupply => {
  const log = options.logger.child({ component: "agents" });
  const sources = new Map(options.sources.slice(0, RUNNER_AGENTS_MAX).map((source) => [source.name, source] as const));
  const states = new Map<string, AgentState>([...sources.keys()].map((name) => [name, { kind: "available" }] as const));

  const set = (name: string, state: AgentState): void => {
    states.set(name, state);
    options.statusChanged();
  };

  const settle = (source: AgentSource, outcome: AgentPrepareOutcome, announce: boolean): void => {
    if (outcome.ok) {
      set(source.name, { kind: "ready", digest: outcome.digest, baseDigest: outcome.baseDigest, snapshotBase: outcome.snapshotBase });
      if (announce) {
        options.report({ kind: "agent.ready", agent: nameOf(source.name), version: source.version, digest: outcome.digest, baseDigest: outcome.baseDigest });
      }
      if (outcome.fresh) {
        const line = source.describe(outcome);
        options.say(line);
        log.info("agent prepared", { agent: source.name, version: source.version, sizeBytes: outcome.sizeBytes, digest: outcome.digest });
      }
      return;
    }
    set(source.name, { kind: "failed", reason: outcome.reason, detail: outcome.detail });
    log.warn("agent not ready", { agent: source.name, version: source.version, reason: outcome.reason });
    if (announce) {
      options.report({ kind: "agent.failed", agent: nameOf(source.name), version: source.version, reason: outcome.reason, detail: outcome.detail.slice(0, 2000) });
    }
  };

  const prepare = (name: string): Promise<AgentPrepareOutcome> => {
    const source = sources.get(name);
    if (source === undefined) {
      return Promise.resolve({ ok: false, reason: "unsupported", detail: `this runner has no agent "${name.slice(0, 64)}"` });
    }
    const state = states.get(name);
    if (state?.kind === "preparing") {
      return state.done;
    }
    if (state?.kind === "ready") {
      return Promise.resolve({ ok: true, digest: state.digest, baseDigest: state.baseDigest, sizeBytes: null, fresh: false, snapshotBase: state.snapshotBase });
    }
    if (source.prepare === null) {
      return Promise.resolve({ ok: true, digest: null, baseDigest: null, sizeBytes: null, fresh: false, snapshotBase: null });
    }
    const run = source.prepare;
    options.report({ kind: "agent.preparing", agent: nameOf(name), version: source.version });
    const done = (async (): Promise<AgentPrepareOutcome> => {
      let outcome: AgentPrepareOutcome;
      try {
        outcome = await run();
      } catch (error) {
        outcome = { ok: false, reason: "install", detail: `the preparation failed: ${error instanceof Error ? error.name : "unknown error"}` };
      }
      settle(source, outcome, true);
      return outcome;
    })();
    set(name, { kind: "preparing", done });
    return done;
  };

  return {
    start: async () => {
      for (const source of sources.values()) {
        const found = await source.find().catch((): AgentPrepareOutcome | null => null);
        if (found !== null) {
          settle(source, found, false);
        } else if (options.mode === "off") {
          set(source.name, { kind: "failed", reason: "unsupported", detail: OFF_DETAIL });
        }
      }
    },
    agents: () =>
      [...sources.values()].map((source): RunnerAgent => {
        const state = states.get(source.name) ?? { kind: "available" };
        return {
          name: nameOf(source.name),
          version: source.version,
          state: state.kind,
          image: state.kind === "ready" && state.digest !== null ? { digest: state.digest } : null,
          ...(state.kind === "preparing" ? { progress: { step: 1, of: 1, label: "Installing the packages at their pins" } } : {}),
        };
      }),
    announce: () => {
      for (const source of sources.values()) {
        const state = states.get(source.name);
        if (state?.kind === "failed") {
          options.report({ kind: "agent.failed", agent: nameOf(source.name), version: source.version, reason: state.reason, detail: state.detail.slice(0, 2000) });
        }
      }
    },
    prepare: (name) => {
      if (options.mode === "off" && states.get(name)?.kind !== "ready") {
        return Promise.resolve({ ok: false, reason: "unsupported", detail: OFF_DETAIL });
      }
      return prepare(name);
    },
    offer: (name) => {
      const wanted = name ?? "opencode";
      const state = states.get(wanted);
      if (state === undefined) {
        return "agent-missing";
      }
      if (state.kind === "ready") {
        return null;
      }
      if (state.kind === "available" && options.mode === "auto") {
        void prepare(wanted);
      }
      return "agent-missing";
    },
    imageOf: (name) => {
      const state = states.get(name);
      return state?.kind === "ready" ? state.digest : null;
    },
    snapshotBaseOf: (name, version) => {
      const state = states.get(name);
      return state?.kind === "ready" && sources.get(name)?.version === version ? state.snapshotBase : null;
    },
    command: (command) => {
      const source = sources.get(command.body.agent);
      if (source?.version !== command.body.version) {
        return Promise.resolve({ result: "rejected", reason: "unknown-agent" });
      }
      if (options.mode === "off" && states.get(source.name)?.kind !== "ready") {
        options.report({ kind: "agent.failed", agent: nameOf(source.name), version: source.version, reason: "unsupported", detail: OFF_DETAIL });
        return Promise.resolve({ result: "rejected", reason: "agent-prepare-off" });
      }
      const state = states.get(source.name);
      if (state?.kind === "ready") {
        // Already there: core hears it again, as if just made.
        options.report({ kind: "agent.ready", agent: nameOf(source.name), version: source.version, digest: state.digest, baseDigest: state.baseDigest });
        return Promise.resolve({ result: "done" });
      }
      void prepare(source.name);
      return Promise.resolve({ result: "accepted" });
    },
  };
};
