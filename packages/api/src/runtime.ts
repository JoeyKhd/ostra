import { GitHubIssuesAdapter } from "@ostra/adapter-github";
import { JiraAdapter } from "@ostra/adapter-jira";
import { createGuardedFetch } from "@ostra/adapter-sdk";
import type { Logger, TrackerAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { randomBytes } from "node:crypto";

import { createClaudeAccountKit, createPanelPreviewTokens, postgresAuditLog, postgresChangeNotices, previewCheckMark, systemClock, warnIgnoredSettings } from "@ostra/domain";
import type { ClaudeAccountKit, CommandOutbox, GitHubIssuesAccessKit, JobQueue, ServerAdapters, ServerSettings } from "@ostra/domain";
import { hashPassword } from "better-auth/crypto";

import { createAuth } from "./auth/create-auth.ts";
import type { OstraAuth } from "./auth/create-auth.ts";
import { ensureFirstAdmin } from "./auth/first-admin.ts";
import { loadServerSecrets } from "./auth/server-secrets.ts";
import type { CatalogSource } from "./catalog/catalog-source.ts";
import { shippedAgentEffort } from "./services/agent-effort.ts";
import type { AgentEffort } from "./services/agent-effort.ts";
import { panelMessageFilesDeps } from "./services/agent-images.ts";
import { corePanelFileUploader } from "./services/panel-files.ts";
import type { MessageFileUploader } from "./services/panel-files.ts";
import type { BlobStoreView } from "./services/blob-store-view.ts";
import { coreAppStarter } from "./services/core-app-start.ts";
import { accountMailIsOn, noEmailDirectory } from "./services/email.ts";
import type { EmailDirectory } from "./services/email.ts";
import { createGitHubIssuesAccessKit } from "./services/github-issues-access.ts";
import { createJiraConnectKit } from "./services/jira-connect.ts";
import { createLinearAppKit } from "./services/linear-app.ts";
import type { LinearEndpoints } from "./services/linear-app.ts";
import { createSlackConnectKit } from "./services/slack-connect.ts";
import type { SlackApiKit } from "./services/slack-connect.ts";
import { createTrackerDirectory } from "./services/trackers.ts";
import type { GitHubIssuesTrackerAuth, JiraTrackerAuth, LinearTrackerAuth } from "./services/trackers.ts";
import { createStreamHub } from "./stream/hub.ts";
import type { ApiDeps, Context } from "./trpc/context.ts";
import { createContext } from "./trpc/context.ts";

// The composition root for the panel's API (ticket 30): everything `apps/web` builds once per
// server process. The web app hands in what only it can make (the database, the adapters, the
// queue and the outbox), and gets back the dependencies the routers need, better-auth, and a
// function that makes a request's context.

export type ApiRuntimeInput = {
  readonly settings: ServerSettings;
  readonly db: Db;
  readonly adapters: ServerAdapters;
  /** `packages/jobs`' `enqueue-only` instance: the panel never runs a worker (ADR 0037). */
  readonly jobs: JobQueue;
  /** Core's command outbox implementation (ADR 0034). */
  readonly outbox: CommandOutbox;
  readonly catalog: CatalogSource;
  /** The blob store's name and health, for the storage page (ticket 31). */
  readonly blobStore: BlobStoreView;
  /** Linear's OAuth and API addresses; unset, the real ones. A test points them at the fake Linear server. */
  readonly linearEndpoints?: LinearEndpoints;
  /** Builds a Linear adapter from a stored credential (tickets 27 to 29). */
  readonly makeLinearTracker: (auth: LinearTrackerAuth) => TrackerAdapter;
  /**
   * Milestone 11 (F-008): builds a Jira adapter from a connection's site and stored token. Unset,
   * `JiraAdapter` through Atlassian's gateway, or the fake Jira at `OSTRA_JIRA_API_URL`.
   */
  readonly makeJiraTracker?: (auth: JiraTrackerAuth) => TrackerAdapter;
  /**
   * Milestone 13 (F-154): builds a GitHub Issues adapter from a connection's installation and its
   * App's key. Unset, `GitHubIssuesAdapter` on `OSTRA_GITHUB_API_URL`.
   */
  readonly makeGitHubIssuesTracker?: (auth: GitHubIssuesTrackerAuth) => TrackerAdapter;
  /** Milestone 13 (F-154): what GitHub says of an installation. Unset, read on `OSTRA_GITHUB_API_URL` with the App's key. */
  readonly githubIssuesAccess?: GitHubIssuesAccessKit;
  /** Milestone 12 (F-018): Sign in with Claude and a token's profile read. Unset, Claude's own endpoints with the platform's fetch. */
  readonly claudeAccount?: ClaudeAccountKit;
  /** Milestone 15 (F-057, F-167..F-169): Slack Web API calls on `OSTRA_SLACK_API_URL`. Unset, built from `settings.slackApiUrl`. */
  readonly slack?: SlackApiKit;
  /** The fetch Jira's connect steps go through. Unset, the platform's. */
  readonly jiraFetch?: typeof fetch;
  /** Builds the adapter that sends mail for the install's email (Resend, SMTP). Unset, the build has none and "Send a test mail" says so. */
  readonly email?: EmailDirectory;
  /** F-137: each agent's reasoning levels. Unset, read off the model's controls for the agents that take one. */
  readonly agentEffort?: AgentEffort;
  /**
   * Milestone 8 (F-141): the secrets key's text, which the panel signs a view's token and a "Start
   * the app" request to core under (core holds the same key). Unset, a key of this process alone:
   * core refuses every relayed stream and input and every start, so previews fail closed.
   */
  readonly previewSecret?: string;
  /**
   * Milestone 8 (ticket 30): the release's version, for the library's `User-Agent: ostra/<version>`
   * (the panel and core ship as one release, ADR 0046). Unset, `0.0.0`.
   */
  readonly serverVersion?: string;
  /** The fetch the library's calls out go through. Unset, the guarded fetch: an admin's source at a private address is refused unless OSTRA_LIBRARY_PRIVATE_HOSTS lists it. */
  readonly libraryFetch?: typeof fetch;
  /** Milestone 17 (F-180, ticket 09): fetch for Google Meet/Docs/Drive calls. Unset, guarded fetch (or platform fetch when `OSTRA_GOOGLE_API_URL` is set). */
  readonly googleMeetingsFetch?: typeof fetch;
  /**
   * Milestone 9 (F-148, ticket 14): how a member's upload reaches core. Unset, core's
   * `POST /panel/v1/files` at `OSTRA_CORE_INTERNAL_URL`, each file with a token signed under
   * `previewSecret` (the secrets key core holds too): without that key, core refuses every upload.
   */
  readonly fileUploader?: MessageFileUploader;
  readonly logger: Logger;
};

export type ApiRuntime = {
  readonly deps: ApiDeps;
  /** What better-auth's HTTP handler is built on (`apps/web`'s `/api/auth/*` route). */
  readonly auth: OstraAuth;
  /** A request's context: its session, and the member it acts as. */
  readonly createContext: (input: { readonly headers: Headers; readonly resHeaders: Headers }) => Promise<Context>;
  readonly close: () => Promise<void>;
};

/**
 * Jira's adapter for one connection (F-008, ADR 0047): the service account's scoped token through
 * Atlassian's gateway with the site's cloud ID, or through the fake Jira that `OSTRA_JIRA_API_URL`
 * names in tests.
 */
export const jiraTrackerOn =
  (jiraApiUrl: string | null) =>
  (auth: JiraTrackerAuth): TrackerAdapter =>
    new JiraAdapter({
      siteUrl: `https://${auth.host}`,
      cloudId: auth.cloudId,
      auth: { email: auth.email, token: auth.token },
      ...(jiraApiUrl === null ? {} : { gatewayUrl: jiraApiUrl }),
    });

/**
 * GitHub Issues' adapter for one connection (F-154, ADR 0076): the installation's tokens, minted
 * from its App's key, on `OSTRA_GITHUB_API_URL` (github.com's API, a GHES host's, or the fake GitHub).
 */
export const githubIssuesTrackerOn =
  (githubApiUrl: string) =>
  (auth: GitHubIssuesTrackerAuth): TrackerAdapter =>
    new GitHubIssuesAdapter({
      app: auth.app,
      installationId: auth.installationId,
      apiUrl: githubApiUrl,
      userAgent: "ostra-panel",
      appBotUserId: auth.appBotUserId,
      subIssues: auth.subIssues,
    });

export const createApiRuntime = async (input: ApiRuntimeInput): Promise<ApiRuntime> => {
  const { settings, db } = input;
  // An upgraded install may still set a retired setting: it starts, and says it ignores it.
  warnIgnoredSettings(input.logger, settings);
  const secrets = await loadServerSecrets(settings);
  const ports = { notices: postgresChangeNotices, audit: postgresAuditLog, clock: systemClock };
  const emailOn = (): Promise<boolean> => accountMailIsOn(db, settings.email);
  const auth = createAuth({
    db,
    baseUrl: settings.publicUrl,
    secret: secrets.betterAuthSecret,
    settings: { allowDefaultPassword: settings.allowDefaultPassword, invitationDays: settings.invitationDays, resetLinkHours: settings.resetLinkHours },
    logLevel: settings.mode === "production" ? "error" : "warn",
    // Sign-in's limit, by the address the panel's server stamped (the security review's M-2).
    rateLimit: settings.mode === "production",
    accounts: { emailOn, jobs: input.jobs, ...ports },
  });
  // F-001: a server that starts with no account seeds the first admin and organization. Every
  // replica runs this; the seed's advisory lock lets exactly one create them.
  await ensureFirstAdmin({ db, settings, hashPassword, ports, logger: input.logger });

  const hub = createStreamHub({ db, databaseUrl: settings.databaseUrl, logger: input.logger });
  await hub.start();
  const previewSecret = input.previewSecret ?? randomBytes(32).toString("hex");

  const deps: ApiDeps = {
    db,
    auth,
    settings,
    ports: {
      jobs: input.jobs,
      outbox: input.outbox,
      ...ports,
      adapters: input.adapters,
    },
    logger: input.logger,
    hashPassword,
    catalog: input.catalog,
    agentEffort: input.agentEffort ?? shippedAgentEffort,
    blobStore: input.blobStore,
    linear: createLinearAppKit(input.linearEndpoints === undefined ? {} : { endpoints: input.linearEndpoints }),
    jira: createJiraConnectKit({ apiUrl: settings.jiraApiUrl, ...(input.jiraFetch === undefined ? {} : { fetch: input.jiraFetch }) }),
    githubIssues: input.githubIssuesAccess ?? createGitHubIssuesAccessKit({ db, secretStore: input.adapters.secretStore, apiUrl: settings.githubApiUrl }),
    claude: input.claudeAccount ?? createClaudeAccountKit({ clock: ports.clock }),
    slack: input.slack ?? createSlackConnectKit({ apiUrl: settings.slackApiUrl, clock: ports.clock }),
    trackers: createTrackerDirectory({
      db,
      secretStore: input.adapters.secretStore,
      makeLinear: input.makeLinearTracker,
      makeJira: input.makeJiraTracker ?? jiraTrackerOn(settings.jiraApiUrl),
      makeGitHubIssues: input.makeGitHubIssuesTracker ?? githubIssuesTrackerOn(settings.githubApiUrl),
    }),
    email: input.email ?? noEmailDirectory,
    emailOn,
    stream: hub,
    previews: {
      coreUrl: settings.coreInternalUrl,
      panelTokens: createPanelPreviewTokens(previewSecret),
      checkMark: (host) => previewCheckMark(previewSecret, host),
    },
    appStart: coreAppStarter({ coreUrl: settings.coreInternalUrl, secret: previewSecret, logger: input.logger }),
    library: {
      fetch: input.libraryFetch ?? createGuardedFetch({ privateHosts: settings.libraryPrivateHosts, setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
      serverVersion: input.serverVersion ?? "0.0.0",
    },
    googleMeetingsFetch:
      input.googleMeetingsFetch ??
      (settings.connectors.googleApiUrl !== null
        ? fetch
        : createGuardedFetch({ privateHosts: [], setting: "OSTRA_GOOGLE_API_URL" })),
    messageFiles: panelMessageFilesDeps(settings.files),
    fileUploader: input.fileUploader ?? corePanelFileUploader({ coreUrl: settings.coreInternalUrl, secret: previewSecret, logger: input.logger }),
  };

  return {
    deps,
    auth,
    createContext: (request) => createContext(deps, request),
    close: () => hub.stop(),
  };
};
