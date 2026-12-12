import { randomUUID } from "node:crypto";
import path from "node:path";
import { baseEnv } from "@ostra/adapter-executor-host";
import { adapterError, GIT_GUARD_ENV_NAMES, gitGuardEnv, hideRepoAgentConfig, ok, shadowedRepoSkills, textPrompt, toApprovalOptions, unknownModelLimits } from "@ostra/adapter-sdk";
import type {
  AdapterResult,
  AgentAdapter,
  AgentIo,
  AgentLaunch,
  AgentPromptInput,
  AgentProcess,
  AppPortReach,
  HiddenRepoConfig,
  LaunchMcpServer,
  LeftoverCommit,
  LeftoverNote,
  LaunchSkill,
  AgentSession,
  BoxRef,
  CreatedBox,
  EffortModel,
  ExecutorAdapter,
  Logger,
  PermissionAnswer,
  PermissionRequest,
  QuestionAnswer,
  QuestionRequest,
  RepoPushResult,
  StagedCommitPaths,
} from "@ostra/adapter-sdk";
import {
  APP_LOG_CONTENT_TYPE,
  APP_RECORDING_CONTENT_TYPE,
  APP_SCREENSHOT_CONTENT_TYPE,
  approvalIdSchema,
  approvedPlanPrompt,
  denyPrompt,
  executorKindSchema,
  firstMatchingTaskRule,
  inBoxAppAddress,
  inBoxServiceAddress,
  NEUTRAL_REPLY,
  noReasoning,
  PLAN_MODE_REFUSED_LINE,
  planRevisionPrompt,
  planText,
  planTurnPrompt,
  profileRoleOfTaskKind,
  questionIdSchema,
  repoBranchName,
  runnerLimits,
  serviceNameSchema,
  taskSpecHasOneGitIdentity,
  taskSpecToolSets,
  truncateBytes,
  turnIdSchema,
} from "@ostra/protocol";
import type {
  ApprovalId,
  ApprovalOption,
  ApprovalRequestSubject,
  CheckId,
  CheckStatus,
  ClaudeSubscriptionId,
  CommandBody,
  EffortChangeId,
  EffortLevel,
  ExecutorKind,
  GitPerson,
  PlanEntry,
  QuestionId,
  RepoId,
  RuleContext,
  TaskRule,
  TurnMode,
  HiddenRefOutcome,
  PreviewKey,
  PreviewOpenRefusal,
  PreviewTarget,
  ReservedPorts,
  RestoreOrigin,
  SessionId,
  StopReason,
  SubagentId,
  SubscriptionLimit,
  TaskCredentials,
  TaskEvent,
  TaskEventOf,
  TaskSpec,
  TurnId,
} from "@ostra/protocol";
import { boxBrowser } from "../browser/box-browser.ts";
import type { BoxBrowserHolder } from "../browser/box-browser.ts";
import type { PictureTiming } from "../browser/pictures.ts";
import type { CommandOutcome, SessionChannel } from "../connection/peer.ts";
import { startGitProxy } from "../sidecar/git-proxy/git-proxy.ts";
import type { GitProxy } from "../sidecar/git-proxy/git-proxy.ts";
import { hiddenRefFor } from "../sidecar/git-proxy/policy.ts";
import { rateLimitHoldSeconds, startKeyProxy } from "../sidecar/key-proxy.ts";
import type { KeyProxy, SpendCapReached, SubscriptionRefusal, UpstreamRefusal } from "../sidecar/key-proxy.ts";
import { startMcpProxy } from "../sidecar/mcp-proxy.ts";
import type { McpProxy } from "../sidecar/mcp-proxy.ts";
import { startMcpTools } from "../sidecar/mcp-tools.ts";
import type { McpTools } from "../sidecar/mcp-tools.ts";
import { agentCwd } from "./agent-cwd.ts";
import type { AgentRegistry } from "./agents.ts";
import { launchAppOf } from "./app-block.ts";
import { createAppPictures } from "./app-pictures.ts";
import type { AppPictures, PictureEvent } from "./app-pictures.ts";
import { createAppProcesses } from "./app-processes.ts";
import type { AppEvent, AppProcesses, AppTiming } from "./app-processes.ts";
import { checkLaunchEnvironment, checkLaunchFiles, ownTokenValues } from "./environment-check.ts";
import { launchRecordOf } from "./launch-record.ts";
import { createPreviewViews } from "./preview-views.ts";
import type { PreviewViews, StreamAim } from "./preview-views.ts";
import { createSharedPages } from "./shared-pages.ts";
import type { SharedPages } from "./shared-pages.ts";
import { checkRepoFolders } from "./repo-folders.ts";
import type { ServerLink } from "./server-link.ts";
import { allowOnce, decidePermission, rejectOnce, TASK_RULE_NAME } from "./permission-decision.ts";
import { loadSessionArchive, saveSessionArchive } from "./session-archive.ts";
import { writeCiFiles, writeTicketFiles } from "./ticket-files.ts";
import { createMessageFiles, filesWrittenOf } from "./message-files.ts";
import type { PromptMessage, PromptMessageFiles } from "./message-files.ts";
import type { ArchiveContext } from "./session-archive.ts";
import { writeSkills } from "./skills.ts";
import { commandInBox } from "./stdio-command.ts";
import { buildInBoxFixChecksPrompt, runTurnChecksDetailed } from "./turn-checks.ts";
import type { TurnCheckDetail } from "./turn-checks.ts";
import { filesOutsideRepos, outsideKey } from "./workspace-scan.ts";

// One task, from its dispatch to its last event (ticket 21, ADR 0029): the same code on every
// executor. The order:
//
//   accept → spec → credentials (memory only) → key proxy, git proxy, MCP tools → create, prepare
//   (setup events) → the agent's launch, checked for credentials → start → session → the turn
//   → commit and push → git.pushed, session.ended → close the agent, revoke the fake key, stop the
//   proxies, release the workspace
//
// Stop cancels the turn, pushes the hidden ref, and ends without `session.ended` (core opens no PR
// for a stopped task). A crash pushes the hidden ref and ends with `session.crashed`.
//
// Milestone 3 (ticket 30, ADR 0049): a permission request goes through the task rules, then the
// profile's rules (`permission-decision.ts`). What needs a person is held, at most 15 minutes,
// until an `approval-answer`; a deny ends the turn, closes the other held requests and re-prompts
// with the reason as data (ADR 0032). A question is held for a `question-answer` the same way.
//
// From protocol minor 1 (milestone 2, a spec with `limits.idleMinutes`) a session spans turns
// (ADR 0039). After every turn: commit and push the branch, save each repo's working tree to the
// hidden ref, export the session and upload the archive, then `session.saved`; the agent waits
// for the next turn. A failed export or hidden ref never fails the turn. The box stays when the
// session ends. A minor-0 spec keeps milestone 1's one turn and `session.ended`.
//
// A reopen (ticket 24) follows the spec's `restore.origin`, and never chooses the step itself:
// `resumed` takes the box this runner kept and loads the agent's own session in it; `restored`
// makes a fresh box, restores each repo's hidden ref and imports the session archive; `rebuilt`
// restores the hidden refs and sends the rebuild template (the spec's `prompt`) as the first turn.
// A step that can't be done falls back to `rebuilt` and says why. Then each pending message is a
// turn of its own, in order.

/**
 * The rule an approval is recorded as auto-answered by when the server is below minor 2 and can't
 * send an answer: it's answered "once", as milestone 1 did (spec section 5.1).
 */
export const PEER_TOO_OLD = "peer-too-old";

/** An approval held for a person's answer. */
type HeldApproval = {
  readonly approvalId: ApprovalId;
  /** What it touches, for a later task rule. The agent's text: never logged. */
  readonly subject: ApprovalRequestSubject | null;
  readonly options: readonly ApprovalOption[];
  /** Answers the agent, once. */
  readonly settle: (answer: PermissionAnswer) => void;
  /** Answers "cancelled" and reports the approval closed, unless it was answered already. */
  readonly close: (reason: "cancelled" | "expired") => void;
};

/** A question held for the driver's answer. */
type HeldQuestion = {
  readonly questionId: QuestionId;
  readonly answer: (answers: Readonly<Record<string, string>>) => void;
  readonly close: (reason: "cancelled" | "expired") => void;
};

/** How much of the push work a stop waits for before it acks anyway. */
/** A rate-limit hold is reported again only when it reaches this far past the last one reported. */
const RATE_LIMIT_REPORT_STEP_MS = 5_000;

const STOP_DEADLINE_MS = 120_000;

/** How many times a plan turn that ended on a refused request is re-prompted before its plan is proposed as it stands. */
const PLAN_REFUSAL_REPROMPTS = 3;

export type TaskRunDeps = {
  readonly link: ServerLink;
  readonly executor: ExecutorAdapter;
  readonly agents: AgentRegistry;
  readonly logger: Logger;
  /** Where the proxies and the MCP tools listen: loopback on `host`. */
  readonly listenHost: string;
  readonly advertiseHost?: string;
  /** How long a stopping agent has to exit before its tree is killed. */
  readonly stopGraceMs: number;
  /**
   * The upstream a repo's git proxy forwards to. Default: the repo's clone URL. Tests point it at
   * the git upstream stub.
   */
  readonly gitUpstreamUrl?: (cloneUrl: string) => string;
  /** The clock the after-turn figures read. Default: `Date.now`. */
  readonly now?: () => number;
  /** The idle timer's clock (spec section 8: tests run it in seconds). Default: the real one. */
  readonly timers?: TaskTimers;
  /**
   * Ticket 24, `resumed`: the box a session of this task left kept on this runner, handed to the
   * new session (a session still waiting in it ends first). `undefined` when there's none.
   */
  readonly claimKeptBox?: (box: BoxRef, sessionId: SessionId) => Promise<KeptBox | undefined>;
  /**
   * How long a turn waits for its agent's subagents once its prompt is answered
   * (`OSTRA_RUNNER_SUBAGENT_WAIT_MINUTES`). Default: the driver's, 30 minutes.
   */
  readonly subagentWaitMs?: number;
  /**
   * Milestone 12 (F-018, ticket 06): log each agent launch's command, arguments and environment's
   * variable names, never a value (`launch-record.ts`). On for a runner run from source and in
   * tests; never for an installed one. Default: off.
   */
  readonly launchRecord?: boolean;
  // ---------- milestone 8 (ticket 12, ADR 0068): the app's processes ----------
  /**
   * Where the box runs, for the app's in-box addresses and its services as previews: a pod's
   * sidecar runs `docker`'s executor, so its name alone doesn't say. Default: the executor's name,
   * else `host`.
   */
  readonly executorKind?: ExecutorKind;
  /** The setup shell (`OSTRA_RUNNER_SHELL`), which runs each app process's command line, as a check's. Default: `bash`. */
  readonly appShell?: string;
  /** The sidecar's control port (the bridge) on `docker` and `kubernetes`, which no preview reaches; `null` on `host`. */
  readonly sidecarControlPort?: number | null;
  /** The variables a program needs to run at all, as the setup script gets them. Default: `baseEnv` of this process's. */
  readonly appBaseEnv?: Readonly<Record<string, string>>;
  /** The app's ready checks' timings (spec section 8: tests shorten them). */
  readonly appTiming?: Partial<AppTiming>;
  /** Ticket 13: the pictures' timings (spec section 8: tests shorten the network's quiet wait and a step's deadline). */
  readonly pictureTiming?: Partial<PictureTiming>;
};

/** A timer port: `after` calls `fire` once, `ms` from now, unless the answer is called first. */
export type TaskTimers = { readonly after: (ms: number, fire: () => void) => () => void };

export const realTimers: TaskTimers = {
  after: (ms, fire) => {
    const timer = setTimeout(fire, ms);
    timer.unref();
    return () => {
      clearTimeout(timer);
    };
  },
};

/** A box a session left kept (ADR 0039): its next session can resume in it, or a `release` removes it. */
export type KeptBox = {
  readonly box: BoxRef;
  /** The agent adapter that ran in it, and its own session there, for `session/load` on a resume. */
  readonly agentAdapter: string;
  readonly agentSessionId: string | null;
};

export type DispatchBody = CommandBody<"dispatch">;

export type TaskRun = {
  readonly dispatch: DispatchBody;
  /** Resolves once the run has ended and cleaned up. */
  readonly done: Promise<void>;
  readonly stop: (reason: CommandBody<"stop">["reason"]) => Promise<CommandOutcome>;
  readonly interrupt: () => Promise<CommandOutcome>;
  readonly steer: (body: CommandBody<"steer">) => Promise<CommandOutcome>;
  /** Minor 2 (ticket 30): a person's answer to a held approval. */
  readonly answerApproval: (body: CommandBody<"approval-answer">) => Promise<CommandOutcome>;
  /** Minor 2 (ticket 30): the driver's answer to a held question. */
  readonly answerQuestion: (body: CommandBody<"question-answer">) => Promise<CommandOutcome>;
  /** Minor 2 (ticket 31): the driver's answer to the plan a plan turn proposed. */
  readonly answerPlan: (body: CommandBody<"plan-answer">) => Promise<CommandOutcome>;
  /**
   * Minor 3 (F-137, ticket 60): the driver's new reasoning level, once per `changeId`. Applied at
   * once while the session waits between turns (`done`); during a turn, or before the agent runs,
   * held for before the next prompt (`accepted`), so every turn runs at one level.
   */
  readonly setEffort: (body: CommandBody<"set-effort">) => Promise<CommandOutcome>;
  /**
   * Minor 7 (ticket 12): start these app processes, or all, in the environment's order: `accepted`
   * at once, the states going up as `app.process`. One asked before the box is ready starts once it is.
   */
  readonly appStart: (body: CommandBody<"app.start">) => Promise<CommandOutcome>;
  /** Minor 7 (ticket 12): stop these app processes, or all. The box keeps running. */
  readonly appStop: (body: CommandBody<"app.stop">) => Promise<CommandOutcome>;
  /** Milestone 8: the box's app, once the box is ready; `undefined` before, or when it never got ready. */
  readonly app: () => AppProcesses | undefined;
  /**
   * Minor 7 (tickets 22 and 18): a view of one of the task's previews. In `tunnel` mode the box
   * opens its preview connection and serves HTTP/2 on it; in `stream` mode (the browser view) the
   * view joins its preview's shared page in the box's browser and streams its frames. The view
   * holds the box past its idle timer until it closes (ADR 0068).
   */
  readonly previewOpen: (body: CommandBody<"preview.open">) => Promise<CommandOutcome>;
  /** Minor 7 (ticket 22): the view closed: its connection ends, and a browser view's page with its last view. */
  readonly previewClose: (body: CommandBody<"preview.close">) => Promise<CommandOutcome>;
  /** Minor 7 (ticket 18, the HTTP carrier only): a member's input for an open browser view. */
  readonly previewInput: (body: CommandBody<"preview.input">) => Promise<CommandOutcome>;
  /** Milestone 8: the box's open views. */
  readonly views: () => PreviewViews;
  /** Milestone 8 (ticket 18): the browser view's shared pages in the box's browser. */
  readonly pages: () => SharedPages;
  /**
   * Minor 7 (ticket 13): a member's screenshot of one of the task's previews, from the pane:
   * `accepted` at once, the picture going up as `attachment.added` with the request's ID, or as
   * `attachment.skipped` when it can't be taken.
   */
  readonly screenshotTake: (body: CommandBody<"screenshot.take">) => Promise<CommandOutcome>;
  /**
   * Milestone 12 (F-018, minor 11's `credentials.changed`): the task's credentials fetched again,
   * lease-checked, and the key proxy's model token replaced from its next request: the session
   * moved to another of its payer's subscriptions. `done` once the new token is in place.
   */
  readonly credentialsChanged: () => Promise<CommandOutcome>;
  /** The self-fence: end the agent, keep the workspace, send nothing more. */
  readonly fence: () => Promise<void>;
  /** The server refused the lease: end the agent and release, without pushing. */
  readonly abandon: () => Promise<void>;
  /**
   * Ends a session that waits between turns, as its idle timer would (a `release`, ticket 23).
   * Resolves once the run is done; `false`, and nothing ends, while a turn runs.
   */
  readonly endBetweenTurns: () => Promise<boolean>;
  /** Once `done`: the box the run left kept, if it did. */
  readonly keptBox: () => KeptBox | undefined;
};

type Ending =
  | { readonly kind: "finished" }
  /** Milestone 2: the session ended between turns (the idle timer, ticket 23): `session.ended`, the box kept. */
  | { readonly kind: "idle" }
  /**
   * Milestone 2: the key proxy reached the task's spend cap (ticket 25): the turn ends, its work is
   * saved, `session.limit_reached` goes up, and the session ends as a stop does.
   */
  | { readonly kind: "limit"; readonly limit: "spend-cap"; readonly observed: number }
  | { readonly kind: "stopped" }
  | { readonly kind: "crashed"; readonly error: string }
  | { readonly kind: "fenced" }
  | { readonly kind: "abandoned" };

/** The longest error text an event carries. */
const ERROR_MAX = 4000;

/** What the app tools answer before the box is ready: the agent starts after it is, so only a race sees it. */
const BOX_NOT_READY = "The box isn't ready yet. Call the tool again in a moment.";

/** How long the agent's fake key lasts in a session across turns: the session's end revokes it first. */
const ACROSS_TURNS_KEY_TTL_MS = 24 * 60 * 60_000;

/** A session spans turns from minor 1 (ADR 0039): its spec carries the idle timer, and the server reads `session.saved`. */
const spansTurns = (taskSpec: TaskSpec, channel: SessionChannel | undefined): boolean =>
  taskSpec.limits.idleMinutes !== undefined && channel?.supports("session.saved") === true;

/** The paths `git status --porcelain=v1 -z` names: a rename's both sides. Never logged. */
export const porcelainPaths = (output: string): readonly string[] => {
  const fields = output.split("\0").filter((field) => field !== "");
  const paths: string[] = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index] ?? "";
    const status = field.slice(0, 2);
    paths.push(field.slice(3));
    // A rename or a copy carries its source in the next field.
    if (status.includes("R") || status.includes("C")) {
      index += 1;
      const source = fields[index];
      if (source !== undefined) {
        paths.push(source);
      }
    }
  }
  return paths;
};

const errorName = (error: unknown): string => (error instanceof Error ? error.name : "unknown");

/**
 * The answers an automatic turn gives a question (F-101, Q160): the neutral reply in every text
 * field, and a select's first option, since a select can't take free text.
 */
export const neutralAnswers = (request: Pick<QuestionRequest, "fields">): Readonly<Record<string, string>> =>
  Object.fromEntries(request.fields.map((field) => [field.id, field.type === "select" ? (field.options?.[0] ?? NEUTRAL_REPLY) : NEUTRAL_REPLY]));

/**
 * Whether the runner commits and pushes a task's work (milestone 6, ticket 22, Q221): a code task's
 * branch and hidden ref, yes; a refine or a review task's, never. Their git proxy is read-only too.
 */
export const pushesWork = (spec: Pick<TaskSpec, "kind">): boolean => {
  switch (spec.kind) {
    case "code":
      return true;
    case "refine":
    case "review":
      return false;
    default:
      return spec.kind satisfies never;
  }
};

const deferred = <T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

/** The variables that would name one bot for every repo of the box. */
const GIT_IDENTITY_ENV_NAMES = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;

/** The agent's environment for the task: each repo's non-secret variables (secrets stay in the env files). */
const agentVariables =(spec: TaskSpec): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const repo of spec.environment.repos) {
    for (const variable of repo.variables) {
      // The git guard is the runner's: no repo variable can set it (it is overlaid on the launch too).
      if (!GIT_GUARD_ENV_NAMES.some((guarded) => guarded === variable.name)) {
        out[variable.name] = variable.value;
      }
    }
  }
  // The agent's own commits are the App's bot's too (F-078). The checkout's commit-msg hook adds
  // the member's Co-authored-by trailer.
  if (taskSpecHasOneGitIdentity(spec)) {
    // One bot for every repo: these outrank any user.name an agent passes with `git -c`.
    out["GIT_AUTHOR_NAME"] = spec.gitIdentity.name;
    out["GIT_AUTHOR_EMAIL"] = spec.gitIdentity.email;
    out["GIT_COMMITTER_NAME"] = spec.gitIdentity.name;
    out["GIT_COMMITTER_EMAIL"] = spec.gitIdentity.email;
  } else {
    // Repos of two Apps (F-136, ADR 0065): one environment can't name each repo's bot, so none
    // does, and no repo variable either. Each checkout's own config names its repo's bot, as
    // `author.*` and `committer.*`, which outrank a `git -c user.name` too.
    for (const name of GIT_IDENTITY_ENV_NAMES) {
      Reflect.deleteProperty(out, name);
    }
  }
  return out;
};

export const startTaskRun = (deps: TaskRunDeps, dispatch: DispatchBody): TaskRun => {
  const log = deps.logger.child({ taskId: dispatch.taskId, sessionId: dispatch.sessionId, leaseEpoch: dispatch.leaseEpoch });
  const box: BoxRef = { taskId: dispatch.taskId, boxId: dispatch.boxId };
  let channel: SessionChannel | undefined;
  let emitChain: Promise<void> = Promise.resolve();
  let agent: AgentAdapter | undefined;
  let session: AgentSession | undefined;
  let agentProcess: AgentProcess | undefined;
  let turn: TurnId | undefined;
  let boxCreated = false;
  let dirsCache: CreatedBox | undefined;
  let boxPrepared = false;
  let keyProxy: KeyProxy | undefined;
  let gitProxy: GitProxy | undefined;
  /** When the last rate-limit event's hold ends, in ms since the epoch: later 429s inside it say nothing new. */
  let rateLimitedUntil = 0;
  /** Milestone 12 (F-018): the subscription limit the key proxy met in the running turn, which then ends `turn.limited`. */
  let turnLimit: { readonly subscriptionId: ClaudeSubscriptionId; readonly limit: SubscriptionLimit } | null = null;
  /** Milestone 12 (F-018): the running turn's subscription token was refused: the turn ends, the session doesn't crash. */
  let refusedInTurn = false;
  let mcp: McpTools | undefined;
  /** Milestone 8 (ticket 12): the box's app processes and previews, once the box is ready. */
  let app: AppProcesses | undefined;
  /** Milestone 8 (ticket 13): the box's browser, started on first use, and the pictures taken in it. */
  let browser: BoxBrowserHolder | undefined;
  let pictures: AppPictures | undefined;
  /** Resolves with the box's app once it's ready, or `undefined` once it never will be: a start asked before then waits. */
  const appOpened = deferred<AppProcesses | undefined>();
  /** "Start the app" (Q300, F-141): this dispatch starts the box and its app, and the agent only for a member's message. */
  const appOnly = dispatch.purpose === "app";
  /** Whether this session started its agent: a box for the app alone doesn't until a message. */
  let agentStarted = false;
  /** The box's kind, for the app's addresses (a pod's sidecar runs `docker`'s executor). */
  const executorKind: ExecutorKind = deps.executorKind ?? (executorKindSchema.safeParse(deps.executor.name).data ?? "host");
  /** Ticket 29 (ADR 0030): the profile's HTTP MCP servers, behind the sidecar's proxy. */
  let mcpProxy: McpProxy | undefined;
  /** Ticket 29 (F-021): the profile's skills as written into the agent folder, once per session. */
  let launchSkills: readonly LaunchSkill[] | undefined;
  /** Ticket 29 (ADR 0049, Q171): the repo's own agent config, moved aside while the agent runs. */
  let hiddenConfig: HiddenRepoConfig | undefined;
  let spec: TaskSpec | undefined;
  /** The task's credentials: in this closure only, never in a variable, argument or file of the runner. */
  let credentials: TaskCredentials | undefined;
  let ending: Ending | undefined;
  const endingSignal = new AbortController();
  /**
   * Messages for the next turn, each with whether it's an automatic round's (minor 5, F-101), its
   * files (minor 8, F-148), and the task's co-authors once its sender was credited (minor 8, F-078;
   * `undefined`: unchanged). Never logged.
   */
  const steers: {
    readonly text: string;
    readonly automatic: boolean;
    readonly files: PromptMessageFiles | null;
    readonly coAuthors: readonly GitPerson[] | undefined;
  }[] = [];
  /**
   * F-078 (ADR 0040): who gets a `Co-authored-by` trailer on the box's commits, the agent's own and
   * ostra's: the spec's, then each member's message's list from the moment it reaches the agent.
   */
  let coAuthors: readonly GitPerson[] = [];
  /** The list of the messages `takeQueued` last gave, applied as their turn starts. */
  let coAuthorsNext: readonly GitPerson[] | undefined;
  /** Whether the running turn is an automatic round (F-101, ADR 0041): its questions get the neutral reply. */
  let turnAutomatic = false;
  /** Whether the text `takeQueued` last gave is an automatic round's only: no person's message is in it. */
  let queuedAutomatic = false;
  const stopDone = deferred<CommandOutcome>();
  /** The running turn's own abort: its time ran out, or it was cancelled to end the session. */
  let turnAbort = new AbortController();
  /** A turn is between its prompt and its end. */
  let turnRunning = false;
  /** The session spans turns (milestone 2): set once the spec is read. */
  let acrossTurns = false;
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  /** Set when the run ends with its box kept. */
  let kept: KeptBox | undefined;
  /** How a reopened session came back (ticket 24), for `session.restored`. `undefined` for a new one. */
  let restored:
    | {
        origin: RestoreOrigin;
        hiddenRef: HiddenRefOutcome;
        previousBox: "kept" | undefined;
        fallbackReason: string | undefined;
        /** The agent's own session to load: the kept box's, or the imported archive's. */
        resumeId: string | undefined;
      }
    | undefined;
  // ---------- F-137: the reasoning level (ticket 60, ADR 0066) ----------
  /** The level the session should run at: the spec's, then each `set-effort`'s. */
  let effortWanted: EffortLevel = "default";
  /** The level last asked of the agent; `undefined` when the session's level isn't known (a load). */
  let effortAsked: EffortLevel | undefined;
  /** The level the session runs at, after the agent's clamp, and the level asked for when it differed. */
  let effortNow: { readonly level: EffortLevel; readonly adjustedFrom?: EffortLevel } = { level: "default" };
  /** Each `set-effort` seen, so a replayed one is applied once. */
  const effortChanges = new Set<EffortChangeId>();
  /** Set from the moment the next prompt is decided until its turn ends: a change waits for the turn after. */
  let effortHeld = false;
  /** One change at a time, in order: a change while idle and the next prompt never interleave. */
  let effortQueue: Promise<void> = Promise.resolve();
  /** A reopen's pending messages, each a turn of its own, in order (F-047), with its files (minor 8). Never logged. */
  const pending: PromptMessage[] = [];
  /** Milestone 9 (ticket 13, F-148): the messages' files in the box, and the prompts that name them. */
  const messageFiles = createMessageFiles({ link: deps.link, taskId: dispatch.taskId, leaseEpoch: dispatch.leaseEpoch, logger: log });
  /**
   * Whether the session's first turn is an automatic round (F-101, minor 5): the spec's `automatic`,
   * which a box's sidecar reads as the runner does, or the dispatch's.
   */
  const firstTurnAutomatic = (taskSpec: TaskSpec): boolean => taskSpec.automatic === true || dispatch.automatic === true;
  /** The idle limit of a session across turns, in ms. */
  const idleMs = (taskSpec: TaskSpec): number => (taskSpec.limits.idleMinutes ?? runnerLimits.idleMinutes) * 60_000;

  // ---------- the box's views (milestone 8, ticket 22, ADR 0068) ----------

  /** The box's own ports by name, once its app is open: no view reaches them. */
  let boxReserved: ReservedPorts | undefined;
  /**
   * Where the box reaches a preview's port: a service by its name on `docker`'s box network, and
   * anything else through the executor (the init's forwarder on `docker`, `localhost` elsewhere).
   */
  const reachPreviewPort = (target: PreviewTarget, port: number): Promise<AdapterResult<AppPortReach>> => {
    if ("service" in target && executorKind === "docker") {
      return Promise.resolve({ ok: true, value: { host: target.service, port, close: () => Promise.resolve() } });
    }
    if (boxReserved === undefined) {
      return Promise.resolve(adapterError("unavailable", "the box's app isn't open"));
    }
    return deps.executor.reachAppPort({ box, port, reserved: boxReserved });
  };
  /** The hosts that are the box's own, by the proxies' addresses: a page reaches a port of theirs only by the reach rule. */
  const boxHosts = new Set<string>(["localhost", "127.0.0.1", "::1", "0.0.0.0", "::"]);
  /**
   * The reach rule on every document the shared page loads (ADR 0068, "What a preview may reach"):
   * at the box's own hosts, only a port a preview may reach, so a click never takes the page to the
   * key proxy, OpenCode's port or one below 1024. Elsewhere, what the box can reach. Only `http`,
   * `https` and the browser's own pages (`about:`, `data:`, `blob:`) load.
   */
  const mayLoadDocument = (address: string): boolean => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return false;
    }
    if (url.protocol === "about:" || url.protocol === "data:" || url.protocol === "blob:") {
      return true;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
    if (!boxHosts.has(host) && !host.endsWith(".localhost") && !host.startsWith("127.")) {
      return true;
    }
    const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
    return app?.reach(port).ok ?? false;
  };
  /** Where the box's browser opens a preview: at the box's `localhost`, a service by its address in the box. */
  const aimOf = (key: PreviewKey): StreamAim | null => {
    const item = app?.previews().find((each) => each.key === key);
    if (item === undefined || app?.reach(item.port).ok !== true) {
      return null;
    }
    const target = item.target;
    const origin = "service" in target ? inBoxServiceAddress({ name: target.service, port: item.port }, executorKind) : inBoxAppAddress(item.port);
    return origin === null ? null : { origin, path: item.path, target };
  };
  const browserViewFramesPerSecond = (): number =>
    deps.link.previewCarrier() === "http" ? runnerLimits.httpCarrierFramesPerSecond : runnerLimits.browserViewFramesPerSecond;
  /** The box's browser, once the box's app is open (minor 7); none before. */
  const openBrowser = () => browser?.open() ?? Promise.resolve({ available: false, reason: "failed-to-start" } as const);
  const pages = createSharedPages({ browser: openBrowser, framesPerSecond: browserViewFramesPerSecond, mayLoad: mayLoadDocument, logger: log });
  const views = createPreviewViews({
    connect: (viewId, mode) => deps.link.openPreview(viewId, dispatch.leaseEpoch, mode),
    mayReach: (port) => app?.reach(port) ?? { ok: false, refusal: { reason: "not-a-preview" } },
    reachPort: reachPreviewPort,
    settled: (target) => ("process" in target && app !== undefined ? app.settled(target.process, runnerLimits.appReadyTimeoutSeconds * 1000) : Promise.resolve()),
    logger: log,
    stream: {
      pages,
      browser: openBrowser,
      carrier: () => deps.link.previewCarrier(),
      postFrames: (viewId, frames) => deps.link.postPreviewFrames(viewId, dispatch.leaseEpoch, frames),
      aim: aimOf,
    },
    // A view the box took and dropped before it connected: core closes it with why (minor 7, ADR 0068).
    dropped: (viewId, refusal) => {
      if (channel?.supports("preview.dropped") === true) {
        void emit({ kind: "preview.dropped", viewId, refusal });
      }
    },
  });
  /** Idle timers that came due while a view was open: each fires once the last view closes (ADR 0068). */
  const heldIdle = new Set<() => void>();
  views.onUnwatched(() => {
    for (const fire of [...heldIdle]) {
      heldIdle.delete(fire);
      log.info("the last view closed after the idle timer came due: the box ends now");
      fire();
    }
  });
  /**
   * The idle timer, held while one of the box's views is open (ADR 0068, "How core holds them"):
   * when it comes due with a view open, it fires once the last one closes, so a box past its time
   * stops then. Disarming it drops a held one too.
   */
  const idleAfter = (ms: number, fire: () => void): (() => void) => {
    let held: (() => void) | undefined;
    const disarm = timers.after(ms, () => {
      if (views.watching() === 0) {
        fire();
        return;
      }
      held = fire;
      heldIdle.add(fire);
      log.info("the idle timer came due while a preview is open: the box stays until its views close", { views: views.watching() });
    });
    return () => {
      disarm();
      if (held !== undefined) {
        heldIdle.delete(held);
      }
    };
  };
  /** Wakes the session waiting between turns: a message came, or the session is ending. */
  let wake: (() => void) | undefined;
  const nudge = (): void => {
    const waiting = wake;
    wake = undefined;
    waiting?.();
  };

  const emit = (event: TaskEvent): Promise<void> => {
    const target = channel;
    if (target === undefined || ending?.kind === "abandoned" || ending?.kind === "fenced") {
      return emitChain;
    }
    emitChain = emitChain.then(async () => {
      try {
        await target.emit(event);
      } catch (error) {
        if (error instanceof RangeError) {
          // A payload over the frame cap: keep its place in the log, without the payload.
          await target.emit({ kind: "agent.unknown", acpKind: event.kind, raw: "(over the frame cap: not kept)" });
        } else {
          log.warn("an event couldn't be spooled", { kind: event.kind, error: errorName(error) });
        }
      }
      if (event.kind === "agent.message" || event.kind === "agent.thought") {
        target.endLiveText(event.segmentId);
      }
    });
    return emitChain;
  };

  const end = (value: Ending): void => {
    if (ending === undefined) {
      ending = value;
      endingSignal.abort();
      nudge();
    }
  };

  // ---------- the agent's requests (F-026, ticket 30) ----------

  /** The session's "for this task" rules: the spec's, then each one an `allow_task` answer added. */
  const taskRules: TaskRule[] = [];
  /** Approvals waiting on a person, by ID. Their subjects are the agent's text: never logged. */
  const heldApprovals = new Map<ApprovalId, HeldApproval>();
  /** Questions waiting on the driver, by ID. */
  const heldQuestions = new Map<QuestionId, HeldQuestion>();
  /**
   * The runner's own next prompt, before any queued message: a deny's re-prompt (ADR 0032), or a
   * plan's answer (ticket 31). Never logged.
   */
  let ownPrompt: string | undefined;
  /**
   * The session's mode (F-063, ticket 31): `plan` from the first turn of a plan-first task's first
   * session until the driver approves the plan, then `build`.
   */
  let mode: TurnMode = "build";
  /** The plan turn's result, while it waits on the driver's `plan-answer`. Never logged. */
  let proposedPlan: { readonly text: string } | undefined;
  /** The running plan turn refused a request (F-063). */
  let planRefusedInTurn = false;
  /** The next plan turn is a refusal's re-prompt, carrying on the same plan. */
  let planContinues = false;
  /** How many refusal re-prompts the current plan has had. */
  let planRefusals = 0;
  /** The mode an answered plan switches the session to, before the next turn. */
  let switchTo: TurnMode | undefined;
  /** What the running turn showed of its plan: the latest entries, and its last agent message. Never logged. */
  let turnPlan: { entries: PlanEntry[]; message: string } = { entries: [], message: "" };
  const waitMs = runnerLimits.approvalWaitMinutes * 60_000;

  /** What the rules read from the spec: the MCP servers and which are read-only. */
  const ruleContext = (): RuleContext => ({
    mcpServers: (spec?.agent.mcpServers ?? []).map((server) => ({ name: server.name, readOnly: server.readOnly })),
  });

  /** Every held request answered "cancelled", each reported closed with `reason`. */
  const closeHeld = (reason: "cancelled" | "expired"): void => {
    for (const held of [...heldApprovals.values()]) {
      held.close(reason);
    }
    for (const held of [...heldQuestions.values()]) {
      held.close(reason);
    }
  };

  /**
   * Cancels the running turn. The held requests are answered first: an agent that waits on one
   * can't end its turn until it has its answer (ACP's cancel).
   */
  const cancelTurn = async (): Promise<void> => {
    closeHeld("cancelled");
    if (agent !== undefined && session !== undefined) {
      await agent.cancel(session).catch(() => undefined);
    }
  };

  /** A held request's wait ran out (15 minutes): the turn is cancelled, and the item stays open on the server. */
  const expire = (what: "approval" | "question"): void => {
    log.info("a held request waited its limit: cancelling the turn", { what, waitMinutes: runnerLimits.approvalWaitMinutes });
    void cancelTurn();
  };

  /** F-138: the subagent whose call asks, so the approval names it. The codec drops it for a minor-5 server. */
  const subagentOf = (request: PermissionRequest): { readonly subagentId?: SubagentId } =>
    request.subagentId === undefined ? {} : { subagentId: request.subagentId };

  const onPermission = (agentSessionId: string, request: PermissionRequest, signal: AbortSignal): Promise<PermissionAnswer> => {
    const options = toApprovalOptions(request);
    const currentTurn = turn;
    const first = options[0];
    if (currentTurn === undefined || signal.aborted || first === undefined) {
      return Promise.resolve({ outcome: "cancelled" });
    }
    const listed: [ApprovalOption, ...ApprovalOption[]] = [first, ...options.slice(1)];
    const approvalId = approvalIdSchema.parse(randomUUID());
    // A server below minor 2 can't send an answer: milestone 1's "once", recorded so (spec section 5.1).
    if (channel?.supports("plan.proposed") !== true) {
      void emit({ kind: "approval.requested", turnId: currentTurn, approvalId, toolCallId: request.toolCallId, options: listed });
      void emit({ kind: "approval.auto_answered", approvalId, ruleId: PEER_TOO_OLD });
      log.info("permission answered once: the server can't answer it", { agentSessionId });
      return Promise.resolve(allowOnce(options));
    }
    const decision = decidePermission({
      request,
      mode,
      approvalRules: spec?.agent.approvalRules ?? [],
      taskRules,
      context: ruleContext(),
      permissionRules: agent?.capabilities.permissionRules ?? "runner-only",
    });
    const subject = request.subject ?? null;
    const shown = subject === null ? {} : { subject: { kind: subject.subject.kind, value: subject.subject.value.slice(0, 8192) } };
    switch (decision.kind) {
      case "refuse-in-plan":
        planRefusedInTurn = true;
        log.info("a plan turn's request was refused", { tool: subject?.tool ?? null, toolKind: request.toolKind ?? null });
        return Promise.resolve(rejectOnce(options));
      case "allow":
        return Promise.resolve(allowOnce(options));
      case "task-rule":
        void emit({
          kind: "approval.requested",
          turnId: currentTurn,
          approvalId,
          toolCallId: request.toolCallId,
          options: listed,
          rule: { source: "task", ruleId: decision.rule.ruleId, name: TASK_RULE_NAME },
          ...shown,
          ...subagentOf(request),
        });
        void emit({ kind: "approval.auto_answered", approvalId, ruleId: decision.rule.ruleId });
        log.info("permission answered by a task rule", { approvalId, ruleId: decision.rule.ruleId });
        return Promise.resolve(allowOnce(options));
      case "ask":
        break;
      default:
        return decision satisfies never;
    }
    void emit({
      kind: "approval.requested",
      turnId: currentTurn,
      approvalId,
      toolCallId: request.toolCallId,
      options: listed,
      rule: decision.rule,
      ...shown,
      ...subagentOf(request),
    });
    log.info("permission held for a person", { approvalId, ruleId: decision.rule?.ruleId ?? null, tool: subject?.tool ?? null });
    // A turn that waits on a person follows the idle timer, as a question's does (ADR 0039: one timer
    // governs both): when it fires, the request closes as expired, the turn is cancelled, its work
    // saved, and the session ends. The needs-you item stays open on the server.
    const waitingSpec = spec;
    return new Promise<PermissionAnswer>((resolve) => {
      let settled = false;
      const settle = (answer: PermissionAnswer): void => {
        if (settled) {
          return;
        }
        settled = true;
        disarmIdle();
        disarm();
        heldApprovals.delete(approvalId);
        resolve(answer);
      };
      const close = (reason: "cancelled" | "expired"): void => {
        if (!settled) {
          void emit({ kind: "approval.closed", approvalId, reason });
        }
        settle({ outcome: "cancelled" });
      };
      // Armed before the request's own wait, so at the same length the idle timer wins and the session ends.
      const disarmIdle =
        acrossTurns && waitingSpec !== undefined
          ? idleAfter(idleMs(waitingSpec), () => {
              log.info("a turn waited on a person past the idle limit: ending the session", { idleMinutes: waitingSpec.limits.idleMinutes ?? null });
              end({ kind: "idle" });
              close("expired");
              void cancelTurn();
            })
          : () => undefined;
      const disarm = timers.after(waitMs, () => {
        close("expired");
        expire("approval");
      });
      signal.addEventListener("abort", () => {
        close("cancelled");
      }, { once: true });
      heldApprovals.set(approvalId, { approvalId, subject, options, settle, close });
    });
  };

  /** `approval-answer` (ADR 0036): "once" for both allows, "reject" for a deny, which ends the turn and re-prompts. */
  const answerApproval = async (body: CommandBody<"approval-answer">): Promise<CommandOutcome> => {
    const held = heldApprovals.get(body.approvalId);
    if (held === undefined) {
      return { result: "rejected", reason: "no-pending-approval" };
    }
    switch (body.decision) {
      case "allow_once":
        held.settle(allowOnce(held.options));
        log.info("approval answered", { approvalId: body.approvalId, decision: body.decision });
        return { result: "done" };
      case "allow_task": {
        held.settle(allowOnce(held.options));
        const rule = body.taskRule ?? null;
        if (rule !== null) {
          taskRules.push(rule);
          // The other held requests the new rule covers are answered by it at once (ticket 30's decision).
          for (const other of [...heldApprovals.values()]) {
            if (other.subject !== null && firstMatchingTaskRule([rule], other.subject) !== null) {
              void emit({ kind: "approval.auto_answered", approvalId: other.approvalId, ruleId: rule.ruleId });
              other.settle(allowOnce(other.options));
            }
          }
        }
        log.info("approval answered", { approvalId: body.approvalId, decision: body.decision, ruleId: rule?.ruleId ?? null });
        return { result: "done" };
      }
      case "deny": {
        held.settle(rejectOnce(held.options));
        // ADR 0032: the turn ends, the other held requests close, and the agent hears why.
        ownPrompt = denyPrompt(body.reason ?? null);
        log.info("approval denied: ending the turn to re-prompt", { approvalId: body.approvalId, withReason: (body.reason ?? "").trim() !== "" });
        if (turnRunning) {
          await cancelTurn();
        } else {
          closeHeld("cancelled");
          nudge();
        }
        return { result: "done" };
      }
      default:
        return body.decision satisfies never;
    }
  };

  const onQuestion = async (_agentSessionId: string, request: QuestionRequest, signal: AbortSignal): Promise<QuestionAnswer> => {
    const currentTurn = turn;
    const thisTurn = turnAbort;
    if (currentTurn === undefined || signal.aborted) {
      return { outcome: "cancelled" };
    }
    const questionId = questionIdSchema.parse(randomUUID());
    // F-101 (ADR 0041, Q160): in an automatic turn nobody is there to answer. The fixed neutral reply
    // goes back at once, as an answer and never a decline (spike 10: a decline ends OpenCode's turn),
    // and the thread records it by the question's ID. The question's text is never logged.
    if (turnAutomatic && channel?.supports("question.auto_answered") === true) {
      void emit({ kind: "question.auto_answered", questionId, reply: NEUTRAL_REPLY });
      log.info("a question in an automatic turn got the neutral reply", { questionId, fields: request.fields.length });
      return { outcome: "answered", answers: neutralAnswers(request) };
    }
    void emit({ kind: "question.asked", turnId: currentTurn, questionId, message: request.message, fields: [...request.fields] });
    // A turn that waits on a person follows the idle timer too (ADR 0039, ticket 23): when it fires,
    // the turn is cancelled, its work saved, and the session ends. The needs-you item stays on the server.
    const waitingSpec = spec;
    const disarmIdle =
      acrossTurns && waitingSpec !== undefined
        ? idleAfter(idleMs(waitingSpec), () => {
            log.info("a turn waited on a person past the idle limit: ending the session", { idleMinutes: waitingSpec.limits.idleMinutes ?? null });
            end({ kind: "idle" });
            thisTurn.abort();
            held.close("expired");
            void cancelTurn();
          })
        : () => undefined;
    let settle: (answer: QuestionAnswer) => void = () => undefined;
    const answered = new Promise<QuestionAnswer>((resolve) => {
      settle = resolve;
    });
    let settled = false;
    const finish = (answer: QuestionAnswer): void => {
      if (settled) {
        return;
      }
      settled = true;
      disarmIdle();
      disarmWait();
      heldQuestions.delete(questionId);
      settle(answer);
    };
    const held: HeldQuestion = {
      questionId,
      answer: (answers) => {
        finish({ outcome: "answered", answers });
      },
      close: (reason) => {
        if (!settled) {
          void emit({ kind: "question.closed", questionId, reason });
        }
        finish({ outcome: "cancelled" });
      },
    };
    const disarmWait = timers.after(waitMs, () => {
      held.close("expired");
      expire("question");
    });
    heldQuestions.set(questionId, held);
    signal.addEventListener("abort", () => {
      held.close("cancelled");
    }, { once: true });
    thisTurn.signal.addEventListener("abort", () => {
      held.close("expired");
    }, { once: true });
    return answered;
  };

  /** `question-answer`: the driver's answers reach the agent. The text is never logged. */
  const answerQuestion = (body: CommandBody<"question-answer">): Promise<CommandOutcome> => {
    const held = heldQuestions.get(body.questionId);
    if (held === undefined) {
      return Promise.resolve({ result: "rejected", reason: "no-pending-question" });
    }
    held.answer(body.answers);
    log.info("question answered", { questionId: body.questionId, fields: Object.keys(body.answers).length });
    return Promise.resolve({ result: "done" });
  };

  // ---------- plan first (F-063, ticket 31) ----------

  /**
   * `plan-answer` (ADR 0049): "approve" ends plan mode and prompts with the plan as approved, as
   * data; "revise" prompts again in plan mode with the driver's request. Only while a plan waits.
   */
  const answerPlan = (body: CommandBody<"plan-answer">): Promise<CommandOutcome> => {
    const plan = proposedPlan;
    if (plan === undefined || turnRunning || ending !== undefined) {
      return Promise.resolve({ result: "rejected", reason: "no-pending-plan" });
    }
    proposedPlan = undefined;
    switch (body.decision) {
      case "approve": {
        const edited = body.text.trim() !== plan.text.trim();
        ownPrompt = approvedPlanPrompt({ text: body.text, edited });
        switchTo = "build";
        log.info("plan approved: switching to build mode", { edited });
        break;
      }
      case "revise":
        ownPrompt = planRevisionPrompt(body.text);
        log.info("plan sent back for changes");
        break;
      default:
        return Promise.resolve(body.decision satisfies never);
    }
    nudge();
    return Promise.resolve({ result: "done" });
  };

  /**
   * Switches the session's mode before the next turn: ACP's `session/set_mode`, or the base class's
   * relaunch with `session/load` (the runner's `relaunchAgent`). An agent with no plan mode of its
   * own had every request of the plan turn checked by the runner, so only the runner's mode changes.
   */
  const switchMode = async (target: TurnMode): Promise<string | null> => {
    if (agent === undefined || session === undefined) {
      return "the agent isn't running";
    }
    if (agent.capabilities.planMode === "none") {
      mode = target;
      return null;
    }
    const previous = mode;
    // A relaunch writes the new mode's launch: the runner's mode is the one `prepareLaunch` reads.
    mode = target;
    const switched = await agent.setMode(session, target);
    if (!switched.ok) {
      mode = previous;
      return `the agent couldn't switch to ${target} mode: ${switched.error.message}`.slice(0, ERROR_MAX);
    }
    session = switched.value;
    log.info("session mode switched", { mode: target, planMode: agent.capabilities.planMode });
    if (agent.capabilities.planMode === "relaunch") {
      // A relaunch loads the session in a new process: its level is set again before the turn (F-137).
      effortAsked = undefined;
    }
    return null;
  };

  /** F-137: the session's model as the agent's levels read it: its controls and its real limits (ADR 0066). */
  const effortModelOf = (taskSpec: TaskSpec): EffortModel => ({
    reasoning: taskSpec.agent.reasoning ?? noReasoning,
    apiFormat: taskSpec.agent.apiFormat,
    endpointModelId: taskSpec.agent.endpointModelId,
    limits: taskSpec.agent.limits ?? unknownModelLimits,
  });

  /**
   * F-137 (ADR 0066): asks the agent for a level, between turns. The adapter clamps it to what the
   * agent advertises and never sends a level it lacks; an agent with `none` gets no call. A level
   * that can't be set never fails the session: it runs at the level it had, and the next turn says so.
   */
  const applyEffort = async (level: EffortLevel): Promise<void> => {
    const runningAgent = agent;
    const current = session;
    const taskSpec = spec;
    if (runningAgent === undefined || current === undefined || taskSpec === undefined) {
      return;
    }
    const set = await runningAgent.setEffort(current, level, effortModelOf(taskSpec));
    if (!set.ok) {
      log.warn("the agent's reasoning level couldn't be set: it keeps its last", { level, code: set.error.code });
      return;
    }
    session = set.value.session;
    effortNow = set.value.adjustedFrom === undefined ? { level: set.value.level } : { level: set.value.level, adjustedFrom: set.value.adjustedFrom };
    for (const event of set.value.events) {
      void emit(event);
    }
    log.info("reasoning level set", { level: set.value.level, adjustedFrom: set.value.adjustedFrom ?? null, reasoningEffort: runningAgent.capabilities.reasoningEffort });
  };

  /** Brings the session to the level wanted, once, in order with every other change. */
  const syncEffort = (): Promise<void> => {
    effortQueue = effortQueue.then(async () => {
      const wanted = effortWanted;
      if (wanted === effortAsked || ending !== undefined) {
        return;
      }
      effortAsked = wanted;
      await applyEffort(wanted);
    });
    return effortQueue;
  };

  /** Before a prompt: a change held during the last turn is applied now, and none lands until this turn ends. */
  const effortBeforePrompt = async (): Promise<void> => {
    effortHeld = true;
    await syncEffort();
  };

  const setEffort = async (body: CommandBody<"set-effort">): Promise<CommandOutcome> => {
    if (effortChanges.has(body.changeId)) {
      // A replay: applied, or held, once already.
      return { result: "done" };
    }
    if (ending !== undefined) {
      return { result: "rejected", reason: "session-not-running" };
    }
    effortChanges.add(body.changeId);
    effortWanted = body.level;
    if (agent === undefined || session === undefined || effortHeld) {
      // During a turn, or before the agent runs: the running turn keeps its level; the next prompt gets this one.
      log.info("a reasoning level change, held for the next turn", { level: body.level, turnRunning });
      return { result: "accepted" };
    }
    await syncEffort();
    return { result: "done" };
  };

  /**
   * What a plan turn changed in the working tree: each repo's `git status` and the workspace root's
   * new names. A plan turn changes nothing; a change is plan mode failing, and is never committed.
   * Paths only, never logged.
   */
  const planTurnChanges = async (currentSpec: TaskSpec, outsideBefore: ReadonlySet<string>): Promise<readonly string[]> => {
    if (dirsCache === undefined) {
      return [];
    }
    const dirs = dirsCache;
    const changed: string[] = [];
    for (const repo of currentSpec.repos) {
      const checkout = path.join(dirs.workspaceDir, repo.checkoutDir);
      const status = await deps.executor.runAgentCommand({
        box,
        command: {
          command: "git",
          args: ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
          cwd: checkout,
          env: { PATH: process.env["PATH"] ?? "", ...gitGuardEnv(dirs.gitConfig), GIT_CEILING_DIRECTORIES: path.dirname(checkout) },
        },
        timeoutMs: 60_000,
      });
      if (!status.ok || status.value.exitCode !== 0) {
        changed.push(`${repo.checkoutDir}/ (its status couldn't be read)`);
        continue;
      }
      changed.push(...porcelainPaths(status.value.stdout).map((entry) => `${repo.checkoutDir}/${entry}`));
    }
    const listed = await deps.executor.listWorkspaceRoot(box);
    if (listed.ok) {
      const found = filesOutsideRepos(listed.value, currentSpec);
      changed.push(...found.paths.filter((name) => !outsideBefore.has(name)));
    }
    return changed;
  };

  /** The workspace root's names outside every repo now, so a plan turn's new ones show. */
  const outsideNow = async (currentSpec: TaskSpec): Promise<ReadonlySet<string>> => {
    const listed = await deps.executor.listWorkspaceRoot(box);
    return new Set(listed.ok ? filesOutsideRepos(listed.value, currentSpec).paths : []);
  };

  /**
   * After a plan turn: `plan.proposed` with the turn's latest plan entries and its last agent
   * message, or `turn.failed` with the paths when it changed a file. Nothing is committed or pushed.
   * `false` when plan mode failed and the session must end.
   */
  const finishPlanTurn = async (currentSpec: TaskSpec, turnId: TurnId, outsideBefore: ReadonlySet<string>): Promise<boolean> => {
    unsaved = false;
    const changed = await withRepoConfig(currentSpec, () => planTurnChanges(currentSpec, outsideBefore));
    if (changed.length > 0) {
      log.warn("a plan turn changed the working tree: plan mode failed", { changed: changed.length });
      const listed = changed.slice(0, 20).join(", ");
      await emit({ kind: "turn.failed", turnId, error: `plan mode changed files, which is never committed: ${listed}${changed.length > 20 ? ", …" : ""}`.slice(0, ERROR_MAX) });
      return false;
    }
    const entries = turnPlan.entries.slice(0, runnerLimits.planEntriesMax);
    const message = truncateBytes(turnPlan.message, runnerLimits.planMessageMaxBytes);
    proposedPlan = { text: planText(entries, message) };
    await emit({ kind: "plan.proposed", turnId, entries, message });
    log.info("plan proposed", { entries: entries.length });
    return true;
  };

  // ---------- one turn ----------

  /**
   * Milestone 9 (ticket 13, F-148, ADR 0070): what the agent gets for a prompt's or a steer's
   * messages: their files written into the box first, each message's text then the block naming
   * them, and the images core marked when the session takes images. `files.written` goes up when a
   * message carried files, before the prompt or the steer reaches the agent.
   */
  const promptInputOf = async (messages: readonly PromptMessage[], currentSpec: TaskSpec, runningAgent: AgentAdapter, runningSession: AgentSession): Promise<AgentPromptInput> => {
    const dirs = dirsCache;
    if (dirs === undefined) {
      return textPrompt(messages.map((message) => message.text).filter((text) => text !== "").join("\n\n"));
    }
    const built = await messageFiles.prompt({
      workspaceDir: dirs.workspaceDir,
      messages,
      sessionTakesImages: runningAgent.promptsImages(runningSession),
      modelTakesImages: (currentSpec.agent.inputModalities ?? []).includes("image"),
    });
    if (built.written !== null && channel?.supports("files.written") === true) {
      await emit(built.written);
    }
    return built.input;
  };

  /**
   * F-078 (ADR 0040, minor 8): a member's message brought the task's co-authors with them. ostra's
   * own commits carry the list from now on, and the box's checkouts too, so the agent's own commits
   * do. An executor that can't change them leaves the agent's commits with the spec's list. Counts
   * only in the log.
   */
  const applyCoAuthors = async (next: readonly GitPerson[]): Promise<void> => {
    const same =
      next.length === coAuthors.length &&
      next.every((person, index) => {
        const was = coAuthors[index];
        return was?.name === person.name && was.email === person.email;
      });
    if (same) {
      return;
    }
    coAuthors = next;
    const set = await deps.executor.setCoAuthors({ box, coAuthors: next });
    if (set.ok) {
      log.info("the task's co-authors changed", { coAuthors: next.length });
    } else {
      log.warn("the box's checkouts kept their co-authors: ostra's own commits carry the new ones", { code: set.error.code, coAuthors: next.length });
    }
  };

  const runTurn = async (
    messages: readonly PromptMessage[],
    currentSpec: TaskSpec,
    automatic = false,
  ): Promise<{ readonly crashed: string | null; readonly turnId: TurnId; readonly stopReason: StopReason | null }> => {
    if (agent === undefined || session === undefined || agentProcess === undefined) {
      return { crashed: "the agent isn't running", turnId: turnIdSchema.parse(randomUUID()), stopReason: null };
    }
    // F-078: the turn's messages credited their senders: every commit from here on carries them.
    const credited = coAuthorsNext;
    coAuthorsNext = undefined;
    if (credited !== undefined) {
      await applyCoAuthors(credited);
    }
    // The agent adapter's base class writes the turn's own events (`turn.started`, `turn.ended`,
    // `turn.failed`) with the agent's; the task host writes them only when the agent's process died
    // and the prompt never came back.
    const turnId = turnIdSchema.parse(randomUUID());
    turn = turnId;
    turnOrdinal += 1;
    turnAutomatic = automatic;
    if (automatic) {
      log.info("an automatic turn starts", { turnOrdinal });
    }
    mcp?.turnStarted();
    pictures?.turnStarted();
    unsaved = true;
    turnRunning = true;
    planRefusedInTurn = false;
    turnLimit = null;
    refusedInTurn = false;
    // A refusal's re-prompt carries on the plan its turn began: the entries stay, the message is new.
    turnPlan = { entries: planContinues ? turnPlan.entries : [], message: "" };
    planContinues = false;
    const thisTurn = new AbortController();
    turnAbort = thisTurn;
    const runningAgent = agent;
    const runningSession = session;
    const timer = setTimeout(
      () => {
        log.warn("turn reached its maximum minutes: cancelling", { turnMaxMinutes: currentSpec.limits.turnMaxMinutes });
        thisTurn.abort();
        closeHeld("expired");
        void runningAgent.cancel(runningSession);
      },
      currentSpec.limits.turnMaxMinutes * 60_000,
    );
    timer.unref();
    try {
      const input = await promptInputOf(messages, currentSpec, runningAgent, runningSession);
      const result = await promptTurn(input, turnId, runningAgent, runningSession, agentProcess);
      return { ...result, turnId };
    } finally {
      clearTimeout(timer);
      // Nothing outlives its turn: a request the agent left open is closed with it.
      closeHeld("cancelled");
      turnRunning = false;
      turnAutomatic = false;
      effortHeld = false;
      turn = undefined;
    }
  };

  const promptTurn = async (
    input: AgentPromptInput,
    turnId: TurnId,
    runningAgent: AgentAdapter,
    runningSession: AgentSession,
    runningProcess: AgentProcess,
  ): Promise<{ readonly crashed: string | null; readonly stopReason: StopReason | null }> => {
    const exited = runningProcess.exited.then((exit) => ({ kind: "exited" as const, exit }));
    // Minor 2 (F-063): the turn says its mode, for the thread's plan marker. A minor-1 peer's codec drops it.
    const modeOption = channel?.supports("plan.proposed") === true ? { mode } : {};
    // Minor 3 (F-137): and the level it runs at, which a minor-2 peer's codec drops.
    const effortOption = effortNow.adjustedFrom === undefined ? { effort: effortNow.level } : { effort: effortNow.level, adjustedFrom: effortNow.adjustedFrom };
    // Milestone 12 (F-018): a turn the agent ended at a usage limit, or that failed once the key proxy
    // met its subscription's limit, ends `turn.limited`, naming that subscription.
    const endAtLimit = (endedTurn: TurnId): TaskEvent | null => {
      const kept = turnLimit;
      return kept === null ? null : { kind: "turn.limited", turnId: endedTurn, subscriptionId: kept.subscriptionId, window: kept.limit.window, resetAt: kept.limit.resetAt };
    };
    const prompted = runningAgent
      .prompt(runningSession, turnId, input, { ...modeOption, ...effortOption, endAtLimit })
      .then((result) => ({ kind: "prompted" as const, result }));
    const within = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
      Promise.race([
        promise,
        new Promise<null>((resolve) => {
          setTimeout(() => {
            resolve(null);
          }, ms).unref();
        }),
      ]);
    const outcome = await Promise.race([prompted, exited]);
    if (outcome.kind === "exited") {
      const error = `the agent's process exited mid-turn (code ${String(outcome.exit.code)}${outcome.exit.signal === null ? "" : `, ${outcome.exit.signal}`})`;
      // The driver sees the closed pipe and ends the prompt, and the base class writes `turn.failed`;
      // if it doesn't come back, the task host writes it.
      if ((await within(prompted, 5_000)) === null) {
        await emit({ kind: "turn.failed", turnId, error });
      }
      return { crashed: error, stopReason: null };
    }
    if (!outcome.result.ok && (turnLimit !== null || refusedInTurn)) {
      // Milestone 12 (F-018): the turn stopped at its subscription's limit or on its refused token:
      // it ended (`turn.limited`, or the refusal's event), and the session waits for its next turn.
      log.info("the turn ended at its subscription", { limited: turnLimit !== null, refused: refusedInTurn });
      return { crashed: null, stopReason: "end_turn" };
    }
    if (!outcome.result.ok) {
      // The connection to the agent failed: did its process exit too?
      const gone = (await within(exited, 1_000)) !== null;
      return { crashed: gone ? "the agent's process exited mid-turn" : `the turn failed: ${outcome.result.error.message}`.slice(0, ERROR_MAX), stopReason: null };
    }
    const stopReason: StopReason = outcome.result.value.stopReason;
    const stopped = outcome.result.value.subagentsStopped;
    if (stopped !== undefined) {
      // The bound and how many, never what they were asked: the turn's events say which call each was.
      log.warn("the turn's subagents ran past their wait: ostra stopped them and ended the turn", { subagentWaitMs: stopped.waitedMs, subagents: stopped.startedBy.length });
    }
    log.info("turn ended", { stopReason, mode });
    return { crashed: null, stopReason };
  };

  // ---------- files outside every repo (Q133) ----------

  /** The last set reported: an event goes up only when it changes. The names are never logged. */
  let outsideReported = outsideKey([], { repos: [] });
  const scanOutsideRepos = async (currentSpec: TaskSpec): Promise<void> => {
    if (!boxPrepared || channel?.supports("workspace.files_outside_repos") !== true) {
      return;
    }
    const listed = await deps.executor.listWorkspaceRoot(box);
    if (!listed.ok) {
      log.warn("listing the workspace root failed", { code: listed.error.code });
      return;
    }
    const key = outsideKey(listed.value, currentSpec);
    if (key === outsideReported) {
      return;
    }
    outsideReported = key;
    const found = filesOutsideRepos(listed.value, currentSpec);
    log.info("files outside the repos changed", { count: found.paths.length + found.more });
    await emit({ kind: "workspace.files_outside_repos", paths: [...found.paths], more: found.more });
  };

  // ---------- endings ----------

  /**
   * F-113 (minor 5): a commit that kept only the spec's `commitPaths` and left changes out says so,
   * per repo, with what it kept and at most 50 of what it left. Paths only, never a file's content.
   */
  const reportFiltered = async (repos: readonly { readonly repoId: RepoId; readonly filtered?: StagedCommitPaths }[]): Promise<void> => {
    for (const repo of repos) {
      const filtered = repo.filtered;
      if (filtered === undefined || filtered.droppedCount === 0 || channel?.supports("commit.filtered") !== true) {
        continue;
      }
      await emit({ kind: "commit.filtered", repoId: repo.repoId, kept: [...filtered.kept], dropped: [...filtered.dropped], droppedCount: filtered.droppedCount });
    }
  };

  const pushWork = async (
    currentSpec: TaskSpec,
    message: string | LeftoverCommit,
    options: { readonly hiddenRefEvent: boolean; readonly pushOnly?: boolean } = { hiddenRefEvent: true },
  ): Promise<{ readonly ok: true; readonly repos: readonly RepoPushResult[] } | { readonly ok: false; readonly error: string }> => {
    const hiddenRef = hiddenRefFor(currentSpec.taskId);
    const pushed = await deps.executor.commitAndPush({
      box,
      message,
      author: currentSpec.gitIdentity,
      coAuthors,
      branchName: currentSpec.branchName,
      hiddenRef,
      // Committed before the checks (milestone 3): what a check left in the tree stays out of the push.
      ...(options.pushOnly === true ? { pushOnly: true } : {}),
    });
    if (!pushed.ok) {
      return { ok: false, error: `pushing the task's work failed: ${pushed.error.message}`.slice(0, ERROR_MAX) };
    }
    await reportFiltered(pushed.value);
    for (const repo of pushed.value) {
      if (repo.ahead && repo.headSha !== null) {
        // F-066: each repo's own branch, which differs from the task's after a partial merge.
        const specRepo = currentSpec.repos.find((candidate) => candidate.repoId === repo.repoId);
        const branch = specRepo === undefined ? currentSpec.branchName : repoBranchName(currentSpec, specRepo);
        await emit({ kind: "git.pushed", repoId: repo.repoId, branch, headSha: repo.headSha, ref: `refs/heads/${branch}` });
        if (options.hiddenRefEvent) {
          await emit({ kind: "git.pushed", repoId: repo.repoId, branch, headSha: repo.headSha, ref: hiddenRef });
        }
      }
    }
    return { ok: true, repos: pushed.value };
  };

  // ---------- after every turn (milestone 2, ticket 22) ----------

  /** The turn within the session, from 1. */
  let turnOrdinal = 0;
  /** Plan mode failed (F-063): the box isn't kept for a reopen. */
  let discardBox = false;
  /** A turn ran since the work was last saved. */
  let unsaved = false;
  /** The PR title the agent set for each repo in this session (`pr.text_set`), for ostra's commits there (F-078). */
  const prTitles = new Map<RepoId, string>();
  /** Each repo's head and whether it's ahead after the last push, for `session.ended`. */
  let lastPushed: readonly RepoPushResult[] = [];
  /** Automatic in-box check fix turns triggered since the last push or member message. */
  let inBoxCheckFixesUsed = 0;
  /** Last failing checks kept across an in-box retry turn in case the retry makes no file changes. */
  let carriedFailedChecks: readonly { readonly checkId: CheckId; readonly status: CheckStatus }[] | undefined;
  /** True when `ownPrompt` was queued by the in-box check retry gate (so it runs as an automatic turn). */
  let inBoxFixPromptPending = false;

  /** Where the session's archive is made: the box, the agent, the folder its session opened on. */
  const archiveContext = (currentSpec: TaskSpec): ArchiveContext | undefined => {
    if (agent === undefined || dirsCache === undefined) {
      return undefined;
    }
    return {
      executor: deps.executor,
      agent,
      link: deps.link,
      box,
      taskId: currentSpec.taskId,
      leaseEpoch: currentSpec.leaseEpoch,
      agentDir: dirsCache.agentDir,
      ownedRoot: dirsCache.ownedRoot,
      workspaceDir: agentCwd(dirsCache.workspaceDir, currentSpec.repos),
    };
  };

  /**
   * Milestone 3 (F-054, ADR 0052): the turn's work committed, then the environment's checks that
   * apply to the repos the turn changed (Q188). `undefined` when the spec has none, the peer is older
   * than minor 2, or the session is being stopped; then `commitAndPush` commits as before. A turn that
   * changed nothing runs none. Nothing here fails the turn or holds the push.
   *
   * Milestone 8 (ticket 13): the turn is committed this way too when the after-turn screenshots may
   * follow (a primary, "Screenshots after each turn" on, a minor-7 peer), since they're taken only
   * after a turn that changed a repo: `changed` says whether it did, `null` when it wasn't committed here.
   */
  const commitAndCheck = async (
    currentSpec: TaskSpec,
    message: string | LeftoverCommit,
    ordinal: number,
  ): Promise<{
    readonly committed: boolean;
    readonly checks: readonly { readonly checkId: CheckId; readonly status: CheckStatus }[] | undefined;
    readonly details: readonly TurnCheckDetail[];
    readonly changed: boolean | null;
  }> => {
    const how = endingNow()?.kind;
    const settled = how === undefined || how === "finished" || how === "idle";
    const checksWanted = (currentSpec.checks?.length ?? 0) > 0 && channel?.supports("check.started") === true;
    const shotsWanted =
      pictures !== undefined &&
      currentSpec.environment.screenshots?.afterTurn === true &&
      (currentSpec.environment.appProcesses ?? []).some((process) => process.primary);
    if ((!checksWanted && !shotsWanted) || !settled || dirsCache === undefined) {
      return { committed: false, checks: undefined, details: [], changed: null };
    }
    const committed = await deps.executor.commitWork({ box, message, author: currentSpec.gitIdentity, coAuthors });
    if (!committed.ok) {
      log.warn("committing the turn before its checks failed: no checks", { turnOrdinal: ordinal, code: committed.error.code });
      return { committed: false, checks: undefined, details: [], changed: null };
    }
    await reportFiltered(committed.value);
    const changedRepoIds = committed.value.filter((repo) => repo.changed).map((repo) => repo.repoId);
    const changed = changedRepoIds.length > 0;
    if (!changed || !checksWanted) {
      return { committed: true, checks: undefined, details: [], changed };
    }
    const ran = await runTurnChecksDetailed(
      { executor: deps.executor, link: deps.link, emit, logger: log, now },
      {
        box,
        spec: currentSpec,
        changedRepoIds,
        // Beside the task's agent folder, in the box's own root: removed once the outputs are up.
        outputDir: path.join(path.dirname(dirsCache.agentDir), "checks", `turn-${String(ordinal)}`),
        signal: endingSignal.signal,
      },
    );
    return { committed: true, checks: ran.saved.length === 0 ? undefined : ran.saved, details: ran.details, changed };
  };

  /**
   * ADR 0039's order after a turn: the branch, the hidden ref, the archive, then `session.saved`;
   * from milestone 3 the commit and the turn's checks come before the branch's push (ADR 0052).
   * When `allowInBoxCheckRetry` is set and `checksAutoFixAttempts` allows, failing checks trigger
   * a warm in-box retry turn before pushing.
   */
  const saveWork = (
    currentSpec: TaskSpec,
    message: LeftoverCommit,
    options?: { readonly allowInBoxCheckRetry?: boolean },
  ): Promise<{ readonly pushError: string | null; readonly retryingInBox: boolean }> =>
    // Ticket 29: the repo's own agent config is back in the tree for the commit, the checks and the hidden ref.
    withRepoConfig(currentSpec, () => saveTurnWork(currentSpec, message, options));

  const saveTurnWork = async (
    currentSpec: TaskSpec,
    message: LeftoverCommit,
    options?: { readonly allowInBoxCheckRetry?: boolean },
  ): Promise<{ readonly pushError: string | null; readonly retryingInBox: boolean }> => {
    unsaved = false;
    const startedAt = now();
    const ordinal = Math.max(1, turnOrdinal);
    // Milestone 6 (ticket 22, Q221): a refine or review task pushes nothing, not its branch and not
    // its hidden ref; its git proxy refuses every push anyway. Only the session archive goes up, so
    // a reopen restores the conversation (what the agent prototyped in the box isn't kept).
    const pushes = pushesWork(currentSpec);
    // 0. The commit, then the checks. If checks fail and the in-box auto-fix budget remains, feed
    //    the failure back to the still-warm agent before pushing a broken commit to the branch.
    const noDetails: readonly TurnCheckDetail[] = [];
    const checked = pushes
      ? await commitAndCheck(currentSpec, message, ordinal)
      : { committed: false, checks: undefined, details: noDetails, changed: null };
    const failingDetails = checked.details.filter((detail) => detail.status !== "passed");
    const maxInBoxCheckFixes = currentSpec.checksAutoFixAttempts ?? 0;
    if (pushes && options?.allowInBoxCheckRetry === true && failingDetails.length > 0 && inBoxCheckFixesUsed < maxInBoxCheckFixes) {
      inBoxCheckFixesUsed += 1;
      carriedFailedChecks = checked.checks;
      const wip = await deps.executor.saveWorkInProgress({ box, turnOrdinal: ordinal });
      if (!wip.ok) {
        log.warn("saving the hidden ref before in-box check retry failed", { turnOrdinal: ordinal, code: wip.error.code, reason: wip.error.message.slice(0, 200) });
      }
      const hiddenRef = hiddenRefFor(currentSpec.taskId);
      if (wip.ok) {
        for (const repo of currentSpec.repos) {
          const sha = wip.value.find((candidate) => candidate.repoId === repo.repoId)?.sha ?? null;
          if (sha !== null) {
            await emit({ kind: "git.pushed", repoId: repo.repoId, branch: repoBranchName(currentSpec, repo), headSha: sha, ref: hiddenRef });
          }
        }
      }
      ownPrompt = buildInBoxFixChecksPrompt(failingDetails);
      inBoxFixPromptPending = true;
      log.info("checks failed after turn: retrying inside the box before pushing", {
        turnOrdinal: ordinal,
        attempt: inBoxCheckFixesUsed,
        maxAttempts: maxInBoxCheckFixes,
        failing: failingDetails.length,
      });
      return { pushError: null, retryingInBox: true };
    }
    const checksToReport = checked.checks ?? carriedFailedChecks;
    inBoxCheckFixesUsed = 0;
    carriedFailedChecks = undefined;
    // 1. The task's branch in every repo: what the PR is made of.
    const pushed = pushes ? await pushWork(currentSpec, message, { hiddenRefEvent: false, pushOnly: checked.committed }) : ({ ok: true, repos: [] } as const);
    if (pushed.ok) {
      lastPushed = pushed.repos;
    } else {
      log.warn("pushing the branch after the turn failed", { turnOrdinal: ordinal, error: pushed.error.slice(0, 200) });
    }
    // 2. Each repo's working tree to the hidden ref, forced (uncommitted and untracked work included).
    const wip = pushes ? await deps.executor.saveWorkInProgress({ box, turnOrdinal: ordinal }) : ({ ok: true, value: [] } as const);
    if (!wip.ok) {
      log.warn("saving the hidden ref failed", { turnOrdinal: ordinal, code: wip.error.code, reason: wip.error.message.slice(0, 200) });
    }
    const savedRepos = new Map(wip.ok ? wip.value.map((repo) => [repo.repoId, repo] as const) : []);
    const hiddenRef = hiddenRefFor(currentSpec.taskId);
    for (const repo of currentSpec.repos) {
      const sha = savedRepos.get(repo.repoId)?.sha ?? null;
      if (sha !== null) {
        await emit({ kind: "git.pushed", repoId: repo.repoId, branch: repoBranchName(currentSpec, repo), headSha: sha, ref: hiddenRef });
      }
    }
    // 2b. Milestone 8 (ticket 13, F-121): after a turn that changed a repo, the environment's routes
    // at its widths, before `session.saved`, so the PR's line counts them. Never more than the
    // primary's ready check holds the turn's end; nothing here fails it.
    if (checked.changed !== null) {
      await pictures?.afterTurn(checked.changed).catch((error: unknown) => {
        log.warn("the after-turn screenshots failed", { turnOrdinal: ordinal, error: errorName(error) });
      });
    }
    // 3. The session archive: export, gzip, upload with its digest.
    const context = archiveContext(currentSpec);
    const archived =
      context === undefined || session === undefined
        ? { ok: false as const, reason: "no agent session to export" }
        : await saveSessionArchive(context, session.agentSessionId, ordinal);
    if (!archived.ok) {
      log.warn("the session archive wasn't saved", { turnOrdinal: ordinal, reason: archived.reason.slice(0, 300) });
    }
    // 4. What left the box. Milestone 10 (ticket 06, F-151): a refine or review task lists no repos,
    // since nothing of a repo is ever saved for those kinds; a repo with no hidden ref would read as
    // unfinished work not saved. Its archive is still there, for a reopen.
    const pushedRepos = new Map(pushed.ok ? pushed.repos.map((repo) => [repo.repoId, repo] as const) : []);
    await emit({
      kind: "session.saved",
      turnOrdinal: ordinal,
      repos: pushes
        ? currentSpec.repos.map((repo) => ({
            repoId: repo.repoId,
            headSha: pushedRepos.get(repo.repoId)?.headSha ?? null,
            ahead: pushedRepos.get(repo.repoId)?.ahead ?? false,
            hiddenRefSha: savedRepos.get(repo.repoId)?.sha ?? null,
          }))
        : [],
      archive: archived.ok ? archived.archive : null,
      ...(checksToReport === undefined ? {} : { checks: [...checksToReport] }),
    });
    // The working figures (spike 2, gotcha 13): one line per turn, numbers only.
    log.info("work saved after the turn", {
      turnOrdinal: ordinal,
      afterTurnMs: now() - startedAt,
      archiveBytes: archived.ok ? archived.archive.size : null,
      hiddenRefs: [...savedRepos.values()].filter((repo) => repo.sha !== null).length,
      branchPushed: pushed.ok,
      checks: checksToReport?.length ?? 0,
    });
    return { pushError: pushed.ok ? null : pushed.error, retryingInBox: false };
  };

  /** The spec's prompt as a session's first turn, with the first prompt's files (minor 8, `promptFiles`). */
  const specPrompt = (taskSpec: TaskSpec): readonly PromptMessage[] => [{ text: taskSpec.prompt, files: taskSpec.promptFiles ?? null }];

  /**
   * The next turn's prompt: a reopen's pending message, one at a time, then the messages queued
   * while a turn ran, each with its files (minor 8), which the turn writes into the box and names.
   */
  const takeQueued = (): readonly PromptMessage[] | undefined => {
    queuedAutomatic = false;
    // The runner's own prompt first: a deny's re-prompt or an in-box check self-healing prompt.
    if (ownPrompt !== undefined) {
      const own = ownPrompt;
      ownPrompt = undefined;
      if (inBoxFixPromptPending) {
        inBoxFixPromptPending = false;
        queuedAutomatic = true;
      }
      return [{ text: own, files: null }];
    }
    const message = pending.shift();
    if (message !== undefined) {
      inBoxCheckFixesUsed = 0;
      carriedFailedChecks = undefined;
      return [message];
    }
    if (steers.length === 0) {
      return undefined;
    }
    inBoxCheckFixesUsed = 0;
    carriedFailedChecks = undefined;
    // F-101: a turn is automatic only when every message in it is an automatic round's; one from a person makes it theirs.
    const taken = steers.splice(0);
    queuedAutomatic = taken.every((steer) => steer.automatic);
    // F-078: the newest list among them is the task's from that turn on.
    coAuthorsNext = taken.findLast((steer) => steer.coAuthors !== undefined)?.coAuthors ?? coAuthorsNext;
    return taken.map((steer) => ({ text: steer.text, files: steer.files }));
  };

  /**
   * Between turns: the next turn's messages, or `undefined` once the session is ending. The idle timer
   * runs while it waits (F-096): `limits.idleMinutes` with no new turn, and the session ends. A new
   * turn before then starts the timer again the next time the session waits.
   */
  const nextTurn = async (taskSpec: TaskSpec): Promise<readonly PromptMessage[] | undefined> => {
    const disarm = idleAfter(idleMs(taskSpec), () => {
      log.info("the session was idle for its limit: ending it", { idleMinutes: taskSpec.limits.idleMinutes ?? null });
      end({ kind: "idle" });
    });
    try {
      while (ending === undefined) {
        const queued = takeQueued();
        if (queued !== undefined) {
          return queued;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      return undefined;
    } finally {
      disarm();
    }
  };

  /** Why a turn's work is committed before the session ends as it should, by how it's going. */
  const leftoverNote = (): LeftoverNote | null => {
    switch (ending?.kind) {
      case "stopped":
        return "stopped";
      case "crashed":
        return "crashed";
      case "limit":
        return "spend-cap";
      case undefined:
      case "finished":
      case "idle":
      case "fenced":
      case "abandoned":
        return null;
      default:
        return ending satisfies never;
    }
  };

  /**
   * The commit of what a turn left (F-078): each repo's message names what its commit holds, or is
   * the agent's PR title for the repo with the files in the body; never the task's title, which for
   * a prompt task is its first message (the maintainer's report, 2026-11-22).
   */
  const leftoverMessage = (note: LeftoverNote | null = leftoverNote()): LeftoverCommit => ({
    kind: "leftover",
    titles: [...prTitles].map(([repoId, title]) => ({ repoId, title })),
    note,
  });

  /** How the session is ending, read fresh: commands end it between awaits. */
  const endingNow = (): Ending | undefined => ending;

  /** Whether a turn of this session still runs, read fresh: a steer's files are written across awaits. */
  const stillSteerable = (into: AgentSession): boolean => turnRunning && session === into && ending === undefined;

  /** Milestone 2's session: turn after turn, the work saved after each, until the session ends. */
  const runAcrossTurns = async (taskSpec: TaskSpec): Promise<void> => {
    // A new or rebuilt session starts with the spec's prompt (the rebuild template for `rebuilt`),
    // with the first prompt's files (minor 8); a resumed or restored one carries on from its own
    // history, with the pending messages, each with its own files.
    const opening = restored === undefined || restored.origin === "rebuilt" ? specPrompt(taskSpec) : takeQueued();
    // F-063: a plan turn's prompt is the plan-mode preamble, then the task's own.
    let next: readonly PromptMessage[] | undefined =
      opening !== undefined && mode === "plan" && restored === undefined ? opening.map((message, index) => (index === 0 ? { ...message, text: planTurnPrompt(message.text) } : message)) : opening;
    // F-101 (minor 5): an automatic round that starts a fresh session says so in the spec (and the dispatch).
    let automaticNext = firstTurnAutomatic(taskSpec) || queuedAutomatic;
    while (ending === undefined) {
      if (next === undefined) {
        next = await nextTurn(taskSpec);
        automaticNext = queuedAutomatic;
      }
      if (next === undefined) {
        break;
      }
      // An answered plan changes the mode before the turn that carries its prompt.
      const target = switchTo;
      switchTo = undefined;
      if (target !== undefined && target !== mode) {
        const failed = await switchMode(target);
        if (failed !== null) {
          end({ kind: "crashed", error: failed });
          break;
        }
      }
      const planTurn = mode === "plan";
      if (planTurn) {
        // A new plan turn proposes again: the last plan can't be answered while it runs, or after.
        proposedPlan = undefined;
      }
      const outsideBefore = planTurn ? await outsideNow(taskSpec) : new Set<string>();
      // F-137: a level changed during the last turn, or while the session waited, before this prompt.
      await effortBeforePrompt();
      const result = await runTurn(next, taskSpec, automaticNext && !planTurn);
      next = undefined;
      automaticNext = false;
      if (result.crashed !== null) {
        end({ kind: "crashed", error: result.crashed });
      }
      // `end` runs from the commands too, so the session is asked again after each await.
      const current = endingNow();
      if (current?.kind === "fenced" || current?.kind === "abandoned") {
        break;
      }
      if (planTurn) {
        // Nothing of a plan turn is committed or pushed, whatever ended it (ADR 0049).
        unsaved = false;
        if (endingNow() !== undefined) {
          break;
        }
        // An agent without reject-and-continue ends its turn on a refused request (OpenCode does):
        // the runner says why and lets it finish the plan, a few times at most (ADR 0032).
        const refusedEnd = result.stopReason === "cancelled" && planRefusedInTurn && ownPrompt === undefined && steers.length === 0;
        if (refusedEnd && planRefusals < PLAN_REFUSAL_REPROMPTS) {
          planRefusals += 1;
          planContinues = true;
          ownPrompt = PLAN_MODE_REFUSED_LINE;
          log.info("a plan turn ended on a refused request: re-prompting", { planRefusals });
          next = takeQueued();
          automaticNext = queuedAutomatic;
          continue;
        }
        // A plan turn cancelled otherwise (an interrupt) proposes nothing: the next message is planned again.
        const proposes = result.stopReason !== "cancelled" || refusedEnd;
        if (proposes) {
          planRefusals = 0;
        }
        if (proposes && !(await finishPlanTurn(taskSpec, result.turnId, outsideBefore))) {
          // The box goes with the session: what plan mode left must never reach a later build turn.
          discardBox = true;
          end({ kind: "crashed", error: "plan mode changed files" });
          break;
        }
        next = takeQueued();
        automaticNext = queuedAutomatic;
        continue;
      }
      await scanOutsideRepos(taskSpec);
      // A stopped or crashed turn's work is saved too: the hidden ref holds it.
      const allowInBoxCheckRetry =
        result.crashed === null &&
        endingNow() === undefined &&
        steers.length === 0 &&
        pending.length === 0 &&
        ownPrompt === undefined;
      const saved = await saveWork(taskSpec, leftoverMessage(), { allowInBoxCheckRetry });
      if (saved.pushError !== null && endingNow() === undefined) {
        end({ kind: "crashed", error: saved.pushError });
      }
      next = takeQueued();
      automaticNext = queuedAutomatic;
    }
  };

  /** How a session across turns ends. The box stays for a reopen (ADR 0039), unless it never got ready. */
  const finishAcrossTurns = async (taskSpec: TaskSpec, how: Ending): Promise<void> => {
    switch (how.kind) {
      case "finished":
      case "idle": {
        await endAgent();
        const repos = lastPushed.length > 0 ? lastPushed : taskSpec.repos.map((repo) => ({ repoId: repo.repoId, headSha: null, ahead: false }));
        await emit({
          kind: "session.ended",
          outcome: repos.some((repo) => repo.ahead) ? "with-changes" : "without-changes",
          repos: repos.map((repo) => ({ repoId: repo.repoId, ahead: repo.ahead })),
        });
        return;
      }
      case "stopped":
      case "limit":
      case "crashed": {
        await endAgent();
        // A stop or crash outside a turn: what the turn left was saved already, unless no turn ran.
        if (boxPrepared && unsaved) {
          await scanOutsideRepos(taskSpec);
          await saveWork(taskSpec, leftoverMessage());
        }
        if (how.kind === "crashed") {
          await crash(how.error);
        }
        if (how.kind === "limit") {
          // The session ends as a stop does, with no `session.ended`: core records the limit (F-068).
          await emit({ kind: "session.limit_reached", limit: how.limit, observed: how.observed });
        }
        return;
      }
      case "fenced":
      case "abandoned":
        await endAgent();
        return;
      default:
        how satisfies never;
    }
  };

  /** The agent's own session ID, kept past its close: a resume loads it (ticket 24). */
  let lastAgentSessionId: string | undefined;

  const endAgent = async (endOptions?: { readonly closeBrowser?: boolean }): Promise<void> => {
    if (session !== undefined) {
      lastAgentSessionId = session.agentSessionId;
    }
    if (agent !== undefined && session !== undefined) {
      const closing = agent.close(session);
      await Promise.race([closing.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, deps.stopGraceMs + 5_000))]);
    }
    session = undefined;
    if (boxCreated) {
      // Milestone 8: the box's views end first (ticket 22), then the app's processes stop with the
      // box, each reported `stopped` (`box-stopped`), and its browser ends with its profile (ticket 13).
      views.closeAll("box-stopping");
      await pages.closeAll();
      await app?.stopAll();
      if (endOptions?.closeBrowser !== false) {
        await browser?.close();
      }
      await deps.executor.stop({ box, graceMs: deps.stopGraceMs });
    }
    // The repo's own agent config is back before anything is committed or the box is kept.
    await restoreRepoConfig();
  };

  const cleanUp = async (keepWorkspace: boolean): Promise<void> => {
    views.closeAll("box-stopping");
    keyProxy?.revoke();
    await restoreRepoConfig();
    await Promise.allSettled([keyProxy?.close(), gitProxy?.close(), mcp?.close(), mcpProxy?.close()]);
    credentials = undefined;
    if (boxCreated && !keepWorkspace) {
      // Milestone 1's one-turn session: the workspace goes when the session ends. Ticket 23 keeps it.
      const released = await deps.executor.release(box, "requested");
      if (!released.ok) {
        log.warn("releasing the workspace failed", { code: released.error.code });
      }
    }
    await emitChain;
    channel?.close();
  };

  const crash = async (error: string): Promise<void> => {
    log.warn("session crashed", { reason: error.slice(0, 200) });
    await emit({ kind: "session.crashed", error: error.slice(0, ERROR_MAX) });
  };

  // ---------- the run ----------

  const prepare = async (): Promise<{ readonly ok: true; readonly spec: TaskSpec } | { readonly ok: false; readonly error: string }> => {
    const fetched = await deps.link.fetchSpec(dispatch.taskId, dispatch.leaseEpoch);
    if (!fetched.ok) {
      return { ok: false, error: `couldn't get the task's spec: ${fetched.failure.message}` };
    }
    const taskSpec = fetched.value;
    if (taskSpec.taskId !== dispatch.taskId || taskSpec.sessionId !== dispatch.sessionId || taskSpec.leaseEpoch !== dispatch.leaseEpoch) {
      return { ok: false, error: "the task's spec doesn't match its dispatch" };
    }
    // Ticket 21 (F-098): the folders the agent is told about are the ones checked out, each its own.
    const folders = checkRepoFolders(taskSpec);
    if (!folders.ok) {
      return { ok: false, error: folders.error };
    }
    spec = taskSpec;
    coAuthors = taskSpec.coAuthors;
    acrossTurns = spansTurns(taskSpec, channel);
    taskRules.push(...(taskSpec.agent.taskRules ?? []));
    const issued = await deps.link.fetchCredentials(dispatch.taskId, dispatch.leaseEpoch);
    if (!issued.ok) {
      return { ok: false, error: `couldn't get the task's credentials: ${issued.failure.message}` };
    }
    credentials = issued.value;
    const held = issued.value;
    const listen = { listenHost: deps.listenHost, ...(deps.advertiseHost === undefined ? {} : { advertiseHost: deps.advertiseHost }) };
    keyProxy = await startKeyProxy({
      taskId: taskSpec.taskId,
      providerId: taskSpec.agent.providerId,
      modelId: taskSpec.agent.modelId,
      model: held.model,
      ...listen,
      fakeKeyTtlMs: acrossTurns ? ACROSS_TURNS_KEY_TTL_MS : (taskSpec.limits.turnMaxMinutes + 30) * 60_000,
      logger: log,
      onUsage: (event) => {
        void emit(event);
      },
      onRateLimited: (limit) => {
        log.warn("model provider rate-limited the task", { providerId: taskSpec.agent.providerId, status: limit.status, retryAfterMs: limit.retryAfterMs });
        // F-089: the server holds new dispatches on the provider. A hold is reported again only
        // when it reaches well past the last one, so an agent retrying into a limit doesn't fill its log.
        const retryAfterSeconds = rateLimitHoldSeconds(limit.retryAfterMs);
        const until = Date.now() + retryAfterSeconds * 1000;
        // A member's subscription has no provider to hold (minor 11, F-018): its limit is its own.
        const providerId = taskSpec.agent.providerId;
        if (providerId !== null && until >= rateLimitedUntil + RATE_LIMIT_REPORT_STEP_MS) {
          rateLimitedUntil = until;
          void emit({ kind: "provider.rate_limited", providerId, retryAfterSeconds });
        }
      },
      onUpstreamRefused: (refusal: UpstreamRefusal) => {
        // F-089: an upstream 401 or 403 fails the task at once, with a typed reason.
        end({ kind: "crashed", error: `the model provider refused the task's token (status ${String(refusal.status)})` });
        void cancelTurn();
      },
      // Milestone 12 (F-018): a member's subscription. Its replies are read by the agent's adapter;
      // each event names the subscription of the token that made the request, never the token.
      readSubscriptionReply: (status, headers) => agent?.readSubscriptionReply(status, headers) ?? null,
      onSubscriptionUsage: (subscriptionId, usage) => {
        void emit({ kind: "subscription.usage", subscriptionId, ...usage });
      },
      onSubscriptionLimit: (subscriptionId, limit) => {
        // The turn's limit: the agent ends its turn on the 429, and the turn ends `turn.limited`.
        turnLimit = { subscriptionId, limit };
      },
      onSubscriptionRefused: (refusal: SubscriptionRefusal) => {
        void emit({ kind: "subscription.refused", subscriptionId: refusal.subscriptionId, status: refusal.status });
        // The turn ends, never crashed: core moves the session to the payer's next subscription.
        if (turn !== undefined) {
          refusedInTurn = true;
          void cancelTurn();
        }
      },
      // F-068: the key proxy enforces the task's spend cap, in a session across turns only (minor 1).
      ...(acrossTurns && taskSpec.limits.spendCap !== undefined
        ? {
            spendCap: taskSpec.limits.spendCap,
            onSpendCapReached: (reached: SpendCapReached) => {
              log.info("the spend cap is reached: ending the turn", { unit: reached.unit, observed: reached.observed });
              end({ kind: "limit", limit: "spend-cap", observed: reached.observed });
              void cancelTurn();
            },
          }
        : {}),
    });
    const tokens = new Map(held.repos.map((repo) => [repo.repoId, repo] as const));
    gitProxy = await startGitProxy({
      taskId: taskSpec.taskId,
      branch: taskSpec.branchName,
      // Milestone 1's read-only mode for a refine or review task (F-099, F-100): every push refused.
      mode: pushesWork(taskSpec) ? "read-write" : "read-only",
      // F-113 (ADR 0038 as amended 2026-11-21): an onboarding task's every push, the agent's and the
      // runner's alike, changes only its `commitPaths`, on every executor.
      commitPaths: taskSpec.commitPaths ?? null,
      repos: taskSpec.repos.map((repo) => ({
        repoId: repo.repoId,
        fullName: repo.fullName,
        cloneUrl: deps.gitUpstreamUrl === undefined ? repo.cloneUrl : deps.gitUpstreamUrl(repo.cloneUrl),
        lfsActionHosts: repo.lfsActionHosts,
        // F-066: a repo on a branch of its own can be pushed to that one.
        ...(repo.branchName === undefined ? {} : { branch: repo.branchName }),
        // Where a checked push's thin bases and parents are, as this process sees the checkout.
        objectsDir: () => (dirsCache === undefined ? null : path.join(dirsCache.workspaceDir, repo.checkoutDir, ".git", "objects")),
        token: async () => {
          const current = tokens.get(repo.repoId);
          // Refreshed through the server a few minutes before it expires (ADR 0030).
          if (current === undefined || current.expiresAt - Date.now() < 5 * 60_000) {
            const fresh = await deps.link.fetchCredentials(dispatch.taskId, dispatch.leaseEpoch);
            if (fresh.ok) {
              for (const item of fresh.value.repos) {
                tokens.set(item.repoId, item);
              }
            }
          }
          const token = tokens.get(repo.repoId)?.gitToken;
          if (token === undefined) {
            throw new Error("no token for the repo");
          }
          return token;
        },
      })),
      logger: log,
      ...listen,
    });
    const requestedToolSets = taskSpecToolSets(taskSpec);
    const serveMemoryTools =
      taskSpec.memory !== undefined && taskSpec.memory !== null
        ? taskSpec.memory.tools
        : taskSpec.memory === null && agent?.capabilities.memory === "mcp" && requestedToolSets.includes("memory");
    mcp = await startMcpTools({
      taskId: taskSpec.taskId,
      repos: taskSpec.repos.map((repo) => ({ repoId: repo.repoId, fullName: repo.fullName, prTemplate: repo.prTemplate })),
      ticketKey: taskSpec.ticket?.key ?? null,
      ...listen,
      logger: log,
      onPrText: (event) => {
        // F-078: the agent's title for the repo is the subject of ostra's next commit there.
        prTitles.set(event.repoId, event.title);
        void emit(event);
      },
      // Minor 5 (tickets 22 and 23): exactly the tool sets the spec names, and core's endpoints for the new ones.
      tools: requestedToolSets,
      team: deps.link.team,
      ...(deps.link.meetings === undefined ? {} : { meetings: deps.link.meetings }),
      // Minor 7 (ticket 12): the box's app, which is there once the box is ready; the agent starts after that.
      app: {
        start: (names) => (app === undefined ? Promise.resolve({ text: BOX_NOT_READY, isError: true }) : app.startForTool(names)),
        announce: (input) => (app === undefined ? Promise.resolve({ text: BOX_NOT_READY, isError: true }) : app.announce(input)),
        // Ticket 13: the pictures, in the box's browser.
        screenshot: (input) => (pictures === undefined ? Promise.resolve({ text: BOX_NOT_READY, isError: true }) : pictures.screenshotForTool(input)),
        record: (input) => (pictures === undefined ? Promise.resolve({ text: BOX_NOT_READY, isError: true }) : pictures.recordForTool(input)),
      },
      // Minor 3 (ticket 20, F-110) & F-186: the memory tools, when the spec offers them or when a
      // minor-3+ empty project (`memory: null`) runs an MCP agent with the `memory` toolset.
      ...(serveMemoryTools
        ? {
            memory: {
              link: deps.link.memory,
              ...(deps.link.memoryRepoMaps === undefined ? {} : { repoMaps: deps.link.memoryRepoMaps }),
              onUsed: (event: TaskEventOf<"memory.used">) => {
                if (channel?.supports("memory.used") === true) {
                  void emit(event);
                }
              },
            },
          }
        : {}),
    });
    // Ticket 29: the profile's HTTP MCP servers, each with its URL and headers from the credentials.
    // Minor 12 (F-174, ADR 0079): OAuth connectors carry `refreshable` and `expiresAt` so the
    // sidecar refreshes expired access tokens once from core without ever holding a refresh token.
    const httpServers = (taskSpec.agent.mcpServers ?? []).flatMap((server) => (server.transport === "http" ? [server] : []));
    if (httpServers.length > 0) {
      const reachable = new Map((held.mcpServers ?? []).map((server) => [server.name, server] as const));
      const routes = httpServers.flatMap((server) => {
        const found = reachable.get(server.name);
        return found === undefined
          ? []
          : [
              {
                name: server.name,
                proxyPath: server.proxyPath,
                url: found.url,
                headers: found.headers,
                ...(found.refreshable === undefined ? {} : { refreshable: found.refreshable }),
                ...(found.expiresAt === undefined ? {} : { expiresAt: found.expiresAt }),
              },
            ];
      });
      if (routes.length < httpServers.length) {
        return { ok: false, error: "an MCP server of the profile has no credentials for the task" };
      }
      mcpProxy = await startMcpProxy({
        taskId: taskSpec.taskId,
        routes,
        ...listen,
        logger: log,
        now,
        refreshRoute: async (name) => {
          const refreshed = await deps.link.refreshMcp(taskSpec.taskId, name, { leaseEpoch: taskSpec.leaseEpoch });
          if (!refreshed.ok) {
            return { ok: false, code: refreshed.code };
          }
          return {
            ok: true,
            headers: refreshed.value.headers,
            ...(refreshed.value.expiresAt === undefined ? {} : { expiresAt: refreshed.value.expiresAt }),
          };
        },
        onScopeChallenge: (name, requiredScopes) => {
          if (requiredScopes.length > 0) {
            void deps.link.refreshMcp(taskSpec.taskId, name, {
              leaseEpoch: taskSpec.leaseEpoch,
              requiredScopes: [...requiredScopes],
            });
          }
        },
      });
    }
    const proxies = { gitBaseUrl: gitProxy.baseUrl, modelBaseUrl: keyProxy.baseUrl, mcpUrl: mcp.url };
    const step = acrossTurns ? (taskSpec.restore?.origin ?? "new") : "new";
    if (step !== "new") {
      restored = { origin: step === "resumed" ? "rebuilt" : step, hiddenRef: "none", previousBox: undefined, fallbackReason: undefined, resumeId: undefined };
      pending.push(...(taskSpec.restore?.pendingMessages ?? []).map((message) => ({ text: message.text, files: message.files ?? null })));
    }
    if (step === "resumed") {
      const resumed = await resumeKeptBox(taskSpec, proxies);
      if (resumed.ok) {
        restored = { origin: "resumed", hiddenRef: "none", previousBox: "kept", fallbackReason: undefined, resumeId: resumed.agentSessionId };
        await placeTicketFiles(taskSpec);
        await placeTaskFiles(taskSpec);
        return { ok: true, spec: taskSpec };
      }
      fallBackFromResume(resumed.reason, taskSpec);
    }
    const created = await deps.executor.create({ ...box, spec: taskSpec, proxies });
    if (!created.ok) {
      return { ok: false, error: `couldn't create the workspace: ${created.error.message}` };
    }
    boxCreated = true;
    dirsCache = created.value;
    const hasSetup = taskSpec.environment.setupScript !== null && taskSpec.environment.setupScript.trim() !== "";
    if (hasSetup) {
      await emit({ kind: "environment.setup_started" });
    }
    const prepared = await deps.executor.prepare({
      box,
      spec: taskSpec,
      secrets: held.secrets,
      onSetupOutput: (stream, text) => {
        void emit({ kind: "environment.setup_output", stream, text });
      },
      signal: endingSignal.signal,
    });
    if (!prepared.ok) {
      return { ok: false, error: `preparing the workspace failed: ${prepared.error.message}` };
    }
    // Milestone 3 (F-094): each service's health, as the box's runner reported it. A service that
    // didn't start fails the setup, as a failed setup script does (core raises it as needs you).
    const services = prepared.value.services ?? [];
    for (const service of services) {
      await emit(
        service.outcome === "healthy"
          ? { kind: "service.healthy", name: serviceNameSchema.parse(service.name), afterMs: service.afterMs }
          : { kind: "service.failed", name: serviceNameSchema.parse(service.name), reason: service.reason.slice(0, 2000) },
      );
    }
    const failedService = services.find((service) => service.outcome === "failed");
    if (failedService !== undefined) {
      log.info("a service didn't start: no setup", { failed: services.filter((service) => service.outcome === "failed").length });
      return { ok: false, error: `the environment's service ${failedService.name} didn't start` };
    }
    if (prepared.value.setup !== null) {
      const cache = prepared.value.dependencyCache;
      const snapshot = prepared.value.snapshot;
      await emit({
        kind: "environment.setup_finished",
        exitCode: prepared.value.setup.exitCode,
        durationMs: prepared.value.setup.durationMs,
        // Milestone 3 (F-051): what the box started from. A minor-1 peer's codec drops both.
        ...(cache === undefined ? {} : { dependencyCache: cache.reused ? ("warm" as const) : ("cold" as const) }),
        ...(snapshot === undefined ? {} : { snapshot }),
      });
      log.info("setup finished", {
        exitCode: prepared.value.setup.exitCode,
        durationMs: prepared.value.setup.durationMs,
        dependencyCache: cache === undefined ? null : cache.reused ? "warm" : "cold",
      });
      if (prepared.value.setup.exitCode !== 0) {
        return { ok: false, error: `the environment's setup script failed (exit ${String(prepared.value.setup.exitCode)})` };
      }
    }
    boxPrepared = true;
    if (restored !== undefined) {
      await restoreOntoFreshBox(taskSpec);
    }
    await placeTicketFiles(taskSpec);
    await placeTaskFiles(taskSpec);
    return { ok: true, spec: taskSpec };
  };

  // ---------- a reopen: the same box, or a fresh one (ticket 24, ADR 0039) ----------

  /** The step can't be done: the session is rebuilt from the template, and says why in words. */
  const fallBack = (reason: string): void => {
    log.warn("the restore falls back to the rebuild template", { reason: reason.slice(0, 300) });
    if (restored !== undefined) {
      restored.origin = "rebuilt";
      restored.resumeId = undefined;
      restored.previousBox = undefined;
      restored.fallbackReason = reason.slice(0, 500);
    }
  };

  /**
   * A resume that can't happen (the box isn't kept here after all: a `host` runner that restarted
   * since): a fresh box restored from the archive the spec names for it, as `restored` would, or
   * the template without one (ADR 0039, amended 2026-11-22). Never the template over an archive.
   */
  const fallBackFromResume = (reason: string, taskSpec: TaskSpec): void => {
    if (restored === undefined || (taskSpec.restore?.archive ?? null) === null) {
      fallBack(reason);
      return;
    }
    log.warn("the resume falls back to the session archive", { reason: reason.slice(0, 300) });
    restored.origin = "restored";
    restored.resumeId = undefined;
    restored.previousBox = undefined;
  };

  /** `resumed`: the box this runner kept takes the new session's proxies. */
  const resumeKeptBox = async (
    taskSpec: TaskSpec,
    proxies: { readonly gitBaseUrl: string; readonly modelBaseUrl: string; readonly mcpUrl: string },
  ): Promise<{ readonly ok: true; readonly agentSessionId: string | undefined } | { readonly ok: false; readonly reason: string }> => {
    const keptBox = await deps.claimKeptBox?.(box, dispatch.sessionId);
    if (keptBox === undefined) {
      return { ok: false, reason: "the box to resume isn't kept on this runner any more" };
    }
    if (keptBox.agentAdapter !== taskSpec.agent.adapter) {
      await deps.executor.release(box, "requested");
      return { ok: false, reason: "the kept box ran another agent" };
    }
    const resumed = await deps.executor.resumeBox({ ...box, spec: taskSpec, proxies });
    if (!resumed.ok) {
      // A box half resumed can't take a fresh one's place: it goes first.
      await deps.executor.release(box, "requested");
      return { ok: false, reason: `the kept box couldn't take the session: ${resumed.error.message}` };
    }
    boxCreated = true;
    boxPrepared = true;
    dirsCache = resumed.value;
    return { ok: true, agentSessionId: keptBox.agentSessionId ?? undefined };
  };

  /**
   * `restored` and `rebuilt`, on the fresh box: each repo's hidden ref, then the archive for
   * `restored`. A box for the app alone (`appOnly`) takes the archive with its first turn instead
   * (`loadRestoredArchive`): it runs nothing of the agent's until a member's message.
   */
  const restoreOntoFreshBox = async (taskSpec: TaskSpec): Promise<void> => {
    const state = restored;
    const refs = taskSpec.restore?.hiddenRefs ?? [];
    if (state === undefined) {
      return;
    }
    if (refs.length > 0) {
      const applied = await deps.executor.restoreWorkInProgress({ box, refs });
      if (applied.ok) {
        const outcomes = applied.value.map((repo) => repo.outcome);
        state.hiddenRef = outcomes.includes("conflict") ? "conflict" : outcomes.includes("applied") ? "applied" : "none";
      } else {
        log.warn("restoring the hidden refs failed", { code: applied.error.code });
        state.hiddenRef = "conflict";
      }
    }
    if (!appOnly) {
      await loadRestoredArchive(taskSpec);
    }
  };

  /** `restored`: the session archive, imported into the agent's folder for its session to load. */
  const loadRestoredArchive = async (taskSpec: TaskSpec): Promise<void> => {
    const state = restored;
    if (state?.origin !== "restored" || state.resumeId !== undefined) {
      return;
    }
    const archive = taskSpec.restore?.archive ?? null;
    if (archive === null) {
      fallBack("the spec names no session archive");
      return;
    }
    const adapter = makeAgent(taskSpec);
    const context = adapter === undefined ? undefined : archiveContext(taskSpec);
    if (context === undefined) {
      fallBack("this runner can't run the task's agent");
      return;
    }
    const loaded = await loadSessionArchive(context, archive);
    if (!loaded.ok) {
      fallBack(loaded.reason);
      return;
    }
    state.resumeId = loaded.agentSessionId;
  };

  /** The task's agent adapter, made once per agent process. */
  const makeAgent = (taskSpec: TaskSpec): AgentAdapter | undefined => {
    agent ??= deps.agents.create(taskSpec.agent.adapter, {
      onLiveText: (delta) => {
        channel?.appendLiveText({ turnId: delta.turnId, segmentId: delta.segmentId, kind: delta.kind }, delta.text);
      },
      ...(deps.subagentWaitMs === undefined ? {} : { subagentWaitMs: deps.subagentWaitMs }),
    });
    return agent;
  };

  /**
   * The agent, started for the session: with a resume, it loads its own session. A load that fails
   * starts the agent again on a new session, rebuilt from the template.
   */
  const startAgentFor = async (taskSpec: TaskSpec): Promise<string | null> => {
    const resumeId = restored?.resumeId;
    const first = await startAgent(taskSpec, resumeId);
    if (first.ok || resumeId === undefined || first.stage !== "session" || ending !== undefined) {
      return first.ok ? null : first.error;
    }
    fallBack(`the agent couldn't load its session: ${first.error}`);
    // Its process goes, and the box is made ready again for a new one.
    await endAgent({ closeBrowser: false });
    agent = undefined;
    const proxies = keyProxy === undefined || gitProxy === undefined || mcp === undefined ? undefined : { gitBaseUrl: gitProxy.baseUrl, modelBaseUrl: keyProxy.baseUrl, mcpUrl: mcp.url };
    if (proxies === undefined) {
      return "the task's proxies aren't running";
    }
    const again = await deps.executor.resumeBox({ ...box, spec: taskSpec, proxies });
    if (!again.ok) {
      return `the box couldn't take a new agent: ${again.error.message}`;
    }
    const second = await startAgent(taskSpec, undefined);
    return second.ok ? null : second.error;
  };

  /** `session.restored`: how the session came back, once the agent runs. Replayed updates were never sent. */
  /**
   * Milestone 4 (ticket 20, F-110): the notes the session's block delivered, once a session, as two
   * `memory.used` events by the spec's ID lists. IDs only. A peer below minor 3 gets none.
   */
  const reportMemoryDelivered = async (taskSpec: TaskSpec): Promise<void> => {
    const memory = taskSpec.memory;
    if (memory === undefined || memory === null || channel?.supports("memory.used") !== true) {
      return;
    }
    if (memory.alwaysNoteIds.length > 0) {
      await emit({ kind: "memory.used", noteIds: [...memory.alwaysNoteIds], via: "always" });
    }
    if (memory.indexNoteIds.length > 0) {
      await emit({ kind: "memory.used", noteIds: [...memory.indexNoteIds], via: "index" });
    }
    log.info("memory delivered", { always: memory.alwaysNoteIds.length, index: memory.indexNoteIds.length, omitted: memory.omitted, tools: memory.tools });
  };

  const reportRestored = async (): Promise<void> => {
    const state = restored;
    if (state === undefined || session === undefined) {
      return;
    }
    await emit({
      kind: "session.restored",
      origin: state.origin,
      replayedUpdates: state.origin === "rebuilt" ? 0 : session.replayedUpdates,
      hiddenRef: state.hiddenRef,
      ...(state.previousBox === undefined ? {} : { previousBox: state.previousBox }),
      ...(state.fallbackReason === undefined ? {} : { fallbackReason: state.fallbackReason }),
    });
    log.info("session restored", { origin: state.origin, hiddenRef: state.hiddenRef, replayedUpdates: session.replayedUpdates, fellBack: state.fallbackReason !== undefined, pending: pending.length });
  };

  /**
   * F-064, ticket 26: the ticket's images under `.ostra/ticket/` in the folder the agent's session
   * opens on, before the agent starts. A file that fails is skipped and named; the turn starts anyway.
   */
  const placeTicketFiles = async (taskSpec: TaskSpec): Promise<void> => {
    const all = taskSpec.contextFiles ?? [];
    // F-035 (minor 5): a CI round's log tails go under `.ostra/ci/`, beside the ticket's files, never into a repo's commit.
    const ciFiles = all.filter((file) => file.folder === "ci");
    if (ciFiles.length > 0 && dirsCache !== undefined) {
      await writeCiFiles({
        link: deps.link,
        taskId: taskSpec.taskId,
        leaseEpoch: taskSpec.leaseEpoch,
        files: ciFiles,
        sessionDir: agentCwd(dirsCache.workspaceDir, taskSpec.repos),
        ownedRoot: dirsCache.ownedRoot,
        logger: log,
      });
    }
    const files = all.filter((file) => file.folder !== "ci");
    if (files.length === 0 || dirsCache === undefined || channel?.supports("ticket.files_ready") !== true) {
      return;
    }
    const placed = await writeTicketFiles({
      link: deps.link,
      taskId: taskSpec.taskId,
      leaseEpoch: taskSpec.leaseEpoch,
      files,
      sessionDir: agentCwd(dirsCache.workspaceDir, taskSpec.repos),
      ownedRoot: dirsCache.ownedRoot,
      logger: log,
    });
    await emit({ kind: "ticket.files_ready", files: [...placed.files], ...(placed.skipped.length > 0 ? { skipped: [...placed.skipped] } : {}) });
  };

  /**
   * Milestone 9 (ticket 13, F-148, ADR 0070): every file of the task's messages (the spec's
   * `files`) and its text, under the workspace root's `.ostra/` at its place, before the agent
   * starts: on a fresh box every file comes back where the agent saw it, and a kept box keeps what
   * it holds. `files.written` says what was written and skipped. A file that fails is skipped; the
   * session starts anyway.
   */
  const placeTaskFiles = async (taskSpec: TaskSpec): Promise<void> => {
    const files = taskSpec.files ?? [];
    if (files.length === 0 || dirsCache === undefined) {
      return;
    }
    messageFiles.learn(files);
    const outcomes = await messageFiles.place(dirsCache.workspaceDir, files);
    if (channel?.supports("files.written") === true) {
      await emit(filesWrittenOf(outcomes, 0, null));
    }
  };

  type AgentStart = { readonly ok: true } | { readonly ok: false; readonly error: string; readonly stage: "launch" | "session" };

  /** What the running turn shows of its plan (F-063): the latest plan entries and the last agent message. */
  const notePlan = (event: TaskEvent): void => {
    if (event.kind === "plan.updated" && event.subagentId === undefined && event.turnId === turn) {
      turnPlan.entries = [...event.entries];
    } else if (event.kind === "agent.message" && event.subagentId === undefined && event.turnId === turn && event.text.trim() !== "") {
      turnPlan.message = event.text;
    }
  };

  /**
   * F-063, a `relaunch` adapter's mode switch: the agent's process ends, the box is made ready
   * again, and the agent starts with the launch `prepareLaunch` gives for the new mode. The base
   * class then loads its session on the new stdio.
   */
  const relaunchAgent = async (taskSpec: TaskSpec, next: TurnMode): Promise<AdapterResult<AgentIo>> => {
    const proxies = keyProxy === undefined || gitProxy === undefined || mcp === undefined ? undefined : { gitBaseUrl: gitProxy.baseUrl, modelBaseUrl: keyProxy.baseUrl, mcpUrl: mcp.url };
    if (proxies === undefined) {
      return adapterError("unavailable", "the task's proxies aren't running");
    }
    // The box's stop ends the app's processes too: each is reported, and starts again when asked.
    // An open view keeps its connection, and reaches the box's ports afresh once it's back.
    views.forgetReaches();
    await app?.stopAll();
    await deps.executor.stop({ box, graceMs: deps.stopGraceMs });
    const again = await deps.executor.resumeBox({ ...box, spec: taskSpec, proxies });
    if (!again.ok) {
      return again;
    }
    dirsCache = again.value;
    mode = next;
    const launched = await launchAgentProcess(taskSpec);
    return launched.ok ? ok(launched.io) : adapterError("unavailable", launched.error);
  };

  /**
   * Ticket 29: the profile's MCP servers as the agent reaches them. An HTTP server is its path on the
   * sidecar's proxy, which holds its URL and headers; a stdio server is its command, with the spec's
   * variables, none of them a secret.
   */
  const launchMcpServers = (taskSpec: TaskSpec): readonly LaunchMcpServer[] =>
    (taskSpec.agent.mcpServers ?? []).flatMap((server): LaunchMcpServer[] => {
      switch (server.transport) {
        case "http":
          return mcpProxy === undefined ? [] : [{ name: server.name, transport: "http", url: mcpProxy.urlFor(server.proxyPath), readOnly: server.readOnly }];
        case "stdio":
          return [{ name: server.name, transport: "stdio", command: server.command, args: [...server.args], env: { ...server.env }, readOnly: server.readOnly }];
        default:
          return server satisfies never;
      }
    });

  /** Ticket 29 (F-021): the profile's skills, fetched and written into the agent folder before the agent first starts. */
  const placeSkills = async (taskSpec: TaskSpec, adapter: AgentAdapter): Promise<void> => {
    if (launchSkills !== undefined) {
      return;
    }
    const skills = taskSpec.agent.skills ?? [];
    if (skills.length === 0) {
      launchSkills = [];
      return;
    }
    const dirs = workspaceOf();
    const written = await writeSkills({ link: deps.link, taskId: taskSpec.taskId, leaseEpoch: taskSpec.leaseEpoch, skills, skillsDir: adapter.skillsDir(dirs.agentDir), ownedRoot: dirs.ownedRoot, logger: log });
    launchSkills = written.skills;
    // F-021 (ADR 0049 amended 2026-11-21): a repo's own skill of a profile skill's name is the one
    // the agent doesn't get; the profile's wins. Each is logged by its name, never its content.
    if (taskSpec.agent.repoSkills !== false && written.skills.length > 0) {
      const shadowed = await shadowedRepoSkills({
        workspaceDir: dirs.workspaceDir,
        repoDirs: taskSpec.repos.map((repo) => repo.checkoutDir),
        profileSkills: written.skills.map((skill) => skill.name),
      });
      for (const skill of shadowed) {
        log.info("a repo's own skill is shadowed by the profile's", { skill });
      }
    }
  };

  /**
   * Ticket 29 (ADR 0049, Q171): an agent whose own config can't win over the repo's
   * (`projectConfigOverride: false`) runs with the repo's agent config files, by its adapter's list,
   * moved aside. They're put back before anything is committed (`restoreRepoConfig`).
   */
  const hideRepoConfig = async (taskSpec: TaskSpec): Promise<void> => {
    const running = agent;
    const dirs = dirsCache;
    if (running === undefined || dirs === undefined || running.capabilities.projectConfigOverride || running.repoConfigPaths.length === 0 || hiddenConfig !== undefined) {
      return;
    }
    const hidden = await hideRepoAgentConfig(
      taskSpec.repos.map((repo) => path.join(dirs.workspaceDir, repo.checkoutDir)),
      running.repoConfigPaths,
      dirs.ownedRoot,
    );
    if (!hidden.ok) {
      log.warn("the repo's agent config couldn't be hidden", { code: hidden.error.code });
      return;
    }
    hiddenConfig = hidden.value;
    if (hidden.value.hidden.length > 0) {
      log.info("the repo's own agent config is hidden for the task", { files: hidden.value.hidden.length });
    }
  };

  /** Puts the repo's own agent config back, before a commit, a look at the tree, or the session's end. */
  const restoreRepoConfig = async (): Promise<void> => {
    const hidden = hiddenConfig;
    hiddenConfig = undefined;
    if (hidden === undefined) {
      return;
    }
    const restored = await hidden.restore();
    if (!restored.ok) {
      log.warn("the repo's agent config couldn't be put back", { code: restored.error.code });
    }
  };

  /** Runs `work` with the repo's own config in place, and hides it again after when the session goes on. */
  const withRepoConfig = async <T,>(taskSpec: TaskSpec, work: () => Promise<T>): Promise<T> => {
    const wasHidden = hiddenConfig !== undefined;
    await restoreRepoConfig();
    try {
      return await work();
    } finally {
      if (wasHidden && ending === undefined && session !== undefined) {
        await hideRepoConfig(taskSpec);
      }
    }
  };

  /** The agent's process, started in the box with the launch for the session's mode, checked for credentials. */
  const launchAgentProcess = async (
    taskSpec: TaskSpec,
  ): Promise<{ readonly ok: true; readonly io: AgentIo; readonly cwd: string } | { readonly ok: false; readonly error: string }> => {
    const held = credentials;
    const created = agent;
    if (keyProxy === undefined || mcp === undefined || held === undefined || created === undefined) {
      return { ok: false, error: "the task's proxies aren't running" };
    }
    const dirs = workspaceOf();
    // Milestone 12 (F-018): through `launch`, which checks who pays, the model's format and the
    // profile's options against the adapter before it prepares anything.
    const launch = await created.launch({
      taskId: taskSpec.taskId,
      sessionId: taskSpec.sessionId,
      workspaceDir: dirs.workspaceDir,
      agentDir: dirs.agentDir,
      ...(taskSpec.agent.options === undefined ? {} : { options: taskSpec.agent.options }),
      model: {
        endpointModelId: taskSpec.agent.endpointModelId,
        apiFormat: taskSpec.agent.apiFormat,
        baseUrl: keyProxy.baseUrl,
        placeholderKey: keyProxy.fakeKey,
        ...(taskSpec.agent.paidBy === undefined ? {} : { paidBy: taskSpec.agent.paidBy }),
        // F-137 (ADR 0066): the model's own controls and real limits, for the agent's config.
        ...(taskSpec.agent.reasoning === undefined ? {} : { reasoning: taskSpec.agent.reasoning }),
        ...(taskSpec.agent.limits === undefined ? {} : { limits: taskSpec.agent.limits }),
        // Milestone 9 (F-148, ADR 0070): what the model takes, so the agent's config says it: OpenCode
        // turns every image of a model it takes as text only into an error line. Absent: text only.
        ...(taskSpec.agent.inputModalities === undefined ? {} : { inputModalities: taskSpec.agent.inputModalities }),
      },
      mcp: { url: mcp.url, bearer: mcp.bearer },
      instructions: taskSpec.agent.instructions,
      extraEnv: agentVariables(taskSpec),
      // Milestone 3 (ADR 0049): a `native` agent writes the rules into its own settings as "ask".
      approvalRules: taskSpec.agent.approvalRules ?? [],
      taskRules: [...taskRules],
      mode,
      // F-021: an agent that keeps the repo's own config out still reads each repo's own skills,
      // unless the project keeps them off (ADR 0049 amended 2026-11-21).
      repoDirs: taskSpec.repos.map((repo) => repo.checkoutDir),
      repoSkills: taskSpec.agent.repoSkills ?? true,
      // Ticket 29 (F-021): the profile's skills, as written into the agent folder, and its MCP servers.
      skills: launchSkills ?? [],
      mcpServers: launchMcpServers(taskSpec),
      // Milestone 4 (ticket 20, F-110): the block core rendered, and whether the tools are offered.
      memory: taskSpec.memory === undefined || taskSpec.memory === null ? null : { block: taskSpec.memory.block, tools: taskSpec.memory.tools },
      // Milestone 6 (ticket 22, ADR 0028) & Milestone 14 (F-184, ADR 0081): kind, profileRole, and tool sets.
      kind: taskSpec.kind,
      profileRole: taskSpec.agent.role ?? profileRoleOfTaskKind(taskSpec.kind),
      ...(taskSpec.tools === undefined ? {} : { tools: taskSpec.tools }),
      // Milestone 8 (F-140, ADR 0068): the app's processes and services, for the app's block in its
      // instructions, on the box's executor, with the logs' folder in full (ticket 12).
      app: launchAppOf(taskSpec, executorKind, dirs.appLogDir ?? null),
    });
    if (!launch.ok) {
      return { ok: false, error: `the agent couldn't be launched: ${launch.error.message}` };
    }
    // ADR 0029: git run by the agent outside a checkout reads the task's config, not the machine's
    // system or global one (on Git for Windows, the system config names the member's credential
    // manager). This is the runner's own overlay, so it holds for every agent adapter.
    // F-025: with one repo the agent starts in its checkout (the process, and the session below), so a
    // relative path in the prompt lands in the repo; the adapter's `workspaceDir` stays the root.
    const cwd = agentCwd(dirs.workspaceDir, taskSpec.repos);
    const guarded: AgentLaunch = { ...launch.value, cwd, env: { ...launch.value.env, ...gitGuardEnv(dirs.gitConfig) } };
    // ADR 0030: the agent's process gets the fake key and the proxy URLs, never a real credential,
    // and never the link's own token, which gets every credential of the task (F7).
    const own = ownTokenValues((await deps.link.ownToken?.()) ?? null);
    const checked = checkLaunchEnvironment(guarded.env, held, own);
    if (!checked.ok) {
      log.error("the agent's environment held a credential: refusing to start it", { variable: checked.variable });
      return { ok: false, error: `the agent's environment held ${checked.holds} (in ${checked.variable}): refused to start it` };
    }
    // Ticket 29 (ADR 0030): the files the launch writes hold no credential either.
    const inFiles = checkLaunchFiles(guarded.files, held, own);
    if (!inFiles.ok) {
      log.error("the agent's files held a credential: refusing to start it", { file: inFiles.variable });
      return { ok: false, error: `the agent's files held ${inFiles.holds}: refused to start it` };
    }
    // Ticket 29 (Q170): a stdio MCP server is the agent's own child, so its command must be in the box.
    for (const server of taskSpec.agent.mcpServers ?? []) {
      if (server.transport === "stdio" && !(await commandInBox({ executor: deps.executor, box, command: server.command, env: guarded.env, cwd }))) {
        log.warn("an MCP server's command isn't on the box's PATH", { server: server.name });
        return { ok: false, error: `the MCP server "${server.name}" can't start: its command isn't on the box's PATH` };
      }
    }
    if (deps.launchRecord === true) {
      log.info("agent launch", launchRecordOf(taskSpec.agent.adapter, guarded));
    }
    const started = await deps.executor.startAgent(box, guarded);
    if (!started.ok) {
      return { ok: false, error: `the agent didn't start: ${started.error.message}` };
    }
    agentProcess = started.value;
    return { ok: true, io: { stdin: started.value.stdin, stdout: started.value.stdout, stderr: started.value.stderr }, cwd };
  };

  const startAgent = async (taskSpec: TaskSpec, resumeAgentSessionId: string | undefined): Promise<AgentStart> => {
    const failed = (error: string, stage: "launch" | "session" = "launch"): AgentStart => ({ ok: false, error, stage });
    if (keyProxy === undefined || mcp === undefined || credentials === undefined) {
      return failed("the task's proxies aren't running");
    }
    const created = makeAgent(taskSpec);
    if (created === undefined) {
      return failed(`this runner has no agent adapter "${taskSpec.agent.adapter.slice(0, 64)}"`);
    }
    const state = await deps.executor.state(box);
    if (!state.ok || state.value !== "ready") {
      return failed("the workspace isn't ready");
    }
    // Ticket 29: the skills in the agent folder, and the repo's own agent config out of the way, before it starts.
    await placeSkills(taskSpec, created);
    await hideRepoConfig(taskSpec);
    const launched = await launchAgentProcess(taskSpec);
    if (!launched.ok) {
      return failed(launched.error);
    }
    const { cwd } = launched;
    const opened = await created.startSession({
      taskId: taskSpec.taskId,
      sessionId: taskSpec.sessionId,
      io: launched.io,
      cwd,
      mcpServers: [{ name: "ostra", url: mcp.url, headers: { authorization: `Bearer ${mcp.bearer}` } }],
      onEvents: (events) => {
        for (const event of events) {
          // A kind the server's minor can't read is left out (F-138: a minor-5 server gets no
          // subagent's start or state, and the codec drops the subagent from the rest, so its calls show flat).
          if (channel?.supports(event.kind) === false) {
            continue;
          }
          notePlan(event);
          void emit(event);
        }
      },
      onPermission,
      onQuestion,
      relaunch: (next) => relaunchAgent(taskSpec, next),
      ...(resumeAgentSessionId === undefined ? {} : { resumeAgentSessionId }),
      // Milestone 9 (F-148): the model's inputs, as the launch gave them, so a prompt carries images
      // only to a model that sees them (`promptsImages`). Absent: text only.
      ...(taskSpec.agent.inputModalities === undefined ? {} : { modelInputModalities: taskSpec.agent.inputModalities }),
    });
    if (!opened.ok) {
      return failed(`the agent's session didn't start: ${opened.error.message}`, "session");
    }
    session = opened.value;
    // F-137 (ADR 0066): the level is set after every `session/new` and `session/load`, before the
    // first prompt (`effortBeforePrompt`). A new session starts at the agent's default, so `default`
    // needs no call; a loaded one is set whatever its level, since the session may hold another.
    effortNow = { level: "default" };
    effortAsked = resumeAgentSessionId === undefined ? "default" : undefined;
    return { ok: true };
  };

  const workspaceOf = (): CreatedBox => {
    if (dirsCache === undefined) {
      throw new Error("the workspace isn't created");
    }
    return dirsCache;
  };

  // ---------- the box's app (milestone 8, ticket 12, ADR 0068) ----------

  /** The port of a proxy's address, which no app process and no preview may take. */
  const portOfUrl = (url: string): number | null => {
    const port = Number(new URL(url).port);
    return Number.isInteger(port) && port > 0 ? port : null;
  };

  /** An app event, sent when the server reads it: a minor-6 server gives no app process and reads none. */
  const emitApp = (event: AppEvent): Promise<void> => (channel?.supports(event.kind) === true ? emit(event) : Promise.resolve());

  /** A picture's event, or the box's browser's, sent when the server reads it (minor 7). */
  const emitPicture = (event: PictureEvent | TaskEventOf<"app.browser">): Promise<void> =>
    channel?.supports(event.kind) === true ? emit(event) : Promise.resolve();

  /**
   * The box's app, once the box is ready: its processes start only when something asks, and its
   * previews' list goes up now, with the declared ones. Every executor alike; on a server below minor
   * 7 there's none.
   */
  const openApp = async (taskSpec: TaskSpec): Promise<void> => {
    const dirs = dirsCache;
    const held = credentials;
    if (dirs === undefined || held === undefined || keyProxy === undefined || gitProxy === undefined || mcp === undefined || channel?.supports("app.process") !== true) {
      appOpened.resolve(undefined);
      return;
    }
    // The box's own ports, by name: the sidecar's proxies and ostra's MCP server, and its bridge on docker and kubernetes.
    const reservedPorts: ReservedPorts = {
      "key-proxy": portOfUrl(keyProxy.baseUrl),
      "git-proxy": portOfUrl(gitProxy.baseUrl),
      "mcp-proxy": portOfUrl(mcp.url),
      "sidecar-control": deps.sidecarControlPort ?? null,
      "agent-loopback": null,
      browser: null,
    };
    const ownPorts = [...Object.values(reservedPorts), mcpProxy === undefined ? null : portOfUrl(mcpProxy.urlFor("/"))].filter((port): port is number => port !== null);
    boxReserved = reservedPorts;
    // The proxies' hosts are the box's own: on `docker` the sidecar's name, elsewhere a loopback address.
    for (const address of [keyProxy.baseUrl, gitProxy.baseUrl, mcp.url]) {
      boxHosts.add(new URL(address).hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase());
    }
    app = createAppProcesses({
      executor: deps.executor,
      box,
      spec: taskSpec,
      executorKind,
      workspaceDir: dirs.workspaceDir,
      logDir: dirs.appLogDir ?? null,
      secrets: held.secrets,
      // The setup script's own base: the variables a program needs to run, never the runner's tokens.
      baseEnv: deps.appBaseEnv ?? baseEnv(process.env),
      shell: deps.appShell ?? "bash",
      reservedPorts,
      ownPorts,
      emit: emitApp,
      uploadLog: async (bytes) => {
        const uploaded = await deps.link.uploadBlob({ taskId: taskSpec.taskId, leaseEpoch: taskSpec.leaseEpoch, purpose: "app-log", contentType: APP_LOG_CONTENT_TYPE, bytes });
        if (!uploaded.ok) {
          log.warn("an app process's log wasn't uploaded", { reason: uploaded.failure.kind });
          return null;
        }
        return uploaded.value.blobId;
      },
      logger: log,
      ...(deps.appTiming === undefined ? {} : { timing: deps.appTiming }),
    });
    // Ticket 13: the box's browser (started on first use, reported once as `app.browser`) and the
    // pictures taken in it, for the tools, the after-turn screenshots and a member's.
    if (channel.supports("attachment.added")) {
      browser = boxBrowser({
        start: () => deps.executor.startBrowser(box),
        report: (report) => {
          void emitPicture({ kind: "app.browser", browser: report });
        },
      });
      pictures = createAppPictures({
        browser,
        app,
        spec: taskSpec,
        executorKind,
        upload: async (kind, bytes) => {
          const uploaded = await deps.link.uploadBlob({
            taskId: taskSpec.taskId,
            leaseEpoch: taskSpec.leaseEpoch,
            ...(kind === "screenshot"
              ? { purpose: "app-screenshot", contentType: APP_SCREENSHOT_CONTENT_TYPE }
              : { purpose: "app-recording", contentType: APP_RECORDING_CONTENT_TYPE }),
            bytes,
          });
          if (!uploaded.ok) {
            log.warn("a picture wasn't uploaded", { kind, reason: uploaded.failure.kind });
            return null;
          }
          return uploaded.value.blobId;
        },
        emit: emitPicture,
        logger: log,
        ...(deps.pictureTiming === undefined ? {} : { timing: deps.pictureTiming }),
      });
    }
    appOpened.resolve(app);
    if (app.previews().length > 0) {
      await app.sendPreviewList();
    }
  };

  /**
   * "Start the app" (Q300): the box waits for a member's message before its agent starts, as the
   * session waits between turns, with the idle timer running. `true` once one came.
   */
  const awaitFirstMessage = async (taskSpec: TaskSpec): Promise<boolean> => {
    const disarm = idleAfter(idleMs(taskSpec), () => {
      log.info("the app's box was idle for its limit: ending it", { idleMinutes: taskSpec.limits.idleMinutes ?? null });
      end({ kind: "idle" });
    });
    try {
      while (ending === undefined && steers.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      return ending === undefined;
    } finally {
      disarm();
    }
  };

  const main = async (): Promise<void> => {
    channel = await deps.link.openSession({ taskId: dispatch.taskId, sessionId: dispatch.sessionId, leaseEpoch: dispatch.leaseEpoch });
    const prepared = await prepare();
    if (!prepared.ok) {
      end({ kind: "crashed", error: prepared.error });
      appOpened.resolve(undefined);
    } else {
      await openApp(prepared.spec);
    }
    const taskSpec = spec;
    // F-137: the session starts at the spec's level, unless the driver changed it since.
    if (taskSpec !== undefined && effortChanges.size === 0) {
      effortWanted = taskSpec.agent.effort ?? "default";
    }
    // F-063: a plan-first task's first session starts in plan mode, with a peer that reads the plan.
    if (taskSpec !== undefined && acrossTurns && restored === undefined && taskSpec.firstTurnMode === "plan" && channel.supports("plan.proposed")) {
      mode = "plan";
    }
    // "Start the app" (Q300, F-141): the processes start, and no agent and no model call until a
    // member's message, which becomes this lease's first turn: then the agent starts and restores its
    // session from the archive (ADR 0039). One that never comes ends the box as the idle timer does.
    let agentWanted = ending === undefined && taskSpec !== undefined;
    if (agentWanted && appOnly && taskSpec !== undefined) {
      if (!acrossTurns) {
        end({ kind: "crashed", error: "a box for the app alone needs a session across turns (protocol minor 1 and up)" });
        agentWanted = false;
      } else {
        log.info("a box for the app alone: its processes start, and the agent waits for a message", { processes: app?.names.length ?? 0 });
        void app?.start(null);
        agentWanted = await awaitFirstMessage(taskSpec);
        if (agentWanted) {
          await loadRestoredArchive(taskSpec);
        }
      }
    }
    if (agentWanted && ending === undefined && taskSpec !== undefined) {
      agentStarted = true;
      const failed = await startAgentFor(taskSpec);
      if (failed !== null) {
        end({ kind: "crashed", error: failed });
      } else {
        await reportRestored();
        await reportMemoryDelivered(taskSpec);
      }
    }
    if (taskSpec !== undefined && acrossTurns) {
      if (ending === undefined) {
        await runAcrossTurns(taskSpec);
      }
      const how: Ending = ending ?? { kind: "idle" };
      await finishAcrossTurns(taskSpec, how);
      // The box stays for the next session, unless it never got ready or the server refused the lease.
      // A box for the app alone whose agent never ran holds no session of the agent's, unless it was
      // the kept box resumed: the next reopen restores the session from its archive on a fresh box.
      const noAgentSession = appOnly && !agentStarted && restored?.previousBox !== "kept";
      const keep = how.kind === "fenced" || (boxPrepared && how.kind !== "abandoned" && !discardBox && !noAgentSession);
      await cleanUp(keep);
      if (keep && boxCreated) {
        kept = { box, agentAdapter: taskSpec.agent.adapter, agentSessionId: lastAgentSessionId ?? restored?.resumeId ?? null };
      }
      stopDone.resolve({ result: "done" });
      log.info("task run ended", { ending: how.kind, turns: turnOrdinal });
      return;
    }
    // Milestone 1 (a minor-0 spec): the turn, and any messages queued for after it.
    let next: readonly PromptMessage[] | undefined = taskSpec === undefined ? undefined : specPrompt(taskSpec);
    let automaticNext = taskSpec !== undefined && firstTurnAutomatic(taskSpec);
    while (ending === undefined && taskSpec !== undefined && next !== undefined) {
      await effortBeforePrompt();
      const result = await runTurn(next, taskSpec, automaticNext);
      automaticNext = false;
      if (result.crashed !== null) {
        end({ kind: "crashed", error: result.crashed });
        break;
      }
      await scanOutsideRepos(taskSpec);
      next = takeQueued();
      automaticNext = queuedAutomatic;
    }
    end({ kind: "finished" });
    const how: Ending = ending ?? { kind: "finished" };
    switch (how.kind) {
      case "idle":
      case "finished": {
        await endAgent();
        if (taskSpec === undefined) {
          break;
        }
        const pushed = pushesWork(taskSpec) ? await pushWork(taskSpec, leftoverMessage(null)) : ({ ok: true, repos: taskSpec.repos.map((repo) => ({ repoId: repo.repoId, headSha: null, ahead: false })) } as const);
        if (!pushed.ok) {
          await crash(pushed.error);
          break;
        }
        const ahead = pushed.repos.some((repo) => repo.ahead);
        await emit({ kind: "session.ended", outcome: ahead ? "with-changes" : "without-changes", repos: pushed.repos.map((repo) => ({ repoId: repo.repoId, ahead: repo.ahead })) });
        break;
      }
      case "limit":
      case "stopped": {
        await endAgent();
        if (taskSpec !== undefined) {
          await scanOutsideRepos(taskSpec);
        }
        if (taskSpec !== undefined && boxPrepared && pushesWork(taskSpec)) {
          const pushed = await pushWork(taskSpec, leftoverMessage("stopped"));
          if (!pushed.ok) {
            log.warn("pushing a stopped task's work failed", { error: pushed.error.slice(0, 200) });
          }
        }
        break;
      }
      case "crashed": {
        await endAgent();
        if (taskSpec !== undefined && boxPrepared && pushesWork(taskSpec)) {
          const pushed = await pushWork(taskSpec, leftoverMessage("crashed"));
          if (!pushed.ok) {
            log.warn("pushing a crashed task's work failed", { error: pushed.error.slice(0, 200) });
          }
        }
        await crash(how.error);
        break;
      }
      case "fenced":
      case "abandoned":
        await endAgent();
        break;
      default:
        how satisfies never;
    }
    await cleanUp(how.kind === "fenced");
    stopDone.resolve({ result: "done" });
    log.info("task run ended", { ending: how.kind });
  };

  const done = main().catch(async (error: unknown) => {
    log.error("task run failed", { error: errorName(error) });
    appOpened.resolve(undefined);
    await crash("the runner failed while running the task").catch(() => undefined);
    await cleanUp(false).catch(() => undefined);
    stopDone.resolve({ result: "done", reason: "failed" });
  });

  return {
    dispatch,
    done,
    credentialsChanged: async () => {
      const proxy = keyProxy;
      if (proxy === undefined || ending !== undefined) {
        return { result: "rejected", reason: proxy === undefined ? "box-not-ready" : "session-ending" };
      }
      // The same lease-checked call as the session's first: a task that moved on gets nothing.
      const fetched = await deps.link.fetchCredentials(dispatch.taskId, dispatch.leaseEpoch);
      if (!fetched.ok) {
        log.warn("fetching the task's credentials again failed", { kind: fetched.failure.kind });
        return { result: "rejected", reason: fetched.failure.kind };
      }
      if (!proxy.swapModel(fetched.value.model)) {
        return { result: "rejected", reason: "model-endpoint-changed" };
      }
      credentials = fetched.value;
      return { result: "done" };
    },
    stop: async (reason) => {
      log.info("stop requested", { reason });
      end({ kind: "stopped" });
      await cancelTurn();
      const deadline = new Promise<CommandOutcome>((resolve) => {
        setTimeout(() => {
          resolve({ result: "done", reason: "stop-still-pushing" });
        }, STOP_DEADLINE_MS).unref();
      });
      return Promise.race([stopDone.promise, deadline]);
    },
    interrupt: async () => {
      if (agent === undefined || session === undefined || turn === undefined) {
        return { result: "rejected", reason: "no-turn" };
      }
      await cancelTurn();
      return { result: "done" };
    },
    steer: async (body) => {
      // Minor 8 (ticket 13, F-148): the message's own files, written into the box before it reaches
      // the agent, and named with it. IDs and counts only in the log.
      const files: PromptMessageFiles | null =
        body.files === undefined || body.files.length === 0 ? null : { fileIds: body.files.map((file) => file.fileId), images: body.images ?? [] };
      messageFiles.learn(body.files ?? []);
      // Minor 8 (F-078): the task's co-authors with this message's sender, applied as it reaches the agent.
      const queued = { text: body.text, automatic: body.automatic === true, files, coAuthors: body.coAuthors };
      if (appOnly && session === undefined && ending === undefined) {
        // "Start the app" (Q300): a member's message is the lease's first turn; the agent starts for it.
        log.info("a message for a box of the app alone: the agent starts for it", { delivery: body.delivery, intent: body.intent ?? "message", agentStarted, files: files?.fileIds.length ?? 0 });
        steers.push(queued);
        nudge();
        return { result: "accepted" };
      }
      if (agent === undefined || session === undefined || ending !== undefined) {
        return { result: "rejected", reason: "session-not-running" };
      }
      // Minor 2: the message's intent is core's `user.message` marker; the runner only names it, never the text.
      log.info("a message for the session", { delivery: body.delivery, intent: body.intent ?? "message", turnRunning, mode, files: files?.fileIds.length ?? 0 });
      if (!turnRunning) {
        // Between turns (milestone 2): the message is the next turn.
        steers.push(queued);
        nudge();
        return { result: "accepted" };
      }
      if (body.delivery === "queue" && agent.capabilities.steerMidTurn && session.connection.steeringAdvertised) {
        // A person's message into a running automatic turn: a person is there now (F-101).
        if (body.automatic !== true) {
          turnAutomatic = false;
        }
        const steering = agent;
        const into = session;
        const input = files === null || spec === undefined ? textPrompt(body.text) : await promptInputOf([queued], spec, steering, into);
        // F-078: the message reaches the agent in this turn, so the turn's commits from here on credit its sender.
        if (body.coAuthors !== undefined) {
          await applyCoAuthors(body.coAuthors);
        }
        if (!stillSteerable(into)) {
          // The turn ended while the files were written: the message is the next turn, which names them again.
          steers.push(queued);
          nudge();
          return { result: "accepted" };
        }
        const steered = await steering.steer(into, input);
        return steered.ok ? { result: "done" } : { result: "rejected", reason: steered.error.code };
      }
      // Queued for after the turn; an interrupt cancels the turn first.
      steers.push(queued);
      if (body.delivery === "interrupt") {
        await cancelTurn();
      }
      return { result: "accepted" };
    },
    fence: async () => {
      end({ kind: "fenced" });
      await cancelTurn();
      await done;
    },
    abandon: async () => {
      end({ kind: "abandoned" });
      await cancelTurn();
      await done;
    },
    answerApproval,
    answerQuestion,
    answerPlan,
    setEffort,
    appStart: (body) => {
      // Before the spec is read the names wait for it; after, they're checked against the environment.
      const declared = spec === undefined ? undefined : (spec.environment.appProcesses ?? []).map((process) => process.name);
      if (declared?.length === 0) {
        return Promise.resolve({ result: "rejected", reason: "no-app-processes" });
      }
      if (declared !== undefined && (body.names ?? []).some((name) => !declared.includes(name))) {
        return Promise.resolve({ result: "rejected", reason: "unknown-process" });
      }
      if (ending !== undefined) {
        return Promise.resolve({ result: "rejected", reason: "session-ending" });
      }
      log.info("app start asked", { names: body.names?.length ?? null, boxReady: app !== undefined });
      void appOpened.promise.then((opened) => opened?.start(body.names)).catch((error: unknown) => {
        log.warn("starting the app failed", { error: errorName(error) });
      });
      return Promise.resolve({ result: "accepted" });
    },
    appStop: (body) => {
      log.info("app stop asked", { names: body.names?.length ?? null, boxReady: app !== undefined });
      // Through the box's app as `appStart` goes, so it comes after every start accepted before it:
      // one still waiting for the box then starts nothing behind it (a stop wins, `AppProcesses.stop`).
      void appOpened.promise.then((opened) => opened?.stop(body.names)).catch((error: unknown) => {
        log.warn("stopping the app failed", { error: errorName(error) });
      });
      return Promise.resolve({ result: "accepted" });
    },
    app: () => app,
    previewOpen: (body) => {
      if (views.has(body.viewId)) {
        return Promise.resolve({ result: "done" });
      }
      if (ending !== undefined) {
        return Promise.resolve({ result: "rejected", reason: "session-ending" satisfies PreviewOpenRefusal });
      }
      const isPreview = (opened: AppProcesses): boolean => opened.previews().some((item) => item.key === body.key);
      // The reach rule (ADR 0068): a view opens only on one of the task's previews.
      if (app !== undefined && !isPreview(app)) {
        log.info("a view refused: not one of the task's previews", { viewId: body.viewId, key: body.key });
        return Promise.resolve({ result: "rejected", reason: "not-a-preview" satisfies PreviewOpenRefusal });
      }
      // One shared page per preview, and at most `boxPagesMax` in the box's browser, one kept for the tools' pictures.
      if (body.mode === "stream" && !views.mayStream(body.key)) {
        log.info("a view refused: the box's browser holds as many pages as it may", { viewId: body.viewId, key: body.key });
        return Promise.resolve({ result: "rejected", reason: "too-many-pages" satisfies PreviewOpenRefusal });
      }
      views.open({
        viewId: body.viewId,
        key: body.key,
        mode: body.mode,
        viewport: body.viewport,
        // Before the box is ready the view waits for it; an opened view starts what isn't running.
        // A box that can't serve it says why, and core closes the view with it.
        ready: appOpened.promise.then((opened): true | PreviewOpenRefusal => {
          if (ending !== undefined) {
            return "session-ending";
          }
          if (opened === undefined) {
            return "not-servable";
          }
          if (!isPreview(opened)) {
            return "not-a-preview";
          }
          if (opened.any) {
            opened.start(null).catch((error: unknown) => {
              log.warn("starting the app for a view failed", { error: errorName(error) });
            });
          }
          return true;
        }),
      });
      return Promise.resolve({ result: "accepted" });
    },
    previewClose: (body) => Promise.resolve(views.close(body.viewId, "closed") ? { result: "done" } : { result: "done", reason: "unknown-view" }),
    // The batch, or the pane's control, must name an open browser view of this box: it goes onto that view's page, in order.
    previewInput: (body) => {
      const taken = "events" in body ? views.input(body.viewId, body.events) : views.control(body.viewId, body.control);
      return Promise.resolve(taken ? { result: "accepted" } : { result: "rejected", reason: "unknown-view" });
    },
    views: () => views,
    pages: () => pages,
    screenshotTake: (body) => {
      if (ending !== undefined) {
        return Promise.resolve({ result: "rejected", reason: "session-ending" });
      }
      const taking = pictures;
      if (taking === undefined) {
        return Promise.resolve({ result: "rejected", reason: app === undefined ? "box-not-ready" : "not-supported" });
      }
      const refused = taking.memberRefusal(body);
      if (refused !== null) {
        return Promise.resolve({ result: "rejected", reason: refused });
      }
      log.info("a member's screenshot asked", { requestId: body.requestId, key: body.key, width: body.width });
      void taking.memberScreenshot(body).catch((error: unknown) => {
        log.warn("a member's screenshot failed", { requestId: body.requestId, error: errorName(error) });
      });
      return Promise.resolve({ result: "accepted" });
    },
    endBetweenTurns: async () => {
      if (turnRunning) {
        return false;
      }
      end({ kind: "idle" });
      await done;
      return true;
    },
    keptBox: () => kept,
  };
};
