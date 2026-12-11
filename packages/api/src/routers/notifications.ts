import {
  budgetMonthBounds,
  budgetMonthOf,
  budgetNoticeIdOfKey,
  budgetPercent,
  choosableNotificationKinds,
  defaultChoice,
  defaultConnectionName,
  isTrackerKind,
  markNotificationRead,
  monthSpendInTx,
  notificationChannels,
  notificationKinds,
  previewSharesOfMember,
  saveNotificationPreferences,
  trackerKinds,
} from "@ostra/domain";
import type { Prisma } from "@ostra/db";
import { notificationIdSchema, projectIdSchema, slackInstallationIdSchema } from "@ostra/protocol";
import { z } from "zod";

import { loadEmailRow, viewEmail } from "../services/email.ts";
import { memberProcedure, router, unwrap } from "../trpc/init.ts";
import { boardProjectIds } from "./home-board.ts";
import { countOpenNeedsYou, countOpenNeedsYouByProject, listOpenNeedsYou, loadNeedsYouViews, openNeedsYouWhere } from "./needs-you-view.ts";
import type { NeedsYouView } from "./needs-you-view.ts";

// F-036, F-115 (tickets 36 and 37; ADR 0050): a member's notifications. `preferences` is their own
// choices of which moments reach them where; the rest of the router is the "Needs you" page's list
// and the sidebar's count. What is open is Home's rule (`openNeedsYouWhere`), never a notification's
// own state, so the page, its count, the sidebar and Home can't disagree.

const kindSchema = z.enum(notificationKinds).exclude(["test"]);
const channelSchema = z.enum(notificationChannels);

const preferencesRouter = router({
  /**
   * The member's own choices for every moment and channel, with the default for those they never
   * changed, and what the page needs around them: whether mail is on for the install, the connected
   * tracker, the mail's delay, and when they last saved.
   */
  get: memberProcedure.query(async ({ ctx }) => {
    const { db, settings } = ctx.deps;
    const organizationId = ctx.scope.organizationId;
    const [saved, row, connections, instance, account, lastSaved, slackInstallations, slackLinks, slackIdentities] = await Promise.all([
      db.notificationPreference.findMany({ where: { memberId: ctx.scope.memberId, organizationId } }),
      loadEmailRow(db),
      db.connection.findMany({
        where: { organizationId, kind: { in: [...trackerKinds] }, state: "active" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { kind: true, name: true, externalWorkspaceName: true },
      }),
      db.instanceSetting.findUnique({ where: { id: "instance" }, select: { emailDelaySeconds: true } }),
      db.user.findUniqueOrThrow({ where: { id: ctx.user.userId }, select: { email: true } }),
      db.notificationPreference.aggregate({ where: { memberId: ctx.scope.memberId, organizationId }, _max: { updatedAt: true } }),
      db.slackInstallation.findMany({
        where: { organizationId, state: "active" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, teamId: true, teamName: true },
      }),
      db.slackLink.findMany({
        where: { organizationId, memberId: ctx.scope.memberId },
        select: { installationId: true, slackDisplayName: true },
      }),
      db.slackIdentity.findMany({
        where: { organizationId, memberId: ctx.scope.memberId, emailConfirmed: true },
        select: { installationId: true, slackTeamId: true },
      }),
    ]);
    const email = viewEmail(settings.email, row);
    // Milestone 11 (ADR 0071): each active connection by its kind and its name, never "the Linear".
    const trackers = connections.flatMap((connection) =>
      isTrackerKind(connection.kind) ? [{ kind: connection.kind, name: connection.name ?? defaultConnectionName(connection.kind, connection.externalWorkspaceName) }] : [],
    );
    const slackLinkByInstallation = new Map(slackLinks.map((link) => [link.installationId, link] as const));
    const slackWorkspaces = slackInstallations.map((installation) => {
      const link = slackLinkByInstallation.get(installation.id);
      const emailMatched =
        installation.teamId !== null &&
        slackIdentities.some(
          (identity) =>
            (identity.installationId === installation.id || identity.installationId === null) &&
            identity.slackTeamId === installation.teamId,
        );
      return {
        installationId: slackInstallationIdSchema.parse(installation.id),
        teamName: installation.teamName,
        linked: link !== undefined,
        emailMatched,
        slackDisplayName: link?.slackDisplayName ?? null,
      };
    });
    return {
      choices: choosableNotificationKinds.flatMap((kind) =>
        notificationChannels.map((channel) => {
          const choice = saved.find((candidate) => candidate.kind === kind && candidate.channel === channel);
          return {
            kind,
            channel,
            enabled: channel === "panel" ? true : (choice?.enabled ?? defaultChoice(kind, channel)),
            /** Whether the member changed it: the page shows the default marked as such otherwise. */
            saved: choice !== undefined,
            /** The panel is always on. */
            locked: channel === "panel",
            default: defaultChoice(kind, channel),
          };
        }),
      ),
      /** Whether the install sends mail. Off, the email column is shown disabled. */
      emailOn: email.provider !== "off" && email.ready,
      /** The member's own address, where mail would go. */
      emailAddress: account.email,
      /**
       * The first connected tracker by its kind, which the panel words (F-083), and its name, or
       * `null`: the ticket column then has nothing to comment on. `trackers` lists every one.
       */
      tracker: trackers[0] ?? null,
      /** Milestone 11: every active tracker connection, by kind and name: a ticket's comment goes to its own. */
      trackers,
      /** How long a needs-you mail waits, in seconds: the instance's saved delay, or the setting's. */
      emailDelaySeconds: instance?.emailDelaySeconds ?? settings.emailDelaySeconds,
      /** When the member last saved a choice, or `null` when they never have. */
      lastSavedAt: lastSaved._max.updatedAt?.getTime() ?? null,
      /** Whether the viewer can change the install's email (a link to its page). */
      isInstanceAdmin: ctx.user.instanceAdmin,
      /** Milestone 15 (F-057, ADR 0078): whether this organization has at least one active Slack workspace. */
      slackOn: slackInstallations.length > 0,
      /** Milestone 15 (F-057, F-168): the member's verified link / confirmed-email DM status per active Slack workspace. */
      slackWorkspaces,
    };
  }),

  /** Saves the member's choices. The panel's can't be turned off; another member's are never touched. */
  save: memberProcedure
    .input(z.strictObject({ choices: z.array(z.strictObject({ kind: kindSchema, channel: channelSchema, enabled: z.boolean() })).max(choosableNotificationKinds.length * notificationChannels.length) }))
    .mutation(async ({ ctx, input }) => {
      const { db, ports } = ctx.deps;
      const saved = await saveNotificationPreferences({ db, ...ports }, ctx.scope, { choices: input.choices });
      const result = unwrap(saved, { "panel-is-always-on": "BAD_REQUEST" });
      return { saved: result.saved };
    }),
});

/** The Open tab shows at most this many (it is a list that empties); Done pages by cursor. */
const OPEN_TAB_MAX = 200;
const DONE_PAGE = 50;

const doneCursor = z.string().regex(/^\d+:.+$/);

/** A member's notification as the list reads it: with their own deliveries that didn't go. */
const notificationInclude = {
  deliveries: { where: { error: { not: null }, state: { in: ["pending" as const, "failed" as const] } }, select: { channel: true, state: true, error: true, attempts: true } },
} satisfies Prisma.NotificationInclude;

type MemberNotification = Prisma.NotificationGetPayload<{ include: typeof notificationInclude }>;

/** A row of the list: the item as Home shows it, and the member's own notification of it, if one reached them. */
const rowOf = (view: NeedsYouView, notification: MemberNotification | undefined) => ({
  /** `null` when no notification of the item reached the member: nothing to mark read. */
  notificationId: notification === undefined ? null : notificationIdSchema.parse(notification.id),
  kind: notification?.kind ?? null,
  /** Read, or never reached the member (no notification: `undefined`, not `null`). */
  read: notification?.readAt !== null,
  readAt: notification?.readAt?.getTime() ?? null,
  state: view.state,
  createdAt: notification?.createdAt.getTime() ?? view.since,
  view,
  /** This member's deliveries that didn't go: the page says so under the row. */
  failedDeliveries: (notification?.deliveries ?? []).map((delivery) => ({ channel: delivery.channel, state: delivery.state, error: delivery.error ?? "", attempts: delivery.attempts })),
});

export const notificationsRouter = router({
  preferences: preferencesRouter,

  /**
   * The Needs you page's list (ticket 36). `open` is what waits on the member by Home's rule
   * (`listOpenNeedsYou`: the same rows, the same total), each with the member's own notification of
   * it when one reached them: whether they read it, and their deliveries that failed. An item no
   * notification reached them for (an approval on a task someone else drives, a reason with no
   * moment, a task from before items) shows as read. `done` is the member's answered and dismissed
   * notifications, newest first, paged by cursor. A project the member can no longer open, and a
   * test mail, never show. Each row carries its item as Home shows it, what an inline answer needs,
   * and how a closed one ended.
   */
  list: memberProcedure
    .input(z.strictObject({ tab: z.enum(["open", "done"]), cursor: z.string().max(200).optional() }))
    .query(async ({ ctx, input }) => {
      const { db } = ctx.deps;
      const { organizationId, memberId } = ctx.scope;
      const projectIds = (await boardProjectIds(db, ctx.scope, undefined)) ?? [];
      // The unread ones among what waits: a notification whose item no longer waits never counts.
      const unreadOf = () => db.notification.count({ where: { organizationId, memberId, readAt: null, needsYouItem: { is: openNeedsYouWhere(ctx.scope, projectIds).items } } });

      if (input.tab === "open") {
        const open = await listOpenNeedsYou({ db }, ctx.scope, { projectIds, limit: OPEN_TAB_MAX, now: Date.now() });
        const itemIds = open.rows.flatMap((view) => (view.itemId === null ? [] : [view.itemId]));
        const [unread, mine] = await Promise.all([
          unreadOf(),
          itemIds.length === 0 ? [] : db.notification.findMany({ where: { organizationId, memberId, needsYouItemId: { in: itemIds } }, include: notificationInclude }),
        ]);
        const byItem = new Map(mine.map((notification) => [notification.needsYouItemId, notification] as const));
        return {
          tab: input.tab,
          /** Everything that waits on the member, read or not: the Open tab's count, Home's and the sidebar's. */
          total: open.total,
          /** How many of them are unread. */
          unread,
          rows: open.rows.map((view) => rowOf(view, view.itemId === null ? undefined : byItem.get(view.itemId))),
          nextCursor: null,
        };
      }

      const base = { organizationId, memberId, kind: { not: "test" as const }, projectId: { in: [...projectIds] }, needsYouItemId: { not: null } };
      const after = input.cursor !== undefined && doneCursor.safeParse(input.cursor).success ? input.cursor : null;
      const split = after === null ? -1 : after.indexOf(":");
      const afterAt = after === null ? null : new Date(Number(after.slice(0, split)));
      const afterId = after === null ? null : after.slice(split + 1);
      const [total, unread, rows] = await Promise.all([
        countOpenNeedsYou({ db }, ctx.scope, projectIds),
        unreadOf(),
        db.notification.findMany({
          where: {
            ...base,
            state: { in: ["answered" as const, "dismissed" as const] },
            ...(afterAt === null || afterId === null ? {} : { AND: [{ OR: [{ updatedAt: { lt: afterAt } }, { updatedAt: afterAt, id: { lt: afterId } }] }] }),
          },
          orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
          take: DONE_PAGE + 1,
          include: {
            needsYouItem: { include: { task: { select: { id: true, projectId: true, ticketKey: true, title: true, driverMemberId: true, agentProfileId: true, updatedAt: true, repos: { select: { prNumber: true } } } } } },
            ...notificationInclude,
          },
        }),
      ]);
      const page = rows.slice(0, DONE_PAGE);
      const withItem = page.flatMap((row) => (row.needsYouItem === null ? [] : [{ row, item: row.needsYouItem }]));
      const views = await loadNeedsYouViews({ db }, ctx.scope, withItem.map((entry) => entry.item), Date.now());
      const last = page.at(-1);
      return {
        tab: input.tab,
        total,
        unread,
        rows: withItem.flatMap((entry, index) => {
          const view = views[index];
          return view === undefined ? [] : [rowOf(view, entry.row)];
        }),
        nextCursor: rows.length > DONE_PAGE && last !== undefined ? `${String(last.updatedAt.getTime())}:${last.id}` : null,
      };
    }),

  /** Marks the member's own notifications read (a mail still waiting for each is then skipped); other members' are never touched. */
  markRead: memberProcedure.input(z.strictObject({ ids: z.array(notificationIdSchema).min(1).max(OPEN_TAB_MAX) })).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await markNotificationRead({ db, clock: ports.clock, notices: ports.notices }, ctx.scope, { notificationIds: input.ids });
    return { marked: result.marked };
  }),

  /**
   * F-037 (ticket 36): the member's budget notices this month, for the Needs you page and Home. Each
   * names its budget (a project's, or the organization's) and where its spend stands now. A notice
   * has no needs-you item, so `list` leaves it out; a project budget's notice shows only while the
   * member can open the project.
   */
  budgetNotices: memberProcedure.query(async ({ ctx }) => {
    const { db } = ctx.deps;
    const { organizationId, memberId } = ctx.scope;
    const now = ctx.deps.ports.clock.now();
    const month = budgetMonthOf(now);
    const bounds = budgetMonthBounds(month);
    const projectIds = new Set((await boardProjectIds(db, ctx.scope, undefined)) ?? []);
    const rows = await db.notification.findMany({
      where: {
        organizationId,
        memberId,
        state: "open",
        kind: { in: ["budget_warning", "budget_reached"] },
        createdAt: { gte: new Date(bounds.start), lt: new Date(bounds.end) },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
      select: {
        id: true,
        kind: true,
        readAt: true,
        createdAt: true,
        projectId: true,
        project: { select: { name: true } },
        deliveries: { select: { idempotencyKey: true }, take: 1 },
      },
    });
    const noticeIds = rows.flatMap((row) => {
      const key = row.deliveries[0]?.idempotencyKey;
      const id = key === undefined ? null : budgetNoticeIdOfKey(key);
      return id === null ? [] : [id];
    });
    const notices = await db.budgetNotice.findMany({
      where: { organizationId, id: { in: noticeIds } },
      select: { id: true, budget: { select: { monthlyMicroUsd: true, projectId: true } } },
    });
    const visible = rows.filter((row) => row.projectId === null || projectIds.has(row.projectId));
    const out = [];
    for (const row of visible) {
      const key = row.deliveries[0]?.idempotencyKey;
      const noticeId = key === undefined ? null : budgetNoticeIdOfKey(key);
      const notice = notices.find((one) => one.id === noticeId);
      const projectId = row.projectId === null ? null : projectIdSchema.parse(row.projectId);
      const spent =
        notice === undefined
          ? null
          : await monthSpendInTx(db, { organizationId, projectId, month });
      out.push({
        notificationId: notificationIdSchema.parse(row.id),
        threshold: row.kind === "budget_reached" ? ("reached" as const) : ("warn" as const),
        read: row.readAt !== null,
        createdAt: row.createdAt.getTime(),
        scope:
          projectId === null
            ? { kind: "organization" as const }
            : { kind: "project" as const, projectId, name: row.project?.name ?? "" },
        /** Where the month's spend stands now, in whole percent of the budget; `null` once the budget is gone. */
        percent:
          notice === undefined || spent === null
            ? null
            : budgetPercent(spent, notice.budget.monthlyMicroUsd),
      });
    }
    return out;
  }),

  /**
   * F-142: the previews shared with the member by name, for the Needs you page, newest first: each
   * one's label and port, who shared it and whether they read it, opening the preview's own page
   * (`/previews/<previewId>`). A notice has no needs-you item, so `list` leaves it out; one whose
   * name was taken off since shows nothing. Never anything of the task.
   */
  previewShares: memberProcedure.query(({ ctx }) => previewSharesOfMember(ctx.deps.db, ctx.scope)),

  /**
   * The sidebar's count: everything that waits on the member, by Home's rule (`countOpenNeedsYou`),
   * so it is always Home's total and the Open tab's count. Reading doesn't lower it; an answer does.
   * `byProject` splits it by project, by the same rule, for the shell's Needs you panel and the
   * projects' amber dots: one answer, so the panel's counts always add up to the rail's.
   */
  openCount: memberProcedure.query(async ({ ctx }) => {
    const { db } = ctx.deps;
    const projectIds = (await boardProjectIds(db, ctx.scope, undefined)) ?? [];
    const byProject = await countOpenNeedsYouByProject({ db }, ctx.scope, projectIds);
    return { count: byProject.reduce((sum, project) => sum + project.count, 0), byProject };
  }),
});
