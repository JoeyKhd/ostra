"use client";

import { keepPreviousData, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpIcon, InfoIcon, LoaderCircleIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { SubmitEvent } from "react";

import { runnerIdSchema } from "@ostra/protocol";
import type { MeetingNoteId, ProjectId } from "@ostra/protocol";

import { ProfilePicker, useStartProfile } from "@/components/agent-profiles/profile-picker";
import { ClaudeLineNote, PaidByPicker } from "@/components/claude/claude-line";
import { lineBlocks, pinToSend } from "@/components/claude/claude-line-words";
import type { ClaudeLine, LineSubscriptionId } from "@/components/claude/claude-line-words";
import { ComposerRepoNotes, repoBlockId } from "@/components/projects/repo-check-line";
import { unsupportedRepos } from "@/components/projects/repo-checks-words";
import type { RepoDetail } from "@/components/projects/repo-checks-words";
import { NewTaskMeetingPicker } from "@/components/tasks/attachments/linked-meetings-section";
import { BudgetReason } from "@/components/tasks/budget-reason";
import type { BudgetWait } from "@/components/tasks/budget-reason";
import { AttachButton } from "@/components/tasks/composer/attach-button";
import { limitsText, trayNoteOf } from "@/components/tasks/composer/attach-words";
import { SendFace } from "@/components/tasks/composer/composer-box";
import { ComposerTray, TrayNoteLine } from "@/components/tasks/composer/composer-tray";
import { DropZone } from "@/components/tasks/composer/drop-zone";
import { useBoxFiles } from "@/components/tasks/composer/use-box-files";
import { ErrorLine, useSubmitHint } from "@/components/tasks/new-task-view";
import { NoKeyReason } from "@/components/tasks/no-key";
import type { NoKey } from "@/components/tasks/no-key";
import { POOLS, RunOnPicker, useRunOn } from "@/components/tasks/run-on";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

/**
 * The project page's inline task composer (F-097): shares the full control vocabulary and status
 * lines of `/tasks/new` (Code / Draft ticket toggle, agent profile picker, runner picker, Claude
 * subscription quota & Paid by, meeting-note attachments, key/budget checks, host isolation note),
 * scoped to the current project at a compact height above the task list.
 */
export const ProjectComposer = ({
  projectId,
  projectName = "",
  repos,
}: {
  readonly projectId: ProjectId;
  readonly projectName?: string;
  readonly repos: readonly RepoDetail[];
}) => {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery(trpc.me.get.queryOptions());
  const runners = useQuery(trpc.runners.mine.queryOptions());
  const projectMeetings = useQuery(trpc.meetings.notes.list.queryOptions({ projectId, limit: 50 }));
  const attachMeetingToTask = useMutation(trpc.meetings.notes.attachToTask.mutationOptions());

  const [kind, setKind] = useState<"code" | "refine">("code");
  const [prompt, setPrompt] = useState("");
  const [pin, setPin] = useState<LineSubscriptionId | null>(null);
  const [selectedMeetingIds, setSelectedMeetingIds] = useState<ReadonlySet<MeetingNoteId>>(() => new Set());
  const [now] = useState(() => Date.now());
  const hint = useSubmitHint();
  const textarea = useRef<HTMLTextAreaElement>(null);

  const profiles = useStartProfile(projectId, kind);
  const profile = profiles.options === undefined ? undefined : profiles.chosen;
  const choices = useQuery(
    trpc.tasks.runnerChoices.queryOptions(
      profile === undefined ? skipToken : { projectId, ...(profile === null ? {} : { profileId: profile.profileId }) },
    ),
  );
  const { chosen, runner, setRunOn } = useRunOn(runners.data, choices.data);
  const agentName = profile?.agentName ?? t("task.agent");

  const subscriptionProfile = profile?.paidBy === "member-subscription" ? profile : null;
  const claudeLineQuery = useQuery(
    trpc.newTask.claudeLine.queryOptions(
      subscriptionProfile === null ? skipToken : { projectId, profileId: subscriptionProfile.profileId, pin },
      { placeholderData: keepPreviousData },
    ),
  );
  const claudeLine: ClaudeLine | null | undefined =
    subscriptionProfile === null ? (profile === undefined ? undefined : null) : claudeLineQuery.data;
  const lineStops = lineBlocks(claudeLine ?? undefined);

  const files = useBoxFiles(projectId);
  const { attachments } = files;
  const sendState = attachments.sendState(prompt);
  const note = trayNoteOf({
    refusal: attachments.refusal,
    entries: attachments.items,
    model: choices.data?.model ?? null,
    agentWithoutImages: choices.data === undefined || choices.data.agentTakesImages ? null : agentName,
    oldRunner:
      runner !== null &&
      choices.data?.personal.find((one) => one.runnerId === runner.id)?.takesFiles === false &&
      attachments.items.length > 0
        ? runner.name
        : null,
  });

  const create = useMutation(
    trpc.tasks.create.mutationOptions({
      onSuccess: async ({ taskId }) => {
        if (selectedMeetingIds.size > 0) {
          await Promise.allSettled(
            [...selectedMeetingIds].map((meetingNoteId) =>
              attachMeetingToTask.mutateAsync({ projectId, meetingNoteId, taskId }),
            ),
          );
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.tasks.pathKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.setup.status.queryKey() }),
        ]);
        router.push(`/tasks/${taskId}`);
      },
    }),
  );
  const starting = create.isPending || create.isSuccess;

  const check = useQuery(
    trpc.tasks.startCheck.queryOptions(
      profile === undefined ? skipToken : { projectId, ...(profile === null ? {} : { profileId: profile.profileId }) },
    ),
  );
  const noKey: NoKey | null =
    check.data?.kind === "wait" && check.data.reason === "no-provider"
      ? {
          model: profile?.modelName ?? check.data.modelName,
          mono: profile?.modelName === null || profile?.modelName === undefined,
          projectName,
          provider: check.data.provider,
        }
      : null;
  const checking = check.isFetching || (subscriptionProfile !== null && claudeLine === undefined);
  const budgetWait: BudgetWait | null =
    check.data?.kind !== "wait"
      ? null
      : check.data.reason === "budget-reached"
        ? { reason: "budget-reached", scope: check.data.scope, month: check.data.month }
        : check.data.reason === "unpriced"
          ? { reason: "unpriced" }
          : null;
  const organizationAdmin = me.data?.organization?.role === "admin";
  const members = useQuery(trpc.organization.members.queryOptions(undefined, { enabled: noKey !== null && !organizationAdmin }));
  const admins = (members.data ?? []).filter((member) => member.role === "admin").map((member) => member.name);

  // A repo that requires signed commits stops every task in the project (F-055).
  const blocked = unsupportedRepos(repos).length > 0;
  const filesBlock = sendState.kind === "empty" || sendState.kind === "blocked" || note?.kind === "runner";

  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (prompt.trim() === "" || starting || blocked || noKey !== null || lineStops || checking || filesBlock) return;
    const pinned = pinToSend(claudeLine ?? undefined);
    const input = {
      projectId,
      prompt: prompt.trim(),
      ...(profile === undefined || profile === null ? {} : { agentProfileId: profile.profileId }),
      ...(pinned === null ? {} : { claudeSubscriptionPinId: pinned }),
      ...(chosen === POOLS ? {} : { runnerId: runnerIdSchema.parse(chosen) }),
      ...(kind === "refine" ? { kind } : {}),
    };
    attachments.press((fileIds) => {
      create.mutate({ ...input, ...(fileIds.length === 0 ? {} : { fileIds: [...fileIds] }) });
    });
  };

  const promptId = `prompt-${projectId}`;
  const noKeyId = `project-composer-no-key-${projectId}`;
  const budgetWaitId = `project-composer-budget-wait-${projectId}`;
  const claudeLineId = `project-composer-claude-line-${projectId}`;

  return (
    <div>
      <form
        onSubmit={submit}
        noValidate
        aria-label={t("newTask.title")}
        className="focus-box relative flex cursor-text flex-col rounded-[10px] border border-control-line bg-surface px-4 pb-2.5 pt-3"
        data-testid="new-task"
        onClick={(event) => {
          if (event.target === event.currentTarget) textarea.current?.focus();
        }}
      >
        {files.dropping && files.limits !== null ? (
          <DropZone variant="box" limits={limitsText(files.limits)} className="rounded-[10px]" />
        ) : null}
        <label htmlFor={promptId} className="sr-only">
          {t("newTask.prompt")}
        </label>
        <textarea
          ref={textarea}
          id={promptId}
          rows={2}
          readOnly={starting || attachments.waiting}
          className="block max-h-80 min-h-[56px] w-full resize-none bg-transparent text-[15px] leading-[1.55] text-text outline-none [field-sizing:content] placeholder:text-faint focus-visible:outline-none"
          placeholder={t("newTask.placeholder")}
          value={prompt}
          onPaste={files.onPaste}
          onChange={(event) => {
            setPrompt(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
          }}
        />
        <ComposerTray
          items={attachments.items}
          announcement={attachments.announcement}
          onRemove={attachments.remove}
          onRetry={attachments.retry}
          onOpen={null}
          returnFocus={() => {
            textarea.current?.focus();
          }}
          className="mt-3 cursor-default max-md:mr-0"
        />
        <TrayNoteLine note={note} onDismiss={attachments.dismiss} className="mt-2.5 cursor-default" />
        <div className="mt-2.5 flex cursor-default flex-wrap items-center gap-1">
          <AttachButton
            onFiles={attachments.add}
            full={attachments.full}
            max={files.limits?.maxFiles ?? 0}
            disabled={!files.canAttach || attachments.waiting || starting}
            layout="new-task"
            className="mr-1"
          />
          <ToggleGroup
            type="single"
            value={kind}
            onValueChange={(value) => {
              if (value === "code" || value === "refine") setKind(value);
            }}
            aria-label={t("newTask.kind")}
            className="mr-1 h-[28px]"
            data-testid="pick-kind"
          >
            <ToggleGroupItem value="code" disabled={starting} className="text-sm">
              {t("newTask.kindCode")}
            </ToggleGroupItem>
            <ToggleGroupItem value="refine" disabled={starting} className="text-sm">
              {t("newTask.kindRefine")}
            </ToggleGroupItem>
          </ToggleGroup>
          <ProfilePicker options={profiles.options} chosen={profiles.chosen} onPick={profiles.pick} disabled={starting} />
          <RunOnPicker
            runners={runners.data}
            runner={runner}
            onPick={setRunOn}
            disabled={starting}
            choices={choices.data}
            project={projectName}
          />
          {claudeLine?.state === "ready" && claudeLine.showPaidBy ? (
            <PaidByPicker line={claudeLine} onPick={setPin} disabled={starting} now={now} />
          ) : null}
          <span className="ml-auto flex items-center gap-3">
            <Kbd aria-hidden>{hint}</Kbd>
            <Button
              type="submit"
              variant={noKey === null && !lineStops ? "primary" : "outline"}
              disabled={starting || prompt.trim() === "" || blocked || noKey !== null || lineStops || checking || filesBlock}
              data-action="start-task"
              {...(blocked
                ? { "aria-describedby": repoBlockId(projectId) }
                : noKey !== null
                  ? { "aria-describedby": noKeyId }
                  : claudeLine !== null && claudeLine !== undefined && claudeLine.state !== "key"
                    ? { "aria-describedby": claudeLineId }
                    : budgetWait === null
                      ? {}
                      : { "aria-describedby": budgetWaitId })}
            >
              {sendState.kind === "waiting" ? (
                <SendFace state={sendState} label="" />
              ) : (
                <>
                  {starting || checking ? (
                    <LoaderCircleIcon aria-hidden className="animate-spin" />
                  ) : (
                    <ArrowUpIcon aria-hidden />
                  )}
                  {starting ? t("newTask.starting") : kind === "refine" ? t("newTask.startRefine") : t("newTask.startTask")}
                </>
              )}
            </Button>
          </span>
        </div>
        <ComposerRepoNotes projectId={projectId} repos={repos} />
      </form>
      <NewTaskMeetingPicker
        projectName={projectName}
        available={projectMeetings.data?.notes ?? []}
        selectedIds={selectedMeetingIds}
        disabled={starting}
        onToggle={(id) => {
          setSelectedMeetingIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        }}
      />
      {noKey === null ? null : (
        <NoKeyReason id={noKeyId} noKey={noKey} projectId={projectId} organizationAdmin={organizationAdmin} admins={admins} />
      )}
      {claudeLine === null || claudeLine === undefined ? null : <ClaudeLineNote id={claudeLineId} line={claudeLine} now={now} />}
      {budgetWait === null ? null : (
        <BudgetReason id={budgetWaitId} wait={budgetWait} projectName={projectName} organizationAdmin={organizationAdmin} />
      )}
      {create.error === null ? (
        runner !== null && !runner.isolated ? (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-faint" data-testid="host-help">
            <InfoIcon aria-hidden className="size-[13px] shrink-0 stroke-[1.75]" />
            {t("newTask.hostHelp", { runner: runner.name })}
          </p>
        ) : null
      ) : (
        <ErrorLine text={errorText(create.error) ?? t("errors.unknown")} />
      )}
    </div>
  );
};
