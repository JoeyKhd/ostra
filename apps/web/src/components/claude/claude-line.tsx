"use client";

import { BanIcon, GaugeIcon, PauseIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Trigger } from "@/components/tasks/run-on";
import { PropRow } from "@/components/shell/page-frame";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { fillNodes, tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";

import { ClaudeMark } from "./claude-mark";
import {
  aloneOf,
  menuFigureOf,
  nameIn,
  namesText,
  orderText,
  shortWhen,
  startsWhen,
  usedText,
  windowWordOf,
} from "./claude-line-words";
import type { ClaudeLine, LineSubscription, LineSubscriptionId, LineWhen, ReadyLine } from "./claude-line-words";
import { dateOf, percentOf } from "./claude-words";

// New task's Claude line, its Paid by choice and the panel's Paid by (milestone 12, F-018/c9, c11,
// c13, c16; ticket 15; targets `new-task-claude`, `new-task-claude-states`). One quiet line under
// the box, about the subscription that would pay: amber only from 90% where the task may really
// pause, a muted pause icon at a limit, and why it can't start with the way to fix it.

const ACCOUNT = "/organization/models";
const AUTOMATIC = "automatic";

const Mono = ({ children }: { readonly children: ReactNode }) => <span className="font-mono text-[12.5px] text-text-2">{children}</span>;

/** A time on the line: `15:40`, or `Tue 15 Dec 01:10` on another day, the clock in mono. */
const When = ({ when }: { readonly when: LineWhen }) => (when.day === null ? <Mono>{when.clock}</Mono> : <>{when.day} <Mono>{when.clock}</Mono></>);

/** `at 15:40`, or `on Monday 14 Dec at 09:00`. */
const StartsAt = ({ at, now, timeZone }: { readonly at: number; readonly now: number; readonly timeZone: string | undefined }) => {
  const when = startsWhen(at, now, timeZone);
  return <>{fillNodes(when.template, { day: when.day, time: <Mono>{when.clock}</Mono> })}</>;
};

const Faint = ({ children }: { readonly children: ReactNode }) => <span className="text-faint">{children}</span>;
const Sep = () => <span className="text-faint"> · </span>;

type Tone = "plain" | "warn" | "hold";

const Line = ({ id, tone, icon, children, link }: {
  readonly id: string;
  readonly tone: Tone;
  readonly icon: ReactNode;
  readonly children: ReactNode;
  readonly link?: { readonly href: string; readonly text: string };
}) => (
  <p
    id={id}
    role="status"
    data-testid="claude-line"
    data-tone={tone}
    className={cn("mt-2.5 flex items-start gap-2 text-[13.5px] leading-[20px] text-muted", tone === "warn" && "text-text-2")}
  >
    <span className={cn("flex h-5 shrink-0 items-center [&_svg]:size-[14px] [&_svg]:stroke-[1.75]", tone === "warn" ? "text-amber-text" : tone === "hold" ? "text-muted" : "text-faint")}>{icon}</span>
    <span className="min-w-0 text-pretty">
      {children}
      {link === undefined ? null : (
        <>
          {" "}
          <Link href={link.href} className="ml-1 whitespace-nowrap text-teal hover:underline" data-testid="claude-line-link">{link.text}</Link>
        </>
      )}
    </span>
  </p>
);

/** The lead words: `Nearly used:` in amber, `Limit reached:` in the text's colour, `Starts on Work:` plain. */
const Lead = ({ tone, children }: { readonly tone: "warn" | "strong" | "quiet"; readonly children: ReactNode }) => (
  <span className={cn(tone === "warn" ? "font-medium text-amber-text" : tone === "strong" ? "font-medium text-text" : "text-text-2")}>{children}</span>
);

const NowLine = ({ id, line, now, timeZone }: { readonly id: string; readonly line: ReadyLine; readonly now: number; readonly timeZone: string | undefined }) => {
  const starts = line.starts;
  if (starts.kind !== "now") return null;
  const on = nameIn(line, starts.on);
  const nearer = line.allowed.find((one) => one.id === starts.on)?.nearer ?? null;
  const passed = starts.passed.flatMap((passedId) => line.allowed.filter((one) => one.id === passedId));
  const firstPassed = passed[0];
  const passedTail =
    firstPassed === undefined ? null : passed.length === 1 && firstPassed.limit !== null ? (
      <Faint> · {tNodes("newTask.claude.passedOne", { name: firstPassed.name, when: <When when={shortWhen(firstPassed.limit.until, now, timeZone)} /> })}</Faint>
    ) : (
      <Faint> · {t("newTask.claude.passedMany", { names: namesText(passed.map((one) => one.name)) })}</Faint>
    );
  // No reply from Claude yet: no figures, so no line, unless the ones before it are at their limits.
  if (nearer === null && passedTail === null) return null;
  if (starts.amber && nearer !== null) {
    const until = nearer.resetAt === null ? null : <When when={shortWhen(nearer.resetAt, now, timeZone)} />;
    const body =
      until === null
        ? t("newTask.claude.nearlyNoReset")
        : line.pin === null
          ? tNodes("newTask.claude.nearlyBody", { when: until })
          : tNodes("newTask.claude.nearlyPinned", { name: on, when: until });
    return (
      <Line id={id} tone="warn" icon={<GaugeIcon aria-hidden />}>
        <Lead tone="warn">{t("newTask.claude.nearly")}</Lead> {body}
        <Faint> · {t(nearer.window === "five_hour" ? "newTask.claude.nearlySession" : "newTask.claude.nearlyWeek", { percent: percentOf(nearer.used) })}</Faint>
      </Line>
    );
  }
  const lead = aloneOf(line) ? t("newTask.claude.yours") : line.pin === null ? t("newTask.claude.startsOn", { name: on }) : t("newTask.claude.pinnedTo", { name: on });
  return (
    <Line id={id} tone="plain" icon={<ClaudeMark mono />}>
      <Lead tone="quiet">{lead}</Lead>
      {nearer === null ? null : (
        <>
          {" "}
          {usedText(nearer)}
          {starts.nearlyUsed && starts.next !== null ? (
            <Faint> · {t("newTask.claude.movesTo", { name: nameIn(line, starts.next) })}</Faint>
          ) : nearer.resetAt === null ? null : (
            <>
              <Sep />
              {tNodes("newTask.claude.resets", { when: <When when={shortWhen(nearer.resetAt, now, timeZone)} /> })}
            </>
          )}
        </>
      )}
      {passedTail}
    </Line>
  );
};

const LaterLine = ({ id, line, now, timeZone }: { readonly id: string; readonly line: ReadyLine; readonly now: number; readonly timeZone: string | undefined }) => {
  const starts = line.starts;
  if (starts.kind !== "later") return null;
  const on = nameIn(line, starts.on);
  const when = <StartsAt at={starts.resetAt} now={now} timeZone={timeZone} />;
  const word = windowWordOf(starts.window);
  if (line.pin !== null) {
    return (
      <Line id={id} tone="hold" icon={<PauseIcon aria-hidden />}>
        <Lead tone="strong">{t("newTask.claude.pinnedLimit", { name: on })}</Lead> {tNodes("newTask.claude.pinnedLimitBody", { when })}
        {starts.automaticNow === null ? null : <Faint> {t("newTask.claude.automaticNow", { name: nameIn(line, starts.automaticNow) })}</Faint>}
      </Line>
    );
  }
  if (line.allowed.length > 1) {
    return (
      <Line id={id} tone="hold" icon={<PauseIcon aria-hidden />}>
        <Lead tone="strong">{t("newTask.claude.all")}</Lead> {tNodes(word === "week" ? "newTask.claude.allWeek" : "newTask.claude.allSession", { when, name: on })}
      </Line>
    );
  }
  return (
    <Line id={id} tone="hold" icon={<PauseIcon aria-hidden />}>
      <Lead tone="strong">{t(word === "week" ? "newTask.claude.weekly" : "newTask.claude.limit")}</Lead>{" "}
      {tNodes(word === "week" ? "newTask.claude.weeklyBody" : word === "session" ? "newTask.claude.limitSession" : "newTask.claude.limitOther", { when })}
    </Line>
  );
};

/**
 * The line under New task's box for a profile paid by members' Claude subscriptions; nothing for a
 * key's profile, or before Claude has replied to any of the member's tasks.
 */
export const ClaudeLineNote = ({ id, line, now, timeZone }: { readonly id: string; readonly line: ClaudeLine; readonly now: number; readonly timeZone?: string }) => {
  switch (line.state) {
    case "key":
      return null;
    case "unavailable":
      switch (line.reason) {
        case "none-connected":
          return <Line id={id} tone="plain" icon={<ClaudeMark mono />} link={{ href: ACCOUNT, text: t("newTask.claude.connect") }}>{t("newTask.claude.noneConnected")}</Line>;
        case "all-ended":
          return (
            <Line id={id} tone="plain" icon={<ClaudeMark mono />} link={{ href: ACCOUNT, text: t("newTask.claude.renew") }}>
              {line.endedAt === null ? t("newTask.claude.endedNoDate") : t("newTask.claude.ended", { date: dateOf(line.endedAt, now, timeZone) })}
            </Line>
          );
        case "switch-off":
          return <Line id={id} tone="plain" icon={<BanIcon aria-hidden />}>{t("newTask.claude.off", { organization: line.organizationName })}</Line>;
        case "none-for-project":
          return <Line id={id} tone="plain" icon={<BanIcon aria-hidden />} link={{ href: ACCOUNT, text: t("newTask.claude.choose") }}>{t("newTask.claude.noneHere", { project: line.projectName })}</Line>;
        default:
          return line.reason satisfies never;
      }
    case "ready":
      return line.starts.kind === "now" ? <NowLine id={id} line={line} now={now} timeZone={timeZone} /> : <LaterLine id={id} line={line} now={now} timeZone={timeZone} />;
    default:
      return line satisfies never;
  }
};

// ---------- Paid by ----------

/** The radio's ring, filled on the chosen row (the menu's rows are menu radio items, so the ring is drawn). */
const Ring = () => (
  <span
    aria-hidden
    className="mt-[3px] size-[15px] shrink-0 rounded-full border-[1.5px] border-control-line group-data-[state=checked]:border-[4.5px] group-data-[state=checked]:border-text"
  />
);

const MenuFigureText = ({ subscription, now, timeZone }: { readonly subscription: LineSubscription; readonly now: number; readonly timeZone: string | undefined }) => {
  const figure = menuFigureOf(subscription, now, timeZone);
  if (figure === null) return null;
  return <span className="text-[13px] text-faint">{figure.kind === "share" ? figure.text : tNodes("newTask.claude.figureLimit", { when: <When when={figure.when} /> })}</span>;
};

/**
 * Paid by's menu: Automatic in the member's order, or one of the subscriptions the project may use,
 * pinned, each with its nearer window; then `foot` (New task: which ones aren't used for the project,
 * and the way to change the order). Ticket 16 opens the same menu from the task page.
 */
export const PaidByMenuBody = ({ allowed, pin, onPick, now, timeZone, foot }: {
  readonly allowed: readonly LineSubscription[];
  readonly pin: LineSubscriptionId | null;
  readonly onPick: (pin: LineSubscriptionId | null) => void;
  readonly now: number;
  readonly timeZone?: string;
  readonly foot: ReactNode;
}) => (
  <>
    <DropdownMenuLabel className="px-2 pb-1 pt-1.5">{t("newTask.claude.paidBy")}</DropdownMenuLabel>
    <DropdownMenuRadioGroup
      value={pin ?? AUTOMATIC}
      onValueChange={(value) => { onPick(allowed.find((one) => one.id === value)?.id ?? null); }}
    >
      <DropdownMenuRadioItem value={AUTOMATIC} className="group h-auto items-start gap-2.5 py-1.5 data-[state=checked]:bg-sel" data-testid="paid-by-automatic">
        <Ring />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-2 text-ui text-text">
            {t("newTask.claude.automatic")}
            <span className="truncate text-[13px] text-faint">{orderText(allowed.map((one) => one.name))}</span>
          </span>
          <span className="text-[13px] text-muted">{t("newTask.claude.automaticHelp")}</span>
        </span>
      </DropdownMenuRadioItem>
      {allowed.map((subscription) => (
        <DropdownMenuRadioItem key={subscription.id} value={subscription.id} className="group h-auto items-start gap-2.5 py-1.5 data-[state=checked]:bg-sel" data-testid="paid-by-option" data-name={subscription.name}>
          <Ring />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-baseline gap-2 text-ui text-text">
              <span className="truncate">{subscription.name}</span>
              <MenuFigureText subscription={subscription} now={now} timeZone={timeZone} />
            </span>
            <span className="text-[13px] text-muted">{t("newTask.claude.onlyHelp", { name: subscription.name })}</span>
          </span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
    <DropdownMenuSeparator />
    {foot}
  </>
);

/** New task's foot: the ones the project may not use, by name, and the way to the order. */
export const NewTaskPaidByFoot = ({ line }: { readonly line: ReadyLine }) => (
  <div className="px-2 pb-1 pt-1 text-[12.5px] leading-[1.5]" data-testid="paid-by-foot">
    {line.notAllowed.length === 0 ? null : (
      <p className="text-faint">
        {line.notAllowed.length === 1
          ? t("newTask.claude.notUsedOne", { name: line.notAllowed[0] ?? "", project: line.projectName })
          : t("newTask.claude.notUsedMany", { names: namesText(line.notAllowed), project: line.projectName })}
      </p>
    )}
    <DropdownMenuItem asChild className="-mx-2 h-auto px-2 py-0.5 text-[12.5px] text-teal">
      <Link href={ACCOUNT}>{t("newTask.claude.changeOrder")}</Link>
    </DropdownMenuItem>
  </div>
);

/** `Automatic · Work, then Personal`, or `Personal · pinned`. */
const PaidByFace = ({ line }: { readonly line: ReadyLine }) =>
  line.pin === null ? (
    <>
      {t("newTask.claude.automatic")}
      <span className="truncate font-normal text-faint">· {orderText(line.allowed.map((one) => one.name))}</span>
    </>
  ) : (
    <>
      <span className="truncate">{nameIn(line, line.pin)}</span>
      <span className="shrink-0 font-normal text-faint">{t("newTask.claude.pinned")}</span>
    </>
  );

/** Paid by in New task's box, with two or more subscriptions the project may use. */
export const PaidByPicker = ({ line, onPick, disabled, now, timeZone }: {
  readonly line: ReadyLine;
  readonly onPick: (pin: LineSubscriptionId | null) => void;
  readonly disabled: boolean;
  readonly now: number;
  readonly timeZone?: string;
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Trigger aria-label={t("newTask.claude.paidBy")} disabled={disabled} data-testid="paid-by" className="max-sm:basis-full max-sm:justify-start">
        <ClaudeMark mono />
        <PaidByFace line={line} />
      </Trigger>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-[340px] max-w-[calc(100vw-24px)]" aria-label={t("newTask.claude.paidBy")}>
      <PaidByMenuBody allowed={line.allowed} pin={line.pin} onPick={onPick} now={now} {...(timeZone === undefined ? {} : { timeZone })} foot={<NewTaskPaidByFoot line={line} />} />
    </DropdownMenuContent>
  </DropdownMenu>
);

/**
 * The panel's Paid by for a profile paid by subscriptions: `Your Claude subscription` (· `not
 * connected`) with one, or `Your subscriptions` over Automatic in the order or the pinned one.
 */
export const SubscriptionPaidByRow = ({ line }: { readonly line: ClaudeLine | undefined }) => {
  const several = line?.state === "ready" && line.showPaidBy ? line : null;
  if (several === null) {
    return (
      <PropRow label={t("noKey.keyLabel")}>
        <ClaudeMark size={15} />
        <span className="truncate" data-testid="paid-by-row">{t("newTask.claude.yourOne")}</span>
        {line?.state === "unavailable" && line.reason === "none-connected" ? <span className="shrink-0 text-sm text-faint">{t("newTask.claude.notConnected")}</span> : null}
      </PropRow>
    );
  }
  return (
    <PropRow label={t("noKey.keyLabel")} className="items-start py-[5px]" labelClassName="leading-[20px]">
      <span className="flex min-w-0 flex-col gap-px">
        <span className="flex min-w-0 items-center gap-[7px] leading-[20px]">
          <ClaudeMark size={15} />
          <span className="truncate" data-testid="paid-by-row">{t("newTask.claude.yourMany")}</span>
        </span>
        <span className="flex min-w-0 items-baseline gap-1 pl-[22px] text-[13px] text-text-2">
          <PaidByFace line={several} />
        </span>
      </span>
    </PropRow>
  );
};
