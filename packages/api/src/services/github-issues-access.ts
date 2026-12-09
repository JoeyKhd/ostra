import { GitHubAdapter, GitHubIssuesAdapter, readIssuesAccess } from "@ostra/adapter-github";
import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import type { GitHubIssuesAccessKit } from "@ostra/domain";

// Milestone 13, ticket 09 (F-154/c1, c2, ADR 0076 section 2): the panel's binding of the domain's
// `GitHubIssuesAccessKit`, as `jira-connect.ts` binds Jira's connect steps: what GitHub says of a
// linked installation (its account, its permissions, what GitHub Issues lacks, the App's events and
// bot), read with the App's key from the secret store, for connecting and Check again. Core binds
// the same read for the App's `installation` deliveries and a 403 (`apps/core`'s
// `tracker/github-issues-access.ts`). The key lives in a local of this call and the adapters'
// constructors: no answer, log line or error carries it.

export type GitHubIssuesAccessKitOptions = {
  readonly db: Db;
  readonly secretStore: SecretStoreAdapter;
  /** `OSTRA_GITHUB_API_URL`: github.com's API, a GitHub Enterprise Server's, or the fake GitHub. */
  readonly apiUrl: string;
};

/** The kit the panel's GitHub Issues connect and Check again use, over the organization's own App. */
export const createGitHubIssuesAccessKit = (input: GitHubIssuesAccessKitOptions): GitHubIssuesAccessKit => ({
  readAccess: async ({ organizationId, appConnectionId, installationId }) => {
    const app = await input.db.connection.findFirst({
      where: { id: appConnectionId, organizationId, kind: "github" },
      select: { appId: true, state: true, privateKeySecretRef: true, webhookSecretSecretRef: true },
    });
    const ref = secretRefSchema.safeParse(app?.privateKeySecretRef);
    if (app?.state !== "active" || !ref.success) {
      return { kind: "unreachable" };
    }
    const key = await input.secretStore.get(organizationId, ref.data);
    if (!key.ok) {
      return { kind: "unreachable" };
    }
    const credentials = { appId: app.appId, privateKey: key.value };
    const github = new GitHubAdapter({ userAgent: "ostra-panel", apiUrl: input.apiUrl });
    // The sub-issues probe runs through the installation once it reads issues (a GHES may lack them).
    const issues = new GitHubIssuesAdapter({ app: credentials, installationId, appBotUserId: null, userAgent: "ostra-panel", apiUrl: input.apiUrl });
    const read = await readIssuesAccess({ github, app: credentials, installationId, probeSubIssues: () => issues.probeSubIssues() });
    if (read.kind !== "read") {
      return read;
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
