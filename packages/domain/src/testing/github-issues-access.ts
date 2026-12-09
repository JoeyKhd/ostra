import type { ConnectionId } from "@ostra/protocol";

import type { GitHubIssuesAccessKit, GitHubIssuesAccessRead } from "../use-cases/github-issues-connection.ts";
import type { GitHubIssuesAccessGap } from "../use-cases/tracker-connections.ts";

// A fake `GitHubIssuesAccessKit` (milestone 13, spec section 8, "The access kit"), for the domain's
// and the API's tests of connecting GitHub Issues: installations by GitHub's ID, each with one of
// the outcomes an installation's read gives (Issues write, read only, the App's events missing,
// removed, suspended, unreachable), changed as a test's owner approves or revokes. It records every
// read. Vitest only.

/**
 * What an installation reads back:
 * - `write`: Issues write and both events: ready;
 * - `read-only`: `issues: read`, as an App made before milestone 13: Needs Issues access;
 * - `events-missing`: Issues write, but the App doesn't subscribe to `issues` and `sub_issues`;
 * - `removed`: GitHub has no such installation any more;
 * - `suspended`: Issues write, on a suspended installation;
 * - `unreachable`: GitHub doesn't answer.
 */
export type FakeInstallationProfile = "write" | "read-only" | "events-missing" | "removed" | "suspended" | "unreachable";

export type FakeGitHubIssuesInstallation = {
  readonly profile?: FakeInstallationProfile;
  readonly account: { readonly id: string; readonly login: string; readonly name?: string; readonly kind?: "organization" | "user" };
  /** How events would arrive; `webhooks` by default. */
  readonly mode?: "webhooks" | "polling";
  /** The App's bot user. */
  readonly bot?: { readonly id: string; readonly login: string } | null;
};

export type FakeGitHubIssuesAccessKit = {
  readonly kit: GitHubIssuesAccessKit;
  /** Registers (or replaces) an installation by GitHub's ID. An unknown one reads `removed`. */
  readonly installation: (installationId: string, input: FakeGitHubIssuesInstallation) => void;
  /** Changes an installation's outcome: the owner approved Issues write, or it lost it. */
  readonly set: (installationId: string, profile: FakeInstallationProfile) => void;
  /** Every read, in order. */
  readonly reads: readonly { readonly appConnectionId: ConnectionId; readonly installationId: string }[];
};

const gapsOf = (profile: FakeInstallationProfile): readonly GitHubIssuesAccessGap[] => {
  switch (profile) {
    case "write":
    case "suspended":
      return [];
    case "read-only":
      return ["issues-write", "issues-event", "sub-issues-event"];
    case "events-missing":
      return ["issues-event", "sub-issues-event"];
    case "removed":
    case "unreachable":
      return [];
    default:
      return profile satisfies never;
  }
};

/** A fake kit, with no installation until a test registers one. */
export const createFakeGitHubIssuesAccessKit = (): FakeGitHubIssuesAccessKit => {
  const installations = new Map<string, Required<Omit<FakeGitHubIssuesInstallation, "bot">> & Pick<FakeGitHubIssuesInstallation, "bot">>();
  const reads: { readonly appConnectionId: ConnectionId; readonly installationId: string }[] = [];
  const readAccess: GitHubIssuesAccessKit["readAccess"] = (input) => {
    reads.push({ appConnectionId: input.appConnectionId, installationId: input.installationId });
    const held = installations.get(input.installationId);
    if (held === undefined || held.profile === "removed") {
      return Promise.resolve({ kind: "removed" });
    }
    if (held.profile === "unreachable") {
      return Promise.resolve({ kind: "unreachable" });
    }
    const read: GitHubIssuesAccessRead = {
      kind: "read",
      account: { id: held.account.id, login: held.account.login, name: held.account.name ?? null, kind: held.account.kind ?? "organization" },
      permissions: { metadata: "read", contents: "write", pull_requests: "write", issues: held.profile === "read-only" ? "read" : "write" },
      missing: gapsOf(held.profile),
      suspended: held.profile === "suspended",
      mode: held.profile === "events-missing" ? "polling" : held.mode,
      bot: held.bot ?? { id: "9000001", login: "ostra-test[bot]" },
      subIssues: true,
      projectsRest: null,
    };
    return Promise.resolve(read);
  };
  return {
    kit: { readAccess },
    installation: (installationId, input) => {
      installations.set(installationId, { profile: input.profile ?? "write", account: input.account, mode: input.mode ?? "webhooks", ...(input.bot === undefined ? {} : { bot: input.bot }) });
    },
    set: (installationId, profile) => {
      const held = installations.get(installationId);
      if (held === undefined) {
        throw new Error(`no fake installation ${installationId}`);
      }
      installations.set(installationId, { ...held, profile });
    },
    reads,
  };
};
