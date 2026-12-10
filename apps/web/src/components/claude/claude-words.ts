import { moveItem } from "@/components/projects/project-runners-words";
import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

// Account › Claude's pure parts (milestone 12, F-018/c6, c7, c11, c14, c15, c16; ticket 14): each
// subscription's look and words, its meters, the notes under the list, the keyboard reorder's steps
// and the Disconnect dialog's lines. Times and dates are the member's, in the browser's time zone;
// the tests pass one. Nothing here holds a token: `claude.list` never sends one.

export type ClaudeList = RouterOutputs["claude"]["list"];
export type Subscription = ClaudeList["subscriptions"][number];
export type DisconnectPreview = RouterOutputs["claude"]["disconnect"]["preview"];
export type DisconnectTask = DisconnectPreview["tasks"][number];
export type ClaudeSubscriptionId = Subscription["id"];

/** A subscription's name is 1 to 40 characters (the domain's `SUBSCRIPTION_NAME_MAX`). */
export const NAME_MAX = 40;

const zoned = (timeZone: string | undefined) => (timeZone === undefined ? {} : { timeZone });

/** "15:40", 24-hour. */
export const clockOf = (at: number, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...zoned(timeZone) }).format(at);

/** "Mon 14 Dec". */
export const dayOf = (at: number, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", ...zoned(timeZone) }).format(at).replace(",", "");

/** "9 Dec", or "9 Dec 2027" in another year than `now`'s. */
export const dateOf = (at: number, now: number, timeZone?: string): string => {
  const year = (when: number) => new Intl.DateTimeFormat("en-GB", { year: "numeric", ...zoned(timeZone) }).format(when);
  const sameYear = year(at) === year(now);
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }), ...zoned(timeZone) }).format(at);
};

const sameDay = (a: number, b: number, timeZone?: string): boolean => {
  const day = (when: number) => new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "numeric", day: "numeric", ...zoned(timeZone) }).format(when);
  return day(a) === day(b);
};

/** A time the row names: "15:40" today, "Mon 14 Dec, 09:00" on another day. */
export const whenOf = (at: number, now: number, timeZone?: string): { readonly day: string | null; readonly clock: string } => ({
  day: sameDay(at, now, timeZone) ? null : dayOf(at, timeZone),
  clock: clockOf(at, timeZone),
});

/** `whenOf` as one string. */
export const whenText = (at: number, now: number, timeZone?: string): string => {
  const when = whenOf(at, now, timeZone);
  return when.day === null ? when.clock : `${when.day}, ${when.clock}`;
};

/** A figure from Claude's headers (a fraction 0 to 1) as a whole percentage. */
export const percentOf = (used: number): number => Math.round(Math.min(1, Math.max(0, used)) * 100);

/**
 * What a row shows on its first line, in this order: the organization turned them off; its sign-in
 * ended; its sign-in ends soon (`Renew`); Claude bills extra usage on it; at a limit until a time;
 * ready. `ended` makes Sign in with Claude the page's one primary.
 */
export type RowLook =
  | { readonly kind: "off"; readonly organization: string }
  | { readonly kind: "ended"; readonly endedAt: number }
  | { readonly kind: "ending"; readonly endsAt: number }
  | { readonly kind: "extra" }
  | { readonly kind: "limited"; readonly until: number; readonly weekly: boolean }
  | { readonly kind: "ready" };

export const rowLookOf = (subscription: Subscription, list: Pick<ClaudeList, "switchOn" | "organizationName">): RowLook => {
  if (!list.switchOn) return { kind: "off", organization: list.organizationName };
  const state = subscription.state;
  switch (state.kind) {
    case "ended":
      return { kind: "ended", endedAt: state.endedAt };
    case "ending":
      return { kind: "ending", endsAt: state.endsAt };
    case "limited":
      if (subscription.figures?.overageInUse === true) return { kind: "extra" };
      return { kind: "limited", until: state.until, weekly: state.window === "seven_day" || state.window === "seven_day_opus" };
    case "ready":
      return subscription.figures?.overageInUse === true ? { kind: "extra" } : { kind: "ready" };
    default:
      return state satisfies never;
  }
};

/** The row's state in words: `Ready`, `At its limit until 15:40`, `Sign-in ends 23 Dec`. */
export const stateText = (look: RowLook, now: number, timeZone?: string): string => {
  switch (look.kind) {
    case "off":
      return t("claude.state.off", { organization: look.organization });
    case "ended":
      return t("claude.state.ended", { date: dateOf(look.endedAt, now, timeZone) });
    case "ending":
      return t("claude.state.ending", { date: dateOf(look.endsAt, now, timeZone) });
    case "extra":
      return t("claude.state.extra");
    case "limited":
      return look.weekly ? t("claude.state.weekly", { day: dayOf(look.until, timeZone) }) : t("claude.state.limit", { time: whenText(look.until, now, timeZone) });
    case "ready":
      return t("claude.state.ready");
    default:
      return look satisfies never;
  }
};

/** Until the member names it, a subscription's name is its account's email (the domain prefills it). */
export const isUnnamed = (subscription: Subscription): boolean =>
  subscription.email !== null && subscription.name === subscription.email.slice(0, NAME_MAX);

/** A name as typed, trimmed; `null` when it can't be one (empty, or over 40 characters). */
export const nameDraft = (text: string): string | null => {
  const trimmed = text.trim();
  return trimmed.length >= 1 && trimmed.length <= NAME_MAX ? trimmed : null;
};

/** The first other subscription tasks can still use (not ended), for an ended row's note. */
const nextUsable = (subscriptions: readonly Subscription[], without: ClaudeSubscriptionId): Subscription | undefined =>
  subscriptions.find((subscription) => subscription.id !== without && subscription.state.kind !== "ended");

/**
 * The words that take a row's meters' place, or `null` to show the meters: an ended sign-in says
 * where tasks go instead; one ending soon says to renew it. Turned off, the note is the list's.
 */
export const rowNote = (subscription: Subscription, look: RowLook, subscriptions: readonly Subscription[], now: number, timeZone?: string): string | null => {
  switch (look.kind) {
    case "ended": {
      const date = dateOf(look.endedAt, now, timeZone);
      const next = nextUsable(subscriptions, subscription.id);
      return next === undefined ? t("claude.note.endedNone", { date }) : t("claude.note.endedNext", { date, name: subscription.name, next: next.name });
    }
    case "ending":
      return t("claude.note.ending", { name: subscription.name, date: dateOf(look.endsAt, now, timeZone) });
    case "off":
    case "extra":
    case "limited":
    case "ready":
      return null;
    default:
      return look satisfies never;
  }
};

/**
 * Every one tasks can use is at a limit: they wait for the earliest reset, then continue on that
 * one. `null` when one is free, or none is connected.
 */
export const allLimited = (list: ClaudeList): { readonly until: number; readonly name: string } | null => {
  if (!list.switchOn) return null;
  const usable = list.subscriptions.filter((subscription) => subscription.state.kind !== "ended");
  if (usable.length === 0) return null;
  let first: { readonly until: number; readonly name: string } | null = null;
  for (const subscription of usable) {
    const state = subscription.state;
    if (state.kind !== "limited" || subscription.figures?.overageInUse === true) return null;
    if (first === null || state.until < first.until) first = { until: state.until, name: subscription.name };
  }
  return first;
};

/** A meter's row: its window, the share used, and when it resets (or that its limit is reached). */
export type Meter = { readonly window: "session" | "week"; readonly percent: number; readonly full: boolean; readonly resets: string | null };

/** A subscription's two meters from its own figures, or `null` before its first task. */
export const metersOf = (subscription: Subscription, now: number, timeZone?: string): readonly Meter[] | null => {
  const figures = subscription.figures;
  if (figures === null) return null;
  const meter = (window: Meter["window"], figure: { readonly used: number; readonly resetAt: number | null } | null): Meter => {
    const percent = figure === null ? 0 : percentOf(figure.used);
    const resetAt = figure?.resetAt ?? null;
    return { window, percent, full: percent >= 100, resets: resetAt === null ? null : whenText(resetAt, now, timeZone) };
  };
  return [meter("session", figures.fiveHour), meter("week", figures.sevenDay)];
};

/** `As of 14:32`: when Claude last gave this one's figures. */
export const asOfText = (subscription: Subscription, now: number, timeZone?: string): string | null =>
  subscription.figures === null ? null : t("claude.row.asOf", { time: whenText(subscription.figures.at, now, timeZone) });

/** The page's eyebrow: how many, when the only one was connected, or not connected. */
export const eyebrowOf = (subscriptions: readonly Subscription[], now: number, timeZone?: string): string => {
  const [only] = subscriptions;
  if (only === undefined) return t("claude.eyebrowNone");
  if (subscriptions.length === 1) return t("claude.eyebrowOne", { date: dateOf(only.connectedAt, now, timeZone) });
  return t("claude.eyebrowSeveral", { n: subscriptions.length });
};

// ---- the keyboard reorder (the targets' choice 20): Space lifts, ↑ and ↓ move, Space drops and saves, Escape puts it back ----

export type ReorderState = { readonly order: readonly Subscription[]; readonly lifted: { readonly id: ClaudeSubscriptionId; readonly original: readonly Subscription[] } | null };

/** What a key on a handle does: the new state, what the live region reads, and the order to save on a drop. */
export type ReorderStep = { readonly state: ReorderState; readonly live: string | null; readonly save: readonly Subscription[] | null };

export const reorderKey = (state: ReorderState, key: string, id: ClaudeSubscriptionId): ReorderStep | null => {
  const index = state.order.findIndex((subscription) => subscription.id === id);
  const subscription = state.order[index];
  const count = state.order.length;
  if (subscription === undefined || count < 2) return null;
  const at = (position: number) => ({ name: subscription.name, position, count });
  if (key === " " || key === "Enter") {
    if (state.lifted === null) {
      return { state: { order: state.order, lifted: { id, original: state.order } }, live: t("claude.row.lifted", at(index + 1)), save: null };
    }
    const changed = state.order.some((item, i) => item.id !== state.lifted?.original[i]?.id);
    return { state: { order: state.order, lifted: null }, live: t("claude.row.dropped", at(index + 1)), save: changed ? state.order : null };
  }
  if (state.lifted === null) return null;
  if (key === "Escape") return { state: { order: state.lifted.original, lifted: null }, live: t("claude.row.cancelled"), save: null };
  if (key === "ArrowUp" || key === "ArrowDown") {
    const to = index + (key === "ArrowUp" ? -1 : 1);
    if (to < 0 || to >= count) return { state, live: null, save: null };
    return { state: { order: moveItem(state.order, index, to), lifted: state.lifted }, live: t("claude.row.moved", at(to + 1)), save: null };
  }
  return null;
};

/** The order with one moved a place up or down (the phone's `⋯` menu), or `null` at an end. */
export const movedOneStep = (order: readonly Subscription[], id: ClaudeSubscriptionId, step: -1 | 1): readonly Subscription[] | null => {
  const index = order.findIndex((subscription) => subscription.id === id);
  const to = index + step;
  if (index < 0 || to < 0 || to >= order.length) return null;
  return moveItem(order, index, to);
};

/** A drag: the order with the dragged one at the row under the pointer. */
export const draggedTo = (order: readonly Subscription[], id: ClaudeSubscriptionId, target: number): readonly Subscription[] => {
  const from = order.findIndex((subscription) => subscription.id === id);
  return from < 0 || target < 0 || target === from ? order : moveItem(order, from, target);
};

// ---- Disconnect (F-018/c15): each running task, and where it goes next ----

/** One running task's line: it moves to the next one, waits for a reset, or waits for the member. */
export const disconnectLine = (task: DisconnectTask, now: number, timeZone?: string): { readonly key: string; readonly text: string } => {
  const next = task.next;
  switch (next.kind) {
    case "subscription":
      return { key: task.key, text: t("claude.disconnect.moves", { next: next.name }) };
    case "wait":
      return { key: task.key, text: t("claude.disconnect.waits", { time: whenText(next.resetAt, now, timeZone) }) };
    case "none-left":
      return { key: task.key, text: t("claude.disconnect.stops") };
    default:
      return next satisfies never;
  }
};

/** The dialog's title: the one by name, or "your last" when it's the only one. */
export const disconnectTitle = (subscription: Subscription, count: number): string =>
  count <= 1 ? t("claude.disconnect.titleLast") : t("claude.disconnect.title", { name: subscription.name });
