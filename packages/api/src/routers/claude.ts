import { claudeLimitWindowFromDb, claudeUsageStatusFromDb } from "@ostra/db";
import {
  claudeSubscriptionStateOf,
  disconnectSubscription,
  finishClaudeSignIn,
  memberSubscriptionsOnInTx,
  ostraShareOfWindow,
  pasteClaudeToken,
  previewDisconnect,
  renameSubscription,
  reorderSubscriptions,
  setSubscriptionUseFor,
  startClaudeSignIn,
  visibleProjects,
} from "@ostra/domain";
import type { ClaudeSubscriptionDeps, MemberScope } from "@ostra/domain";
import { claudeSubscriptionIdSchema, organizationIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { fixedWindowLimiter } from "../services/rate-limit.ts";
import type { ApiDeps } from "../trpc/context.ts";
import { adminProcedure, router, unwrap } from "../trpc/init.ts";
import { shortKeyOf } from "./task-follow-up.ts";

// Account › Claude (milestone 12, F-018/c6, c7, c11; spec section 5.8; ticket 12): the signed-in
// member's own Claude subscriptions. Every procedure is about the caller and takes no member ID:
// another member's subscription, by ID or otherwise, is not found, an admin's call included. A
// name, an email, a plan, a figure, an end, a limit or the number of a member's subscriptions
// reaches nobody else. A token, a code and a verifier are in no output, no error and no log line;
// each text input is bounded and never echoed.

/** The longest pasted code or token taken: anything past it is refused before it's read. */
export const CLAUDE_TEXT_INPUT_MAX = 64 * 1024;

/**
 * Sign-in starts, finishes and pastes: at most this many per member per window, as on the other
 * credential inputs. Each replica counts on its own.
 */
const CONNECT_TRIES = 20;
const CONNECT_WINDOW_MS = 10 * 60 * 1000;
const connectTries = fixedWindowLimiter({ limit: CONNECT_TRIES, windowMs: CONNECT_WINDOW_MS });
const TOO_MANY = "Too many tries to connect Claude: wait a few minutes, then try again.";

const throttle = (deps: ApiDeps, scope: MemberScope): void => {
  if (!connectTries.allow(`${scope.organizationId}:${scope.memberId}`, deps.ports.clock.now())) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: TOO_MANY });
  }
};

const subscriptionDeps = (deps: ApiDeps, scope: MemberScope): ClaudeSubscriptionDeps => ({
  db: deps.db,
  scope,
  kit: deps.claude,
  adapters: { secretStore: deps.ports.adapters.secretStore },
  audit: deps.ports.audit,
  notices: deps.ports.notices,
  clock: deps.ports.clock,
  outbox: deps.ports.outbox,
  jobs: deps.ports.jobs,
});

const subscriptionInput = z.strictObject({ subscriptionId: claudeSubscriptionIdSchema });

const useForSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all-projects") }),
  z.strictObject({ kind: z.literal("chosen-projects"), projectIds: z.array(projectIdSchema).max(500) }),
]);

/** A subscription's state for its row: ready, at its limit until a time, ending soon, or ended. */
const rowStateOf = (
  row: { readonly expiresAt: Date; readonly endedAt: Date | null; readonly endedReason: "expired" | "refused" | null; readonly limitedUntil: Date | null; readonly limitWindow: keyof typeof claudeLimitWindowFromDb | null },
  now: number,
) => {
  const lifecycle = claudeSubscriptionStateOf(row, now);
  switch (lifecycle.state) {
    case "ended":
      return { kind: "ended" as const, reason: lifecycle.reason, endedAt: lifecycle.endedAt };
    case "ending":
    case "connected":
      if (row.limitedUntil !== null && row.limitedUntil.getTime() > now) {
        return { kind: "limited" as const, until: row.limitedUntil.getTime(), window: row.limitWindow === null ? ("other" as const) : claudeLimitWindowFromDb[row.limitWindow] };
      }
      return lifecycle.state === "ending" ? { kind: "ending" as const, endsAt: lifecycle.expiresAt } : { kind: "ready" as const };
    default:
      return lifecycle satisfies never;
  }
};

const projectAccessOf = (project: { readonly id: string; readonly organizationId: string; readonly access: "open" | "restricted" }) => ({
  id: projectIdSchema.parse(project.id),
  organizationId: organizationIdSchema.parse(project.organizationId),
  access: project.access,
});

const windowOf = (used: number | null, resetAt: Date | null) => (used === null ? null : { used, resetAt: resetAt?.getTime() ?? null });

const disconnectRouter = router({
  /** Who uses it, and where each task goes without it (the next subscription, or a wait), for the dialog. */
  preview: adminProcedure.input(subscriptionInput).query(async ({ ctx, input }) => {
    const { db } = ctx.deps;
    const scope = ctx.scope;
    const preview = unwrap(await previewDisconnect(subscriptionDeps(ctx.deps, scope), input), { "not-found": "NOT_FOUND" });
    const named = new Map(
      (await db.task.findMany({ where: { id: { in: preview.tasks.map((task) => task.taskId) }, organizationId: scope.organizationId }, select: { id: true, title: true, ticketKey: true } })).map((task) => [
        task.id,
        { title: task.title, key: task.ticketKey ?? shortKeyOf(task.id) },
      ]),
    );
    const names = new Map(
      (await db.claudeSubscription.findMany({ where: { organizationId: scope.organizationId }, select: { id: true, name: true } })).map((row) => [row.id, row.name]),
    );
    return {
      tasks: preview.tasks.map((task) => ({
        taskId: task.taskId,
        projectId: task.projectId,
        title: named.get(task.taskId)?.title ?? "",
        // The dialog names each task by its key, as the task list does (`CALC-204`).
        key: named.get(task.taskId)?.key ?? shortKeyOf(task.taskId),
        next: task.next.kind === "subscription" ? { ...task.next, name: names.get(task.next.subscriptionId) ?? "" } : task.next,
      })),
    };
  }),
  /** Disconnects it: the token leaves the store, its tasks move on (or wait), and a pin on it is cleared. */
  confirm: adminProcedure.input(subscriptionInput).mutation(async ({ ctx, input }) => {
    unwrap(await disconnectSubscription(subscriptionDeps(ctx.deps, ctx.scope), input), { "not-found": "NOT_FOUND", "invalid-input": "BAD_REQUEST" });
    return { disconnected: true as const };
  }),
});

const signInRouter = router({
  /** Starts Sign in with Claude (or Renew of an org subscription): the authorize page's address, for ten minutes. */
  start: adminProcedure.input(z.strictObject({ renews: claudeSubscriptionIdSchema.nullable() })).mutation(async ({ ctx, input }) => {
    throttle(ctx.deps, ctx.scope);
    const started = unwrap(await startClaudeSignIn(subscriptionDeps(ctx.deps, ctx.scope), { authSessionId: ctx.user.sessionId, renews: input.renews }), {
      "not-found": "NOT_FOUND",
      "secret-store": "SERVICE_UNAVAILABLE",
    });
    return { signInId: started.signInId, url: started.url, expiresAt: started.expiresAt };
  }),
  /** Finishes it with the pasted `code#state`: a new org subscription, or the renewed one. */
  finish: adminProcedure.input(z.strictObject({ pasted: z.string().max(CLAUDE_TEXT_INPUT_MAX) })).mutation(async ({ ctx, input }) => {
    throttle(ctx.deps, ctx.scope);
    const finished = unwrap(await finishClaudeSignIn(subscriptionDeps(ctx.deps, ctx.scope), { authSessionId: ctx.user.sessionId, pasted: input.pasted }), {
      malformed: "BAD_REQUEST",
      "unknown-state": "BAD_REQUEST",
      used: "CONFLICT",
      expired: "BAD_REQUEST",
      "code-refused": "BAD_GATEWAY",
      unreachable: "BAD_GATEWAY",
      "duplicate-account": "CONFLICT",
      "other-account": "CONFLICT",
      "not-found": "NOT_FOUND",
      "secret-store": "SERVICE_UNAVAILABLE",
    });
    return { subscriptionId: finished.subscriptionId, renewed: finished.renewed };
  }),
});

export const claudeRouter = router({
  /**
   * The organization's shared subscriptions in failover order, each with its state, Use for,
   * figures, limit and ostra's share of its weekly window; the organization's switch and its name.
   * Never a token.
   */
  list: adminProcedure.query(async ({ ctx }) => {
    const { db, ports } = ctx.deps;
    const scope = ctx.scope;
    const now = ports.clock.now();
    const [rows, organization, switchOn] = await Promise.all([
      db.claudeSubscription.findMany({
        where: { organizationId: scope.organizationId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        include: { projects: { select: { project: { select: { id: true, organizationId: true, name: true, access: true } } } } },
      }),
      db.organization.findUniqueOrThrow({ where: { id: scope.organizationId }, select: { name: true } }),
      memberSubscriptionsOnInTx(db, scope.organizationId),
    ]);
    const parsedRows = rows.map((row) => ({ row, subscriptionId: claudeSubscriptionIdSchema.parse(row.id) }));
    const shares = await Promise.all(
      parsedRows.map(({ subscriptionId }) =>
        ostraShareOfWindow(db, { organizationId: scope.organizationId, memberId: scope.memberId, subscriptionId, now }),
      ),
    );
    // The tasks it paid are the caller's own; one in a project they can no longer open stays in the sums, unnamed.
    const topTaskIds = [...new Set(shares.flatMap((share) => (share?.top ?? []).map((task) => task.taskId)))];
    const topTasks =
      topTaskIds.length === 0
        ? []
        : await db.task.findMany({
            where: { id: { in: topTaskIds }, organizationId: scope.organizationId },
            select: { id: true, title: true, project: { select: { id: true, organizationId: true, access: true } } },
          });
    const topTitles = new Map(
      topTasks.filter((task) => visibleProjects(scope, [projectAccessOf(task.project)]).length === 1).map((task) => [task.id, task.title] as const),
    );
    const subscriptions = parsedRows.map(({ row, subscriptionId }, index) => {
      const share = shares[index] ?? null;
      return {
        id: subscriptionId,
        name: row.name,
        method: row.method === "sign_in" ? ("sign-in" as const) : ("pasted" as const),
        email: row.accountEmail,
        plan: row.plan,
        connectedAt: row.connectedAt.getTime(),
        expiresAt: row.expiresAt.getTime(),
        state: rowStateOf(row, now),
        useFor:
          row.useFor === "all_projects"
            ? { kind: "all-projects" as const }
            : {
                kind: "chosen-projects" as const,
                // Only the projects the caller can open now: one they've lost stays chosen, unnamed.
                projects: visibleProjects(
                  scope,
                  row.projects.map((entry) => ({ ...projectAccessOf(entry.project), name: entry.project.name })),
                ).map((project) => ({ id: project.id, name: project.name })),
              },
        figures:
          row.usageAt === null
            ? null
            : {
                fiveHour: windowOf(row.fiveHourUsed, row.fiveHourResetAt),
                sevenDay: windowOf(row.sevenDayUsed, row.sevenDayResetAt),
                status: row.usageStatus === null ? null : claudeUsageStatusFromDb[row.usageStatus],
                overageInUse: row.overageInUse,
                at: row.usageAt.getTime(),
              },
        limit:
          row.limitedUntil === null || row.limitedUntil.getTime() <= now
            ? null
            : { until: row.limitedUntil.getTime(), window: row.limitWindow === null ? ("other" as const) : claudeLimitWindowFromDb[row.limitWindow] },
        share:
          share === null
            ? null
            : {
                since: share.since,
                turns: share.turns,
                tokens: share.tokens,
                tasks: share.tasks,
                top: share.top.flatMap((task) => {
                  const title = topTitles.get(task.taskId);
                  return title === undefined ? [] : [{ taskId: taskIdSchema.parse(task.taskId), projectId: task.projectId, title, turns: task.turns, tokens: task.tokens }];
                }),
              },
      };
    });
    return { subscriptions, switchOn, organizationName: organization.name };
  }),
  signIn: signInRouter,
  /** Connects a pasted `claude setup-token` token: checked by Claude's profile read, kept a year. */
  paste: adminProcedure.input(z.strictObject({ token: z.string().max(CLAUDE_TEXT_INPUT_MAX) })).mutation(async ({ ctx, input }) => {
    throttle(ctx.deps, ctx.scope);
    const pasted = unwrap(await pasteClaudeToken(subscriptionDeps(ctx.deps, ctx.scope), { token: input.token }), {
      "not-a-token": "BAD_REQUEST",
      "token-refused": "BAD_GATEWAY",
      unreachable: "BAD_GATEWAY",
      "duplicate-account": "CONFLICT",
      "other-account": "CONFLICT",
      "not-found": "NOT_FOUND",
      "secret-store": "SERVICE_UNAVAILABLE",
    });
    return { subscriptionId: pasted.subscriptionId, expiresAt: pasted.expiresAt, planKnown: pasted.planKnown };
  }),
  rename: adminProcedure.input(z.strictObject({ subscriptionId: claudeSubscriptionIdSchema, name: z.string().max(200) })).mutation(async ({ ctx, input }) => {
    unwrap(await renameSubscription(subscriptionDeps(ctx.deps, ctx.scope), input), { "not-found": "NOT_FOUND", "invalid-input": "BAD_REQUEST" });
    return { renamed: true as const };
  }),
  /** The whole list in its new order: every one of the organization's subscriptions once. */
  reorder: adminProcedure.input(z.strictObject({ subscriptionIds: z.array(claudeSubscriptionIdSchema).max(100) })).mutation(async ({ ctx, input }) => {
    unwrap(await reorderSubscriptions(subscriptionDeps(ctx.deps, ctx.scope), input), { "not-found": "NOT_FOUND", "invalid-input": "BAD_REQUEST" });
    return { reordered: true as const };
  }),
  /** All projects, or chosen projects. */
  useFor: adminProcedure.input(z.strictObject({ subscriptionId: claudeSubscriptionIdSchema, useFor: useForSchema })).mutation(async ({ ctx, input }) => {
    unwrap(await setSubscriptionUseFor(subscriptionDeps(ctx.deps, ctx.scope), input), { "not-found": "NOT_FOUND", "invalid-input": "BAD_REQUEST" });
    return { saved: true as const };
  }),
  disconnect: disconnectRouter,
});
