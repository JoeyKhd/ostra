import type { AdapterResult, CodeHostAppCredentials } from "@ostra/adapter-sdk";

import type { GitHubAdapter } from "../github-adapter.ts";
import { missingIssuesAccess } from "../manifest.ts";
import type { IssuesAccessGap } from "../manifest.ts";

// Milestone 13 (F-154/c2, ADR 0076 section 2): what GitHub says of an installation, for GitHub
// Issues: its account, its permissions, what GitHub Issues lacks (Issues write on the installation,
// the `issues` and `sub_issues` events on the App), whether it's suspended, the App's bot user (whose
// writes are ostra's) and, with Issues access, whether the server has sub-issues. Read with the
// App's JWT and its installation's tokens; the panel's and core's bindings of the domain's
// `GitHubIssuesAccessKit` call it with the App's key from the secret store. No token in the answer.

export type IssuesAccessRead =
  | {
      readonly kind: "read";
      readonly account: { readonly id: string; readonly login: string; readonly kind: "organization" | "user" };
      readonly permissions: Readonly<Record<string, string>>;
      readonly missing: readonly IssuesAccessGap[];
      readonly suspended: boolean;
      /** The events the App's webhook subscribes to. */
      readonly events: readonly string[];
      readonly bot: { readonly id: string; readonly login: string } | null;
      /** The probe's answer, `null` when it wasn't asked (no Issues access yet) or didn't answer. */
      readonly subIssues: boolean | null;
    }
  /** GitHub has no such installation for the App. */
  | { readonly kind: "removed" }
  /** GitHub didn't answer, or refused the App itself. */
  | { readonly kind: "unreachable" };

/** The bot's ID from its commit email, `<id>+<slug>[bot]@users.noreply.github.com`. */
const botOf = (person: { readonly name: string; readonly email: string }): { readonly id: string; readonly login: string } | null => {
  const id = /^(\d+)\+/.exec(person.email)?.[1];
  return id === undefined ? null : { id, login: person.name };
};

export const readIssuesAccess = async (input: {
  readonly github: GitHubAdapter;
  readonly app: CodeHostAppCredentials;
  readonly installationId: string;
  /** The sub-issues probe through the installation (`GitHubIssuesAdapter.probeSubIssues`). */
  readonly probeSubIssues?: () => Promise<AdapterResult<boolean>>;
}): Promise<IssuesAccessRead> => {
  const installation = await input.github.readInstallationAccess(input.app, input.installationId);
  if (!installation.ok) {
    return installation.error.code === "not-found" || installation.error.code === "invalid-input" ? { kind: "removed" } : { kind: "unreachable" };
  }
  const app = await input.github.readApp(input.app);
  if (!app.ok) {
    return { kind: "unreachable" };
  }
  const bot = await input.github.getBotIdentity(input.app);
  const missing = missingIssuesAccess(installation.value, app.value);
  // Sub-issues are probed only once the installation reads issues, and never while it's suspended.
  const readsIssues = installation.value.permissions["issues"] === "read" || installation.value.permissions["issues"] === "write";
  const probed = readsIssues && !installation.value.suspended && input.probeSubIssues !== undefined ? await input.probeSubIssues() : null;
  return {
    kind: "read",
    account: installation.value.account,
    permissions: installation.value.permissions,
    missing,
    suspended: installation.value.suspended,
    events: app.value.events,
    bot: bot.ok ? botOf(bot.value) : null,
    subIssues: probed?.ok === true ? probed.value : null,
  };
};
