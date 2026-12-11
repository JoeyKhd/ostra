import type { Db } from "@ostra/db";
import type { Logger } from "@ostra/adapter-sdk";
import type { ClaudeAccountKit, GitHubIssuesAccessKit, JiraConnectKit, LinearAppKit, MemberScope, MessageFilesDeps, PanelPreviewTokens, Ports, PreviewDomainProbe, ServerSettings } from "@ostra/domain";

import type { OstraAuth } from "../auth/create-auth.ts";
import { loadMemberContext, resolveSession } from "../auth/scope.ts";
import type { MemberContext, SessionUser } from "../auth/scope.ts";
import type { CatalogSource } from "../catalog/catalog-source.ts";
import type { AgentEffort } from "../services/agent-effort.ts";
import type { BlobStoreView } from "../services/blob-store-view.ts";
import type { AppStarter } from "../services/core-app-start.ts";
import type { EmailDirectory } from "../services/email.ts";
import type { MessageFileUploader } from "../services/panel-files.ts";
import type { SlackApiKit } from "../services/slack-connect.ts";
import type { TrackerDirectory } from "../services/trackers.ts";
import type { StreamHub } from "../stream/hub.ts";

/** The settings the routers read: a subset of the server's, so a test names only what it needs. */
export type ApiSettings = Pick<
  ServerSettings,
  | "mode"
  | "publicUrl"
  | "corePublicUrl"
  | "catalogFetch"
  | "allowDefaultPassword"
  // Milestone 2: the storage page and the Linear page read these (tickets 27 and 31).
  | "retentionDays"
  | "blobStore"
  | "trackerPollSeconds"
  | "reconcileMinutes"
  // The task page: when a box's idle stop is due, and the spend cap (ticket 30).
  | "boxIdleMinutes"
  | "taskSpendCapMicroUsd"
  | "taskTokenCap"
  // Milestone 3: the email page and the notification choices read the email settings and their delay
  // (ticket 37); the Account page reads how long a CLI session lasts (ticket 39).
  | "email"
  | "emailDelaySeconds"
  | "cliSessionDays"
  // Milestone 4: the budget page's warn share (ticket 27), a project's repo limit (ticket 30).
  | "budgetWarnPercent"
  | "projectMaxRepos"
  // Milestone 4: Insights say when they're stale (F-108, ticket 37).
  | "insightsIntervalMinutes"
  // Milestone 4: how long an invitation and a reset link work (ticket 22).
  | "invitationDays"
  | "resetLinkHours"
  // Milestone 5: a new join token's lifetime (ticket 25); the `host` pool's development-only line (ticket 26).
  | "joinTokenDays"
  | "devHostPoolSameUser"
  // Milestone 7: the setup checklist's links to the docs (ticket 24).
  | "docsUrl"
  // Milestone 6: the schedule editor's minimum interval, the bulk start's and the sub-issues' limits
  // (tickets 24 and 25), with the rest of milestone 6's working values: the refine draft's image limit (ticket 27) and
  // the review settings' round limits (ticket 28).
  | "team"
  // Milestone 8 (F-141, F-142, ticket 20): the previews' warm cap, a link's longest life and the
  // preview domain; and a personal runner's slots, which "Start the app" admits a box against.
  | "previews"
  | "personalRunnerCapacity"
  // Milestone 8: the library's update hours, the marketplace search's instance switch and the
  // skills search's address (ticket 30).
  | "library"
  // Memory (F-111): a task's proposal cap, which the proposals panel shows (`1 of 20`).
  | "memoryProposalsPerTask"
  // Milestone 9 (F-148, F-149, ticket 14): a message's and a ticket's file limits, for the box,
  // the upload route and every send.
  | "files"
  // Milestone 13 (F-154, ticket 09): GitHub Issues' links on GitHub's website, for its API's host.
  | "githubApiUrl"
  // Milestone 15 (F-057, F-167, ticket 07): Slack Web API root (`OSTRA_SLACK_API_URL`).
  | "slackApiUrl"
  // Milestone 16 & 17 (F-173..F-180, ticket 09): linked docs caps, Notion/Google test API overrides and Meet poll interval.
  | "connectors"
  | "meetings"
>;

/**
 * Milestone 8 (F-141, ADR 0068): how the panel reaches core's stream and input of one view. The
 * web app relays them (`/api/previews/:viewId/stream` and `/input`), each request with a token the
 * panel makes for that view and its viewer, a minute long, under the secrets key core holds too.
 */
export type PreviewRelay = {
  /** Core as the panel reaches it (`OSTRA_CORE_INTERNAL_URL`), without a trailing slash. */
  readonly coreUrl: string;
  readonly panelTokens: PanelPreviewTokens;
  /** The fetch the relay calls core with: the platform's by default. */
  readonly fetch?: typeof fetch;
  /**
   * Milestone 8 (ticket 25, F-144): the mark core's preview proxy puts on the instance check's answer
   * for a host (`previewCheckMark` under the secrets key), so the check knows the answer is ostra's.
   */
  readonly checkMark: (host: string) => string;
  /** The preview domain check's network calls: Node's own by default; a test hands in fakes. */
  readonly domainProbe?: PreviewDomainProbe;
};

/**
 * What the library's use cases need beyond the ports (milestone 8, ticket 30): the fetch their
 * calls out go through (to the source an admin named only, with `User-Agent: ostra/<version>`),
 * and the server's version for that `User-Agent`. A test hands in a fetch that reaches its fakes.
 */
export type ApiLibraryDeps = {
  readonly fetch: typeof fetch;
  readonly serverVersion: string;
};

/** Everything the routers need, built once per server process (ADR 0016: the panel owns these). */
export type ApiDeps = {
  readonly db: Db;
  readonly auth: OstraAuth;
  readonly settings: ApiSettings;
  /** The jobs, outbox, notices, audit, clock and adapters. Tests give in-memory ones. */
  readonly ports: Ports;
  readonly logger: Logger;
  /** better-auth's `hashPassword`, handed to the domain so it doesn't import the auth library. */
  readonly hashPassword: (password: string) => Promise<string>;
  readonly catalog: CatalogSource;
  /** F-137: the levels each agent can send for a model, and whether it takes one at all (ADR 0066). */
  readonly agentEffort: AgentEffort;
  /** The blob store's name and health, for the storage page (F-114, ticket 31). */
  readonly blobStore: BlobStoreView;
  /** The organization's tracker connections, of any kind, each as an adapter (tickets 27 to 29; milestone 11, ADR 0071). */
  readonly trackers: TrackerDirectory;
  /** The calls the Linear connection flow makes to Linear (ticket 27). */
  readonly linear: LinearAppKit;
  /** Milestone 11 (F-008, ticket 09): the calls Jira's connect steps make to Jira, on `OSTRA_JIRA_API_URL`. */
  readonly jira: JiraConnectKit;
  /** Milestone 13 (F-154, ticket 09): what GitHub says of a linked installation, for connecting GitHub Issues and Check again. */
  readonly githubIssues: GitHubIssuesAccessKit;
  /**
   * Milestone 12 (F-018, ticket 12): Sign in with Claude's authorize page, the code's exchange and
   * a token's profile read, for Account › Claude. Holds no state and logs nothing.
   */
  readonly claude: ClaudeAccountKit;
  /**
   * Milestone 15 (F-057, F-167..F-169, ticket 07): Slack Web API calls for connecting workspaces,
   * listing project channels and sending admin test DMs.
   */
  readonly slack: SlackApiKit;
  /** The adapters that send mail for the install's email, by provider (ticket 37); the test mail goes through one. */
  readonly email: EmailDirectory;
  /**
   * Whether the install's email is set up (F-002, ticket 22): an invitation is then mailed and its
   * address verified. Production reads the email settings each time; a test flips it.
   */
  readonly emailOn: () => Promise<boolean>;
  /** The live stream's tailer: one per web process (ADR 0035). */
  readonly stream: StreamHub;
  /** Milestone 8 (F-141): the previews' relay to core. */
  readonly previews: PreviewRelay;
  /**
   * Milestone 8 (F-141, Q300): "Start the app", which core runs with every dispatch's settings, so
   * the app's box restores the agent's session and a message there resumes it. The panel asks core
   * (`coreAppStarter`); a test runs core's body in its own process.
   */
  readonly appStart: AppStarter;
  /** How often an open stream looks at its member's session and access again. Default 30 s. */
  readonly streamRecheckMs?: number;
  /** Milestone 8 (F-145, F-146, ticket 30): the library's calls out. */
  readonly library: ApiLibraryDeps;
  /** Milestone 17 (F-180, ticket 09): fetch used for Google Meet/Docs/Drive API calls (honors `OSTRA_GOOGLE_API_URL` in tests). */
  readonly googleMeetingsFetch?: typeof fetch;
  /**
   * Milestone 9 (F-148, ticket 14): what every send binds its files with: the message limits
   * (`settings.files`) and which agents take images in their prompt (`panelMessageFilesDeps`).
   */
  readonly messageFiles: MessageFilesDeps;
  /** Milestone 9 (F-148, ticket 14): a member's upload, to core's `POST /panel/v1/files` (`corePanelFileUploader`). */
  readonly fileUploader: MessageFileUploader;
};

/** What each request resolves once: the session, and the member it is acting as. */
export type Context = {
  readonly deps: ApiDeps;
  /** The request's headers, for better-auth. */
  readonly headers: Headers;
  /** Headers the response will carry (the session cookie of a sign-in). */
  readonly resHeaders: Headers;
  readonly user: SessionUser | null;
  readonly member: MemberContext | null;
  /**
   * Looks at who this request is now: its session and membership again, from the database. An open
   * stream calls it on a timer, so a revoked session or membership ends it (ADR 0035).
   */
  readonly revalidate: () => Promise<MemberContext | null>;
};

export type CreateContextInput = {
  readonly headers: Headers;
  readonly resHeaders: Headers;
};

export const createContext = async (deps: ApiDeps, input: CreateContextInput): Promise<Context> => {
  const user = await resolveSession(deps.auth, input.headers);
  const member = user === null ? null : await loadMemberContext(deps.db, user);
  const revalidate = async (): Promise<MemberContext | null> => {
    const now = await resolveSession(deps.auth, input.headers);
    return now === null ? null : loadMemberContext(deps.db, now);
  };
  return { deps, headers: input.headers, resHeaders: input.resHeaders, user, member, revalidate };
};

export type { MemberScope };
