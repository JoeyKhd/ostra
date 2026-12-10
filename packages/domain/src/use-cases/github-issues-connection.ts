import { Prisma } from "@ostra/db";
import type { Db, DbEnum, Tx } from "@ostra/db";
import { connectionIdSchema, organizationIdSchema } from "@ostra/protocol";
import type { ConnectionId, OrganizationId } from "@ostra/protocol";
import { z } from "zod";

import type { MemberScope } from "../access.ts";
import { trackerConnectionLifecycleOf, transitionTrackerConnection } from "../lifecycles/m11-trackers.ts";
import type { AuditInput, Ports } from "../ports.ts";
import type { UseCaseResult } from "./common.ts";
import {
  connectionNameSchema,
  defaultConnectionName,
  emitConnectionChangedInTx,
  failConnection,
  freeConnectionName,
  nameTakenBy,
  resumeBoardsInTx,
  revokeConnectionInTx,
  siteTakenBy,
  trackerAdminOnly,
} from "./tracker-connections.ts";
import type { ConnectionHolder, GitHubIssuesAccessCheck, GitHubIssuesAccessGap, GitHubIssuesAccessState } from "./tracker-connections.ts";

// Milestone 13, ticket 07 (F-154, ADR 0076 sections 1 and 2; spec section 5.4): an organization admin
// connects GitHub Issues by choosing one of the organization's linked GitHub App installations. The
// connection stores no secret: it reads and writes with tokens minted from its App's key, so
// connecting is reading what the installation grants (`GitHubIssuesAccessKit`) and keeping it.
// - `listConnectableInstallations`: the linked installations of every GitHub App connection, each
//   with the connection that holds its account, if one does.
// - `connectGitHubIssues`: one connection per account (`site-taken` names the holder); `active` with
//   Issues write, else `pending` ("Needs Issues access") with what's missing; resumes a revoked
//   connection's paused boards of the same account in the same transaction.
// - `recheckGitHubIssuesAccess` (Check again) and `applyInstallationEvent` (core, from the App's
//   webhook: `new_permissions_accepted`, `deleted`, `suspend`, `unsuspend`).
// - `failGitHubIssuesConnection`: a 403 naming the Issues permission, or the App's connection gone.
// - `disconnectGitHubIssues`: `revoked`, nothing changed on GitHub; its boards pause.
// Rename is every kind's (`renameConnection`). Admin only, audited with IDs and codes only.

// ---------- the port: what GitHub says of an installation ----------

/**
 * What the kit read of an installation and its App (`GET /app/installations/{id}`, `GET /app`):
 * - `read`: the account, the installation's permissions, what GitHub Issues lacks, whether it's
 *   suspended, how events would arrive (`webhooks` when the App has a public webhook and subscribes
 *   to `issues`), the App's bot user (whose writes are ostra's), and the probes;
 * - `removed`: GitHub has no such installation any more;
 * - `unreachable`: GitHub didn't answer, or refused the App itself.
 * IDs, names and permission levels only: no token, key or secret.
 */
export type GitHubIssuesAccessRead =
  | {
      readonly kind: "read";
      readonly account: { readonly id: string; readonly login: string; readonly name: string | null; readonly kind: "organization" | "user" };
      readonly permissions: Readonly<Record<string, string>>;
      readonly missing: readonly GitHubIssuesAccessGap[];
      readonly suspended: boolean;
      readonly mode: "webhooks" | "polling";
      readonly bot: { readonly id: string; readonly login: string } | null;
      readonly subIssues: boolean | null;
      readonly projectsRest: boolean | null;
    }
  | { readonly kind: "removed" }
  | { readonly kind: "unreachable" };

/**
 * GitHub's side of connecting, as the use cases call it: the API's `services/github-issues-access.ts`
 * binds it to `adapter-github`'s read-back with the App's credentials from the secret store (ticket
 * 09), and a test passes the fake kit (`@ostra/domain/testing`'s `createFakeGitHubIssuesAccessKit`).
 */
export type GitHubIssuesAccessKit = {
  readonly readAccess: (input: { readonly organizationId: OrganizationId; readonly appConnectionId: ConnectionId; readonly installationId: string }) => Promise<GitHubIssuesAccessRead>;
};

export type GitHubIssuesConnectionDeps = Pick<Ports, "audit" | "notices" | "clock"> & {
  readonly db: Db;
  readonly scope: MemberScope;
  readonly githubIssues: GitHubIssuesAccessKit;
};

type Failure<E extends string> = { readonly ok: false; readonly error: E; readonly message: string };

const refuse = <E extends string>(error: E, message: string): Failure<E> => ({ ok: false, error, message });

const memberActor = (scope: MemberScope): AuditInput["actor"] => ({ kind: "member", id: scope.memberId });

const isUniqueViolation = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// ---------- what a read keeps ----------

/** The row's columns a read writes: the account, the bot, the permissions and the access check. */
const readColumns = (read: Extract<GitHubIssuesAccessRead, { readonly kind: "read" }>, now: number) => {
  const accessCheck: GitHubIssuesAccessCheck = { missing: [...read.missing], subIssues: read.subIssues, projectsRest: read.projectsRest };
  return {
    externalWorkspaceId: read.account.id,
    externalWorkspaceKey: read.account.login,
    externalWorkspaceName: read.account.name ?? read.account.login,
    appUserId: read.bot?.id ?? null,
    appUserName: read.bot?.login ?? null,
    permissions: { ...read.permissions },
    accessCheck,
    accessCheckedAt: new Date(now),
    webhookMode: read.mode,
  } satisfies Prisma.ConnectionUpdateManyMutationInput;
};

/** Whether a read lets the connection work: Issues write, on an installation that isn't suspended. */
const grantsWrite = (read: Extract<GitHubIssuesAccessRead, { readonly kind: "read" }>): boolean => !read.suspended && !read.missing.includes("issues-write");

// ---------- the installations an admin may choose ----------

/** A linked installation as the picker lists it: the account, the App, and who holds it already. */
export type ConnectableInstallation = {
  /** ostra's ID of the linked installation: what `connectGitHubIssues` takes. */
  readonly id: string;
  /** GitHub's ID of the installation. */
  readonly installationId: string;
  readonly account: { readonly id: string | null; readonly login: string; readonly kind: "organization" | "user" | null };
  /** The App's connection, and its slug on GitHub. */
  readonly app: { readonly connectionId: ConnectionId; readonly slug: string | null };
  /** The GitHub Issues connection that already holds its account, if one does. */
  readonly heldBy: ConnectionHolder | null;
  /** Epoch ms of when it was linked to ostra. */
  readonly linkedAt: number;
};

export type ListConnectableInstallationsResult = UseCaseResult<{ readonly installations: readonly ConnectableInstallation[] }, "forbidden">;

/**
 * `trackers.githubIssues.installations` (F-154/c1): the linked, not removed installations of every
 * GitHub App connection of the organization that isn't revoked, oldest first, each with the GitHub
 * Issues connection that holds its account. Another organization's installations are never read.
 */
export const listConnectableInstallations = async (deps: Pick<GitHubIssuesConnectionDeps, "db" | "scope">): Promise<ListConnectableInstallationsResult> => {
  const denied = trackerAdminOnly(deps.scope);
  if (denied !== null) return denied;
  const organizationId = deps.scope.organizationId;
  const [installations, holders] = await Promise.all([
    deps.db.codeHostInstallation.findMany({
      where: { organizationId, state: "linked", connection: { organizationId, kind: "github", state: { not: "revoked" } } },
      orderBy: [{ linkedAt: "asc" }, { id: "asc" }],
      select: { id: true, installationId: true, accountId: true, accountLogin: true, accountKind: true, linkedAt: true, connection: { select: { id: true, slug: true } } },
    }),
    deps.db.connection.findMany({
      where: { organizationId, kind: "github_issues", state: { not: "revoked" } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, externalWorkspaceId: true, externalWorkspaceKey: true, codeHostInstallationId: true },
    }),
  ]);
  return {
    ok: true,
    installations: installations.map((row) => {
      const holder = holders.find((connection) => connection.codeHostInstallationId === row.id || (row.accountId !== null && connection.externalWorkspaceId === row.accountId));
      return {
        id: row.id,
        installationId: row.installationId,
        account: { id: row.accountId, login: row.accountLogin, kind: row.accountKind },
        app: { connectionId: connectionIdSchema.parse(row.connection.id), slug: row.connection.slug },
        heldBy: holder === undefined ? null : { id: connectionIdSchema.parse(holder.id), name: holder.name ?? defaultConnectionName("github_issues", holder.externalWorkspaceKey) },
        linkedAt: row.linkedAt.getTime(),
      };
    }),
  };
};

// ---------- connecting ----------

export const connectGitHubIssuesInputSchema = z.strictObject({
  /** The linked installation's ostra ID (`ConnectableInstallation.id`). */
  installationId: z.uuid(),
  /** What boards and tickets call it; `<login> Issues` without it. */
  name: connectionNameSchema.optional(),
});
export type ConnectGitHubIssuesInput = z.infer<typeof connectGitHubIssuesInputSchema>;

export type ConnectGitHubIssuesResult =
  | {
      readonly ok: true;
      readonly connectionId: ConnectionId;
      readonly name: string;
      readonly state: "active" | "pending";
      readonly access: GitHubIssuesAccessState;
      readonly missing: readonly GitHubIssuesAccessGap[];
      readonly mode: "webhooks" | "polling";
      /** The boards a revoked connection of the same account had, now this one's. */
      readonly resumedBoards: number;
    }
  | Failure<"forbidden" | "invalid-name" | "name-taken" | "no-installation" | "installation-removed" | "unreachable">
  /** Another connection of the organization holds the account: the panel names it. */
  | (Failure<"site-taken"> & { readonly holder: ConnectionHolder });

const accountTaken = (login: string, holder: ConnectionHolder): Failure<"site-taken"> & { readonly holder: ConnectionHolder } => ({
  ok: false,
  error: "site-taken",
  message: `${login}'s issues are already connected, as ${holder.name}.`,
  holder,
});

/** One of the organization's linked installations, on a GitHub App connection that isn't revoked. */
const linkedInstallationOf = (db: Pick<Tx, "codeHostInstallation">, organizationId: OrganizationId, id: string) =>
  db.codeHostInstallation.findFirst({
    where: { id, organizationId, state: "linked", connection: { organizationId, kind: "github", state: { not: "revoked" } } },
    select: { id: true, installationId: true, accountId: true, accountLogin: true, connectionId: true },
  });

/**
 * `trackers.create({ kind: "github_issues", installationId, name })` (F-154/c1, c2): reads the
 * installation's access, then, in one transaction, refuses an account another connection holds
 * (naming it) and makes the row: `active` with Issues write (audited `tracker.connected`, resuming a
 * revoked connection's paused boards of the same account), else `pending` with what's missing. No
 * secret is stored: the row names its installation, whose App's key mints every token.
 */
export const connectGitHubIssues = async (deps: GitHubIssuesConnectionDeps, input: ConnectGitHubIssuesInput): Promise<ConnectGitHubIssuesResult> => {
  const denied = trackerAdminOnly(deps.scope);
  if (denied !== null) return denied;
  const organizationId = deps.scope.organizationId;
  const named = input.name === undefined ? null : connectionNameSchema.safeParse(input.name);
  if (named?.success === false) {
    return refuse("invalid-name", "A connection's name is 1 to 60 characters");
  }
  const installation = await linkedInstallationOf(deps.db, organizationId, input.installationId);
  if (installation === null) {
    return refuse("no-installation", "No such linked installation of the organization's GitHub App");
  }
  // A held account is refused before GitHub is asked anything.
  const heldFirst = installation.accountId === null ? null : await siteTakenBy(deps.db, organizationId, "github_issues", installation.accountId);
  if (heldFirst !== null) {
    return accountTaken(installation.accountLogin, heldFirst);
  }
  const read = await deps.githubIssues.readAccess({ organizationId, appConnectionId: connectionIdSchema.parse(installation.connectionId), installationId: installation.installationId });
  switch (read.kind) {
    case "read":
      break;
    case "removed":
      return refuse("installation-removed", "GitHub has no such installation any more: install the App on the account again");
    case "unreachable":
      return refuse("unreachable", "GitHub didn't answer. Try again in a minute");
    default:
      return read satisfies never;
  }
  const now = deps.clock.now();
  const active = grantsWrite(read);
  try {
    return await deps.db.$transaction(async (tx): Promise<ConnectGitHubIssuesResult> => {
      const holder = await siteTakenBy(tx, organizationId, "github_issues", read.account.id);
      if (holder !== null) {
        return accountTaken(read.account.login, holder);
      }
      const name = named?.data ?? (await freeConnectionName(tx, organizationId, defaultConnectionName("github_issues", read.account.login)));
      const taken = await nameTakenBy(tx, organizationId, name);
      if (taken !== null) {
        return refuse("name-taken", `Another connection is already called ${taken.name}. Pick another name`);
      }
      const created = await tx.connection.create({
        data: {
          organizationId,
          kind: "github_issues",
          name,
          // Unique under (organization, kind, app): the installation's ID, given back once revoked.
          appId: installation.installationId,
          state: active ? "active" : "pending",
          credentialKind: "github_installation",
          codeHostInstallationId: installation.id,
          createdByMemberId: deps.scope.memberId,
          ...(active ? { activatedAt: new Date(now) } : {}),
          ...readColumns(read, now),
        },
        select: { id: true },
      });
      const connectionId = connectionIdSchema.parse(created.id);
      // The account's ID, as GitHub gave it, fills an older installation row's.
      if (installation.accountId === null) {
        await tx.codeHostInstallation.update({ where: { id: installation.id }, data: { accountId: read.account.id } });
      }
      await deps.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: memberActor(deps.scope),
        action: "tracker.connection-created",
        entity: "connection",
        entityId: connectionId,
        data: { kind: "github_issues", mode: read.mode, state: active ? "active" : "pending" },
      });
      let resumedBoards = 0;
      if (active) {
        resumedBoards = (await resumeBoardsInTx({ tx, audit: deps.audit, notices: deps.notices }, { organizationId, connectionId, actor: memberActor(deps.scope) })).boards;
        await deps.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: memberActor(deps.scope),
          action: "tracker.connected",
          entity: "connection",
          entityId: connectionId,
          data: { kind: "github_issues", mode: read.mode, resumedBoards },
        });
      }
      await emitConnectionChangedInTx({ tx, notices: deps.notices }, organizationId, connectionId);
      return {
        ok: true,
        connectionId,
        name,
        state: active ? "active" : "pending",
        access: active ? "ready" : "needs-issues-access",
        missing: read.missing,
        mode: read.mode,
        resumedBoards,
      };
    });
  } catch (error) {
    // Another admin connected the same account a moment earlier: the per-account index refused it.
    if (isUniqueViolation(error)) {
      const holder = await siteTakenBy(deps.db, organizationId, "github_issues", read.account.id);
      if (holder !== null) {
        return accountTaken(read.account.login, holder);
      }
    }
    throw error;
  }
};

// ---------- what a read does to a connection ----------

/** What a read did to one connection: activated it, failed it, or kept its state. */
export type AccessApplied = "activated" | "failed" | "unchanged";

type IssuesRow = {
  readonly id: string;
  readonly organizationId: string;
  readonly state: DbEnum.ConnectionState;
  readonly activatedAt: Date | null;
  readonly failedReason: string | null;
  readonly resumedIntoId: string | null;
};

const issuesRowSelect = { id: true, organizationId: true, state: true, activatedAt: true, failedReason: true, resumedIntoId: true } as const;

/**
 * Keeps a read on a GitHub Issues row and moves it by its lifecycle, in the caller's transaction:
 * Issues write on an installation that isn't suspended activates a pending or failed one (audited
 * `tracker.access-granted` and `tracker.connected`, resuming paused boards of the same account);
 * without it, an active one fails (`issues-access-lost`, or `installation-suspended`); `removed`
 * fails it (`installation-removed`). A pending one without write stays pending with what's missing.
 */
const applyReadInTx = async (
  deps: { readonly tx: Tx } & Pick<Ports, "audit" | "notices" | "clock">,
  row: IssuesRow,
  read: Exclude<GitHubIssuesAccessRead, { readonly kind: "unreachable" }>,
  actor: AuditInput["actor"],
): Promise<AccessApplied> => {
  const { tx } = deps;
  const organizationId = organizationIdSchema.parse(row.organizationId);
  const connectionId = connectionIdSchema.parse(row.id);
  if (read.kind === "removed") {
    return (await failConnection({ tx, audit: deps.audit, notices: deps.notices }, { organizationId, connectionId, reason: "installation-removed", actor })) ? "failed" : "unchanged";
  }
  const now = deps.clock.now();
  await tx.connection.updateMany({ where: { id: row.id, organizationId: row.organizationId, state: row.state }, data: readColumns(read, now) });
  if (!grantsWrite(read)) {
    if (row.state !== "active") {
      await emitConnectionChangedInTx({ tx, notices: deps.notices }, organizationId, connectionId);
      return "unchanged";
    }
    const reason = read.suspended ? "installation-suspended" : "issues-access-lost";
    const failed = await failConnection({ tx, audit: deps.audit, notices: deps.notices }, { organizationId, connectionId, reason, actor });
    if (failed) {
      await deps.audit.recordInTx(tx, { organizationId, projectId: null, actor, action: "tracker.access-lost", entity: "connection", entityId: connectionId, data: { reason } });
    }
    return failed ? "failed" : "unchanged";
  }
  const moved = transitionTrackerConnection(trackerConnectionLifecycleOf(row), { type: "activate", at: now });
  if (!moved.ok) {
    await emitConnectionChangedInTx({ tx, notices: deps.notices }, organizationId, connectionId);
    return "unchanged";
  }
  const updated = await tx.connection.updateMany({
    where: { id: row.id, organizationId: row.organizationId, state: row.state },
    data: { state: "active", failedReason: null, activatedAt: new Date(now) },
  });
  if (updated.count !== 1) {
    return "unchanged";
  }
  const resumed = await resumeBoardsInTx({ tx, audit: deps.audit, notices: deps.notices }, { organizationId, connectionId, actor });
  await deps.audit.recordInTx(tx, { organizationId, projectId: null, actor, action: "tracker.access-granted", entity: "connection", entityId: connectionId, data: { from: row.state } });
  await deps.audit.recordInTx(tx, {
    organizationId,
    projectId: null,
    actor,
    action: "tracker.connected",
    entity: "connection",
    entityId: connectionId,
    data: { kind: "github_issues", mode: read.mode, resumedBoards: resumed.boards },
  });
  await emitConnectionChangedInTx({ tx, notices: deps.notices }, organizationId, connectionId);
  return "activated";
};

/** A GitHub Issues row of the organization that isn't revoked, with its installation. */
const issuesRowOf = (db: Pick<Tx, "connection">, organizationId: OrganizationId, connectionId: ConnectionId) =>
  db.connection.findFirst({
    where: { id: connectionId, organizationId, kind: "github_issues", state: { not: "revoked" } },
    select: { ...issuesRowSelect, codeHostInstallation: { select: { installationId: true, state: true, connectionId: true } } },
  });

// ---------- Check again ----------

export const githubIssuesConnectionInputSchema = z.strictObject({ connectionId: connectionIdSchema });
export type GitHubIssuesConnectionInput = z.infer<typeof githubIssuesConnectionInputSchema>;

export type RecheckGitHubIssuesAccessResult = UseCaseResult<
  {
    readonly connectionId: ConnectionId;
    readonly state: "active" | "pending" | "failed";
    readonly applied: AccessApplied;
    readonly missing: readonly GitHubIssuesAccessGap[];
  },
  "forbidden" | "no-connection" | "github-not-connected" | "unreachable"
>;

/**
 * Check again (`trackers.githubIssues.recheck`, F-154/c2): reads the installation's access again and
 * keeps it; a pending or failed connection that now has Issues write turns active in one
 * transaction, and an active one that lost it fails. A connection whose installation was removed,
 * or whose App's connection isn't there, is `github-not-connected`.
 */
export const recheckGitHubIssuesAccess = async (deps: GitHubIssuesConnectionDeps, input: GitHubIssuesConnectionInput): Promise<RecheckGitHubIssuesAccessResult> => {
  const denied = trackerAdminOnly(deps.scope);
  if (denied !== null) return denied;
  const organizationId = deps.scope.organizationId;
  const row = await issuesRowOf(deps.db, organizationId, input.connectionId);
  if (row === null) {
    return refuse("no-connection", "No such GitHub Issues connection");
  }
  const installation = row.codeHostInstallation;
  if (installation?.state !== "linked") {
    return refuse("github-not-connected", "The installation this connection reads through isn't linked any more");
  }
  const app = await deps.db.connection.findFirst({ where: { id: installation.connectionId, organizationId, kind: "github" }, select: { state: true } });
  if (app?.state !== "active") {
    return refuse("github-not-connected", "The organization's GitHub App isn't connected");
  }
  const read = await deps.githubIssues.readAccess({ organizationId, appConnectionId: connectionIdSchema.parse(installation.connectionId), installationId: installation.installationId });
  if (read.kind === "unreachable") {
    return refuse("unreachable", "GitHub didn't answer. Try again in a minute");
  }
  const applied = await deps.db.$transaction((tx) => applyReadInTx({ tx, audit: deps.audit, notices: deps.notices, clock: deps.clock }, row, read, memberActor(deps.scope)));
  const after = await deps.db.connection.findFirstOrThrow({ where: { id: row.id, organizationId }, select: { state: true } });
  return {
    ok: true,
    connectionId: input.connectionId,
    state: after.state === "revoked" ? "failed" : after.state,
    applied,
    missing: read.kind === "read" ? read.missing : [],
  };
};

/**
 * Core's answer to GitHub refusing a GitHub Issues call with a 403 (F-154/c2): the installation's
 * access is read again and applied as the system. A connection that lost Issues write fails
 * (`issues-access-lost`, or `installation-suspended`), its boards pausing; a removed or unlinked
 * installation fails it (`installation-removed`), and the App's connection gone (`github-disconnected`).
 * One that still has write is unchanged: the refusal was about something else, and the job retries.
 */
export const reReadGitHubIssuesAccess = async (
  deps: Pick<GitHubIssuesConnectionDeps, "db" | "githubIssues" | "audit" | "notices" | "clock">,
  input: { readonly organizationId: OrganizationId; readonly connectionId: ConnectionId },
): Promise<AccessApplied> => {
  const row = await issuesRowOf(deps.db, input.organizationId, input.connectionId);
  if (row === null) {
    return "unchanged";
  }
  const system: AuditInput["actor"] = { kind: "system", id: null };
  const failWith = (reason: GitHubIssuesFailureReason): Promise<AccessApplied> =>
    deps.db.$transaction(async (tx) =>
      (await failGitHubIssuesConnection({ tx, audit: deps.audit, notices: deps.notices }, { organizationId: input.organizationId, connectionId: input.connectionId, reason, actor: system }))
        ? "failed"
        : "unchanged",
    );
  const installation = row.codeHostInstallation;
  if (installation?.state !== "linked") {
    return failWith("installation-removed");
  }
  const app = await deps.db.connection.findFirst({ where: { id: installation.connectionId, organizationId: input.organizationId, kind: "github" }, select: { state: true } });
  if (app?.state !== "active") {
    return failWith("github-disconnected");
  }
  const read = await deps.githubIssues.readAccess({ organizationId: input.organizationId, appConnectionId: connectionIdSchema.parse(installation.connectionId), installationId: installation.installationId });
  if (read.kind === "unreachable") {
    // GitHub refused the call and doesn't answer the read: the 403 stands.
    return failWith("issues-access-lost");
  }
  return deps.db.$transaction((tx) => applyReadInTx({ tx, audit: deps.audit, notices: deps.notices, clock: deps.clock }, row, read, system));
};

// ---------- the App's installation events (core) ----------

/** The `installation` actions that change a GitHub Issues connection (ADR 0076 section 1). */
export const installationEventActions = ["new_permissions_accepted", "deleted", "suspend", "unsuspend"] as const;
export type InstallationEventAction = (typeof installationEventActions)[number];

export type InstallationEventResult = {
  /** Each GitHub Issues connection of the organization on that installation, and what the event did. */
  readonly connections: readonly { readonly connectionId: ConnectionId; readonly applied: AccessApplied }[];
};

/**
 * Applies an `installation` delivery of the App's webhook to the GitHub Issues connections reading
 * through that installation (core's `github` job, after the code host's handling): `deleted` fails
 * them (`installation-removed`) and `suspend` (`installation-suspended`), pausing their boards;
 * `new_permissions_accepted` and `unsuspend` read the access again and activate what now has
 * Issues write. A delivery for an installation with no GitHub Issues connection changes nothing.
 */
export const applyInstallationEvent = async (
  deps: Pick<GitHubIssuesConnectionDeps, "db" | "githubIssues" | "audit" | "notices" | "clock">,
  input: { readonly organizationId: OrganizationId; readonly appConnectionId: ConnectionId; readonly installationId: string; readonly action: InstallationEventAction },
): Promise<InstallationEventResult> => {
  const rows = await deps.db.connection.findMany({
    where: {
      organizationId: input.organizationId,
      kind: "github_issues",
      state: { not: "revoked" },
      codeHostInstallation: { organizationId: input.organizationId, connectionId: input.appConnectionId, installationId: input.installationId },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: issuesRowSelect,
  });
  if (rows.length === 0) {
    return { connections: [] };
  }
  const system: AuditInput["actor"] = { kind: "system", id: null };
  const ports = { audit: deps.audit, notices: deps.notices, clock: deps.clock };
  const results: { readonly connectionId: ConnectionId; readonly applied: AccessApplied }[] = [];
  switch (input.action) {
    case "deleted":
    case "suspend": {
      const reason = input.action === "deleted" ? "installation-removed" : "installation-suspended";
      for (const row of rows) {
        const connectionId = connectionIdSchema.parse(row.id);
        const failed = await deps.db.$transaction(async (tx) => {
          const moved = await failConnection({ tx, audit: deps.audit, notices: deps.notices }, { organizationId: input.organizationId, connectionId, reason, actor: system });
          if (moved) {
            await deps.audit.recordInTx(tx, { organizationId: input.organizationId, projectId: null, actor: system, action: "tracker.access-lost", entity: "connection", entityId: connectionId, data: { reason } });
          }
          return moved;
        });
        results.push({ connectionId, applied: failed ? "failed" : "unchanged" });
      }
      return { connections: results };
    }
    case "new_permissions_accepted":
    case "unsuspend": {
      const read = await deps.githubIssues.readAccess({ organizationId: input.organizationId, appConnectionId: input.appConnectionId, installationId: input.installationId });
      for (const row of rows) {
        const connectionId = connectionIdSchema.parse(row.id);
        if (read.kind === "unreachable") {
          results.push({ connectionId, applied: "unchanged" });
          continue;
        }
        results.push({ connectionId, applied: await deps.db.$transaction((tx) => applyReadInTx({ tx, ...ports }, row, read, system)) });
      }
      return { connections: results };
    }
    default:
      return input.action satisfies never;
  }
};

// ---------- failing, disconnecting ----------

/** Why a GitHub Issues connection fails on its own (ADR 0076 section 1). */
export type GitHubIssuesFailureReason = "issues-access-lost" | "installation-removed" | "installation-suspended" | "github-disconnected";

/**
 * Fails an active GitHub Issues connection, in the caller's transaction: core's answer to a 403 that
 * names the Issues permission (`issues-access-lost`), or the App's connection disconnected
 * (`github-disconnected`). Audited `tracker.failed` and `tracker.access-lost`; its boards pause by
 * derivation. `false` when it didn't move (it wasn't active, or isn't a GitHub Issues connection).
 */
export const failGitHubIssuesConnection = async (
  deps: { readonly tx: Tx } & Pick<Ports, "audit" | "notices">,
  input: { readonly organizationId: OrganizationId; readonly connectionId: ConnectionId; readonly reason: GitHubIssuesFailureReason; readonly actor?: AuditInput["actor"] },
): Promise<boolean> => {
  const row = await deps.tx.connection.findFirst({ where: { id: input.connectionId, organizationId: input.organizationId, kind: "github_issues" }, select: { id: true } });
  if (row === null) {
    return false;
  }
  const actor = input.actor ?? { kind: "system", id: null };
  const failed = await failConnection(deps, { organizationId: input.organizationId, connectionId: input.connectionId, reason: input.reason, actor });
  if (failed) {
    await deps.audit.recordInTx(deps.tx, {
      organizationId: input.organizationId,
      projectId: null,
      actor,
      action: "tracker.access-lost",
      entity: "connection",
      entityId: input.connectionId,
      data: { reason: input.reason },
    });
  }
  return failed;
};

export type DisconnectGitHubIssuesResult = UseCaseResult<{ readonly connectionId: ConnectionId; readonly pausedBoards: number }, "forbidden" | "no-connection">;

/**
 * Disconnects a GitHub Issues connection (`disconnectTracker` for it; ADR 0071, ADR 0076 section 2):
 * `revoked`, its `appId` given back. Nothing changes on GitHub, where the App and its permissions
 * stay for the code host, and no secret is deleted, as it holds none. Its boards pause; connecting
 * the same account again resumes them.
 */
export const disconnectGitHubIssues = async (
  deps: Pick<GitHubIssuesConnectionDeps, "db" | "scope" | "audit" | "notices" | "clock">,
  input: GitHubIssuesConnectionInput,
): Promise<DisconnectGitHubIssuesResult> => {
  const denied = trackerAdminOnly(deps.scope);
  if (denied !== null) return denied;
  const organizationId = deps.scope.organizationId;
  const row = await issuesRowOf(deps.db, organizationId, input.connectionId);
  if (row === null) {
    return refuse("no-connection", "No such GitHub Issues connection");
  }
  const revoked = await deps.db.$transaction((tx) =>
    revokeConnectionInTx({ tx, audit: deps.audit, notices: deps.notices, clock: deps.clock }, {
      organizationId,
      connectionId: input.connectionId,
      kind: "github_issues",
      actor: memberActor(deps.scope),
      data: { revokedAtTracker: false },
    }),
  );
  return { ok: true, connectionId: input.connectionId, pausedBoards: revoked.pausedBoards };
};
