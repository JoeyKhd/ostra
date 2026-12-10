"use client";

import {
  ArrowUpRightIcon,
  AtSignIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  CirclePauseIcon,
  CircleXIcon,
  ClockIcon,
  EllipsisIcon,
  EyeIcon,
  EyeOffIcon,
  GaugeIcon,
  GripVerticalIcon,
  InfoIcon,
  ListOrderedIcon,
  CircleArrowRightIcon,
  LockIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
  TriangleAlertIcon,
  UsersIcon,
} from "lucide-react";
import { Fragment, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode, Ref } from "react";

import { ClaudeMark } from "@/components/claude/claude-mark";
import { projectColour } from "@/components/shell/project-colour";
import { pageKeyLine, pageTitleGap } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DetailsFold } from "@/components/ui/details-fold";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { fillNodes, tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";

import { NAME_MAX, stateText } from "./claude-words";
import type { Meter, RowLook, Subscription } from "./claude-words";

// Account › Claude's parts (milestone 12, F-018/c6, c7, c11, c14, c15, c16; ticket 14; targets
// `claude-connected`, `claude-connect`, `claude-code`, `claude-states` and their phones, as revised
// 2026-12-10 for product people). Each takes plain data and callbacks, so the tests draw every state
// without a browser; `claude-account-view.tsx` wires them to `claude.*`.

/** The page's head: Claude's mark in its colour (the one place it names Claude once), the eyebrow, the title and the lede. */
export const ClaudeHeading = ({ eyebrow, lede }: { readonly eyebrow: string; readonly lede: string }) => (
  <div className="mb-2" data-testid="claude-heading">
    <div className="flex items-center gap-3.5">
      <ClaudeMark size={36} className="max-sm:size-[30px]" />
      <div className="min-w-0">
        <div className={pageKeyLine}>{eyebrow}</div>
        <h1 className={cn("page-title", pageTitleGap(true), "mb-0")}>{t("shell.claude")}</h1>
      </div>
    </div>
    <p className="mt-2.5 max-w-[700px] text-lede text-muted max-sm:hidden">{lede}</p>
  </div>
);

// ---- one subscription's row ----

/** A meter's bar: a `--meter` fill on a `--line` track, `--text-2` once its limit is reached. Never amber or red. */
const Bar = ({ percent, full, label, className }: { readonly percent: number; readonly full: boolean; readonly label: string; readonly className?: string }) => (
  <span role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={label} className={cn("relative block h-1.5 overflow-hidden rounded-[3px] bg-line", className)}>
    <span className={cn("absolute inset-y-0 left-0 rounded-[3px]", full ? "bg-text-2" : "bg-meter")} style={{ width: `${String(percent)}%` }} />
  </span>
);

const meterName = (meter: Meter): string => (meter.window === "session" ? t("claude.meter.session") : t("claude.meter.week"));

const resetsText = (meter: Meter): string | null =>
  meter.resets === null ? null : meter.full ? t("claude.meter.limitReached", { time: meter.resets }) : t("claude.meter.resets", { time: meter.resets });

/** The two meters (F-018/c11): each window's share used and its reset, the row's own figures. Side by side on a phone. */
export const Meters = ({ meters, name, extra }: { readonly meters: readonly Meter[]; readonly name: string; readonly extra: boolean }) => (
  <div data-testid="claude-meters">
    <div className="mt-1.5 max-sm:hidden">
      {meters.map((meter) => (
        <div key={meter.window} data-meter={meter.window} className="grid min-h-[30px] grid-cols-[178px_minmax(0,1fr)_46px_196px] items-center gap-x-4 text-ui">
          <span className="whitespace-nowrap text-text">{meterName(meter)}</span>
          <Bar percent={meter.percent} full={meter.full} label={t("claude.meter.label", { window: meterName(meter), name, percent: meter.percent })} />
          <span className="text-right font-mono font-medium text-text">{`${String(meter.percent)}%`}</span>
          <span className="truncate text-sm text-muted">{resetsText(meter)}</span>
        </div>
      ))}
      {extra ? (
        <div className="grid grid-cols-[178px_minmax(0,1fr)] gap-x-4 pb-1.5 pt-1 text-ui" data-testid="claude-extra">
          <span className="text-text">{t("claude.meter.extra")}</span>
          <span className="text-sm leading-normal text-muted text-pretty">{t("claude.meter.extraBody")}</span>
        </div>
      ) : null}
    </div>
    <div className="ml-[22px] mt-2.5 grid grid-cols-2 gap-x-[18px] sm:hidden">
      {meters.map((meter) => (
        <div key={meter.window}>
          <div className="flex items-baseline whitespace-nowrap text-[13.5px] text-text">
            {meterName(meter)}
            <span className="ml-auto font-mono font-medium">{`${String(meter.percent)}%`}</span>
          </div>
          <Bar percent={meter.percent} full={meter.full} label={t("claude.meter.label", { window: meterName(meter), name, percent: meter.percent })} className="mb-[5px] mt-1.5" />
          <div className="truncate text-[12.5px] text-muted">{resetsText(meter)}</div>
        </div>
      ))}
      {extra ? <p className="col-span-2 mt-2 text-sm leading-normal text-muted">{t("claude.meter.extraBody")}</p> : null}
    </div>
  </div>
);

/** The row's state on its first line: a dot or an icon, then the words. */
const StateLine = ({ look, now, timeZone }: { readonly look: RowLook; readonly now: number; readonly timeZone: string | undefined }) => {
  const icon = (() => {
    switch (look.kind) {
      case "ready":
        return <Dot tone="green" />;
      case "ended":
        return <Dot tone="red" />;
      case "off":
      case "extra":
        return <Dot tone="grey" />;
      case "limited":
        return <CirclePauseIcon aria-hidden className="size-3.5 stroke-[1.75] text-muted" />;
      case "ending":
        return <TriangleAlertIcon aria-hidden className="size-3.5 stroke-[1.75] text-red" />;
      default:
        return look satisfies never;
    }
  })();
  return (
    <span className="ml-auto inline-flex min-w-0 items-center gap-[7px] whitespace-nowrap text-ui text-muted" data-testid="claude-state" data-state={look.kind}>
      {icon}
      {stateText(look, now, timeZone)}
    </span>
  );
};

/** The row's one action: Renew while its sign-in ends soon, Sign in with Claude once it ended (the page's one primary), Disconnect otherwise. */
const RowAction = ({ look, onDisconnect, onRenew }: { readonly look: RowLook; readonly onDisconnect: () => void; readonly onRenew: () => void }) => {
  switch (look.kind) {
    case "ending":
      return (
        <Button size="sm" onClick={onRenew} data-testid="claude-renew" className="shrink-0">
          <ClaudeMark size={14} mono />
          {t("claude.row.renew")}
        </Button>
      );
    case "ended":
      return (
        <Button size="sm" variant="primary" onClick={onRenew} data-testid="claude-sign-in-again" className="shrink-0">
          <ClaudeMark size={14} mono />
          {t("claude.row.signIn")}
        </Button>
      );
    case "off":
    case "extra":
    case "limited":
    case "ready":
      return (
        <Button size="sm" variant="ghost" onClick={onDisconnect} data-testid="claude-disconnect" className="-mr-2.5 shrink-0 text-text max-sm:hidden">
          {t("claude.row.disconnect")}
        </Button>
      );
    default:
      return look satisfies never;
  }
};

/** A project as Use for names it: its colour's square, then its name. */
const ProjectName = ({ id, name }: { readonly id: string; readonly name: string }) => (
  <span className="inline-flex min-w-0 items-center gap-1.5">
    <span aria-hidden className="size-2 shrink-0 rounded-[2px]" style={{ background: projectColour(id) }} />
    <span className="truncate">{name}</span>
  </span>
);

export type UseFor = Subscription["useFor"];
export type ProjectChoice = { readonly id: string; readonly name: string };
/** What Use for saves: all projects, or the chosen ones (at least one). */
export type UseForChoice = { readonly kind: "all-projects" } | { readonly kind: "chosen-projects"; readonly projectIds: readonly string[] };

/**
 * Use for (the targets' choice 23): a select-like trigger, then All projects or Chosen projects with
 * the member's projects as checkboxes, and the strict rule. It saves each change; with Chosen
 * projects picked and none ticked yet, nothing is saved until one is, and the last one can't be
 * unticked (All projects is the way back).
 */
export const UseForMenu = ({ name, useFor, projects, onChange, disabled, open, onOpenChange }: {
  readonly name: string;
  readonly useFor: UseFor;
  readonly projects: readonly ProjectChoice[];
  readonly onChange: (choice: UseForChoice) => void;
  readonly disabled: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) => {
  const [mode, setMode] = useState<UseFor["kind"] | null>(null);
  const shown = mode ?? useFor.kind;
  const chosen: readonly string[] = useFor.kind === "chosen-projects" ? useFor.projects.map((project) => project.id) : [];
  const label =
    useFor.kind === "all-projects" ? (
      t("claude.useFor.all")
    ) : useFor.projects.length === 0 ? (
      t("claude.useFor.chosen")
    ) : (
      <span className="flex min-w-0 items-center gap-1">
        {useFor.projects.map((project, index) => (
          <Fragment key={project.id}>
            {index > 0 ? <span className="text-faint">{t("claude.useFor.comma")}</span> : null}
            <ProjectName id={project.id} name={project.name} />
          </Fragment>
        ))}
      </span>
    );
  return (
    <Popover {...(open === undefined ? {} : { open })} onOpenChange={(next) => { if (!next) setMode(null); onOpenChange?.(next); }}>
      <PopoverTrigger
        disabled={disabled}
        aria-label={t("claude.useFor.label", { name })}
        data-testid="claude-use-for"
        className="inline-flex h-[26px] min-w-0 max-w-[340px] items-center gap-[7px] rounded-md border border-control-line bg-surface pl-[9px] pr-1.5 text-[13.5px] text-text hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal disabled:opacity-50 data-[state=open]:border-faint max-sm:h-9 max-sm:pl-2.5 max-sm:pr-2 max-sm:text-ui"
      >
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 stroke-[1.75] text-faint" />
      </PopoverTrigger>
      <PopoverContent className="w-[300px] p-1.5" data-testid="claude-use-for-menu">
        <RadioGroup
          value={shown}
          onValueChange={(value) => {
            if (value === "all-projects") {
              setMode(null);
              onChange({ kind: "all-projects" });
            } else if (value === "chosen-projects") setMode("chosen-projects");
          }}
          aria-label={t("claude.useFor.label", { name })}
        >
          <label className="flex h-[30px] items-center gap-2.5 rounded-sm px-2 text-ui text-text hover:bg-hover">
            <RadioGroupItem value="all-projects" />
            {t("claude.useFor.all")}
          </label>
          <label className="flex h-[30px] items-center gap-2.5 rounded-sm px-2 text-ui text-text hover:bg-hover">
            <RadioGroupItem value="chosen-projects" />
            {t("claude.useFor.chosen")}
          </label>
        </RadioGroup>
        {shown === "chosen-projects" ? (
          <div className="mb-0.5 ml-[25px]">
            {projects.length === 0 ? <p className="px-2 py-1.5 text-sm text-faint">{t("claude.useFor.noProjects")}</p> : null}
            {projects.map((project) => {
              const on = chosen.includes(project.id);
              return (
                <label key={project.id} className="flex h-[30px] items-center gap-2.5 rounded-sm px-2 text-ui text-text hover:bg-hover">
                  <Checkbox
                    checked={on}
                    disabled={on && chosen.length === 1}
                    onCheckedChange={(state) => {
                      const next = state === true ? [...chosen, project.id] : chosen.filter((id) => id !== project.id);
                      if (next.length > 0) onChange({ kind: "chosen-projects", projectIds: next });
                    }}
                  />
                  <ProjectName id={project.id} name={project.name} />
                </label>
              );
            })}
          </div>
        ) : null}
        <p className="border-t border-line px-2 pb-1 pt-2 text-sm leading-normal text-faint">{t("claude.useFor.strict", { name })}</p>
      </PopoverContent>
    </Popover>
  );
};

/** ostra's share of this subscription's week (F-018/c14): its turns, the tokens on hover. */
export const ShareLine = ({ share }: { readonly share: { readonly turns: number; readonly tokens: string } | null }) =>
  share === null ? null : (
    <span className="ml-auto inline-flex items-baseline gap-[5px] whitespace-nowrap text-sm text-faint max-sm:text-[12.5px]" title={t("claude.row.shareTitle", { tokens: share.tokens })} data-testid="claude-share">
      {t("claude.row.share")}
      <span className="ml-[3px] font-mono text-[12.5px] text-text-2 max-sm:text-xs">{share.turns}</span>
      {t("claude.row.turns")}
    </span>
  );

/** The drag handle's props: a button that lifts the row from the keyboard or follows the pointer. */
export type HandleProps = {
  readonly ref: Ref<HTMLButtonElement>;
  readonly lifted: boolean;
  readonly disabled: boolean;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  readonly onPointerUp: () => void;
};

/** The name, renamed in place: the field with the current name, Save, Escape to leave it. */
export type NameEdit = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
  readonly pending: boolean;
  readonly error: string | null;
  /** Just connected: the field holds the email, selected, and the help says what a name is for. */
  readonly fresh: boolean;
};

export type SubscriptionRowProps = {
  readonly subscription: Subscription;
  readonly look: RowLook;
  /** Its place in the order; `null` when it's the only one (no handle, no number). */
  readonly position: number | null;
  readonly count: number;
  readonly meters: readonly Meter[] | null;
  readonly asOf: string | null;
  readonly note: string | null;
  readonly unnamed: boolean;
  readonly share: { readonly turns: number; readonly tokens: string } | null;
  readonly now: number;
  readonly timeZone?: string;
  readonly handle: HandleProps | null;
  readonly edit: NameEdit | null;
  readonly useFor: ReactNode;
  readonly onRename: () => void;
  readonly onDisconnect: () => void;
  readonly onRenew: () => void;
  readonly onMove: (step: -1 | 1) => void;
};

/**
 * One subscription (F-018/c7): its handle and place, its name (the email until named, a pencil to
 * rename), its state and action; the account and the plan when Claude names it, `As of`; its own two
 * meters, or the note that takes their place; Use for and ostra's share. On a phone the row's `⋯`
 * holds Move up, Move down, Rename and Disconnect, and there's no handle.
 */
export const SubscriptionRow = ({ subscription, look, position, count, meters, asOf, note, unnamed, share, now, timeZone, handle, edit, useFor, onRename, onDisconnect, onRenew, onMove }: SubscriptionRowProps) => {
  const off = look.kind === "off";
  const pasted = subscription.method === "pasted" && subscription.email === null;
  const facts: ReactNode[] = [];
  if (pasted) facts.push(<span key="none">{t("claude.row.noAccount")}</span>);
  else if (!unnamed && subscription.email !== null) facts.push(<span key="email" className="font-mono text-[12.5px] text-muted max-sm:text-[13px]">{subscription.email}</span>);
  if (subscription.plan !== null) {
    facts.push(
      <span key="plan" className="inline-flex h-5 items-center rounded-sm border border-line-2 px-1.5 text-xs text-text-2" data-testid="claude-plan">
        {subscription.plan}
      </span>,
    );
  }
  const showMeters = !off && note === null && edit?.fresh !== true;
  const lineTwo = facts.length > 0 || (showMeters && asOf !== null);
  return (
    <li
      data-testid="claude-subscription"
      data-subscription={subscription.name}
      data-claude-row
      className={cn("grid border-b border-line py-3 pb-[13px] max-sm:pb-3 max-sm:pt-2.5", position === null ? "grid-cols-[minmax(0,1fr)]" : "grid-cols-[44px_minmax(0,1fr)] max-sm:grid-cols-[22px_minmax(0,1fr)]", handle?.lifted === true && "rounded-md border-b-transparent bg-sel")}
    >
      {position === null ? null : (
        <div className="flex h-7 items-center gap-[3px] max-sm:h-8">
          {handle === null ? null : (
            <button
              type="button"
              ref={handle.ref}
              aria-label={t("claude.row.move", { name: subscription.name })}
              aria-roledescription={t("claude.row.sortable")}
              aria-description={t("claude.row.moveHint")}
              title={t("claude.row.moveHint")}
              aria-pressed={handle.lifted}
              aria-disabled={handle.disabled}
              data-testid="claude-handle"
              className={cn(
                "-ml-1 grid h-[26px] w-[22px] touch-none place-items-center rounded-[5px] text-faint hover:bg-hover focus-visible:outline-2 focus-visible:outline-teal max-sm:hidden",
                handle.lifted && "text-text outline outline-1 outline-line-3",
                handle.disabled ? "cursor-default opacity-50" : "cursor-grab",
              )}
              onKeyDown={handle.onKeyDown}
              onPointerDown={handle.onPointerDown}
              onPointerMove={handle.onPointerMove}
              onPointerUp={handle.onPointerUp}
              onPointerCancel={handle.onPointerUp}
            >
              <GripVerticalIcon aria-hidden className="size-[15px] stroke-[1.75]" />
            </button>
          )}
          <span className="font-mono text-[12.5px] text-faint max-sm:text-[13px]">{position}</span>
        </div>
      )}
      <div className="min-w-0">
        <div className="flex min-h-7 items-center gap-2.5 max-sm:min-h-8 max-sm:gap-2">
          {edit === null ? (
            <>
              <span className={cn("min-w-0 truncate", unnamed ? "font-mono text-ui text-text" : "text-[15px] font-semibold text-text max-sm:text-base")} data-testid="claude-name">
                {subscription.name}
              </span>
              <button
                type="button"
                onClick={onRename}
                aria-label={unnamed ? t("claude.row.nameIt") : t("claude.row.rename")}
                title={unnamed ? t("claude.row.nameIt") : t("claude.row.rename")}
                className="-ml-1 grid size-6 shrink-0 place-items-center rounded-sm text-faint hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-teal max-sm:hidden"
                data-testid="claude-rename"
              >
                <PencilIcon aria-hidden className="size-[13px] stroke-[1.75]" />
              </button>
            </>
          ) : (
            <form
              className="flex min-w-0 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                edit.onSave();
              }}
            >
              <Input
                autoFocus
                value={edit.value}
                maxLength={NAME_MAX}
                aria-label={t("claude.row.nameLabel", { name: subscription.name })}
                aria-invalid={edit.error !== null}
                onFocus={(event) => { event.currentTarget.select(); }}
                onChange={(event) => { edit.onChange(event.target.value); }}
                onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); edit.onCancel(); } }}
                className="h-[30px] w-[300px] min-w-0 text-[13.5px] max-sm:h-11 max-sm:flex-1"
                data-testid="claude-name-field"
              />
              <Button type="submit" size="sm" disabled={edit.pending} className="max-sm:h-11">
                {edit.pending ? t("common.saving") : t("common.save")}
              </Button>
            </form>
          )}
          {edit === null ? <StateLine look={look} now={now} timeZone={timeZone} /> : null}
          {edit === null ? <RowAction look={look} onDisconnect={onDisconnect} onRenew={onRenew} /> : null}
          {edit === null ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={t("claude.row.more", { name: subscription.name })}
                className="-mr-2.5 grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-hover sm:hidden"
                data-testid="claude-row-menu"
              >
                <EllipsisIcon aria-hidden className="size-[18px] stroke-[1.75]" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {position === null ? null : (
                  <>
                    <DropdownMenuItem disabled={position <= 1} onSelect={() => { onMove(-1); }}>{t("claude.row.moveUp")}</DropdownMenuItem>
                    <DropdownMenuItem disabled={position >= count} onSelect={() => { onMove(1); }}>{t("claude.row.moveDown")}</DropdownMenuItem>
                  </>
                )}
                <DropdownMenuItem onSelect={onRename}>{unnamed ? t("claude.row.nameIt") : t("claude.row.rename")}</DropdownMenuItem>
                <DropdownMenuItem onSelect={onDisconnect} className="text-red">{t("claude.row.disconnect")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        {edit?.error === null || edit === null ? null : (
          <p role="alert" className="mt-1 text-sm text-red">{edit.error}</p>
        )}
        {lineTwo ? (
          <div className="mt-px flex min-w-0 items-center gap-1.5 whitespace-nowrap text-sm text-faint">
            {facts.map((fact, index) => (
              <Fragment key={index}>
                {index > 0 ? <span aria-hidden className="text-faint">{t("claude.row.dot")}</span> : null}
                {fact}
              </Fragment>
            ))}
            {showMeters && asOf !== null ? (
              <span className="ml-auto inline-flex items-center gap-[5px] text-faint max-sm:text-[12.5px]" data-testid="claude-as-of">
                <ClockIcon aria-hidden className="size-[13px] stroke-[1.75] max-sm:size-3" />
                {asOf}
              </span>
            ) : null}
          </div>
        ) : null}
        {off ? null : note !== null ? (
          <p className="mt-1.5 max-w-[640px] text-sm leading-normal text-muted text-pretty" data-testid="claude-row-note">{note}</p>
        ) : edit?.fresh === true || meters === null ? (
          <p className="mt-1 flex min-h-[30px] items-center gap-[7px] text-sm text-muted max-sm:ml-0" data-testid="claude-no-usage">
            <GaugeIcon aria-hidden className="size-3.5 stroke-[1.75] text-faint" />
            {t("claude.meter.none")}
          </p>
        ) : (
          <Meters meters={meters} name={subscription.name} extra={look.kind === "extra"} />
        )}
        {off ? null : edit?.fresh === true ? (
          <p className="mt-1.5 text-sm text-faint" data-testid="claude-name-help">
            {tNodes("claude.naming.help", { example: <span className="text-text-2">{t("claude.naming.example")}</span> })}
          </p>
        ) : (
          <div className="mt-1.5 flex min-w-0 items-center gap-2.5 whitespace-nowrap text-sm text-muted max-sm:mt-2.5 max-sm:gap-2 max-sm:text-[13.5px]">
            <span>{t("claude.useFor.title")}</span>
            {useFor}
            <ShareLine share={share} />
          </div>
        )}
      </div>
    </li>
  );
};

// ---- under the list ----

/** The note under the list when every one is at a limit, or the organization turned them off. */
export const ListNote = ({ kind, children }: { readonly kind: "wait" | "off"; readonly children: ReactNode }) => (
  <p className="mt-3 flex max-w-[700px] items-start gap-2 text-sm leading-normal text-muted" data-testid="claude-list-note" data-note={kind}>
    {kind === "wait" ? <CirclePauseIcon aria-hidden className="mt-[3px] size-3.5 shrink-0 stroke-[1.75] text-faint" /> : <InfoIcon aria-hidden className="mt-[3px] size-3.5 shrink-0 stroke-[1.75] text-faint" />}
    <span className="text-pretty">{children}</span>
  </p>
);

/** Connect another subscription, what the order means, and whose figures these are. */
export const ListFoot = ({ several, onAdd, adding }: { readonly several: boolean; readonly onAdd: () => void; readonly adding: boolean }) => (
  <>
    {adding ? null : (
      <div className="mt-3 flex items-center gap-3 max-sm:mt-3.5">
        <Button size="sm" onClick={onAdd} data-testid="claude-add" className="max-sm:h-11 max-sm:w-full max-sm:text-[15px]">
          <PlusIcon aria-hidden className="size-3.5 stroke-[1.75]" />
          {t("claude.add.button")}
        </Button>
        <span className="text-sm text-faint max-sm:hidden">{t("claude.add.help")}</span>
      </div>
    )}
    {several ? <p className="mt-2.5 max-w-[700px] text-sm leading-normal text-faint text-pretty max-sm:hidden">{t("claude.add.hint")}</p> : null}
    <p className="mt-3.5 flex max-w-[640px] items-start gap-2 text-sm text-faint">
      <LockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 stroke-[1.75]" />
      <span className="max-sm:hidden">{t("claude.add.foot")}</span>
      <span className="sm:hidden">{t("claude.add.footPhone")}</span>
    </p>
  </>
);

// ---- connecting: Claude's own sign-in in a new tab, then the code; or a pasted token ----

/** A step's 22px circle: its number, a ring while it's the one to do, a green tick once done, red on a refusal. */
const Tick = ({ look, n }: { readonly look: "done" | "current" | "later" | "failed"; readonly n: number }) => (
  <span
    data-tick={look}
    className={cn(
      "grid size-[22px] shrink-0 place-items-center rounded-full font-mono text-[11.5px] font-medium",
      look === "done" && "bg-green text-on-primary",
      look === "current" && "border border-text text-text",
      look === "later" && "border border-line-2 text-muted",
      look === "failed" && "border border-red text-red",
    )}
  >
    {look === "done" ? <CheckIcon aria-label={t("checklist.done")} className="size-[13px] stroke-[2.5]" /> : n}
  </span>
);

/** Where the connecting is: step 1 to start, step 2 with Claude's tab open, or the paste fallback. */
export type ConnectStage = { readonly kind: "sign-in" } | { readonly kind: "code"; readonly startedAt: number; readonly url: string } | { readonly kind: "paste" };

export type ConnectProps = {
  /** The first one, another under the list, or renewing one whose sign-in ends. */
  readonly purpose: { readonly kind: "first" } | { readonly kind: "another" } | { readonly kind: "renew"; readonly name: string };
  readonly stage: ConnectStage;
  readonly startedAt: string | null;
  readonly value: string;
  readonly onValue: (value: string) => void;
  readonly onSignIn: () => void;
  readonly signingIn: boolean;
  readonly onConnect: () => void;
  readonly connecting: boolean;
  readonly onPaste: () => void;
  readonly onSignInInstead: () => void;
  readonly onStartAgain: () => void;
  readonly onCancel: (() => void) | null;
  readonly error: string | null;
};

/**
 * Connecting (F-018/c6): Sign in with Claude opens claude.ai's sign-in in a new tab, then the code
 * Claude shows and Connect; or a token from `claude setup-token`. The field is a plain input that
 * the view clears after each send: nothing keeps the code or the token.
 */
export const ConnectSteps = ({ purpose, stage, startedAt, value, onValue, onSignIn, signingIn, onConnect, connecting, onPaste, onSignInInstead, onStartAgain, onCancel, error }: ConnectProps) => {
  const [shown, setShown] = useState(false);
  const failed = error !== null;
  const title = purpose.kind === "first" ? t("claude.connect.title") : purpose.kind === "another" ? t("claude.connect.titleAnother") : t("claude.connect.titleRenew", { name: purpose.name });
  const step = stage.kind === "code" ? 2 : 1;
  const errorLine = error === null ? null : (
    <p role="alert" className="flex items-start gap-[7px] text-[13.5px] leading-normal text-text-2" data-testid="claude-connect-error">
      <CircleXIcon aria-hidden className="mt-[3px] size-3.5 shrink-0 stroke-[1.75] text-red" />
      <span className="max-w-[470px]">{error}</span>
    </p>
  );
  const actions = (
    <div className="flex flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch">
      <Button variant={failed ? "outline" : "primary"} type="submit" disabled={connecting || value.trim() === ""} className="max-sm:h-11 max-sm:text-[15px]" data-testid="claude-connect">
        {connecting ? t("claude.connect.connecting") : t("claude.connect.connect")}
      </Button>
      {stage.kind === "paste" ? <span className="max-w-[380px] text-[12.5px] text-faint">{t("claude.paste.help")}</span> : null}
      {onCancel === null ? null : (
        <Button variant="ghost" type="button" onClick={onCancel} className="max-sm:h-11">
          {t("common.cancel")}
        </Button>
      )}
    </div>
  );
  return (
    <section className="mt-[26px] max-sm:mt-3" data-testid="claude-connect-steps" data-stage={stage.kind}>
      {startedAt === null ? null : (
        <p className="mb-3 text-sm text-faint" data-testid="claude-started">
          {tNodes("claude.connect.started", { time: <span className="font-mono text-[12.5px] text-muted">{startedAt}</span> })}{" "}
          <button type="button" onClick={onStartAgain} className="text-teal hover:underline">{t("claude.connect.startAgain")}</button>
        </p>
      )}
      <div className="mb-1.5 flex h-[30px] items-center gap-2 max-sm:hidden">
        <h2 className="text-body font-semibold">{title}</h2>
        <span className="font-mono text-[12.5px] text-faint">{t("claude.connect.of", { step })}</span>
      </div>
      <ol className="border-t border-line">
        {stage.kind === "paste" ? (
          <li className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 border-b border-line pb-[15px] pt-3.5 max-sm:gap-x-2.5">
            <Tick look={failed ? "failed" : "current"} n={1} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 text-body font-medium leading-[22px]">
                {tNodes("claude.paste.title", { command: <code className="font-mono text-[13.5px]">{t("claude.paste.command")}</code> })}
                <button type="button" onClick={onSignInInstead} className="ml-auto text-[13.5px] font-normal text-teal hover:underline">{t("claude.paste.signInInstead")}</button>
              </div>
              <p className="mt-0.5 max-w-[600px] text-[13.5px] leading-normal text-muted text-pretty">
                {tNodes("claude.paste.body", {
                  command: <code className="font-mono text-[12.5px] text-text-2">{t("claude.paste.command")}</code>,
                  prefix: <code className="font-mono text-[12.5px] text-text-2">{t("claude.paste.prefix")}</code>,
                })}
              </p>
              <form className="mt-3 flex max-w-[470px] flex-col gap-2.5" onSubmit={(event) => { event.preventDefault(); onConnect(); }}>
                <label className="flex flex-col gap-[5px]">
                  <span className="flex items-center gap-2 text-[12.5px] font-medium text-muted">
                    {t("claude.paste.token")}
                    <span className="ml-auto font-normal text-faint">
                      {tNodes("claude.paste.tokenHint", { command: <code className="font-mono text-xs">{t("claude.paste.command")}</code> })}
                    </span>
                  </span>
                  <span className="relative flex">
                    <Input
                      type={shown ? "text" : "password"}
                      autoComplete="off"
                      spellCheck={false}
                      value={value}
                      onChange={(event) => { onValue(event.target.value); }}
                      aria-invalid={failed}
                      className="h-8 pr-9 font-mono text-[13px] max-sm:h-11"
                      data-testid="claude-token-field"
                    />
                    <button
                      type="button"
                      onClick={() => { setShown(!shown); }}
                      aria-label={shown ? t("claude.paste.hide") : t("claude.paste.show")}
                      className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-sm text-faint hover:text-text"
                    >
                      {shown ? <EyeIcon aria-hidden className="size-[15px] stroke-[1.75]" /> : <EyeOffIcon aria-hidden className="size-[15px] stroke-[1.75]" />}
                    </button>
                  </span>
                </label>
                {errorLine}
                {actions}
              </form>
            </div>
          </li>
        ) : (
          <>
            <li className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 border-b border-line pb-[15px] pt-3.5 max-sm:gap-x-2.5" data-step="sign-in">
              <Tick look={stage.kind === "code" ? "done" : "current"} n={1} />
              <div className="min-w-0">
                <div className="flex items-center gap-2.5 text-body font-medium leading-[22px]">
                  <span className={stage.kind === "code" ? "text-muted" : "text-text"}>{t("claude.connect.step1")}</span>
                  {stage.kind === "code" ? (
                    <a href={stage.url} target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex items-center gap-1 text-[13.5px] font-normal text-teal hover:underline max-sm:hidden">
                      {t("claude.connect.openAgain")}
                      <ArrowUpRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
                    </a>
                  ) : null}
                </div>
                {stage.kind === "code" ? (
                  <p className="mt-0.5 text-[13.5px] leading-normal text-muted">
                    {tNodes("claude.connect.opened", { time: <span className="font-mono text-[12.5px] text-text-2">{startedAt}</span> })}
                  </p>
                ) : (
                  <>
                    <p className="mt-0.5 max-w-[600px] text-[13.5px] leading-normal text-muted">{t("claude.connect.step1Body")}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-3.5">
                      <Button variant="primary" onClick={onSignIn} disabled={signingIn} data-testid="claude-sign-in" className="max-sm:h-11 max-sm:text-[15px]">
                        <ClaudeMark size={15} mono />
                        {signingIn ? t("claude.connect.opening") : t("claude.connect.signIn")}
                        <ArrowUpRightIcon aria-hidden className="stroke-[1.75]" />
                      </Button>
                      <span className="text-sm text-faint">{t("claude.connect.or")}</span>
                      <button type="button" onClick={onPaste} className="text-ui text-teal hover:underline" data-testid="claude-paste-instead">{t("claude.connect.pasteInstead")}</button>
                      {onCancel === null ? null : (
                        <Button variant="ghost" onClick={onCancel} className="ml-auto max-sm:h-11">
                          {t("common.cancel")}
                        </Button>
                      )}
                    </div>
                    {error === null ? null : <div className="mt-3">{errorLine}</div>}
                  </>
                )}
              </div>
            </li>
            <li className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 border-b border-line pb-[15px] pt-3.5 max-sm:gap-x-2.5" data-step="code">
              <Tick look={stage.kind === "code" ? (failed ? "failed" : "current") : "later"} n={2} />
              <div className="min-w-0">
                <div className={cn("text-body font-medium leading-[22px]", stage.kind === "code" ? "text-text" : "text-muted")}>{t("claude.connect.step2")}</div>
                {stage.kind === "code" ? (
                  <>
                    <p className="mt-0.5 max-w-[600px] text-[13.5px] leading-normal text-muted">{t("claude.connect.step2Body")}</p>
                    <form className="mt-3 flex max-w-[470px] flex-col gap-2.5" onSubmit={(event) => { event.preventDefault(); onConnect(); }}>
                      <label className="flex flex-col gap-[5px]">
                        <span className="text-[12.5px] font-medium text-muted">{t("claude.connect.code")}</span>
                        <Input
                          autoFocus
                          autoComplete="off"
                          spellCheck={false}
                          value={value}
                          onChange={(event) => { onValue(event.target.value); }}
                          aria-invalid={failed}
                          className="h-8 font-mono text-[13px] max-sm:h-11"
                          data-testid="claude-code-field"
                        />
                      </label>
                      {errorLine}
                      {actions}
                    </form>
                  </>
                ) : null}
              </div>
            </li>
          </>
        )}
      </ol>
    </section>
  );
};

/** Under the steps while nothing is connected: what happens until then. On a phone, with Claude's tab open, where to go next. */
export const ConnectFoot = ({ codeStep }: { readonly codeStep: boolean }) => (
  <>
    <p className={cn("mt-3.5 flex max-w-[640px] items-start gap-2 text-sm leading-normal text-faint", codeStep && "max-sm:hidden")}>
      <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 stroke-[1.75]" />
      <span className="text-pretty">{t("claude.connect.until")}</span>
    </p>
    {codeStep ? (
      <p className="mt-3 flex items-start gap-2 text-sm leading-normal text-faint sm:hidden">
        <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 stroke-[1.75]" />
        <span>{t("claude.connect.phoneNote")}</span>
      </p>
    ) : null}
  </>
);

/** Right after connecting: whose account it is, and where it sits in the order. */
export const ConnectedLine = ({ children }: { readonly children: ReactNode }) => (
  <p role="status" className="mb-2.5 flex items-center gap-[7px] text-[13.5px] text-text-2" data-testid="claude-connected">
    <CheckIcon aria-hidden className="size-3.5 shrink-0 stroke-2 text-green" />
    <span className="min-w-0">{children}</span>
  </p>
);

// ---- the Disconnect dialog's body (F-018/c15) ----

export const DisconnectBody = ({ lines, loading }: { readonly lines: readonly { readonly key: string; readonly text: string }[]; readonly loading: boolean }) => (
  <div data-testid="claude-disconnect-body">
    <p>
      {t("claude.disconnect.forgets")}{" "}
      {loading ? <span className="text-faint">{t("claude.disconnect.loading")}</span> : lines.length === 0 ? t("claude.disconnect.noTasks") : null}
    </p>
    {lines.length === 0 ? null : (
      <ul className="mt-1.5 space-y-1" data-testid="claude-disconnect-tasks">
        {lines.map((line) => (
          <li key={line.key} data-task={line.key}>
            {fillNodes(line.text, { task: <code className="font-mono text-[13px] text-text-2">{line.key}</code> })}
          </li>
        ))}
      </ul>
    )}
    <p className="mt-2.5">
      {t("claude.disconnect.revoke")}{" "}
      <a href="https://claude.ai/settings/claude-code" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-teal hover:underline">
        {t("claude.disconnect.claudeAi")}
        <ArrowUpRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
      </a>
    </p>
  </div>
);

// ---- the properties panel ----

const PanelGroup = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <div className="border-b border-line pb-3.5 [&+&]:mt-3.5">
    <h3 className="mb-1.5 text-xs font-medium text-faint">{title}</h3>
    {children}
  </div>
);

const PanelList = ({ items }: { readonly items: readonly { readonly icon: ReactNode; readonly text: string }[] }) => (
  <ul className="mt-0.5">
    {items.map((item) => (
      <li key={item.text} className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2 py-[3px] text-sm leading-normal text-muted [&_svg]:mt-[3px] [&_svg]:size-[13px] [&_svg]:stroke-[1.75] [&_svg]:text-faint">
        {item.icon}
        <span className="text-pretty">{item.text}</span>
      </li>
    ))}
  </ul>
);

/** The page's panel: how a task picks one (with several), who sees what, and a folded Details; not connected, what it's for and what ostra sees first. */
export const ClaudePanel = ({ connected, several, organization, profiles }: { readonly connected: boolean; readonly several: boolean; readonly organization: string; readonly profiles: readonly string[] }) => {
  const names = profiles.map((name, index) => (
    <Fragment key={name}>
      {index === 0 ? null : index === profiles.length - 1 ? ` ${t("claude.panel.and")} ` : t("claude.useFor.comma")}
      <span className="text-text-2">{name}</span>
    </Fragment>
  ));
  return (
    <div data-testid="claude-panel">
      {connected ? null : (
        <>
          <PanelGroup title={t("claude.panel.for")}>
            <p className="text-sm leading-normal text-muted text-pretty" data-testid="claude-panel-for">
              {profiles.length === 0
                ? t("claude.panel.forNone", { organization })
                : tNodes(profiles.length === 1 ? "claude.panel.forProfile" : "claude.panel.forProfiles", { organization, profiles: names })}
            </p>
          </PanelGroup>
          <PanelGroup title={t("claude.panel.sees")}>
            <PanelList
              items={[
                { icon: <AtSignIcon aria-hidden />, text: t("claude.panel.sees1") },
                { icon: <GaugeIcon aria-hidden />, text: t("claude.panel.sees2") },
                { icon: <CalendarIcon aria-hidden />, text: t("claude.panel.sees3") },
              ]}
            />
          </PanelGroup>
        </>
      )}
      {connected && several ? (
        <PanelGroup title={t("claude.panel.picks")}>
          <PanelList
            items={[
              { icon: <ListOrderedIcon aria-hidden />, text: t("claude.panel.picks1") },
              { icon: <CircleArrowRightIcon aria-hidden />, text: t("claude.panel.picks2") },
              { icon: <CirclePauseIcon aria-hidden />, text: t("claude.panel.picks3") },
              { icon: <PinIcon aria-hidden />, text: t("claude.panel.picks4") },
            ]}
          />
        </PanelGroup>
      ) : null}
      <PanelGroup title={t("claude.panel.who")}>
        <PanelList
          items={[
            { icon: <EyeIcon aria-hidden />, text: t("claude.panel.who1") },
            { icon: <UsersIcon aria-hidden />, text: t("claude.panel.who2") },
          ]}
        />
      </PanelGroup>
      <div className="mt-2">
        <DetailsFold testId="claude-panel-details">
          <PanelList
            items={[
              { icon: <LockIcon aria-hidden />, text: t("claude.panel.details1") },
              { icon: <ServerIcon aria-hidden />, text: t("claude.panel.details2") },
              { icon: <RefreshCwIcon aria-hidden />, text: t("claude.panel.details3") },
            ]}
          />
        </DetailsFold>
      </div>
    </div>
  );
};
