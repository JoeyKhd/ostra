"use client";

import { BanIcon, KeyRoundIcon, UsersIcon } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import type { ReactNode } from "react";

import type { AgentPaidBy } from "@ostra/protocol";

import { ClaudeMark } from "@/components/claude/claude-mark";
import { DetailsFold } from "@/components/ui/details-fold";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import { fillNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";

import type { ModelName } from "./editor-draft";
import { keyBody, paidByHint } from "./paid-by";
import type { AgentView, OptionRow, SubscriptionModel } from "./paid-by";
import type { ProfileDetail } from "./profile-types";

// The profile editor's Paid by, Claude's models and the agent's options (milestone 12, F-018/c5,
// F-021; targets `profile-claude` and `admin-claude-states`). Two radio rows of the effort field's
// kind, between Name and Agent and the model, only for an agent a member's subscription can pay.

/** The editor's line for the switch and members connected (`agentProfiles.get`'s, admins only). */
export type MemberSubscriptionsLine = NonNullable<ProfileDetail["memberSubscriptions"]>;

const MODELS_HREF = "/organization/models";

/** A sentence with its `{where}` filled by a node: a bold place or a link. */
const withWhere = (text: string, where: ReactNode): ReactNode => fillNodes(text, { where });

const PayRow = ({ value, chosen, disabled, icon, title, children }: {
  readonly value: AgentPaidBy;
  readonly chosen: boolean;
  readonly disabled: boolean;
  readonly icon: ReactNode;
  readonly title: string;
  readonly children: ReactNode;
}) => (
  <label
    data-paid-by={value}
    data-chosen={chosen ? "true" : undefined}
    data-disabled={disabled ? "true" : undefined}
    className={cn(
      "grid grid-cols-[18px_minmax(0,1fr)] gap-x-3 border-b border-line px-2 pb-[11px] pt-2.5",
      disabled ? "cursor-default" : "cursor-pointer hover:bg-sel/50",
      chosen && "bg-sel hover:bg-sel",
    )}
  >
    <RadioGroupItem value={value} disabled={disabled} className="mt-[3px] size-4" />
    <span className="min-w-0">
      <span className={cn("flex items-center gap-2 text-body font-medium leading-[22px]", disabled ? "text-muted" : "text-text")}>
        {icon}
        {title}
      </span>
      {children}
    </span>
  </label>
);

/** The row's quiet third line: members connected, or where the switch is turned on. */
const ThirdLine = ({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) => (
  <span className="mt-1 flex items-center gap-1.5 text-sm text-faint [&_svg]:size-[13px] [&_svg]:shrink-0 [&_svg]:stroke-[1.75]">
    {icon}
    <span className="min-w-0">{children}</span>
  </span>
);

/**
 * Paid by: `Each member's own Claude subscriptions`, with members connected or, with the
 * organization's switch off, where it's turned on (the row can't be chosen then), and `A provider's
 * key`, naming the providers whose key can pay. `line` is `null` to a member who isn't an admin.
 */
export const PaidByField = ({ agent, agents, value, line, keyProviders, readOnly, onChange }: {
  readonly agent: AgentView;
  readonly agents: readonly AgentView[];
  readonly value: AgentPaidBy;
  readonly line: MemberSubscriptionsLine | null;
  /** The providers whose key can pay for the agent, by name. */
  readonly keyProviders: readonly { readonly name: string }[];
  readonly readOnly: boolean;
  readonly onChange: (paidBy: AgentPaidBy) => void;
}) => {
  const id = useId();
  const off = line !== null && !line.on;
  const body = "mt-px block max-w-[600px] text-pretty text-[13.5px] leading-normal text-muted";
  return (
    <div className="mt-4" data-testid="profile-paid-by" data-value={value}>
      <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2.5">
        <span id={`${id}-label`} className="text-sm font-medium text-muted">{t("agentProfiles.editor.paidBy.label")}</span>
        <span className="text-[12.5px] text-faint">{paidByHint(agent, agents)}</span>
      </div>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        value={value}
        disabled={readOnly}
        onValueChange={(next) => {
          if (next === "key" || next === "member-subscription") onChange(next);
        }}
        className="gap-0 border-t border-line"
      >
        <PayRow
          value="member-subscription"
          chosen={value === "member-subscription"}
          disabled={readOnly || off}
          icon={off ? <ClaudeMark size={16} mono className="text-faint" /> : <ClaudeMark size={16} />}
          title={t("agentProfiles.editor.paidBy.subscription")}
        >
          <span className={body}>
            {withWhere(t("agentProfiles.editor.paidBy.subscriptionBody"), <b className="whitespace-nowrap font-medium text-text-2">{t("agentProfiles.editor.paidBy.subscriptionWhere")}</b>)}
          </span>
          {line === null ? null : off ? (
            <ThirdLine icon={<BanIcon aria-hidden />}>
              {withWhere(
                t("agentProfiles.editor.paidBy.off", { organization: line.organizationName }),
                <Link href={MODELS_HREF} className="text-teal hover:underline">{t("agentProfiles.editor.paidBy.offWhere")}</Link>,
              )}
            </ThirdLine>
          ) : (
            <ThirdLine icon={<UsersIcon aria-hidden />}>
              <span data-testid="paid-by-connected">{t("agentProfiles.editor.paidBy.connected", { n: line.membersConnected, total: line.members })}</span>
            </ThirdLine>
          )}
        </PayRow>
        <PayRow
          value="key"
          chosen={value === "key"}
          disabled={readOnly}
          icon={<KeyRoundIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />}
          title={t("agentProfiles.editor.paidBy.key")}
        >
          <span className={body} data-testid="paid-by-key-body">{keyBody(keyProviders)}</span>
        </PayRow>
      </RadioGroup>
    </div>
  );
};

/** A model's name as a select's value. */
const modelKey = (name: ModelName): string => (name.kind === "catalog" ? `catalog:${name.catalogId}` : `custom:${name.endpointModelId}`);

/** The model of a profile paid by subscriptions: Claude's models, as a subscription offers them. */
export const SubscriptionModelField = ({ models, chosen, readOnly, onPick }: {
  readonly models: readonly SubscriptionModel[];
  readonly chosen: SubscriptionModel | undefined;
  readonly readOnly: boolean;
  readonly onPick: (name: ModelName) => void;
}) => {
  const id = useId();
  return (
    <div className="mt-4 min-w-0 max-w-[520px]" data-testid="profile-subscription-model">
      <label id={`${id}-model`} className="mb-1.5 block text-sm font-medium text-muted">{t("agentProfiles.editor.model")}</label>
      {readOnly ? (
        <p className="flex h-8 items-center gap-2 text-body">
          <ClaudeMark size={15} mono className="text-muted" />
          {chosen?.displayName ?? t("agentProfiles.noModel")}
        </p>
      ) : (
        <Select
          value={chosen === undefined ? "" : modelKey(chosen.name)}
          onValueChange={(value) => {
            const picked = models.find((model) => modelKey(model.name) === value);
            if (picked !== undefined) onPick(picked.name);
          }}
        >
          <SelectTrigger className="h-8 w-full bg-surface" aria-labelledby={`${id}-model`}>
            <SelectValue placeholder={t("agentProfiles.editor.paidBy.pickModel")}>
              {chosen === undefined ? null : (
                <span className="flex min-w-0 items-center gap-2">
                  <ClaudeMark size={15} mono className="text-muted" />
                  <span className="truncate">{chosen.displayName}</span>
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>{t("agentProfiles.editor.paidBy.models")}</SelectLabel>
              {models.map((model) => (
                <SelectItem key={modelKey(model.name)} value={modelKey(model.name)} data-model={model.displayName}>
                  <ClaudeMark size={15} mono />
                  {model.displayName}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
      <p className="mt-1.5 text-[12.5px] text-faint">{t("agentProfiles.editor.paidBy.modelHelp")}</p>
    </div>
  );
};

/** Under the Provider field: none of the organization's providers can serve the agent yet. */
export const NoKeyProvider = ({ agentName }: { readonly agentName: string }) => (
  <p className="mt-1.5 text-[12.5px] text-muted" data-testid="profile-no-key-provider">
    {withWhere(
      t("agentProfiles.editor.paidBy.noProvider", { agent: agentName }),
      <Link href={MODELS_HREF} className="text-teal hover:underline">{t("agentProfiles.editor.paidBy.offWhere")}</Link>,
    )}
  </p>
);

/** Under the Provider field: the domain's `model-format`, before the save would refuse it. */
export const ProviderFormatError = ({ providerName, agentName }: { readonly providerName: string; readonly agentName: string }) => (
  <p role="alert" className="mt-1.5 text-[12.5px] text-red" data-testid="profile-model-format">
    {t("agentProfiles.editor.paidBy.modelFormat", { provider: providerName, agent: agentName })}
  </p>
);

/** The agent's own options, folded under Details: each a setting row with its switch. */
export const AgentOptionsFold = ({ agentName, rows, readOnly, onChange }: {
  readonly agentName: string;
  readonly rows: readonly OptionRow[];
  readonly readOnly: boolean;
  readonly onChange: (key: string, on: boolean) => void;
}) => {
  const id = useId();
  if (rows.length === 0) return null;
  return (
    <DetailsFold what={t("agentProfiles.editor.paidBy.advanced", { agent: agentName })} testId="profile-agent-options" className="mt-3">
      {rows.map((row) => (
        <div key={row.key} className="flex items-start gap-4 py-1.5" data-option={row.key}>
          <div className="min-w-0 flex-1">
            <p id={`${id}-${row.key}`} className="text-ui text-text">{row.label}</p>
            {row.help === null ? null : <p className="mt-0.5 max-w-[560px] text-sm text-faint">{row.help}</p>}
          </div>
          <Switch aria-labelledby={`${id}-${row.key}`} checked={row.on} disabled={readOnly} onCheckedChange={(on) => { onChange(row.key, on); }} className="mt-0.5" />
        </div>
      ))}
    </DetailsFold>
  );
};
