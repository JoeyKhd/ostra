"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChartNoAxesColumnIcon, EyeOffIcon, LockIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import { PropDensity, PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Dot } from "@/components/ui/status";
import { Switch } from "@/components/ui/switch";
import { errorText } from "@/lib/errors";
import { formatCount, formatTokens } from "@/lib/format";
import { fillNodes, tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { profilesLine, switchMove, turnOffBody } from "./claude-subscriptions-words";

// Models › Keys' `Claude subscriptions` (milestone 12, F-018/c10, c11; spec section 5.8; ticket 18;
// target `models-subscriptions`): the organization's switch for members' own Claude subscriptions,
// on by default, and the panel that sums it up. Turning it off asks first, naming the profiles and
// the running tasks it stops after their current step; turning it on doesn't ask. An admin sees
// counts and ostra's own turns and tokens: never a member's percentage, limit, reset, subscription
// name or how many subscriptions a member has (the API gives none of them).

export type SubscriptionsView = RouterOutputs["models"]["subscriptions"]["get"];

const LINK_TO_INSIGHTS = "/organization/insights#subscription-use";

/** A number in the section's and the panel's mono. */
const Figure = ({ children, className }: { readonly children: string; readonly className?: string }) => (
  <span className={className ?? "font-mono text-[12.5px] text-text-2"}>{children}</span>
);

/** The setting's row: the switch, its label and description, and the counts. Presentational. */
export const SubscriptionsSetting = ({ view, on, pending, onCheckedChange, switchRef, onSelect }: {
  readonly view: SubscriptionsView;
  /** What the switch shows: the saved state, or the one being saved. */
  readonly on: boolean;
  readonly pending: boolean;
  readonly onCheckedChange: (next: boolean) => void;
  readonly switchRef?: Ref<HTMLButtonElement>;
  /** Shows the setting's panel: a click on the row, or the switch's focus. */
  readonly onSelect?: () => void;
}) => {
  const labelId = useId();
  const bodyId = useId();
  return (
    <div
      className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-x-3.5 border-y border-line px-2 pb-3.5 pt-[13px]"
      data-testid="claude-subscriptions"
      data-on={on}
      {...(onSelect === undefined ? {} : { onClick: onSelect, onFocus: onSelect })}
    >
      <Switch
        {...(switchRef === undefined ? {} : { ref: switchRef })}
        checked={on}
        disabled={pending}
        aria-labelledby={labelId}
        aria-describedby={bodyId}
        onCheckedChange={onCheckedChange}
        className="mt-0.5"
        data-testid="claude-subscriptions-switch"
      />
      <div className="min-w-0">
        <div id={labelId} className="text-body font-medium leading-[22px] text-text">{t("models.subscriptions.label")}</div>
        <p id={bodyId} className="mt-0.5 max-w-[620px] text-[13.5px] leading-normal text-muted">
          {tNodes("models.subscriptions.body", { where: <b className="whitespace-nowrap font-medium text-text">{t("models.subscriptions.where")}</b> })}
        </p>
        {/* One line from `sm` up; on a phone, two lines and no dot left dangling. */}
        <p className="mt-2 flex items-start gap-x-2.5 gap-y-0.5 text-sm text-faint max-sm:flex-col sm:items-center" data-testid="claude-subscriptions-counts">
          <span>{tNodes("models.subscriptions.connected", { n: <Figure>{String(view.membersConnected)}</Figure>, total: String(view.members) })}</span>
          <span aria-hidden className="max-sm:hidden">·</span>
          <span>
            {fillNodes(t(view.profilesPaid === 1 ? "models.subscriptions.profilesOne" : "models.subscriptions.profilesMany"), {
              n: <Figure>{String(view.profilesPaid)}</Figure>,
            })}
          </span>
        </p>
      </div>
    </div>
  );
};

/**
 * The section under the keys, with its switch: turning it off opens the dialog, whose words come
 * from the counts read when it opens; turning it on saves at once.
 */
export const ClaudeSubscriptionsSection = ({ view, onSelect }: { readonly view: SubscriptionsView | undefined; readonly onSelect: () => void }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const switchRef = useRef<HTMLButtonElement | null>(null);
  const [asking, setAsking] = useState(false);
  const queryKey = trpc.models.subscriptions.get.queryKey();
  const save = useMutation(
    trpc.models.subscriptions.set.mutationOptions({
      onSuccess: async (answer) => {
        queryClient.setQueryData(queryKey, (old) => (old === undefined ? old : { ...old, on: answer.on, runningTasks: answer.runningTasks }));
        setAsking(false);
        await queryClient.invalidateQueries({ queryKey });
      },
    }),
  );
  const shown = save.isPending ? save.variables.on : (view?.on ?? true);
  return (
    <Section title={t("models.subscriptions.title")} note={t("models.subscriptions.note")} className="mt-7">
      {view === undefined ? (
        <Skeleton className="h-[106px] w-full" />
      ) : (
        <SubscriptionsSetting
          view={view}
          on={shown}
          pending={save.isPending}
          switchRef={switchRef}
          onSelect={onSelect}
          onCheckedChange={(next) => {
            if (switchMove(next) === "ask") {
              setAsking(true);
              // The running tasks change by the minute: the dialog names them as they are now.
              void queryClient.invalidateQueries({ queryKey });
            } else save.mutate({ on: true });
          }}
        />
      )}
      {save.error === null || asking ? null : <p role="alert" className="mt-2 text-sm text-red">{errorText(save.error)}</p>}
      <AlertDialog open={asking} onOpenChange={(open) => { if (!open && !save.isPending) setAsking(false); }}>
        <AlertDialogContent
          title={t("models.subscriptions.confirmTitle")}
          body={<span data-testid="claude-subscriptions-confirm">{turnOffBody(view?.profilesPaid ?? 0, view?.runningTasks ?? 0)}</span>}
          cancel={t("models.subscriptions.cancel")}
          action={t("models.subscriptions.confirm")}
          onAction={() => { save.mutate({ on: false }); }}
          pending={{ busy: save.isPending, label: t("models.subscriptions.turningOff"), error: save.error === null ? null : errorText(save.error) }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            switchRef.current?.focus();
          }}
        />
      </AlertDialog>
    </Section>
  );
};

const SeeLine = ({ icon: Icon, children }: { readonly icon: LucideIcon; readonly children: string }) => (
  <li className="grid grid-cols-[16px_minmax(0,1fr)] gap-x-2 py-[3px] text-sm leading-normal text-muted">
    <Icon aria-hidden className="mt-[3px] size-[13px] stroke-[1.75] text-faint" />
    <span>{children}</span>
  </li>
);

/**
 * The properties panel when nothing else is picked on the Keys tab: the setting, members connected,
 * the profiles paid by them, this week's turns and tokens with the way to Insights, what admins see
 * and what turning it off does.
 */
export const ClaudeSubscriptionsPanel = ({ view, profileNames }: { readonly view: SubscriptionsView | undefined; readonly profileNames: readonly string[] }) => {
  const profiles = profilesLine(profileNames);
  const value = (node: ReactNode) => (view === undefined ? <Skeleton className="h-4 w-24" /> : node);
  return (
    <div data-testid="claude-subscriptions-panel">
      <PropDensity value="compact">
        <PropGroup title={t("models.subscriptions.panelTitle")}>
          <PropRow label={t("models.subscriptions.setting")} labelWidth={96}>
            {value(
              view?.on === false ? (
                <>
                  <Dot tone="grey" />
                  {t("models.subscriptions.off")}
                </>
              ) : (
                <>
                  <Dot tone="green" />
                  {t("models.subscriptions.on")}
                  <span className="-ml-0.5 text-faint">{t("models.subscriptions.theDefault")}</span>
                </>
              ),
            )}
          </PropRow>
          <PropRow label={t("models.subscriptions.connectedLabel")} labelWidth={96}>
            {value(
              <span className="text-muted">
                {tNodes("models.subscriptions.connectedValue", { n: <Figure className="font-mono text-[13.5px] text-text">{String(view?.membersConnected ?? 0)}</Figure>, total: String(view?.members ?? 0) })}
              </span>,
            )}
          </PropRow>
          <PropRow label={t("models.subscriptions.profiles")} labelWidth={96}>
            {profiles === null ? (
              <span className="text-faint">{t("models.subscriptions.noProfiles")}</span>
            ) : (
              <>
                <span className="min-w-0 truncate">{profiles.first}</span>
                {profiles.more === 0 ? null : <span className="-ml-0.5 shrink-0 text-faint">{t("models.subscriptions.andMore", { n: profiles.more })}</span>}
              </>
            )}
          </PropRow>
          <PropRow label={t("models.subscriptions.week")} labelWidth={96}>
            {value(
              <span className="text-muted" data-testid="claude-subscriptions-week">
                {tNodes("models.subscriptions.weekValue", {
                  turns: <Figure className="font-mono text-[13.5px] text-text">{formatCount(view?.week.turns ?? 0)}</Figure>,
                  tokens: <Figure className="font-mono text-[13.5px] text-text">{formatTokens(view?.week.tokens ?? 0)}</Figure>,
                })}
              </span>,
            )}
          </PropRow>
          <div className="grid min-h-7 grid-cols-[96px_minmax(0,1fr)] items-center gap-2 text-ui">
            <span />
            <Link href={LINK_TO_INSIGHTS} className="text-teal hover:underline">{t("models.subscriptions.insights")}</Link>
          </div>
        </PropGroup>
        <PropGroup title={t("models.subscriptions.seeTitle")}>
          <ul className="mt-0.5">
            <SeeLine icon={ChartNoAxesColumnIcon}>{t("models.subscriptions.seeUse")}</SeeLine>
            <SeeLine icon={EyeOffIcon}>{t("models.subscriptions.seeLimits")}</SeeLine>
            <SeeLine icon={LockIcon}>{t("models.subscriptions.seeSignIn")}</SeeLine>
          </ul>
        </PropGroup>
        <PropGroup title={t("models.subscriptions.offTitle")}>
          <p className="text-sm leading-normal text-muted">{t("models.subscriptions.offBody")}</p>
        </PropGroup>
      </PropDensity>
    </div>
  );
};
