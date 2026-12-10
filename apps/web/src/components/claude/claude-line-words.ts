import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { clockOf, dayOf, percentOf } from "./claude-words";

// New task's Claude line and Paid by (milestone 12, F-018/c9, c11, c13, c16; ticket 15): the pure
// parts. `newTask.claudeLine` gives the caller's own subscriptions only; these turn it into which
// one would pay, the order Automatic tries them, and the words for a window and a time. Times are
// the member's, in the browser's time zone; the tests pass one.

export type ClaudeLine = RouterOutputs["newTask"]["claudeLine"];
export type ReadyLine = Extract<ClaudeLine, { readonly state: "ready" }>;
export type LineSubscription = ReadyLine["allowed"][number];
export type LineSubscriptionId = LineSubscription["id"];
type Window = NonNullable<LineSubscription["nearer"]>["window"] | NonNullable<LineSubscription["limit"]>["window"];

/** A limit window as the line words it: Claude's 5-hour session, a weekly window, or another. */
export type WindowWord = "session" | "week" | "other";

export const windowWordOf = (window: Window): WindowWord => {
  switch (window) {
    case "five_hour":
      return "session";
    case "seven_day":
    case "seven_day_opus":
    case "seven_day_sonnet":
      return "week";
    case "other":
      return "other";
    default:
      return window satisfies never;
  }
};

/** "Work, then Personal"; "Work, Personal, then Northwind"; one name alone. */
export const orderText = (names: readonly string[]): string => {
  const last = names.at(-1);
  if (last === undefined) return "";
  return names.length === 1 ? last : t("newTask.claude.order", { rest: names.slice(0, -1).join(", "), last });
};

/** "Northwind", "Northwind and Acme", "Northwind, Acme and Home". */
export const namesText = (names: readonly string[]): string => {
  const last = names.at(-1);
  if (last === undefined) return "";
  return names.length === 1 ? last : `${names.slice(0, -1).join(", ")} ${t("noKey.and")} ${last}`;
};

/** The name of one of the line's subscriptions. */
export const nameIn = (line: ReadyLine, id: LineSubscriptionId | null): string => line.allowed.find((one) => one.id === id)?.name ?? "";

/** The member has one subscription in all: the line says `Your Claude`, and names none. */
export const aloneOf = (line: ReadyLine): boolean => line.allowed.length === 1 && line.notAllowed.length === 0;

const sameDay = (a: number, b: number, timeZone?: string): boolean => {
  const day = (when: number) => new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "numeric", day: "numeric", ...(timeZone === undefined ? {} : { timeZone }) }).format(when);
  return day(a) === day(b);
};

/** "Monday 14 Dec", for when a task starts on another day. */
export const longDayOf = (at: number, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", ...(timeZone === undefined ? {} : { timeZone }) }).format(at).replace(",", "");

/** A time on the line: the clock alone today, with its short day on another ("Tue 15 Dec"). */
export type LineWhen = { readonly day: string | null; readonly clock: string };

export const shortWhen = (at: number, now: number, timeZone?: string): LineWhen => ({
  day: sameDay(at, now, timeZone) ? null : dayOf(at, timeZone),
  clock: clockOf(at, timeZone),
});

/** When a task starts: `at 15:40` today, `on Monday 14 Dec at 09:00` on another day. The clock fills `{time}`. */
export const startsWhen = (at: number, now: number, timeZone?: string): { readonly template: string; readonly day: string; readonly clock: string } =>
  sameDay(at, now, timeZone)
    ? { template: t("newTask.claude.at"), day: "", clock: clockOf(at, timeZone) }
    : { template: t("newTask.claude.onDay"), day: longDayOf(at, timeZone), clock: clockOf(at, timeZone) };

/** "62% of this session used", or the week's; another window's figure isn't named. */
export const usedText = (nearer: NonNullable<LineSubscription["nearer"]>): string =>
  t(nearer.window === "five_hour" ? "newTask.claude.usedSession" : "newTask.claude.usedWeek", { percent: percentOf(nearer.used) });

/** A menu row's figure: at its limit until a time, else its nearer window's share; `null` before its first task. */
export type MenuFigure = { readonly kind: "limit"; readonly when: LineWhen } | { readonly kind: "share"; readonly text: string } | null;

export const menuFigureOf = (subscription: LineSubscription, now: number, timeZone?: string): MenuFigure => {
  if (subscription.limit !== null) return { kind: "limit", when: shortWhen(subscription.limit.until, now, timeZone) };
  const nearer = subscription.nearer;
  if (nearer === null) return null;
  return { kind: "share", text: t(nearer.window === "five_hour" ? "newTask.claude.figureSession" : "newTask.claude.figureWeek", { percent: percentOf(nearer.used) }) };
};

/**
 * What New task sends and shows as the pin: the line's own (a pin the project may not use reads as
 * Automatic), and only while Paid by is offered.
 */
export const pinToSend = (line: ClaudeLine | undefined): LineSubscriptionId | null =>
  line?.state === "ready" && line.showPaidBy ? line.pin : null;

/** Whether the line stops the start: no subscription of the member's can pay (Start task dimmed). */
export const lineBlocks = (line: ClaudeLine | undefined): boolean => line?.state === "unavailable";

/**
 * What happens next's branch row, for a profile paid by subscriptions: by your Claude subscription
 * (one, or none can pay yet), by the pinned one, or by the one it starts on and the next it moves to.
 */
export const nextPaidText = (line: ClaudeLine, agent: string): string => {
  if (line.state !== "ready" || aloneOf(line)) return t("newTask.claude.nextYours", { agent });
  const on = nameIn(line, line.starts.on);
  if (line.starts.kind === "now" && line.starts.next !== null) {
    return t("newTask.claude.nextAutomatic", { agent, name: on, next: nameIn(line, line.starts.next) });
  }
  return t("newTask.claude.nextOne", { agent, name: on });
};
