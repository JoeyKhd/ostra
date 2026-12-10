"use client";

import { TriangleAlertIcon } from "lucide-react";
import { useId, useMemo } from "react";

import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { EditorSection } from "./editor-section";
import { EffortField } from "./effort-field";
import type { EffortChoice } from "./effort-field";
import { modelsOfProvider, sameModel, withProvider } from "./editor-draft";
import type { ModelName, ProfileDraft } from "./editor-draft";
import { ModelPicker } from "./model-picker";
import type { ModelOption } from "./model-picker";
import { optionRows, providerOfOtherFormat, providersFor, showsPaidBy, subscriptionModelOf, withAgent, withOption, withPaidBy } from "./paid-by";
import type { AgentView } from "./paid-by";
import { AgentOptionsFold, NoKeyProvider, PaidByField, ProviderFormatError, SubscriptionModelField } from "./paid-by-field";
import type { MemberSubscriptionsLine } from "./paid-by-field";
import type { ProfileDetail } from "./profile-types";
import { modelName } from "./profile-words";

// The editor's `Agent and model` (agent-profile-model.md, ADR 0065 amended 2026-11-20; milestone
// 12's `profile-claude`): Name, Agent and Provider in one row, then the Model the provider lists,
// then its Effort. For an agent a member's subscription can pay (Claude Code), Name and Agent, then
// Paid by, then either Provider and Model (a key) or Claude's models (subscriptions). The provider
// comes first: "you should first select the provider and then you get to see which models are
// available under that provider" (the maintainer, 2026-11-20). Fed by the editor's queries, so it
// renders alone.

/** One of the organization's providers, with its API and each project's allowance (F-135, F-021). */
export type ProviderOption = RouterOutputs["agentProfiles"]["providerOptions"][number];

/** The words of a model by name: a catalog ID or a custom model's endpoint ID. */
const modelText = (name: ModelName): string => (name.kind === "catalog" ? name.catalogId : name.endpointModelId);

/** `globex-shop doesn't allow Client B…`, or `2 projects don't…`; `null` when every project allows it. */
const notAllowedText = (provider: ProviderOption | undefined): string | null => {
  const blocked = (provider?.projects ?? []).filter((project) => !project.allowed);
  const [only] = blocked;
  if (provider === undefined || only === undefined) return null;
  return blocked.length === 1
    ? t("agentProfiles.editor.providerNotAllowedIn", { projects: only.name, provider: provider.name })
    : t("agentProfiles.editor.providerNotAllowedInMany", { n: blocked.length, provider: provider.name });
};

export type AgentModelFieldsProps = {
  readonly draft: ProfileDraft;
  readonly readOnly: boolean;
  readonly detail: ProfileDetail | null;
  /** `agents.list`; `undefined` while it loads. */
  readonly agents: readonly AgentView[] | undefined;
  readonly options: readonly ModelOption[] | undefined;
  /** The organization's providers, by name (`agentProfiles.providerOptions`); `undefined` while they load. */
  readonly providers: readonly ProviderOption[] | undefined;
  /** The organization's switch and members connected; `null` to a member who isn't an admin. */
  readonly memberSubscriptions: MemberSubscriptionsLine | null;
  readonly effort: EffortChoice;
  readonly onChange: (draft: ProfileDraft) => void;
  readonly onHighlight: (option: ModelOption | null) => void;
};

export const AgentModelFields = ({ draft, readOnly, detail, agents, options, providers, memberSubscriptions, effort, onChange, onHighlight }: AgentModelFieldsProps) => {
  const id = useId();
  const agent = agents?.find((entry) => entry.adapter === draft.adapter);
  const agentName = agent?.name ?? detail?.agentName ?? draft.adapter;
  const paidByShown = showsPaidBy(agent);
  const bySubscription = paidByShown && draft.paidBy === "member-subscription";
  // F-021 (milestone 12): only the providers whose API the agent takes; the draft's own stays listed, with the error under it.
  const wrongFormat = providers === undefined ? null : providerOfOtherFormat(draft, providers, agent);
  const keyProviders = useMemo(() => (providers === undefined ? undefined : providersFor(providers, agent)), [providers, agent]);
  const listed = keyProviders === undefined ? undefined : wrongFormat === null ? keyProviders : [...keyProviders, wrongFormat];
  const provider = providers?.find((entry) => entry.providerId === draft.providerId);
  // Only the chosen provider's models, with its own listing of each (none before a provider is picked).
  const offered = useMemo(() => (options === undefined ? undefined : modelsOfProvider(options, draft.providerId)), [options, draft.providerId]);
  const chosen = offered?.find((option) => sameModel(option.name, draft.model));
  const label = "mb-1.5 block text-sm font-medium text-muted";
  const savedModelText = draft.model === null ? "" : detail?.model !== null && detail?.model !== undefined && sameModel(draft.model, detail.modelName) ? modelName(detail.model) : modelText(draft.model);
  // A profile saved before the profile's provider: it names none yet, and the editor asks for one.
  const unset = !bySubscription && draft.providerId === null && detail !== null && detail.provider === null && draft.paidBy === "key" && draft.model !== null;
  const notListed = provider !== undefined && offered !== undefined && draft.model !== null && chosen === undefined;
  const blocked = readOnly || bySubscription ? null : notAllowedText(provider);

  const providerField = (
    <div className="min-w-0">
      <label id={`${id}-provider`} className={label}>{t("agentProfiles.editor.provider")}</label>
      {readOnly ? (
        <p className="flex h-8 min-w-0 items-center text-body" data-testid="profile-provider">
          {detail?.provider === null || detail?.provider === undefined ? (
            <span className="truncate text-muted">{t("agentProfiles.editor.providerNone", { model: savedModelText })}</span>
          ) : (
            <span className="truncate">{detail.provider.name}</span>
          )}
        </p>
      ) : listed === undefined ? (
        <Skeleton className="h-8 w-full" />
      ) : (
        <Select
          value={draft.providerId ?? ""}
          disabled={listed.length === 0}
          onValueChange={(value) => {
            const next = listed.find((entry) => entry.providerId === value);
            if (next !== undefined) onChange(withProvider(draft, next.providerId, options ?? []));
          }}
        >
          <SelectTrigger className="h-8 w-full bg-surface" aria-labelledby={`${id}-provider`} data-testid="profile-provider" aria-invalid={wrongFormat === null ? undefined : true}>
            <SelectValue placeholder={t("agentProfiles.editor.pickProviderPlaceholder")} />
          </SelectTrigger>
          <SelectContent>
            {listed.map((entry) => (
              <SelectItem key={entry.providerId} value={entry.providerId} data-provider={entry.name} disabled={entry === wrongFormat}>{entry.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {readOnly || keyProviders === undefined ? null : wrongFormat !== null ? (
        <ProviderFormatError providerName={wrongFormat.name} agentName={agentName} />
      ) : keyProviders.length === 0 ? (
        <NoKeyProvider agentName={agentName} />
      ) : null}
    </div>
  );

  const modelField = (
    <div className={cn("min-w-0", paidByShown ? null : "min-[900px]:col-span-3 min-[900px]:max-w-[520px]")}>
      <label id={`${id}-model`} className={label}>{t("agentProfiles.editor.model")}</label>
      {readOnly ? (
        <p className="flex h-8 items-center text-body">{detail?.model === null || detail?.model === undefined ? <span className="text-red">{t("agentProfiles.noModel")}</span> : modelName(detail.model)}</p>
      ) : draft.providerId === null ? (
        <button type="button" disabled className="flex h-8 w-full items-center rounded-[7px] border border-line-2 bg-surface px-2.5 text-left text-faint" data-testid="profile-model">
          {draft.model === null ? t("agentProfiles.editor.pickProviderFirst") : savedModelText}
        </button>
      ) : (
        <ModelPicker
          options={offered}
          chosenKey={chosen?.text ?? null}
          loading={offered === undefined}
          labelledBy={`${id}-model`}
          provider={provider === undefined ? null : { name: provider.name }}
          onHighlight={onHighlight}
          onPick={(option) => { onChange({ ...draft, model: option.name }); }}
        />
      )}
      {notListed ? (
        <p className="mt-1.5 text-[12.5px] text-red" data-testid="profile-model-not-listed">{t("agentProfiles.editor.modelPicker.notListedNow", { provider: provider.name, model: savedModelText })}</p>
      ) : null}
    </div>
  );

  return (
    <EditorSection title={t("agentProfiles.editor.agentAndModel")}>
      <div className={cn("grid gap-3", paidByShown ? "min-[900px]:grid-cols-[212px_190px]" : "min-[900px]:grid-cols-[212px_190px_minmax(0,1fr)]")}>
        <div className="min-w-0">
          <label htmlFor={`${id}-name`} className={label}>{t("agentProfiles.editor.name")}</label>
          {readOnly ? <p className="flex h-8 items-center text-body">{draft.name}</p> : (
            <Input id={`${id}-name`} value={draft.name} maxLength={100} onChange={(event) => { onChange({ ...draft, name: event.target.value }); }} className="h-8" data-testid="profile-name" />
          )}
        </div>
        <div className="min-w-0">
          <label id={`${id}-agent`} className={label}>{t("agentProfiles.editor.agent")}</label>
          {readOnly ? <p className="flex h-8 items-center text-body">{agentName}</p> : (
            <Select value={draft.adapter} onValueChange={(adapter) => { onChange(withAgent(draft, adapter, agents ?? [], providers ?? [])); }}>
              <SelectTrigger className="h-8 w-full bg-surface" aria-labelledby={`${id}-agent`} data-testid="profile-agent"><SelectValue>{agentName}</SelectValue></SelectTrigger>
              <SelectContent>
                {(agents ?? [{ adapter: draft.adapter, name: agentName }]).map((entry) => (
                  <SelectItem key={entry.adapter} value={entry.adapter}>{entry.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        {paidByShown ? null : providerField}
        {paidByShown ? null : modelField}
      </div>
      {agent === undefined || !paidByShown ? null : (
        <>
          <PaidByField
            agent={agent}
            agents={agents ?? []}
            value={draft.paidBy}
            line={memberSubscriptions}
            keyProviders={keyProviders ?? []}
            readOnly={readOnly}
            onChange={(paidBy) => { onChange(withPaidBy(draft, paidBy, agent)); }}
          />
          {bySubscription ? (
            <SubscriptionModelField
              models={agent.subscriptionModels}
              chosen={subscriptionModelOf(agent, draft)}
              readOnly={readOnly}
              onPick={(name) => { onChange({ ...draft, model: name }); }}
            />
          ) : (
            <div className="mt-4 grid gap-3 min-[900px]:grid-cols-[212px_minmax(0,1fr)]" data-testid="profile-key-fields">
              {providerField}
              {modelField}
            </div>
          )}
        </>
      )}
      {unset ? (
        <p className="mt-2.5 flex items-start gap-1.5 text-[13px] text-muted" data-testid="profile-provider-unset">
          <TriangleAlertIcon aria-hidden className="mt-[3px] size-[13px] shrink-0 stroke-[1.75]" />
          {t("agentProfiles.editor.providerUnset", { model: savedModelText })}
        </p>
      ) : null}
      {blocked === null ? null : <p className="mt-2.5 text-[12.5px] text-muted" data-testid="profile-provider-blocked">{blocked}</p>}
      {draft.model === null ? null : <EffortField choice={effort} value={draft.effort} readOnly={readOnly} onChange={(level) => { onChange({ ...draft, effort: level }); }} />}
      <AgentOptionsFold
        agentName={agentName}
        rows={optionRows(agent, draft)}
        readOnly={readOnly}
        onChange={(key, on) => { onChange(withOption(draft, key, on)); }}
      />
    </EditorSection>
  );
};
