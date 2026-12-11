"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarIcon, CheckIcon, ClockIcon, KeyRoundIcon, LoaderCircleIcon, PlayIcon, PlusIcon, ShieldIcon, Trash2Icon, WebhookIcon, XIcon, ZapIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { FieldConditionOp } from "@ostra/domain";
import { isPayloadPath, templateProblems, WEBHOOK_SIGNATURE_HEADER } from "@ostra/domain/webhook-template";
import type { PayloadConditionOp, WebhookAuth } from "@ostra/domain/webhook-template";
import type { AutomationId, BulkStartId, ProjectId } from "@ostra/protocol";

import { PageFrame, PageHeading } from "@/components/shell/page-frame";
import { trackerName } from "@/components/tasks/task-ticket";
import { priorityWord, typeDotColor } from "@/components/tickets/ticket-conditions-editor";
import { hasWideTicketKey, TicketKey } from "@/components/tickets/ticket-key";
import { subTicketWords } from "@/components/trackers/ticket-tracker-words";
import type { SubTicketWords } from "@/components/trackers/ticket-tracker-words";
import { AlertDialog, AlertDialogContent, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyButton } from "@/components/ui/copy-button";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Chip } from "@/components/ui/status";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { formatAge } from "@/lib/format";
import { tNodes } from "@/lib/message-nodes";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { useFilterNames } from "./automation-data";
import { AutomationProfileItem } from "./automation-profile-item";
import { applyPreset, automationFieldCapabilities, draftOf, emptyCondition, emptyPayloadRow, filterOf, newDraft, payloadRowProblem, poolLabelOk, presetOf, sameDraft, settingsOf } from "./automation-draft";
import type { Authors, AutomationCapabilities, Condition, ConditionField, Draft, PayloadRow, Preset, Starts } from "./automation-draft";
import { bulkReasonText, categoryWord, clockText, dryCountText, dryOutcomeText, labelsNoRunnerCarries, occurrenceText } from "./automation-words";
import type { Automation } from "./automation-words";
import { cronSentenceText } from "./cron-words";
import { sampleBody, sampleCurl, SECRET_VARIABLE } from "./webhook-sample";

// The rule, schedule and webhook editor (automation-edit.md, F-011, F-106, F-107, F-139): a name and a
// trigger, a schedule with its sentence and next times, a filter, what each task is, and the dry run
// beside it with "Start all". Saving starts nothing (ADR 0056); "Start all" is a bulk start by hand.
// A webhook's trigger has its address, how a request proves it holds the secret, the secret shown
// once (after the create, and after "New secret"), its filter on the body's fields, its templates,
// and "Try it" beside it: a sample `curl` that reads the secret from a variable.

/**
 * A new webhook's secret, from the create's answer to the saved automation's page (the editor
 * moves there): kept in this tab's memory only, read once and forgotten. A reload shows `Set`.
 */
const revealedSecrets = new Map<string, string>();

/** `value` once it has stayed the same (by its JSON) for `ms`: an object rebuilt each render doesn't restart the wait. */
const useDebounced = <T,>(value: T, ms: number): T => {
  const [debounced, setDebounced] = useState(value);
  const latest = useRef(value);
  latest.current = value;
  const key = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced((current) => (JSON.stringify(current) === key ? current : latest.current));
    }, ms);
    return () => { clearTimeout(timer); };
  }, [key, ms]);
  return debounced;
};

const ticketFields: readonly ConditionField[] = ["labels", "types", "priority", "status", "assignee", "board", "project"];

/** Which base ticket condition fields the editor's picker offers for the attached boards (F-159/c1, F-160/c1, F-165/c1). */
export const availableAutomationFields = (
  capabilities: AutomationCapabilities,
  used: ReadonlySet<ConditionField>,
  boardCount: number,
): readonly ConditionField[] =>
  ticketFields.filter((field) => {
    if (field === "types" && !capabilities.types) return false;
    if (field === "priority" && !capabilities.priority) return false;
    if (field === "board" && boardCount <= 1) return false;
    if (field === "labels" || field === "types") return true;
    return !used.has(field);
  });

const fieldWord = (field: ConditionField): string => {
  switch (field) {
    case "labels":
      return t("automations.editor.field.labels");
    case "types":
      return t("automations.editor.field.types");
    case "priority":
      return t("automations.editor.field.priority");
    case "status":
      return t("automations.editor.field.status");
    case "assignee":
      return t("automations.editor.field.assignee");
    case "board":
      return t("automations.editor.field.board");
    case "project":
      return t("automations.editor.field.project");
    case "field":
      return t("automations.editor.field.field");
    case "projectField":
      return t("automations.editor.field.projectField");
    default:
      return field satisfies never;
  }
};

const addWord = (field: ConditionField): string => {
  switch (field) {
    case "labels":
      return t("automations.editor.addLabel");
    case "types":
      return t("automations.editor.addType");
    case "priority":
      return t("automations.editor.addPriority");
    case "status":
      return t("automations.editor.addStatus");
    case "assignee":
      return t("automations.editor.addAssignee");
    case "board":
      return t("automations.editor.addBoard");
    case "project":
      return t("automations.editor.addProject");
    case "field":
    case "projectField":
      return t("automations.editor.addValue");
    default:
      return field satisfies never;
  }
};

const presetWord = (preset: Preset): string => {
  switch (preset) {
    case "hourly":
      return t("automations.editor.preset.hourly");
    case "daily":
      return t("automations.editor.preset.daily");
    case "weekdays":
      return t("automations.editor.preset.weekdays");
    case "monday":
      return t("automations.editor.preset.monday");
    case "custom":
      return t("automations.editor.preset.custom");
    default:
      return preset satisfies never;
  }
};
const presets: readonly Preset[] = ["hourly", "daily", "weekdays", "monday", "custom"];

const SectionTitle = ({ title, note, end }: { readonly title: string; readonly note?: string; readonly end?: ReactNode }) => (
  <div className="mb-2.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
    <h2 className="text-body font-semibold text-text">{title}</h2>
    {note === undefined ? null : <span className="text-sm text-muted">{note}</span>}
    {end}
  </div>
);

/** The editor of a saved automation, or of a new one (`automationId` null, `starts` from the button). */
export const AutomationEditor = ({ projectId, automationId, starts }: { readonly projectId: ProjectId; readonly automationId: AutomationId | null; readonly starts: Starts }) => {
  const trpc = useTRPC();
  const saved = useQuery(trpc.automations.get.queryOptions(automationId === null ? skipToken : { automationId }));
  const list = useQuery(trpc.automations.list.queryOptions({ projectId }));
  const project = useQuery(trpc.projects.get.queryOptions({ projectId }));
  const { boardsLoaded, boards } = useFilterNames(projectId);
  const loading = (automationId !== null && saved.data === undefined) || list.data === undefined || !boardsLoaded;
  if (saved.isError) {
    return (
      <PageFrame crumbs={[{ label: project.data?.name ?? "", href: `/projects/${projectId}` }, { label: t("automations.title"), href: `/projects/${projectId}/automations` }]}>
        <p role="alert" className="text-sm text-red">{errorText(saved.error)}</p>
      </PageFrame>
    );
  }
  if (loading) {
    return (
      <PageFrame crumbs={[{ label: project.data?.name ?? "", href: `/projects/${projectId}` }, { label: t("automations.title"), href: `/projects/${projectId}/automations` }]} wideProperties properties={<Skeleton className="h-6 w-40" />}>
        <div aria-busy className="flex flex-col gap-4">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-[34px] w-full max-w-[640px]" />
          <Skeleton className="h-[34px] w-full max-w-[640px]" />
        </div>
      </PageFrame>
    );
  }
  return (
    <EditorForm
      key={`${automationId ?? "new"}-${String(saved.dataUpdatedAt === 0 ? 0 : 1)}`}
      projectId={projectId}
      projectName={project.data?.name ?? ""}
      automation={saved.data ?? null}
      canEdit={automationId === null ? list.data.canEdit : saved.data?.canEdit === true}
      starts={starts}
      hasBoard={(boards?.length ?? 0) > 0}
      limits={list.data.limits}
    />
  );
};

type Limits = RouterOutputs["automations"]["list"]["limits"];

const EditorForm = ({
  projectId,
  projectName,
  automation,
  canEdit,
  starts,
  hasBoard,
  limits,
}: {
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly automation: (Automation & { readonly canEdit: boolean }) | null;
  readonly canEdit: boolean;
  readonly starts: Starts;
  readonly hasBoard: boolean;
  readonly limits: Limits;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [initial] = useState<Draft>(() => (automation === null ? newDraft(starts === "webhook" || hasBoard ? starts : "schedule", hasBoard) : draftOf(automation)));
  // A webhook's secret, shown once: the create's (carried here from the new page), or a new one's.
  const [revealed, setRevealed] = useState<string | null>(() => (automation === null ? null : (revealedSecrets.get(automation.id) ?? null)));
  useEffect(() => {
    if (automation !== null) revealedSecrets.delete(automation.id);
  }, [automation]);
  const [base, setBase] = useState<Draft>(initial);
  const [draft, setDraft] = useState<Draft>(initial);
  const [savedAt, setSavedAt] = useState<number | null>(automation?.updatedAt ?? null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const cronRef = useRef<HTMLInputElement>(null);
  const isNew = automation === null;
  const dirty = !sameDraft(draft, base);
  const update = (patch: Partial<Draft>) => { setDraft((current) => ({ ...current, ...patch })); };
  const schedule = draft.starts === "schedule";
  const webhook = draft.starts === "webhook";
  const promptSchedule = schedule && draft.does === "prompt";

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); };
  }, [dirty]);

  const profiles = useQuery(trpc.agentProfiles.forStart.queryOptions({ projectId, kind: draft.taskKind }));
  // The labels the project's pool runners carry (the page's own list query): a draft's label none carries is named.
  const runnerLabels = useQuery(trpc.automations.list.queryOptions({ projectId })).data?.runnerLabels;
  const { names, filters, boards } = useFilterNames(projectId);
  const capabilities = useMemo(() => automationFieldCapabilities(boards ?? []), [boards]);
  const typedBoard = useMemo(() => (boards ?? []).find((b) => b.connection.kind === "github_issues" || b.connection.kind === "jira") ?? null, [boards]);
  const githubBoard = useMemo(() => (boards ?? []).find((b) => b.connection.kind === "github_issues") ?? null, [boards]);
  const boardTypes = useQuery({ ...trpc.boards.types.queryOptions(typedBoard === null ? skipToken : { boardId: typedBoard.id }), enabled: typedBoard !== null && !webhook && !promptSchedule });
  const boardFields = useQuery({ ...trpc.boards.fields.queryOptions(githubBoard === null ? skipToken : { boardId: githubBoard.id }), enabled: githubBoard !== null && !webhook && !promptSchedule });
  const boardProjectFields = useQuery({ ...trpc.boards.projectFields.queryOptions(githubBoard === null ? skipToken : { boardId: githubBoard.id }), enabled: githubBoard !== null && !webhook && !promptSchedule });
  const singleTrackerKind = useMemo(() => {
    const kinds = new Set((boards ?? []).map((b) => b.connection.kind));
    return kinds.size === 1 ? [...kinds][0] ?? null : null;
  }, [boards]);
  const issueFieldCatalog = useMemo(() => boardFields.data?.fields ?? [], [boardFields.data]);
  const projectFieldCatalog = useMemo(() => {
    const pfData = boardProjectFields.data;
    if (pfData?.availability !== "available") return [];
    const picked = githubBoard?.mapping?.projectsRead ?? [];
    return picked.map((entry) => {
      const proj = pfData.projects.find((p) => p.number === entry.projectNumber);
      return {
        projectNumber: entry.projectNumber,
        projectTitle: proj?.title ?? t("automations.editor.group.projectFields", { n: entry.projectNumber }),
        fieldName: "",
      };
    });
  }, [boardProjectFields.data, githubBoard]);
  const typeCatalog = useMemo(() => boardTypes.data?.types ?? [], [boardTypes.data]);

  const cronInput = useDebounced({ cron: draft.cron.trim(), timeZone: draft.timeZone }, 250);
  const preview = useQuery({ ...trpc.automations.previewSchedule.queryOptions(cronInput), enabled: schedule && cronInput.cron !== "" });
  const refusal = preview.data?.refusal ?? null;
  const fiveFields = /[LW#]/.test(draft.cron) || draft.cron.trim().split(/\s+/).length > 5;

  const settings = settingsOf(draft);
  const valid = settings.ok && !(schedule && (refusal !== null || fiveFields || preview.data === undefined));
  const listKey = trpc.automations.pathKey();
  const afterSave = (result: Automation & { readonly secret: string | null }) => {
    void queryClient.invalidateQueries({ queryKey: listKey });
    setSaveError(null);
    setSavedAt(Date.now());
    if (result.secret !== null) revealedSecrets.set(result.id, result.secret);
    if (isNew) {
      router.replace(`/projects/${projectId}/automations/${result.id}`);
      return;
    }
    setBase(draft);
  };
  const create = useMutation(trpc.automations.create.mutationOptions({ onSuccess: afterSave, onError: (error) => { setSaveError(errorText(error)); } }));
  const save = useMutation(trpc.automations.update.mutationOptions({ onSuccess: afterSave, onError: (error) => { setSaveError(errorText(error)); } }));
  const remove = useMutation(
    trpc.automations.delete.mutationOptions({
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: listKey });
        router.push(`/projects/${projectId}/automations`);
      },
    }),
  );
  const resume = useMutation(trpc.automations.resume.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: listKey }) }));
  const saving = create.isPending || save.isPending;
  const onSave = () => {
    if (!settings.ok) return;
    if (isNew) create.mutate({ projectId, settings: settings.settings });
    else save.mutate({ automationId: automation.id, settings: settings.settings });
  };

  const newTitle = webhook ? t("automations.editor.newWebhookTitle") : schedule ? t("automations.editor.newScheduleTitle") : t("automations.editor.newRuleTitle");
  const title = draft.name.trim() === "" ? (isNew ? newTitle : automation.name) : draft.name;
  const saveLabel = saving
    ? t("automations.editor.saving")
    : isNew
      ? webhook
        ? t("automations.editor.createWebhook")
        : schedule
          ? t("automations.editor.createSchedule")
          : t("automations.editor.createRule")
      : webhook
        ? t("automations.editor.saveWebhook")
        : schedule
          ? t("automations.editor.saveSchedule")
          : t("automations.editor.saveRule");
  const eyebrow = (
    <span suppressHydrationWarning>
      {t("automations.editor.eyebrow")} ·{" "}
      {dirty ? <span className="text-muted">{t("automations.editor.dirty")}</span> : savedAt === null ? t("automations.editor.notSaved") : Date.now() - savedAt < 45_000 ? t("automations.editor.savedNow") : t("automations.editor.savedAgo", { age: formatAge(savedAt) })}
    </span>
  );
  const paused = automation?.paused ?? null;
  const usedFields = new Set(draft.conditions.filter((condition) => !(condition.field === "labels" && condition.op === "none")).map((condition) => condition.field));
  const disabled = !canEdit || saving;

  return (
    <PageFrame
      crumbs={[
        { label: projectName, href: `/projects/${projectId}` },
        { label: t("automations.title"), href: `/projects/${projectId}/automations` },
        { label: isNew ? newTitle : automation.name },
      ]}
      actions={
        canEdit ? (
          <Button variant="primary" disabled={!valid || (!dirty && !isNew) || saving} onClick={onSave}>
            {saving ? <LoaderCircleIcon className="animate-spin" /> : null}
            {saveLabel}
          </Button>
        ) : null
      }
      wideProperties
      properties={
        webhook ? (
          <WebhookColumn draft={draft} automation={automation} limits={limits} />
        ) : promptSchedule ? (
          <OccurrencesColumn next={preview.data?.next ?? []} zone={draft.timeZone} title={draft.title} />
        ) : (
          <DryRunColumn projectId={projectId} draft={draft} automation={automation} dirty={dirty} canEdit={canEdit} />
        )
      }
    >
      <div className="max-w-[760px]">
        <PageHeading eyebrow={eyebrow} title={title} lede={webhook ? t("automations.editor.ledeWebhook") : promptSchedule ? t("automations.editor.ledePrompt") : t("automations.editor.lede")} />
        {saveError === null ? null : <p role="alert" className="mt-2 text-sm text-red">{saveError}</p>}
        {canEdit ? null : <p className="mt-2 text-sm text-faint">{t("automations.editor.readOnly")}</p>}
        {paused === null ? null : (
          <div className="mt-[18px] flex min-h-11 flex-wrap items-center gap-3 rounded-lg border border-line-2 bg-surface px-3.5 py-2" data-testid="editor-paused">
            <span className="min-w-0 flex-1 text-ui text-text">
              {paused.reason === "hourly_limit"
                ? t("automations.editor.pausedLimit", { n: limits.startsPerHour })
                : paused.byName === null
                  ? t("automations.editor.pausedSomeone", { date: occurrenceText(paused.at) })
                  : t("automations.editor.pausedMember", { name: paused.byName, date: occurrenceText(paused.at) })}
            </span>
            {canEdit ? (
              <Button variant="primary" onClick={() => { if (automation !== null) resume.mutate({ automationId: automation.id }); }} disabled={resume.isPending}>
                <PlayIcon /> {t("automations.editor.resume")}
              </Button>
            ) : null}
          </div>
        )}

        {/* 1. Name and trigger */}
        <section className="mt-[26px]">
          <SectionTitle title={t("automations.editor.sectionTrigger")} />
          {/* The Starts choice takes the width its three labels need, on one line each (automation-edit.md). */}
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <Label htmlFor="automation-name">{t("automations.editor.name")}</Label>
              <Input id="automation-name" value={draft.name} maxLength={80} disabled={disabled} required onChange={(event) => { update({ name: event.target.value }); }} />
            </div>
            <div>
              <Label id="automation-starts-label">{t("automations.editor.starts")}</Label>
              <ToggleGroup
                type="single"
                aria-labelledby="automation-starts-label"
                value={draft.starts}
                disabled={disabled}
                onValueChange={(value) => { if (value === "match" || value === "schedule" || value === "webhook") update({ starts: value }); }}
                className="grid h-[34px] w-full grid-cols-3 [&>*]:whitespace-nowrap [&>*]:px-3"
              >
                {hasBoard ? (
                  <ToggleGroupItem value="match" disabled={!isNew && draft.starts !== "match"} className="flex items-center justify-center gap-2">
                    <ZapIcon aria-hidden className="size-[15px] stroke-[1.75]" /> {t("automations.editor.onAMatch")}
                  </ToggleGroupItem>
                ) : (
                  <Tooltip content={t("automations.editor.noBoardFilter")}>
                    <span className="flex items-center justify-center gap-2 text-ui text-faint opacity-60">
                      <ZapIcon aria-hidden className="size-[15px] stroke-[1.75]" /> {t("automations.editor.onAMatch")}
                    </span>
                  </Tooltip>
                )}
                <ToggleGroupItem value="schedule" disabled={!isNew && draft.starts !== "schedule"} className="flex items-center justify-center gap-2 data-[state=on]:font-semibold">
                  <ClockIcon aria-hidden className="size-[15px] stroke-[1.75]" /> {t("automations.editor.onASchedule")}
                </ToggleGroupItem>
                <ToggleGroupItem value="webhook" disabled={!isNew && draft.starts !== "webhook"} className="flex items-center justify-center gap-2 data-[state=on]:font-semibold">
                  <WebhookIcon aria-hidden className="size-[15px] stroke-[1.75]" /> {t("automations.editor.onAWebhook")}
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>
        </section>

        {/* 2. Schedule */}
        {schedule ? (
          <section className="mt-[26px]" data-testid="editor-schedule">
            <SectionTitle
              title={t("automations.editor.sectionSchedule")}
              note={(preview.data?.minIntervalMinutes ?? limits.minIntervalMinutes) >= 60 ? t("automations.editor.apartHour") : t("automations.editor.apartMinutes", { n: preview.data?.minIntervalMinutes ?? limits.minIntervalMinutes })}
            />
            <ToggleGroup
              type="single"
              aria-label={t("automations.editor.presets")}
              value={presetOf(draft.cron)}
              disabled={disabled}
              onValueChange={(value) => {
                if (value === "custom") {
                  cronRef.current?.focus();
                  return;
                }
                if (value === "hourly" || value === "daily" || value === "weekdays" || value === "monday") update({ cron: applyPreset(value, draft.cron) });
              }}
              className="h-auto flex-wrap gap-2 border-0 bg-transparent p-0"
            >
              {presets.map((preset) => (
                <ToggleGroupItem key={preset} value={preset} className="h-[30px] rounded-[7px] border border-control-line bg-surface data-[state=on]:border-text data-[state=on]:bg-surface data-[state=on]:shadow-none">
                  {presetWord(preset)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <div className="mt-3.5 grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
              <div>
                <Label htmlFor="automation-cron">{t("automations.editor.cron")}</Label>
                <Input
                  id="automation-cron"
                  ref={cronRef}
                  className="font-mono"
                  value={draft.cron}
                  disabled={disabled}
                  aria-invalid={refusal !== null || fiveFields}
                  onChange={(event) => { update({ cron: event.target.value }); }}
                />
              </div>
              <div>
                <Label id="automation-zone-label">{t("automations.editor.timeZone")}</Label>
                <ZonePicker value={draft.timeZone} disabled={disabled} onChange={(zone) => { update({ timeZone: zone }); }} />
              </div>
            </div>
            {fiveFields ? (
              <p role="alert" className="mt-1.5 text-[12.5px] text-red">{t("automations.editor.fiveFields")}</p>
            ) : refusal !== null ? (
              <p role="alert" className="mt-1.5 text-[12.5px] text-red" data-testid="cron-refusal">{refusal.message}</p>
            ) : preview.data === undefined ? null : (
              <>
                <p className="mt-3 flex items-center gap-2 text-[14px] text-text" data-testid="cron-sentence">
                  <CalendarIcon aria-hidden className="size-[15px] stroke-[1.75] text-muted" />
                  {preview.data.sentence === null ? null : cronSentenceText(preview.data.sentence)}
                </p>
                <div className="mt-2 flex flex-wrap items-baseline gap-x-6 gap-y-1">
                  <span className="text-[12.5px] text-muted">{t("automations.editor.next")}</span>
                  {preview.data.next.map((at) => (
                    <span key={at} className="font-mono text-[13px] text-faint" data-testid="next-occurrence" title={t("automations.editor.yourTime", { time: clockText(at) })}>
                      {occurrenceText(at, draft.timeZone)}
                    </span>
                  ))}
                </div>
              </>
            )}
            <div className="mt-4">
              <Label id="automation-does-label">{t("automations.editor.eachTime")}</Label>
              <RadioGroup
                aria-labelledby="automation-does-label"
                value={draft.does}
                disabled={disabled}
                onValueChange={(value) => { if (value === "filter" || value === "prompt") update({ does: value }); }}
                className="mt-1 flex flex-col gap-2"
              >
                <label className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui", !hasBoard && "opacity-50")}>
                  <RadioGroupItem value="filter" disabled={!hasBoard} />
                  {t("automations.editor.checkFilter")}
                  <span className="text-sm text-muted">{t("automations.editor.checkFilterNote", { n: limits.bulkStartMax })}</span>
                </label>
                <label className="flex items-center gap-2 text-ui">
                  <RadioGroupItem value="prompt" />
                  {t("automations.editor.startPrompt")}
                </label>
              </RadioGroup>
            </div>
            <label className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
              <Checkbox tone="teal" checked={draft.skipWhileOpen} disabled={disabled} onCheckedChange={(checked) => { update({ skipWhileOpen: checked === true }); }} />
              {t("automations.editor.skipWhileOpen")}
              <span className="text-sm text-muted">{t("automations.editor.skipWhileOpenNote")}</span>
            </label>
          </section>
        ) : null}

        {/* 2. Webhook */}
        {webhook ? (
          <WebhookSection
            draft={draft}
            automation={automation}
            limits={limits}
            disabled={disabled}
            canEdit={canEdit}
            revealed={revealed}
            onRevealed={setRevealed}
            onChange={update}
          />
        ) : null}

        {/* 3. Prompt, or Filter */}
        {webhook ? (
          <WebhookFilterAndPrompt draft={draft} disabled={disabled} canEdit={canEdit} onChange={update} />
        ) : promptSchedule ? (
          <section className="mt-[26px]">
            <SectionTitle title={t("automations.editor.sectionPrompt")} note={t("automations.editor.promptNote")} />
            <Label htmlFor="automation-title">{t("automations.editor.taskTitle")}</Label>
            <Input id="automation-title" value={draft.title} maxLength={512} disabled={disabled} onChange={(event) => { update({ title: event.target.value }); }} />
            <div className="mt-3">
              <Label htmlFor="automation-prompt">{t("automations.editor.promptText")}</Label>
              <Textarea id="automation-prompt" rows={6} value={draft.prompt} disabled={disabled} onChange={(event) => { update({ prompt: event.target.value }); }} />
            </div>
          </section>
        ) : (
          <section className="mt-[26px]" data-testid="editor-filter">
            <SectionTitle title={t("automations.editor.sectionFilter")} note={schedule ? t("automations.editor.filterNoteSchedule") : t("automations.editor.filterNoteRule")} />
            {!hasBoard ? (
              <p className="text-sm text-muted">
                {t("automations.editor.noBoardFilter")}{" "}
                <Link href={`/projects/${projectId}/boards`} className="text-teal hover:underline">{t("automations.editor.goBoards")}</Link>
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-2">
                  {draft.conditions.map((condition, index) => (
                    <ConditionRow
                      key={condition.key}
                      n={index + 1}
                      condition={condition}
                      disabled={disabled}
                      usedFields={usedFields}
                      capabilities={capabilities}
                      boardCount={names.boardCount}
                      options={optionsFor(condition, filters, boards, typeCatalog, issueFieldCatalog)}
                      onChange={(next) => { update({ conditions: draft.conditions.map((one) => (one.key === condition.key ? next : one)) }); }}
                      onRemove={() => { update({ conditions: draft.conditions.filter((one) => one.key !== condition.key) }); }}
                    />
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                  {canEdit ? (
                    <AddCondition
                      used={usedFields}
                      boardCount={names.boardCount}
                      capabilities={capabilities}
                      issueFields={issueFieldCatalog}
                      projectFields={projectFieldCatalog}
                      onAdd={(next) => { update({ conditions: [...draft.conditions, next] }); }}
                    />
                  ) : <span />}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted">
                    {singleTrackerKind !== null ? (
                      <span data-testid="editor-parity-caption">{t("automations.editor.onlyAvailable", { tracker: trackerName(singleTrackerKind) })}</span>
                    ) : null}
                    {names.boardCount === 1 ? <span>{t("automations.editor.boardOne", { name: [...names.boards.values()][0] ?? "" })}</span> : null}
                  </div>
                </div>
                {/* Milestone 13: only a GitHub board knows who's outside, so only it offers the choice. */}
                {capabilities.authors ? (
                  <AuthorsChoice value={draft.authors} disabled={disabled} onChange={(authors) => { update({ authors }); }} />
                ) : null}
              </>
            )}
          </section>
        )}

        {/* 4. Each task */}
        <section className="mt-[26px] border-t border-line pt-[22px]">
          <SectionTitle title={t("automations.editor.sectionTask")} />
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label id="automation-kind-label">{t("automations.editor.kind")}</Label>
              <Select value={draft.taskKind} disabled={disabled} onValueChange={(value) => { if (value === "code" || value === "refine") update({ taskKind: value, agentProfileId: null }); }}>
                <SelectTrigger aria-labelledby="automation-kind-label" className="h-[34px] w-full bg-surface">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="code">{t("automations.kindLabel.code")}</SelectItem>
                  <SelectItem value="refine">{t("automations.kindLabel.refine")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label id="automation-profile-label">{t("automations.editor.profile")}</Label>
              <Select
                value={draft.agentProfileId ?? "default"}
                disabled={disabled}
                onValueChange={(value) => { update({ agentProfileId: value === "default" ? null : (profiles.data?.find((one) => one.profileId === value)?.profileId ?? null) }); }}
              >
                <SelectTrigger aria-labelledby="automation-profile-label" className="h-[34px] w-full bg-surface">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="default">{t("automations.defaultProfile")}</SelectItem>
                  {(profiles.data ?? []).map((profile) => <AutomationProfileItem key={profile.profileId} profile={profile} />)}
                  {draft.agentProfileId !== null && profiles.data?.some((one) => one.profileId === draft.agentProfileId) !== true ? (
                    <SelectItem value={draft.agentProfileId}>{automation?.agentProfile?.name ?? draft.agentProfileId}</SelectItem>
                  ) : null}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="automation-pool-label">{t("automations.editor.poolLabels")}</Label>
              <PoolLabels
                labels={draft.poolLabels}
                disabled={disabled}
                onChange={(labels) => { update({ poolLabels: labels }); }}
              />
            </div>
          </div>
          {labelsNoRunnerCarries(draft.poolLabels, runnerLabels).map((label) => (
            <p key={label} className="mt-1.5 text-[12.5px] text-muted">{t("automations.editor.labelWaits", { label })}</p>
          ))}
          <label className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
            <Switch checked={draft.requireApproval} disabled={disabled} onCheckedChange={(on) => { update({ requireApproval: on }); }} aria-label={t("automations.editor.approval")} />
            {t("automations.editor.approval")}
            <span className="text-sm text-muted">{draft.requireApproval ? t("automations.editor.approvalOn") : t("automations.editor.approvalOff")}</span>
          </label>
        </section>

        {/* 5. Delete */}
        {isNew || !canEdit ? null : (
          <section className="mt-[26px] flex flex-wrap items-center gap-3 border-t border-line pt-[22px]">
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="ghost">
                  <Trash2Icon /> {webhook ? t("automations.editor.deleteWebhook") : schedule ? t("automations.editor.deleteSchedule") : t("automations.editor.deleteRule")}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent
                title={t("automations.editor.deleteTitle", { name: automation.name })}
                body={t("automations.editor.deleteBody")}
                cancel={t("automations.editor.cancel")}
                action={t("automations.editor.delete")}
                onAction={() => { remove.mutate({ automationId: automation.id }); }}
                pending={{ busy: remove.isPending, label: t("automations.editor.deleting"), error: remove.isError ? errorText(remove.error) : null }}
              />
            </AlertDialog>
            <span className="text-[12.5px] text-faint">{t("automations.editor.deleteNote")}</span>
          </section>
        )}
      </div>
    </PageFrame>
  );
};

// ---------- a webhook's parts (F-139) ----------

const payloadOps: readonly PayloadConditionOp[] = ["equals", "not-equals", "contains", "exists"];

const payloadOpWord = (op: PayloadConditionOp): string => {
  switch (op) {
    case "equals":
      return t("automations.webhook.op.equals");
    case "not-equals":
      return t("automations.webhook.op.not-equals");
    case "contains":
      return t("automations.webhook.op.contains");
    case "exists":
      return t("automations.webhook.op.exists");
    default:
      return op satisfies never;
  }
};

const isPayloadOp = (value: string): value is PayloadConditionOp => payloadOps.some((op) => op === value);
const isWebhookAuth = (value: string): value is WebhookAuth => value === "signature" || value === "bearer";

/** A line of mono text in a box, with its copy button: the address, the secret. */
const CopyBox = ({ id, text, testId }: { readonly id: string; readonly text: string; readonly testId: string }) => (
  <div className="flex min-h-[38px] items-center gap-2 rounded-lg border border-line-2 bg-surface py-1.5 pl-3.5 pr-1.5">
    <span id={id} data-testid={testId} className="min-w-0 flex-1 select-all break-all font-mono text-[13px] text-text">{text}</span>
    <CopyButton text={text} selectId={id} />
  </div>
);

const WebhookSection = ({
  draft,
  automation,
  limits,
  disabled,
  canEdit,
  revealed,
  onRevealed,
  onChange,
}: {
  readonly draft: Draft;
  readonly automation: (Automation & { readonly canEdit: boolean }) | null;
  readonly limits: Limits;
  readonly disabled: boolean;
  readonly canEdit: boolean;
  readonly revealed: string | null;
  readonly onRevealed: (secret: string) => void;
  readonly onChange: (patch: Partial<Draft>) => void;
}) => {
  const trpc = useTRPC();
  const [open, setOpen] = useState(false);
  const rotate = useMutation(
    trpc.automations.rotateSecret.mutationOptions({
      onSuccess: (result) => {
        onRevealed(result.secret);
        setOpen(false);
      },
    }),
  );
  const url = automation?.webhook?.url ?? null;
  const field = draft.idempotencyField.trim();
  const fieldInvalid = field !== "" && !isPayloadPath(field);
  return (
    <section className="mt-[26px]" data-testid="editor-webhook">
      <SectionTitle title={t("automations.webhook.section")} note={t("automations.webhook.sectionNote", { n: limits.webhookRequestsPerMinute })} />
      <Label id="webhook-address-label">{t("automations.webhook.address")}</Label>
      {automation === null ? (
        <p className="text-sm text-muted">{t("automations.webhook.addressNew")}</p>
      ) : url === null ? (
        <p className="text-sm text-faint">{t("automations.webhook.addressHidden")}</p>
      ) : (
        <CopyBox id="webhook-url" text={url} testId="webhook-url" />
      )}

      <div className="mt-4">
        <Label id="webhook-auth-label">{t("automations.webhook.verify")}</Label>
        <RadioGroup
          aria-labelledby="webhook-auth-label"
          value={draft.auth}
          disabled={disabled}
          onValueChange={(value) => { if (isWebhookAuth(value)) onChange({ auth: value }); }}
          className="mt-1 flex flex-col gap-2"
        >
          <label className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui">
            <RadioGroupItem value="signature" />
            {t("automations.webhook.signature")}
            <span className="text-sm text-muted">{t("automations.webhook.signatureNote", { header: WEBHOOK_SIGNATURE_HEADER })}</span>
          </label>
          <label className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ui">
            <RadioGroupItem value="bearer" />
            {t("automations.webhook.bearer")}
            <span className="text-sm text-muted">{t("automations.webhook.bearerNote")}</span>
          </label>
        </RadioGroup>
      </div>

      {automation === null || !canEdit ? null : (
        <div className="mt-4" data-testid="webhook-secret-field">
          <Label id="webhook-secret-label">{t("automations.webhook.secret")}</Label>
          {revealed === null ? (
            <span className="flex h-8 items-center gap-3 text-ui">
              <span className="flex items-center gap-1.5 text-text">
                <CheckIcon aria-hidden className="size-[14px] stroke-[1.75] text-green" />
                {t("automations.webhook.secretSet")}
              </span>
              <AlertDialog open={open} onOpenChange={setOpen}>
                <AlertDialogTrigger asChild>
                  <button type="button" disabled={disabled} className="inline-flex items-center gap-1.5 text-teal hover:text-text disabled:opacity-50">
                    <KeyRoundIcon aria-hidden className="size-[14px] stroke-[1.75]" /> {t("automations.webhook.newSecret")}
                  </button>
                </AlertDialogTrigger>
                <AlertDialogContent
                  title={t("automations.webhook.newSecretTitle")}
                  body={t("automations.webhook.newSecretBody")}
                  cancel={t("automations.editor.cancel")}
                  action={t("automations.webhook.newSecretAction")}
                  onAction={() => { rotate.mutate({ automationId: automation.id }); }}
                  pending={{ busy: rotate.isPending, label: t("automations.webhook.newSecretMaking"), error: rotate.isError ? errorText(rotate.error) : null }}
                />
              </AlertDialog>
            </span>
          ) : (
            <>
              <CopyBox id="webhook-secret" text={revealed} testId="webhook-secret" />
              <p className="mt-2 flex items-start gap-2 text-sm text-muted">
                <ShieldIcon aria-hidden className="mt-0.5 size-[14px] shrink-0 stroke-[1.75]" />
                {t("automations.webhook.secretShownOnce")}
              </p>
            </>
          )}
        </div>
      )}

      <div className="mt-4 max-w-[420px]">
        <Label htmlFor="webhook-key">{t("automations.webhook.key")}</Label>
        <Input
          id="webhook-key"
          className="font-mono"
          placeholder={t("automations.webhook.keyPlaceholder")}
          value={draft.idempotencyField}
          maxLength={200}
          disabled={disabled}
          aria-invalid={fieldInvalid}
          onChange={(event) => { onChange({ idempotencyField: event.target.value }); }}
        />
        {fieldInvalid ? (
          <p role="alert" className="mt-1.5 text-[12.5px] text-red">{t("automations.webhook.keyInvalid", { example: "body.alert.id" })}</p>
        ) : (
          <p className="mt-1.5 text-[12.5px] text-muted">{t("automations.webhook.keyNote", { header: "Idempotency-Key" })}</p>
        )}
      </div>
      <label className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-ui">
        <Checkbox tone="teal" checked={draft.skipWhileOpen} disabled={disabled} onCheckedChange={(checked) => { onChange({ skipWhileOpen: checked === true }); }} />
        {t("automations.webhook.skipWhileOpen")}
        <span className="text-sm text-muted">{t("automations.webhook.skipWhileOpenNote")}</span>
      </label>
    </section>
  );
};

/**
 * Milestone 13 (F-154/c8): a GitHub board's filter says whose issues start work. People with access
 * by default; Anyone takes outsiders' issues too, each as an outside task.
 */
export const AuthorsChoice = ({ value, disabled, onChange }: { readonly value: Authors; readonly disabled: boolean; readonly onChange: (authors: Authors) => void }) => (
  <div className="mt-4 border-t border-line pt-3.5" data-testid="editor-authors">
    <Label id="automation-authors-label">{t("automations.editor.authors.label")}</Label>
    <ToggleGroup
      type="single"
      aria-labelledby="automation-authors-label"
      value={value}
      disabled={disabled}
      onValueChange={(next) => { if (next === "with-access" || next === "anyone") onChange(next); }}
      className="flex h-[34px] w-full max-w-[460px] [&>*]:flex-1 [&>*]:whitespace-nowrap [&>*]:px-3"
    >
      <ToggleGroupItem value="with-access" className="data-[state=on]:font-semibold">{t("automations.editor.authors.withAccess")}</ToggleGroupItem>
      <ToggleGroupItem value="anyone" className="data-[state=on]:font-semibold">{t("automations.editor.authors.anyone")}</ToggleGroupItem>
    </ToggleGroup>
    <p className="mt-2 max-w-[460px] text-sm leading-normal text-muted">
      {tNodes("automations.editor.authors.help", { anyone: <b className="font-medium text-text-2">{t("automations.editor.authors.anyone")}</b> })}
    </p>
  </div>
);

const PLACEHOLDER_EXAMPLE = "{{body.alert.title}}";

const WebhookFilterAndPrompt = ({ draft, disabled, canEdit, onChange }: { readonly draft: Draft; readonly disabled: boolean; readonly canEdit: boolean; readonly onChange: (patch: Partial<Draft>) => void }) => {
  const setRow = (key: string, patch: Partial<PayloadRow>) => { onChange({ payloadRows: draft.payloadRows.map((row) => (row.key === key ? { ...row, ...patch } : row)) }); };
  const problems = [...templateProblems(draft.title), ...templateProblems(draft.prompt)];
  return (
    <>
      <section className="mt-[26px]" data-testid="editor-payload-filter">
        <SectionTitle title={t("automations.webhook.filterTitle")} note={t("automations.webhook.filterNote")} />
        <div className="flex flex-col gap-2">
          {draft.payloadRows.map((row, index) => {
            const n = index + 1;
            const problem = payloadRowProblem(row);
            return (
              <div key={row.key}>
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_30px] gap-2 sm:grid-cols-[220px_130px_minmax(0,1fr)_30px]" data-testid="payload-condition">
                  <Input
                    aria-label={t("automations.webhook.fieldOf", { n })}
                    className="h-[38px] font-mono"
                    placeholder={t("automations.webhook.fieldPlaceholder")}
                    value={row.path}
                    maxLength={200}
                    disabled={disabled}
                    aria-invalid={problem === "path"}
                    onChange={(event) => { setRow(row.key, { path: event.target.value }); }}
                  />
                  <Select value={row.op} disabled={disabled} onValueChange={(value) => { if (isPayloadOp(value)) setRow(row.key, { op: value }); }}>
                    <SelectTrigger aria-label={t("automations.webhook.opOf", { n })} className="h-[38px] w-full bg-surface">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {payloadOps.map((op) => <SelectItem key={op} value={op}>{payloadOpWord(op)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Input
                    aria-label={t("automations.webhook.valueOf", { n })}
                    className="col-span-2 h-[38px] max-sm:order-last sm:col-span-1"
                    placeholder={row.op === "exists" ? undefined : t("automations.webhook.valuePlaceholder")}
                    value={row.op === "exists" ? "" : row.value}
                    maxLength={500}
                    disabled={disabled || row.op === "exists"}
                    aria-invalid={problem === "value"}
                    onChange={(event) => { setRow(row.key, { value: event.target.value }); }}
                  />
                  <Button variant="ghost" size="icon" className="h-[38px]" disabled={disabled} aria-label={t("automations.webhook.removeCondition", { n })} onClick={() => { onChange({ payloadRows: draft.payloadRows.filter((one) => one.key !== row.key) }); }}>
                    <XIcon />
                  </Button>
                </div>
                {problem === "path" ? <p role="alert" className="mt-1 text-[12.5px] text-red">{t("automations.webhook.pathInvalid", { n, example: "body.status" })}</p> : null}
                {problem === "value" ? <p role="alert" className="mt-1 text-[12.5px] text-red">{t("automations.webhook.valueInvalid", { n })}</p> : null}
              </div>
            );
          })}
        </div>
        {canEdit && draft.payloadRows.length < 10 ? (
          <Button variant="ghost" className="mt-2 h-[30px] text-muted hover:text-text" disabled={disabled} onClick={() => { onChange({ payloadRows: [...draft.payloadRows, emptyPayloadRow()] }); }}>
            <PlusIcon /> {t("automations.webhook.addCondition")}
          </Button>
        ) : null}
      </section>

      <section className="mt-[26px]" data-testid="editor-webhook-prompt">
        <SectionTitle title={t("automations.webhook.promptTitle")} note={t("automations.webhook.promptNote", { example: PLACEHOLDER_EXAMPLE })} />
        <Label htmlFor="automation-title">{t("automations.editor.taskTitle")}</Label>
        <Input id="automation-title" className="font-mono" placeholder={t("automations.webhook.titlePlaceholder", { example: PLACEHOLDER_EXAMPLE })} value={draft.title} maxLength={512} disabled={disabled} onChange={(event) => { onChange({ title: event.target.value }); }} />
        <div className="mt-3">
          <Label htmlFor="automation-prompt">{t("automations.editor.promptText")}</Label>
          <Textarea id="automation-prompt" rows={7} className="font-mono" placeholder={t("automations.webhook.promptPlaceholder", { example: PLACEHOLDER_EXAMPLE })} value={draft.prompt} disabled={disabled} onChange={(event) => { onChange({ prompt: event.target.value }); }} />
        </div>
        {problems.map((problem) => (
          <p key={`${String(problem.line)}-${problem.placeholder}`} role="alert" className="mt-1.5 text-[12.5px] text-red" data-testid="template-problem">
            {t("automations.webhook.placeholderProblem", { placeholder: problem.placeholder, line: problem.line })}
          </p>
        ))}
      </section>
    </>
  );
};

/** "Try it" beside a webhook's form: the sample `curl`, the limits, and what a sender gets back. */
const WebhookColumn = ({ draft, automation, limits }: { readonly draft: Draft; readonly automation: Automation | null; readonly limits: Limits }) => {
  const url = automation?.webhook?.url ?? null;
  const curl =
    url === null
      ? null
      : sampleCurl({ url, auth: draft.auth, body: sampleBody([draft.title, draft.prompt], draft.payloadRows), keyed: draft.idempotencyField.trim() === "" });
  return (
    <div className="xl:sticky xl:top-0" data-testid="webhook-column">
      <h2 className="text-[13px] font-semibold text-muted">{t("automations.webhook.tryIt")}</h2>
      {curl === null ? (
        <p className="mt-3 text-sm text-muted">{automation === null ? t("automations.webhook.tryItNew") : t("automations.webhook.tryItHidden")}</p>
      ) : (
        <>
          <div className="relative mt-3 rounded-lg border border-line-2 bg-surface">
            <pre id="webhook-curl" data-testid="webhook-curl" className="max-h-[320px] overflow-auto whitespace-pre py-2.5 pl-3 pr-9 font-mono text-[12px] leading-[1.6] text-text">{curl}</pre>
            <CopyButton text={curl} selectId="webhook-curl" className="absolute right-1.5 top-1.5" />
          </div>
          <p className="mt-2 text-[12.5px] text-faint">{t("automations.webhook.curlNote", { variable: `$${SECRET_VARIABLE}` })}</p>
        </>
      )}
      <h3 className="mt-5 text-[13px] font-semibold text-muted">{t("automations.webhook.limitsTitle")}</h3>
      <ul className="mt-2 flex flex-col gap-1.5 text-sm text-muted">
        <li>{t("automations.webhook.limitRequests", { n: limits.webhookRequestsPerMinute })}</li>
        <li>{t("automations.webhook.limitStarts", { n: limits.webhookStartsPerHour })}</li>
        <li>{t("automations.webhook.limitBody", { kib: Math.round(limits.webhookBodyMaxBytes / 1024) })}</li>
      </ul>
      <h3 className="mt-5 text-[13px] font-semibold text-muted">{t("automations.webhook.answersTitle")}</h3>
      <ul className="mt-2 flex flex-col gap-1.5 font-mono text-[12.5px] text-faint">
        <li>{t("automations.webhook.answerStarted")}</li>
        <li>{t("automations.webhook.answerSkipped")}</li>
        <li>{t("automations.webhook.answerRefused")}</li>
      </ul>
    </div>
  );
};

type Option = { readonly value: string; readonly label: string; readonly dot?: string };
type Filters = RouterOutputs["inbox"]["filters"] | undefined;
type Boards = RouterOutputs["boards"]["get"]["boards"] | undefined;
type TypeCatalogEntry = { readonly id: string; readonly name: string };
type FieldCatalogEntry = { readonly name: string; readonly options: readonly string[] };
type ProjectFieldCatalogEntry = { readonly projectNumber: number; readonly projectTitle: string; readonly fieldName: string };

const categories = ["open", "started", "done", "cancelled"] as const;
const priorityChoices = [
  { value: "1", key: 1 },
  { value: "2", key: 2 },
  { value: "3", key: 3 },
  { value: "4", key: 4 },
  { value: "none", key: "none" },
] as const;
const fieldConditionOps: readonly FieldConditionOp[] = ["is", "any-of", "set", "not-set"];

const isFieldConditionOp = (value: string): value is FieldConditionOp => fieldConditionOps.some((op) => op === value);

const fieldOpWord = (op: FieldConditionOp): string => {
  switch (op) {
    case "is":
      return t("automations.editor.op.is");
    case "any-of":
      return t("automations.editor.op.anyOf");
    case "set":
      return t("automations.editor.op.set");
    case "not-set":
      return t("automations.editor.op.notSet");
    default:
      return op satisfies never;
  }
};

/** What a condition's value picker offers. Labels, types, fields and tracker projects can be typed as well. */
const optionsFor = (
  condition: Condition,
  filters: Filters,
  boards: Boards,
  types: readonly TypeCatalogEntry[],
  issueFields: readonly FieldCatalogEntry[],
): { readonly options: readonly Option[]; readonly free: boolean } => {
  switch (condition.field) {
    case "labels":
      return { options: (filters?.labels ?? []).map((label) => ({ value: label, label })), free: true };
    case "types":
      return {
        options: types.map((one) => ({ value: one.name, label: one.name, dot: typeDotColor(one.name) })),
        free: true,
      };
    case "priority":
      return {
        options: priorityChoices.map((choice) => ({
          value: choice.value,
          label: priorityWord(choice.key),
        })),
        free: false,
      };
    case "status":
      return condition.op === "is"
        ? { options: (filters?.statuses ?? []).map((status) => ({ value: status.id, label: status.name })), free: false }
        : { options: categories.map((category) => ({ value: category, label: categoryWord(category) })), free: false };
    case "assignee":
      return {
        options: [
          { value: "unassigned", label: t("automations.words.unassignedValue") },
          { value: "app", label: t("automations.words.app") },
          ...(filters?.assignees ?? []).map((assignee) => ({ value: `user:${assignee.id}`, label: assignee.name })),
        ],
        free: false,
      };
    case "board":
      return { options: (boards ?? []).map((board) => ({ value: String(board.id), label: board.name })), free: false };
    case "project":
      // The projects the cached tickets are in, by name; a name not seen yet can be typed.
      return { options: (filters?.trackerProjects ?? []).map((name) => ({ value: name, label: name })), free: true };
    case "field": {
      const def = issueFields.find((f) => f.name.toLowerCase() === condition.name.trim().toLowerCase());
      return {
        options: (def?.options ?? []).map((opt) => ({ value: opt, label: opt })),
        free: true,
      };
    }
    case "projectField":
      return { options: [], free: true };
    default:
      return condition satisfies never;
  }
};

export const ConditionRow = ({
  n,
  condition,
  disabled,
  usedFields,
  capabilities,
  boardCount,
  options,
  onChange,
  onRemove,
}: {
  readonly n: number;
  readonly condition: Condition;
  readonly disabled: boolean;
  readonly usedFields: ReadonlySet<ConditionField>;
  readonly capabilities: AutomationCapabilities;
  readonly boardCount: number;
  readonly options: { readonly options: readonly Option[]; readonly free: boolean };
  readonly onChange: (next: Condition) => void;
  readonly onRemove: () => void;
}) => {
  const isCustomField = condition.field === "field" || condition.field === "projectField";
  const ops: readonly { readonly value: string; readonly label: string }[] =
    condition.field === "labels"
      ? [{ value: "any", label: t("automations.editor.op.any") }, { value: "all", label: t("automations.editor.op.all") }, { value: "none", label: t("automations.editor.op.none") }]
      : condition.field === "types"
        ? [{ value: "any", label: t("automations.editor.op.any") }, { value: "none", label: t("automations.editor.op.none") }]
        : condition.field === "status"
          ? [{ value: "is", label: t("automations.editor.op.is") }, { value: "category", label: t("automations.editor.op.category") }]
          : isCustomField
            ? fieldConditionOps.map((opValue) => ({ value: opValue, label: fieldOpWord(opValue) }))
            : [{ value: "is", label: t("automations.editor.op.is") }];
  const op =
    condition.field === "labels" || condition.field === "types" || condition.field === "status" || condition.field === "field" || condition.field === "projectField"
      ? condition.op
      : "is";
  const setOp = (value: string) => {
    if (condition.field === "labels" && (value === "any" || value === "all" || value === "none")) onChange({ ...condition, op: value });
    else if (condition.field === "types" && (value === "any" || value === "none")) onChange({ ...condition, op: value });
    else if (condition.field === "status" && (value === "is" || value === "category") && value !== condition.op) onChange({ ...condition, op: value, values: [] });
    else if ((condition.field === "field" || condition.field === "projectField") && isFieldConditionOp(value)) {
      const nextValues = value === "set" || value === "not-set" ? [] : value === "is" ? condition.values.slice(0, 1) : condition.values;
      onChange({ ...condition, op: value, values: nextValues });
    }
  };
  const labelOf = (value: string) => options.options.find((one) => one.value === value)?.label ?? value;
  const dotOf = (value: string) => options.options.find((one) => one.value === value)?.dot;
  const selectableTicketFields = ticketFields.filter((field) => {
    if (field === condition.field) return true;
    if (field === "types" && !capabilities.types) return false;
    if (field === "priority" && !capabilities.priority) return false;
    if (field === "board" && boardCount <= 1) return false;
    return true;
  });
  const noValuesNeeded = isCustomField && (condition.op === "set" || condition.op === "not-set");

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_30px] gap-2 sm:grid-cols-[190px_120px_minmax(0,1fr)_30px]" data-testid="condition" data-field={condition.field}>
      {condition.field === "field" ? (
        <div className="flex h-[38px] items-center rounded-md border border-control-line bg-surface px-2.5 text-ui text-text" title={condition.name}>
          <span className="truncate">{condition.name === "" ? fieldWord("field") : condition.name}</span>
        </div>
      ) : condition.field === "projectField" ? (
        condition.fieldName === "" && !disabled ? (
          <Input
            aria-label={t("automations.editor.fieldOf", { n })}
            className="h-[38px] bg-surface"
            placeholder={t("automations.editor.projectFieldTitle", { n: condition.projectNumber, field: t("automations.editor.field.field") })}
            value={condition.fieldName}
            onChange={(event) => { onChange({ ...condition, fieldName: event.target.value }); }}
          />
        ) : (
          <div
            className="flex h-[38px] items-center rounded-md border border-control-line bg-surface px-2.5 text-ui text-text"
            title={t("automations.editor.projectFieldTitle", { n: condition.projectNumber, field: condition.fieldName })}
          >
            <span className="truncate">{t("automations.editor.projectFieldTitle", { n: condition.projectNumber, field: condition.fieldName })}</span>
          </div>
        )
      ) : (
        <Select
          value={condition.field}
          disabled={disabled}
          onValueChange={(value) => {
            const field = selectableTicketFields.find((one) => one === value);
            if (field !== undefined && field !== condition.field) onChange(emptyCondition(field));
          }}
        >
          <SelectTrigger aria-label={t("automations.editor.fieldOf", { n })} className="h-[38px] w-full bg-surface">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {selectableTicketFields.map((field) => (
              <SelectItem key={field} value={field} disabled={field !== condition.field && usedFields.has(field) && field !== "labels" && field !== "types"}>{fieldWord(field)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Select value={op} disabled={disabled || ops.length === 1} onValueChange={setOp}>
        <SelectTrigger aria-label={t("automations.editor.opOf", { n })} className="h-[38px] w-full bg-surface max-sm:order-none">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ops.map((one) => <SelectItem key={one.value} value={one.value}>{one.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {noValuesNeeded ? (
        <div className="col-span-2 flex min-h-[38px] items-center rounded-md border border-dashed border-line bg-surface/40 px-2.5 text-sm text-faint max-sm:order-last sm:col-span-1">
          —
        </div>
      ) : (
        <div className="col-span-2 flex min-h-[38px] min-w-0 flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-1.5 py-1 max-sm:order-last sm:col-span-1">
          {condition.values.map((value) => {
            const dot = dotOf(value);
            return (
              <Chip key={value} className="h-[26px] bg-bg text-text">
                {dot === undefined ? null : <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: dot }} />}
                {labelOf(value)}
                {disabled ? null : (
                  <button type="button" aria-label={t("automations.editor.removeValue", { value: labelOf(value) })} className="text-faint hover:text-text" onClick={() => { onChange({ ...condition, values: condition.values.filter((one) => one !== value) }); }}>
                    <XIcon aria-hidden />
                  </button>
                )}
              </Chip>
            );
          })}
          {disabled ? null : (
            <AddValue
              label={t("automations.editor.valuesOf", { n })}
              placeholder={addWord(condition.field)}
              options={options.options.filter((one) => !condition.values.includes(one.value))}
              free={options.free}
              onAdd={(value) => {
                if (isCustomField && condition.op === "is") {
                  onChange({ ...condition, values: [value] });
                } else if (!condition.values.includes(value)) {
                  onChange({ ...condition, values: [...condition.values, value] });
                }
              }}
            />
          )}
        </div>
      )}
      <Button variant="ghost" size="icon" className="h-[38px]" disabled={disabled} aria-label={t("automations.editor.removeCondition", { n })} onClick={onRemove}>
        <XIcon />
      </Button>
    </div>
  );
};

/** The inline `+ label` combobox: typed (labels, types, fields, projects) or picked from a list. */
const AddValue = ({ label, placeholder, options, free, onAdd }: { readonly label: string; readonly placeholder: string; readonly options: readonly Option[]; readonly free: boolean; readonly onAdd: (value: string) => void }) => {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const needle = typed.trim().toLowerCase();
  const listed = needle === "" ? options : options.filter((option) => option.label.toLowerCase().includes(needle));
  const add = (value: string) => {
    onAdd(value);
    setTyped("");
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setTyped(""); }}>
      <PopoverTrigger className="inline-flex h-[26px] items-center gap-1 rounded-sm px-1.5 text-ui text-faint hover:text-text" aria-label={label}>
        <PlusIcon aria-hidden className="size-[14px] stroke-[1.75]" /> {placeholder}
      </PopoverTrigger>
      <PopoverContent className="w-[260px]" align="start">
        <Input
          autoFocus
          aria-label={label}
          value={typed}
          onChange={(event) => { setTyped(event.target.value); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            const exact = listed.find((option) => option.label.toLowerCase() === needle) ?? (listed.length === 1 ? listed[0] : undefined);
            if (exact !== undefined) add(exact.value);
            else if (free && typed.trim() !== "") add(typed.trim());
          }}
          className="mb-1 h-8"
        />
        <div role="listbox" aria-label={label} className="max-h-[240px] overflow-y-auto">
          {listed.map((option) => (
            <button key={option.value} type="button" role="option" aria-selected={false} onClick={() => { add(option.value); }} className="flex h-[28px] w-full items-center gap-1.5 rounded-sm px-2 text-left text-ui hover:bg-sel">
              {option.dot === undefined ? null : <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: option.dot }} />}
              <span className="truncate">{option.label}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
};

/** Grouped `+ Condition` picker: offers only fields supported by the project's boards (F-159/c1, F-160/c1, F-165/c1). */
export const AddCondition = ({
  used,
  boardCount,
  capabilities,
  issueFields,
  projectFields,
  onAdd,
}: {
  readonly used: ReadonlySet<ConditionField>;
  readonly boardCount: number;
  readonly capabilities: AutomationCapabilities;
  readonly issueFields: readonly FieldCatalogEntry[];
  readonly projectFields: readonly ProjectFieldCatalogEntry[];
  readonly onAdd: (condition: Condition) => void;
}) => {
  const [open, setOpen] = useState(false);
  const freeTicket = availableAutomationFields(capabilities, used, boardCount);
  const byProject = new Map<number, ProjectFieldCatalogEntry[]>();
  if (capabilities.projectFields) {
    for (const pf of projectFields) {
      byProject.set(pf.projectNumber, [...(byProject.get(pf.projectNumber) ?? []), pf]);
    }
  }
  const projectGroups = [...byProject.entries()];
  const hasExtraGroups = (capabilities.fields && issueFields.length > 0) || projectGroups.length > 0;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={t("automations.editor.addCondition")}
        className="inline-flex h-[30px] items-center gap-1.5 rounded-md border border-control-line bg-surface px-2.5 text-ui text-muted hover:text-text"
        data-testid="add-condition-trigger"
      >
        <PlusIcon aria-hidden className="size-[14px] stroke-[1.75]" /> {t("automations.editor.addCondition")}
      </PopoverTrigger>
      <PopoverContent className="w-[240px] p-1" align="start">
        <div role="listbox" aria-label={t("automations.editor.addCondition")} className="max-h-[300px] overflow-y-auto">
          {hasExtraGroups ? <p className="px-2 pb-1 pt-1.5 text-xs font-medium text-faint">{t("automations.editor.group.ticket")}</p> : null}
          {freeTicket.map((field) => (
            <button
              key={field}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                onAdd(emptyCondition(field));
                setOpen(false);
              }}
              className="flex h-[28px] w-full items-center rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
            >
              {fieldWord(field)}
            </button>
          ))}
          {capabilities.fields && issueFields.length > 0 ? (
            <>
              <p className="mt-1 border-t border-line px-2 pb-1 pt-2 text-xs font-medium text-faint">{t("automations.editor.group.fields")}</p>
              {issueFields.map((f) => (
                <button
                  key={f.name}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    onAdd(emptyCondition("field", { name: f.name }));
                    setOpen(false);
                  }}
                  className="flex h-[28px] w-full items-center rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                >
                  <span className="truncate">{f.name}</span>
                </button>
              ))}
            </>
          ) : null}
          {projectGroups.map(([projectNumber, items]) => (
            <div key={projectNumber}>
              <p className="mt-1 border-t border-line px-2 pb-1 pt-2 text-xs font-medium text-faint">
                {t("automations.editor.group.projectFields", { n: projectNumber })}
              </p>
              {items.map((pf) => (
                <button
                  key={`${String(pf.projectNumber)}-${pf.fieldName}`}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    onAdd(emptyCondition("projectField", { projectNumber: pf.projectNumber, fieldName: pf.fieldName }));
                    setOpen(false);
                  }}
                  className="flex h-[28px] w-full items-center rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                >
                  <span className="truncate">{pf.fieldName === "" ? pf.projectTitle : pf.fieldName}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
};

const PoolLabels = ({ labels, disabled, onChange }: { readonly labels: readonly string[]; readonly disabled: boolean; readonly onChange: (labels: readonly string[]) => void }) => {
  const [typed, setTyped] = useState("");
  const [invalid, setInvalid] = useState(false);
  const commit = () => {
    const label = typed.trim();
    if (label === "") return;
    if (!poolLabelOk(label)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setTyped("");
    if (!labels.includes(label)) onChange([...labels, label]);
  };
  return (
    <>
      <div className="focus-box flex min-h-[34px] flex-wrap items-center gap-1.5 rounded-md border border-control-line bg-surface px-1.5 py-1">
        {labels.map((label) => (
          <Chip key={label} className="h-[24px] bg-bg font-mono text-[12.5px] text-text" data-testid="pool-label">
            {label}
            {disabled ? null : (
              <button type="button" aria-label={t("automations.editor.removeValue", { value: label })} className="text-faint hover:text-text" onClick={() => { onChange(labels.filter((one) => one !== label)); }}>
                <XIcon aria-hidden />
              </button>
            )}
          </Chip>
        ))}
        {disabled ? null : (
          <input
            id="automation-pool-label"
            aria-label={t("automations.editor.addPoolLabel")}
            aria-invalid={invalid}
            value={typed}
            onChange={(event) => { setTyped(event.target.value); setInvalid(false); }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === ",") {
                event.preventDefault();
                commit();
              }
            }}
            onBlur={commit}
            className="h-[24px] min-w-[80px] flex-1 bg-transparent font-mono text-[12.5px] text-text outline-none placeholder:text-faint"
          />
        )}
      </div>
      {invalid ? <p role="alert" className="mt-1.5 text-[12.5px] text-red">{t("automations.editor.poolLabelInvalid")}</p> : null}
    </>
  );
};

const zones = (): readonly string[] => {
  try {
    return [...Intl.supportedValuesOf("timeZone"), "UTC"].filter((zone, index, all) => all.indexOf(zone) === index);
  } catch {
    return ["UTC"];
  }
};

/** A searchable list of IANA zones, grouped by region (the segment before the first `/`). */
const ZonePicker = ({ value, disabled, onChange }: { readonly value: string; readonly disabled: boolean; readonly onChange: (zone: string) => void }) => {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const all = useMemo(zones, []);
  const needle = typed.trim().toLowerCase().replaceAll(" ", "_");
  const listed = (needle === "" ? all : all.filter((zone) => zone.toLowerCase().includes(needle))).slice(0, 200);
  const groups = new Map<string, string[]>();
  for (const zone of listed) {
    const region = zone.includes("/") ? (zone.split("/")[0] ?? zone) : zone;
    groups.set(region, [...(groups.get(region) ?? []), zone]);
  }
  return (
    <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setTyped(""); }}>
      <PopoverTrigger
        disabled={disabled}
        aria-labelledby="automation-zone-label"
        data-testid="zone-picker"
        className="flex h-[34px] w-full items-center justify-between gap-2 rounded-md border border-control-line bg-surface px-2.5 font-mono text-ui text-text disabled:opacity-60"
      >
        <span className="truncate">{value}</span>
        <ChevronIcon />
      </PopoverTrigger>
      <PopoverContent className="w-[300px]" align="start">
        <Input autoFocus aria-label={t("automations.editor.zoneSearch")} placeholder={t("automations.editor.zoneSearch")} value={typed} onChange={(event) => { setTyped(event.target.value); }} className="mb-1 h-8" />
        <div role="listbox" aria-label={t("automations.editor.timeZone")} className="max-h-[280px] overflow-y-auto">
          {listed.length === 0 ? <p className="px-2 py-1.5 text-sm text-faint">{t("automations.editor.zoneNone")}</p> : null}
          {[...groups.entries()].map(([region, members]) => (
            <div key={region}>
              <p className="px-2 pb-1 pt-2 text-xs font-medium text-faint">{region}</p>
              {members.map((zone) => (
                <button
                  key={zone}
                  type="button"
                  role="option"
                  aria-selected={zone === value}
                  onClick={() => { onChange(zone); setOpen(false); setTyped(""); }}
                  className="flex h-[28px] w-full items-center justify-between rounded-sm px-2 text-left font-mono text-[12.5px] hover:bg-sel"
                >
                  <span className="truncate">{zone}</span>
                  {zone === value ? <CheckIcon aria-hidden className="size-[14px] stroke-[1.75]" /> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
};

const ChevronIcon = () => (
  <svg aria-hidden viewBox="0 0 24 24" className="size-[15px] shrink-0 fill-none stroke-current stroke-[1.75] text-muted">
    <path d="m6 9 6 6 6-6" />
  </svg>
);

const OccurrencesColumn = ({ next, zone, title }: { readonly next: readonly number[]; readonly zone: string; readonly title: string }) => (
  <div className="xl:sticky xl:top-0" data-testid="occurrences">
    <h2 className="text-[13px] font-semibold text-muted">{t("automations.dry.occurrences")}</h2>
    <ul className="mt-3">
      {next.map((at) => (
        <li key={at} className="flex min-h-[44px] flex-col justify-center border-b border-line">
          <span className="text-ui text-text">{occurrenceText(at, zone)}</span>
          <span className="truncate text-sm text-muted">{t("automations.dry.startsPrompt", { title: title.trim() })}</span>
        </li>
      ))}
    </ul>
    <p className="mt-3 text-sm text-muted">{t("automations.dry.promptNote")}</p>
  </div>
);

type BulkItem = RouterOutputs["inbox"]["bulkStart"]["items"][number];

const DryRunColumn = ({
  projectId,
  draft,
  automation,
  dirty,
  canEdit,
}: {
  readonly projectId: ProjectId;
  readonly draft: Draft;
  readonly automation: Automation | null;
  readonly dirty: boolean;
  readonly canEdit: boolean;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const filter = filterOf(draft.conditions, draft.authors);
  const input = useDebounced(filter === null ? null : { projectId, filter, taskKind: draft.taskKind }, 400);
  const dry = useQuery({ ...trpc.automations.dryRun.queryOptions(input ?? skipToken), placeholderData: (previous) => previous });
  const [bulkStartId, setBulkStartId] = useState<BulkStartId | null>(null);
  const [requestKey] = useState(() => crypto.randomUUID());
  const bulk = useQuery({
    ...trpc.inbox.bulkStart.queryOptions(bulkStartId === null ? skipToken : { projectId, bulkStartId }),
    refetchInterval: (query) => (query.state.data?.done === true ? false : 1000),
  });
  const startAll = useMutation(
    trpc.automations.startAll.mutationOptions({
      onSuccess: (result) => {
        setBulkStartId(result.bulkStartId);
      },
    }),
  );
  useEffect(() => {
    if (bulk.data?.done === true) {
      void queryClient.invalidateQueries({ queryKey: trpc.automations.pathKey() });
    }
  }, [bulk.data?.done, queryClient, trpc]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()); }, 5000);
    return () => { clearInterval(timer); };
  }, []);

  const data = dry.data;
  const wouldStart = data?.wouldStart ?? 0;
  const skipped = (data?.rows.length ?? 0) - wouldStart;
  const results = new Map<string, BulkItem>((bulk.data?.items ?? []).map((item) => [String(item.ticket.id), item] as const));
  const startedCount = bulk.data?.counts.started ?? 0;
  const decided = bulk.data === undefined ? 0 : bulk.data.items.length - bulk.data.counts.pending;
  const done = bulk.data?.done === true;
  const kind = draft.taskKind;

  return (
    <div id="dry-run" className="xl:sticky xl:top-0" data-testid="dry-run">
      <div className="flex items-center justify-between">
        <h2 className="text-[13px] font-semibold text-muted">{t("automations.dry.title")}</h2>
        {input === null ? null : dry.isFetching ? (
          <span className="flex items-center gap-1.5 font-mono text-[12.5px] text-faint">
            <LoaderCircleIcon aria-hidden className="size-3 animate-spin" /> {t("automations.dry.updating")}
          </span>
        ) : dry.dataUpdatedAt === 0 ? null : (
          <span className="font-mono text-[12.5px] text-faint" suppressHydrationWarning>
            {now - dry.dataUpdatedAt < 45_000 ? t("automations.dry.updatedNow") : t("automations.dry.updated", { age: formatAge(dry.dataUpdatedAt, now) })}
          </span>
        )}
      </div>
      {input === null ? (
        <p className="mt-3 text-sm text-muted">{t("automations.dry.needCondition")}</p>
      ) : dry.isError && data === undefined ? (
        <p role="alert" className="mt-3 text-sm text-red">
          {t("automations.dry.failed", { error: errorText(dry.error) ?? "" })}{" "}
          <Button variant="link" onClick={() => void dry.refetch()}>{t("automations.dry.tryAgain")}</Button>
        </p>
      ) : data === undefined ? (
        <div className="mt-3 flex flex-col gap-2" aria-busy><Skeleton className="h-5 w-40" /><Skeleton className="w-full" /><Skeleton className="w-full" /></div>
      ) : (
        <>
          <p className="mt-1.5 text-[17px] font-semibold text-text" data-testid="dry-count">
            {bulkStartId !== null && done ? plural(startedCount, "automations.dry.startedLine.one", "automations.dry.startedLine.other") : dryCountText(data.total)}
          </p>
          <p className="text-sm text-muted">{t("automations.dry.lede")}</p>
          <ul className="mt-3 border-t border-line">
            {(() => {
              const wide = hasWideTicketKey(data.rows.map((row) => row.key));
              return data.rows.map((row) => {
                const result = results.get(String(row.ticketId));
                return (
                  <li key={row.ticketId} className={cn("grid min-h-[52px] items-center gap-2 border-b border-line py-1.5", wide ? "grid-cols-[148px_minmax(0,1fr)]" : "grid-cols-[80px_minmax(0,1fr)]")} data-testid="dry-row" data-key={row.key}>
                    <TicketKey text={row.key} className="text-xs text-muted" />
                  <span className="min-w-0">
                    <span className="block truncate text-[14px] text-text">{row.title}</span>
                    {result === undefined ? (
                      <span className={cn("block text-sm", row.outcome.kind === "would-start" ? "text-muted" : "text-faint")} data-testid="dry-outcome">
                        {dryOutcomeText(row.outcome, kind, subTicketWords(row.connection?.kind ?? null))}
                        {row.outcome.kind === "would-skip" && row.outcome.reason === "has-task" && row.outcome.taskId !== null ? (
                          <>
                            {" "}
                            <Link href={`/tasks/${row.outcome.taskId}`} className="font-mono text-teal hover:underline">{row.outcome.shortId}</Link>
                          </>
                        ) : null}
                      </span>
                    ) : (
                      <BulkResult item={result} sub={subTicketWords(row.connection?.kind ?? null)} />
                    )}
                  </span>
                </li>
              );
            });
            })()}
          </ul>
          {data.total > data.rows.length ? <p className="mt-2 text-sm text-faint">{t("automations.dry.more", { n: data.total - data.rows.length })}</p> : null}
          {canEdit ? (
            <div className="mt-4">
              {bulkStartId !== null && done ? (
                <Button size="xl" className="w-full" disabled>
                  <CheckIcon /> {plural(startedCount, "automations.dry.startedAll.one", "automations.dry.startedAll.other")}
                </Button>
              ) : (
                <Button
                  size="xl"
                  variant="primary"
                  className="w-full"
                  disabled={automation === null || dirty || wouldStart === 0 || startAll.isPending || bulkStartId !== null}
                  onClick={() => { if (automation !== null) startAll.mutate({ automationId: automation.id, requestKey }); }}
                >
                  {bulkStartId !== null || startAll.isPending ? (
                    <>
                      <LoaderCircleIcon className="animate-spin" /> {t("automations.dry.starting", { done: decided, n: bulk.data?.items.length ?? wouldStart })}
                    </>
                  ) : automation === null ? (
                    t("automations.dry.saveFirst")
                  ) : dirty ? (
                    t("automations.dry.saveToStart")
                  ) : (
                    <>
                      <PlayIcon /> {t("automations.dry.startAll", { n: wouldStart })}
                    </>
                  )}
                </Button>
              )}
              {startAll.isError ? <p role="alert" className="mt-2 text-sm text-red">{errorText(startAll.error)}</p> : null}
              {wouldStart > 0 && bulkStartId === null ? (
                <p className="mt-2 text-[12.5px] text-faint">
                  {plural(wouldStart, "automations.dry.summary.one", "automations.dry.summary.other")}
                  {skipped === 0 ? "" : ` ${skipped === 1 ? t("automations.dry.skippedOne") : t("automations.dry.skippedMany", { n: skipped })}`}
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};

const BulkResult = ({ item, sub }: { readonly item: BulkItem; readonly sub: SubTicketWords }) => {
  switch (item.state) {
    case "pending":
      return <span className="block text-sm text-muted" data-testid="dry-result">{t("automations.dry.result.pending")}</span>;
    case "started":
      return (
        <span className="block text-sm text-muted" data-testid="dry-result">
          {t("automations.dry.result.started")}{" "}
          {item.task === null ? null : <Link href={`/tasks/${item.task.id}`} className="font-mono text-teal hover:underline">{item.task.shortId}</Link>}
        </span>
      );
    case "skipped":
      return <span className="block text-sm text-faint" data-testid="dry-result">{t("automations.dry.result.skipped", { reason: bulkReasonText(item.reason, sub) })}</span>;
    case "failed":
      return <span className="block text-sm text-red" data-testid="dry-result">{t("automations.dry.result.failed", { reason: bulkReasonText(item.reason, sub) })}</span>;
    default:
      return item.state satisfies never;
  }
};
