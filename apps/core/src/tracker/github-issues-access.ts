import { secretRefSchema } from "@ostra/adapter-sdk";
import type { AdapterContext, Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { GitHubAdapter, GitHubIssuesAdapter, readIssuesAccess } from "@ostra/adapter-github";
import type { Db } from "@ostra/db";
import { postgresIdempotencyStore, postgresRateBudgetStore } from "@ostra/domain";
import type { Clock, GitHubIssuesAccessKit, AuditLog, ChangeNotices } from "@ostra/domain";
import { connectionIdSchema } from "@ostra/protocol";

import { probeConnectionStatuses } from "./status-fallback.ts";

// Core's binding of the domain's `GitHubIssuesAccessKit` (milestone 13, F-154/c2, ADR 0076 section
// 2): what GitHub says of an installation, read with its App's key from the secret store, for the
// App's `installation` deliveries and for a 403 that may name the Issues permission. The panel binds
// the same read for connecting and Check again (the API's `services/github-issues-access.ts`). The
// key never leaves this module or the adapters: no log line, no error message.

export type GitHubIssuesAccessDeps = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  readonly clock: Clock;
  readonly logger: Logger;
  /** OSTRA_GITHUB_API_URL: github.com's API, a GHES host's, or the fake GitHub. */
  readonly githubApiUrl?: string;
  /** Milestone 14 (F-158/c5): audit log and change notices for status-source fallback on probe. */
  readonly audit?: AuditLog;
  readonly notices?: ChangeNotices;
};

export const githubIssuesAccessKit = (deps: GitHubIssuesAccessDeps): GitHubIssuesAccessKit => ({
  readAccess: async ({ organizationId, appConnectionId, installationId }) => {
    const app = await deps.db.connection.findFirst({
      where: { id: appConnectionId, organizationId, kind: "github" },
      select: { appId: true, state: true, privateKeySecretRef: true, webhookSecretSecretRef: true },
    });
    const ref = secretRefSchema.safeParse(app?.privateKeySecretRef);
    if (app?.state !== "active" || !ref.success) {
      return { kind: "unreachable" };
    }
    const key = await deps.secretStore.get(organizationId, ref.data);
    if (!key.ok) {
      deps.logger.warn("github-issues.key-unreadable", { organizationId, connectionId: appConnectionId });
      return { kind: "unreachable" };
    }
    const credentials = { appId: app.appId, privateKey: key.value };
    const context: AdapterContext = {
      logger: deps.logger.child({ organizationId, connectionId: appConnectionId }),
      clock: deps.clock,
      rateBudgets: postgresRateBudgetStore(deps.db, organizationId),
      idempotency: postgresIdempotencyStore(deps.db, organizationId),
    };
    const apiUrl = deps.githubApiUrl === undefined ? {} : { apiUrl: deps.githubApiUrl };
    const github = new GitHubAdapter({ userAgent: "ostra-core", ...apiUrl }, context);
    // The sub-issues probe runs through the installation once it reads issues (a GHES may lack them).
    const issues = new GitHubIssuesAdapter({ app: credentials, installationId, appBotUserId: null, userAgent: "ostra-core", ...apiUrl }, context);
    const read = await readIssuesAccess({ github, app: credentials, installationId, probeSubIssues: () => issues.probeSubIssues() });
    if (read.kind !== "read") {
      return read;
    }
    // Milestone 14 (F-158/c5): probe statuses on every attached `statuses` board for this
    // installation on each connection check, falling back to labels / Open & Closed if gone.
    if (!read.suspended && !read.missing.includes("issues-write")) {
      const connections = await deps.db.connection.findMany({
        where: {
          organizationId,
          kind: "github_issues",
          state: "active",
          codeHostInstallation: { connectionId: appConnectionId, installationId },
        },
        select: { id: true },
      });
      for (const connection of connections) {
        await probeConnectionStatuses(
          {
            db: deps.db,
            logger: deps.logger,
            ...(deps.audit === undefined ? {} : { audit: deps.audit }),
            ...(deps.notices === undefined ? {} : { notices: deps.notices }),
          },
          { organizationId, connectionId: connectionIdSchema.parse(connection.id), tracker: issues },
        );
      }
    }
    return {
      kind: "read",
      account: { ...read.account, name: null },
      permissions: read.permissions,
      missing: read.missing,
      suspended: read.suspended,
      // By webhooks when the App has a public webhook (a secret ostra keeps) and subscribes to `issues`.
      mode: app.webhookSecretSecretRef !== null && !read.missing.includes("issues-event") ? "webhooks" : "polling",
      bot: read.bot,
      subIssues: read.subIssues,
      projectsRest: null,
    };
  },
});
