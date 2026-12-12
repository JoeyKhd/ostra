"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AppWindowIcon, MessageSquareIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { approvalIdSchema, clientMessageIdSchema, questionIdSchema } from "@ostra/protocol";
import type { TaskId } from "@ostra/protocol";
import { deriveTaskState } from "@ostra/task-view";
import type { LiveDoing } from "@ostra/task-view";

import { servicesWaitText } from "@/components/projects/environment-services-words";
import { useProvideTaskScope } from "@/components/shell/actions/use-scope";
import type { ItemScope, TaskScope } from "@/components/shell/actions/use-scope";
import { PageFrame } from "@/components/shell/page-frame";
import { SlackMark } from "@/components/slack/slack-mark";
import { TrackerMark, trackerMarkAt } from "@/components/trackers/tracker-mark";
import { useOptionalShellState } from "@/components/shell/shell-state";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import { TaskThread } from "@/task/task-thread";
import { composerWordsOf, showsInterrupt } from "@/task/thread/composer-words";
import { useTaskLog } from "@/task/use-task-log";

import { TaskAppSupportLine } from "./attachments/attachments-group";
import type { ActiveTaskConnector } from "./attachments/linked-docs-section";
import { TicketContextRows } from "./attachments/ticket-context-thread";
import { monthWord } from "./budget-reason";
import { PhoneTaskSections } from "./phone-task-sections";

import { HeldNoKey, NoKeySentence, WhoPicks } from "./no-key";
import { adminNames } from "./no-key-words";
import type { NoKey } from "./no-key";
import { AgentGot, MergedHint, TicketProperties, composerInputOf, composerMode, idleHeader, limitStateOf, SpendCapComposer } from "./task-ticket";
import { headerActivity, stateTone } from "./task-words";
import { ApprovalCard, PlanBlock, QuestionCard, WatcherBar, approvalReceipt } from "./task-answers";
import { NeedsYouCards, NeedsYouLive } from "./needs-you-cards";
import { needsOf, questionRepeatsMessage, replyHint } from "./needs-you-card-words";
import type { ReplyHow } from "./needs-you-card-words";
import { ChangesTab } from "./task-changes/changes-tab";
import { EventLogTab } from "./task-event-log/event-log-tab";
import { ChecksTab, checksMarkerOf, checksPropertyOf } from "./task-checks/checks-tab";
import { markerWithCi } from "./task-checks/check-words";
import { ChecksTabMarker } from "./task-checks/task-checks";
import { NextTurnMenu, TaskEffortRow } from "./task-effort";
import type { TaskEffort } from "./task-effort";
import { Properties, useDetailsOpen } from "./task-properties";
import { headingOf, openTabOf, reviewedOf, shownTabsOf, statusDoingOf } from "./task-heading";
import { PrBar } from "./pr-bar/pr-bar";
import { leadOf, phoneStatusOf, placeholderOf, statusOf } from "./pr-bar/pr-bar-words";
import { prSizeOf } from "@/task/thread/pr-card";
import type { TaskTab } from "./task-heading";
import { panelTurnsOf } from "./task-properties-words";
import { TaskStatusLine } from "./task-status-line";
import { TaskSlackOrigin } from "./task-slack-origin";
import { TaskTopBar } from "./task-top-bar";
import type { SidePaneChoice } from "./task-top-bar";
import { StartedInLinear } from "@/components/approvals/approval-block";

import { TaskWaiting } from "./task-waiting";
import { PreviewPane } from "./preview-pane";
import { PreviewSteerBar } from "./preview-steer-bar";
import type { LocalLoad } from "./take-it-local";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { Chip } from "@/components/ui/status";
import { GoogleMeetMark } from "@/components/meetings/meeting-marks";
import { DraftView } from "./draft/draft-view";
import { DraftProperties } from "./draft/draft-properties";
import { MeetingRefineDraftView, MeetingRefineProperties } from "./draft/meeting-refine-draft-view";
import { TaskMeetingNotesGroup } from "./attachments/linked-meetings-section";
import { draftTracker } from "./draft/draft-words";
import { capOf } from "./review/review-words";
import { ReviewProperties } from "./review/review-properties";
import { ReviewTab } from "./review/review-tab";
import { RoundsGroup, RoundsInThread, statusWithSubState } from "./review/task-rounds";
import { FollowUpWaiting } from "./review/follow-up";
import { followUpWaitWords } from "./review/follow-up-words";
import { formatClock } from "@/lib/format";
import { useRouter, useSearchParams } from "next/navigation";

// Milestone 10 (ticket 09): the properties panel lives in `task-properties.tsx`; its tests still import it from here.
export { Properties } from "./task-properties";

/** No turns priced yet, and an agent with no MCP servers: one value each, so the thread's memos hold. */
const noTurns: readonly [] = [];
const noServers: readonly string[] = [];

/** The wait reasons milestones 3 and 4 word in their own blocks on this page (the waiting line skips them). */
const wordedElsewhere: ReadonlySet<string> = new Set(["needs-services-runner", "provider-not-allowed", "installation-not-linked", "no-provider-for-model"]);

/** Records how long the fold of the default view took, for ADR 0036's render bar (the e2e reads it). */
const recordFold = (ms: number, messages: number): void => {
  Reflect.set(globalThis, "__ostraFold", { ms, messages, at: performance.now() });
};

/** The time now, ticking twice a minute: the elapsed time in the header and the panel. */
const useNow = (): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()); }, 30_000);
    return () => { clearInterval(timer); };
  }, []);
  return now;
};

/** The words "Ask the agent to start the app" puts into the composer, unsent (task-preview.md, "Nothing to preview"). */
const putInComposer = (text: string): void => {
  const field = document.querySelector<HTMLTextAreaElement>("[data-part='composer'] textarea");
  if (field === null) return;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.focus();
};

/** Below 1024px the chat and the preview never share the screen (task-preview.md, "Phone"). */
const useNarrow = (): boolean => {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const list = window.matchMedia("(max-width: 1023.98px)");
    const read = () => { setNarrow(list.matches); };
    read();
    list.addEventListener("change", read);
    return () => { list.removeEventListener("change", read); };
  }, []);
  return narrow;
};

/**
 * The task page (task.md; ADR 0036, F-023, F-025): the header, the live thread with its composer, and
 * the properties panel. Stop is optimistic and confirmed by the stream's change notice. Milestone 8
 * (F-141): the top bar's `Preview | Properties` chooses the side pane, kept in the address
 * (`?pane=preview&preview={key}&path=/history`, `&view=full` expanded, and ticket 26's `&mode=native`
 * or `stream` for the app in the member's own browser or the box's), so a link reopens it.
 */
export const TaskView = ({ taskId }: { readonly taskId: TaskId }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const task = useQuery(trpc.tasks.get.queryOptions({ taskId }));
  const me = useQuery(trpc.me.get.queryOptions());
  const members = useQuery(trpc.organization.members.queryOptions());
  const project = useQuery(trpc.projects.get.queryOptions(task.data === undefined ? skipToken : { projectId: task.data.projectId }));
  const orgConnectors = useQuery(trpc.library.connectors.list.queryOptions());
  // F-040: an outside task waiting for approval shows its block, from the project's Needs approval.
  const outsideApprovals = useQuery(trpc.tasks.needsApproval.queryOptions(task.data?.state === "awaiting_approval" ? { projectId: task.data.projectId } : skipToken));
  const waitingTask = outsideApprovals.data?.tasks.find((one) => one.taskId === taskId);
  const log = useTaskLog(taskId);
  const view = useMemo(() => deriveTaskState(log.state.events), [log.state.events]);
  // Milestone 10 (F-151): what the compact thread reads of the task: each turn's figures, the repos'
  // checkout folders (for relative paths) and their CI on their heads (for the PR card).
  const usageTurns = task.data?.usage?.turns ?? noTurns;
  const repos = task.data?.repos;
  const checkoutDirs = useMemo(() => (repos ?? []).map((repo) => repo.checkoutDir), [repos]);
  const ciOf = useCallback((repoId: string) => repos?.find((repo) => repo.repoId === repoId)?.ci ?? null, [repos]);
  // Ticket 16: the panel's Session group, its turns and the newest saved work, numbered as the thread numbers them.
  const panelTurns = useMemo(() => panelTurnsOf(log.state.events, usageTurns, view.turnRunning), [log.state.events, usageTurns, view.turnRunning]);
  const [stopping, setStopping] = useState(false);
  const now = useNow();
  const router = useRouter();
  const params = useSearchParams();
  const tabParam = params.get("tab");
  const refine = task.data?.kind === "refine";
  const isMeetingRefineTask = refine && task.data?.source === "meeting_note";
  // Ticket 34: a refine task's draft, for its tab; a refine task opens on it while a draft exists.
  const draft = useQuery(trpc.drafts.get.queryOptions(refine ? { taskId, version: null } : skipToken));
  const meetingDraft = useQuery(trpc.refine.meetingDraft.queryOptions(isMeetingRefineTask ? { taskId } : skipToken));
  const projectMeetings = useQuery(
    trpc.meetings.notes.list.queryOptions(
      task.data === undefined ? skipToken : { projectId: task.data.projectId, limit: 50 },
    ),
  );
  const attachMeeting = useMutation(
    trpc.meetings.notes.attachToTask.mutationOptions({
      onSuccess: async () => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.tasks.ticketContext.queryKey({ taskId }) }),
        ]);
      },
    }),
  );
  const detachMeeting = useMutation(
    trpc.meetings.notes.detachFromTask.mutationOptions({
      onSuccess: async () => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.tasks.ticketContext.queryKey({ taskId }) }),
        ]);
      },
    }),
  );
  const ticketContext = useQuery(trpc.tasks.ticketContext.queryOptions(task.data?.source === "ticket" ? { taskId } : skipToken));
  const hasDraft = (draft.data?.draft !== null && draft.data?.draft !== undefined) || (meetingDraft.data?.draft !== null && meetingDraft.data?.draft !== undefined);
  // Ticket 15 (F-151/c7): each kind its own tabs; a `?tab=` the kind hasn't opens Activity.
  const tab: TaskTab = openTabOf(task.data?.kind ?? "code", tabParam, hasDraft);
  const seqParam = Number.parseInt(params.get("seq") ?? "", 10);
  const selectTab = useCallback((next: TaskTab) => {
    const query = new URLSearchParams(params.toString());
    if (next === "activity" && !refine) query.delete("tab");
    else query.set("tab", next);
    const search = query.toString();
    router.replace(search === "" ? `/tasks/${taskId}` : `/tasks/${taskId}?${search}`, { scroll: false });
  }, [params, router, taskId, refine]);
  // Ticket 15 (parts.md part 15): what the agent does now, from the thread's live step, for the status
  // line; kept while it says the same, so a new event that changes nothing renders nothing more.
  const [liveDoing, setLiveDoing] = useState<LiveDoing | null>(null);
  const onLiveDoing = useCallback((next: LiveDoing | null) => {
    setLiveDoing((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
  }, []);
  const [localOpened, setLocalOpened] = useState(false);
  const local = useQuery(trpc.tasks.local.queryOptions(localOpened ? { taskId } : skipToken));
  const taskTerminal = task.data?.state === "done" || task.data?.state === "merged" || task.data?.state === "stopped";
  const pollInterval = taskTerminal ? false : 15_000;
  const checksMarker = useQuery({ ...trpc.tasks.checks.queryOptions({ taskId }), refetchInterval: pollInterval });
  // The Event log tab's marker: the log's row count (task-event-log.md), its `All`.
  const eventRows = useQuery({ ...trpc.tasks.eventLogCount.queryOptions({ taskId }), refetchInterval: pollInterval });
  // Milestone 6 (ticket 35): a code task's review rounds, and whether its project's AI review is on.
  const codeTask = task.data?.kind === "code";
  const rounds = useQuery({ ...trpc.tasks.rounds.queryOptions(codeTask ? { taskId } : skipToken), refetchInterval: pollInterval });
  // Milestone 8 (F-141): the task's previews, for the side pane's default and its toggle.
  const previewList = useQuery(trpc.previews.list.queryOptions(codeTask ? { taskId } : skipToken));
  const paneParam = params.get("pane");
  const hasPreviews = (previewList.data?.previews.length ?? 0) > 0;
  const side: SidePaneChoice = !codeTask ? "properties" : paneParam === "preview" || paneParam === "properties" ? paneParam : hasPreviews ? "preview" : "properties";
  const expanded = side === "preview" && params.get("view") === "full";
  const narrowScreen = useNarrow();
  const shell = useOptionalShellState();
  const setQuery = useCallback((change: Readonly<Record<string, string | null>>) => {
    const query = new URLSearchParams(params.toString());
    for (const [name, value] of Object.entries(change)) {
      if (value === null) query.delete(name);
      else query.set(name, value);
    }
    const search = query.toString();
    router.replace(search === "" ? `/tasks/${taskId}` : `/tasks/${taskId}?${search}`, { scroll: false });
  }, [params, router, taskId]);
  const setExpanded = useCallback((next: boolean) => { setQuery({ pane: "preview", view: next ? "full" : null }); }, [setQuery]);
  // Expanded, the context panel collapses for now, never saved over the member's choice.
  const holdPanel = shell?.hold;
  useEffect(() => {
    if (holdPanel === undefined) return;
    holdPanel(expanded);
    return () => { holdPanel(false); };
  }, [expanded, holdPanel]);
  // Escape, with the focus outside the app and any field, goes back to the chat.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [role='dialog'], [role='menu'], [role='listbox']") !== null) return;
      setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [expanded, setExpanded]);
  const reviewSettings = useQuery(trpc.projects.reviewSettings.queryOptions(codeTask && task.data !== undefined ? { projectId: task.data.projectId } : skipToken));

  const getKey = trpc.tasks.get.queryKey({ taskId });
  const stop = useMutation(
    trpc.tasks.stop.mutationOptions({
      onMutate: () => { setStopping(true); },
      onError: () => { setStopping(false); },
      onSettled: () => queryClient.invalidateQueries({ queryKey: getKey }),
    }),
  );
  const takeOver = useMutation(trpc.tasks.takeOver.mutationOptions({ onSettled: () => queryClient.invalidateQueries({ queryKey: getKey }) }));
  const setEffort = useMutation(trpc.tasks.setEffort.mutationOptions({ onSettled: () => queryClient.invalidateQueries({ queryKey: getKey }) }));
  const settle = { onSettled: () => queryClient.invalidateQueries({ queryKey: getKey }) };
  const reopen = useMutation(trpc.tasks.reopen.mutationOptions(settle));
  const keepWorking = useMutation(trpc.tasks.keepWorking.mutationOptions({ onSettled: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: getKey }), queryClient.invalidateQueries({ queryKey: trpc.tasks.rounds.queryKey({ taskId }) })]); } }));
  // 2026-12-09 (F-100/c7): Review with AI and Review again. A press counts as a person acting, so the
  // Rounds group counts again; a refusal says why under the line, which then shows the state now.
  const requestReview = useMutation(trpc.tasks.requestReview.mutationOptions({ onSettled: async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: getKey }), queryClient.invalidateQueries({ queryKey: trpc.tasks.rounds.queryKey({ taskId }) })]); } }));
  const retrySync = useMutation(trpc.tasks.retrySync.mutationOptions(settle));
  const dismiss = useMutation(trpc.tasks.dismissNeedsYou.mutationOptions(settle));
  // F-066: the ticket-closed card's own calls, so their refusals show in the card.
  const closedStop = useMutation(trpc.tasks.stop.mutationOptions(settle));
  const closedKeep = useMutation(trpc.tasks.keepWorking.mutationOptions(settle));
  const createTicket = useMutation(trpc.tasks.createTicket.mutationOptions(settle));
  const boards = useQuery(
    trpc.boards.get.queryOptions(
      task.data !== undefined && ((task.data.source === "prompt" && task.data.kind === "code") || task.data.kind === "refine")
        ? { projectId: task.data.projectId }
        : skipToken,
    ),
  );
  // Milestone 10 (ticket 14): what the thread's results read: the repos' heads and PRs (a draft's
  // icon, a later push), the project's AI review switch (the CI line's tail), the review screen.
  const threadProjectId = task.data?.projectId;
  const threadReviewOf = task.data?.kind === "review" ? (task.data.reviewOf?.taskId ?? null) : null;
  const threadAiReview = reviewSettings.data?.aiReview ?? false;
  // F-155 (F-100/c6): a code task's AI review history line opens its review task.
  const threadAiReviewTask = task.data?.kind === "code" ? (task.data.aiReview?.taskId ?? null) : null;
  const threadResults = useMemo(
    () =>
      threadProjectId === undefined
        ? undefined
        : {
            projectId: threadProjectId,
            aiReview: threadAiReview,
            headOf: (repoId: string) => repos?.find((repo) => repo.repoId === repoId)?.headSha ?? null,
            prsOf: (repoId: string) =>
              (repos?.find((repo) => repo.repoId === repoId)?.pullRequests ?? []).map((pr) => ({ number: pr.number, state: pr.state, draft: pr.draft, openedAt: pr.openedAt })),
            reviewHref: threadReviewOf === null ? null : `/tasks/${threadReviewOf}?tab=review`,
            aiReviewHref: threadAiReviewTask === null ? null : `/tasks/${threadAiReviewTask}`,
          },
    [threadProjectId, threadAiReview, threadReviewOf, threadAiReviewTask, repos],
  );
  // F-155: the pull request bar's size (the Changes tab's compare, one cache) and each member's two remembered folds.
  const hasPrBar = task.data?.prBar !== null && task.data?.prBar !== undefined;
  const prDiff = useQuery(trpc.diff.get.queryOptions(hasPrBar ? { taskId } : skipToken));
  const savePrefs = useMutation(trpc.me.setTaskPagePrefs.mutationOptions());
  const saveSummaryOpen = useCallback((open: boolean) => { savePrefs.mutate({ prSummaryOpen: open }); }, [savePrefs]);
  const details = useDetailsOpen(task.data?.prefs.taskDetailsOpen ?? false, (open) => { savePrefs.mutate({ taskDetailsOpen: open }); });

  const names = useMemo(() => new Map<string, string>((members.data ?? []).map((member) => [member.memberId, member.name] as const)), [members.data]);
  const memberName = useCallback((memberId: string) => names.get(memberId) ?? t("taskPage.someone"), [names]);
  const needsYou = task.data?.needsYou;
  const approvalSummary = useCallback(
    (approvalId: string) => needsYou?.find((item) => item.approvalId === approvalId)?.summary ?? null,
    [needsYou],
  );
  // Ticket 43: the open approvals and questions answered in the thread, from `tasks.get`.
  const approvals = task.data?.approvals;
  const questions = task.data?.questions;
  const agentName = task.data?.agent?.agentName ?? t("task.agent");
  const agentModel = task.data?.agent?.model?.name ?? null;
  const threadAgent = useMemo(() => ({ name: agentName, model: agentModel }), [agentName, agentModel]);
  const projectName = project.data?.name ?? "";
  const driverName = task.data?.driver?.name ?? null;
  const isDriver = task.data !== undefined && task.data.driver !== null && task.data.driver.memberId === me.data?.memberId;
  const takeOverNow = useCallback(() => { takeOver.mutate({ taskId }); }, [takeOver, taskId]);
  // Ticket 43: the approvals another member answered first, for this member's "Someone answered this first."
  const [lostRaces, setLostRaces] = useState<ReadonlySet<string>>(() => new Set());
  const lostRace = useCallback((approvalId: string) => { setLostRaces((now) => new Set([...now, approvalId])); }, []);
  const approvalLostRace = useCallback((approvalId: string) => lostRaces.has(approvalId), [lostRaces]);
  const approvalCard = useCallback(
    (approvalId: string, asker?: string): ReactNode => {
      const approval = approvals?.find((one) => one.approvalId === approvalId);
      if (approval === undefined || (approval.state !== "open" && !approval.answerableAnyway)) return null;
      const othersOpen = (approvals ?? []).filter((one) => one.state === "open" && one.approvalId !== approvalId).length;
      // F-138: a subagent's call that asks names the subagent.
      return <ApprovalCard key={approvalId} taskId={taskId} approval={approval} agent={agentName} project={projectName} othersOpen={othersOpen} onLostRace={lostRace} {...(asker === undefined ? {} : { asker })} />;
    },
    [approvals, taskId, agentName, projectName, lostRace],
  );
  const receiptOf = useCallback(
    (approvalId: string): string | null => {
      const approval = approvals?.find((one) => one.approvalId === approvalId);
      return approval === undefined ? null : approvalReceipt(approval);
    },
    [approvals],
  );
  const logEvents = log.state.events;
  // Milestone 10 (F-151/c5): the agent takes a member's own words for a choice, so each enum offers `Something else…`.
  const freeText = task.data?.capabilities.questionFreeText ?? false;
  const questionCard = useCallback(
    (questionId: string): ReactNode => {
      const question = questions?.find((one) => one.questionId === questionId);
      return question === undefined ? null : (
        <QuestionCard
          taskId={taskId}
          question={question}
          agent={agentName}
          isDriver={isDriver}
          driver={driverName}
          onTakeOver={takeOverNow}
          takingOver={takeOver.isPending}
          repeats={questionRepeatsMessage(logEvents, questionId, question.message)}
          freeText={freeText}
        />
      );
    },
    [questions, taskId, agentName, isDriver, driverName, takeOverNow, takeOver.isPending, logEvents, freeText],
  );

  // F-081 (ticket 13): the page, its viewer's capabilities and its open item, for the palette and the keys.
  const scopeData = task.data;
  const previewKeys = useRef({ toggle: () => undefined, expand: () => undefined });
  previewKeys.current = {
    toggle: () => { setQuery({ pane: side === "preview" ? "properties" : "preview", view: null }); },
    expand: () => { setExpanded(!expanded); },
  };
  const actionScope = useMemo((): TaskScope | null => {
    if (scopeData === undefined) return null;
    const approval = scopeData.approvals.find((one) => one.state === "open");
    const question = isDriver ? scopeData.questions[0] : undefined;
    const inItem = (id: string, selector: string, act: (node: HTMLElement) => void) => {
      const node = document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"] ${selector}`);
      if (node !== null) act(node);
    };
    const item: ItemScope | null =
      approval !== undefined
        ? { kind: "approval", approvalId: approvalIdSchema.parse(approval.approvalId), taskId, key: scopeData.key, deny: () => { inItem(approval.approvalId, "[data-action='deny']", (node) => { node.click(); }); } }
        : question !== undefined
          ? { kind: "question", questionId: questionIdSchema.parse(question.questionId), taskId, key: scopeData.key, reply: () => { inItem(question.questionId, "input, textarea", (node) => { node.focus(); }); } }
          : null;
    return {
      taskId,
      projectId: scopeData.projectId,
      key: scopeData.key,
      title: scopeData.title,
      canTakeOver: scopeData.capabilities.takeOver,
      canStop: scopeData.capabilities.stop && scopeData.state !== "stopped",
      canReopen: scopeData.capabilities.reopen,
      canSend: scopeData.capabilities.send,
      item,
      focusComposer: () => { document.querySelector<HTMLElement>("[data-part='composer'] textarea")?.focus(); },
      // Milestone 8 (F-141): `p` and `f`, on a code task's page. The scope is set again only when its
      // facts change, so the keys call through a ref to the page's state now.
      ...(codeTask ? { preview: { toggle: () => { previewKeys.current.toggle(); }, expand: () => { previewKeys.current.expand(); } } } : {}),
    };
  }, [scopeData, isDriver, taskId, codeTask]);
  useProvideTaskScope(actionScope);

  const stopped = scopeData?.state === "stopped";
  const finished = stopped || scopeData?.state === "merged" || scopeData?.state === "done";
  const running = view.turnRunning || scopeData?.state === "running" || scopeData?.state === "preparing";
  // F-137: the level from the newest `effort.changed` on the stream, else `tasks.get`'s.
  const effort = useMemo<TaskEffort | null>(
    () =>
      scopeData === undefined
        ? null
        : {
            level: view.effort ?? scopeData.effort.level,
            levels: scopeData.effort.levels.map((one) => one.level),
            runningTurn: view.runningEffort,
          },
    [scopeData, view.effort, view.runningEffort],
  );
  const mode = useMemo(() => (scopeData === undefined ? null : composerMode(composerInputOf(scopeData))), [scopeData]);
  // What needs you (2026-11-21): cards in the chat, never a block above the tabs.
  const needs = useMemo(
    () =>
      scopeData === undefined
        ? []
        : needsOf({
            state: scopeData.state,
            group: scopeData.group,
            reason: scopeData.reason,
            kind: scopeData.kind,
            limit: scopeData.limit,
            needsYou: scopeData.needsYou,
            openApprovals: scopeData.approvals.filter((one) => one.state === "open" || one.answerableAnyway).length,
            openQuestions: scopeData.questions.length,
            planWaiting: scopeData.plan !== null && scopeData.plan.approved === null && scopeData.plan.itemId !== null,
          }),
    [scopeData],
  );
  const { mutate: mutateEffort } = setEffort;
  const onEffortChange = useCallback(
    (level: TaskEffort["level"]) => {
      mutateEffort({ taskId, level });
    },
    [mutateEffort, taskId],
  );
  const { mutate: mutateStop } = stop;
  const onStop = useCallback(() => {
    mutateStop({ taskId });
  }, [mutateStop, taskId]);
  const onOpenLocal = useCallback(() => {
    setLocalOpened(true);
  }, []);
  const localLoad = useMemo<LocalLoad>(
    () =>
      local.data !== undefined
        ? {
            kind: "ready",
            local: {
              checkoutLine: local.data.checkoutCommand,
              loginLine: local.data.loginCommand,
              hasCliSession: local.data.hasCliSession,
              repos: local.data.repos.map((repo) => ({
                fullName: repo.fullName,
                branch: repo.branch,
                mergedPr: repo.pr?.state === "merged" ? repo.pr.number : null,
              })),
            },
          }
        : local.error !== null
          ? { kind: "error", message: errorText(local.error) ?? t("errors.unknown") }
          : { kind: "loading" },
    [local.data, local.error],
  );
  const composerWords = useMemo(() => {
    if (scopeData === undefined || mode === null || (mode.kind !== "send" && mode.kind !== "reopen")) return null;
    return composerWordsOf(mode, {
      agent: agentName,
      running,
      interrupt: showsInterrupt({ canSend: scopeData.capabilities.send, running, canInterrupt: scopeData.capabilities.interrupt }),
      steers: scopeData.capabilities.steersMidTurn,
      waits: needs.some((need) => need.kind === "question") ? "question" : needs.some((need) => need.kind === "plan") ? "plan" : replyHint(needs, agentName) === null ? null : "reply",
      refine: scopeData.kind === "refine",
      review: scopeData.kind === "review",
      prPlaceholder: placeholderOf(scopeData.prBar),
    });
  }, [scopeData, mode, agentName, running, needs]);
  const composerNextTurn = useMemo(
    () =>
      scopeData === undefined || effort === null ? null : (
        <NextTurnMenu
          model={scopeData.messageFiles.model?.name ?? scopeData.agent?.model?.name ?? null}
          effort={effort}
          canChange={scopeData.capabilities.setEffort && !finished}
          pending={setEffort.isPending}
          onChange={onEffortChange}
        />
      ),
    [scopeData, effort, finished, setEffort.isPending, onEffortChange],
  );
  // s6.md (ticket 17): the phone's `…` menu holds `Stop` and `Take it local`; the composer adds `Interrupt and send`.
  const composerPhoneMenu = useMemo(
    () =>
      scopeData === undefined
        ? null
        : {
            stop: scopeData.capabilities.stop && !stopped ? { run: onStop, stopping, pending: stop.isPending } : null,
            local: scopeData.kind === "code" ? { load: localLoad, onOpen: onOpenLocal } : null,
          },
    [scopeData, stopped, onStop, stopping, stop.isPending, localLoad, onOpenLocal],
  );
  const composerFiles = useMemo(
    () =>
      scopeData === undefined || mode === null
        ? null
        : {
            projectId: scopeData.projectId,
            taskId,
            agent: agentName,
            messageFiles: scopeData.messageFiles,
            replying: mode.kind === "send" && replyHint(needs, agentName) !== null,
          },
    [scopeData, taskId, agentName, mode, needs],
  );

  const data = task.data;
  if (task.error !== null) {
    return (
      <PageFrame crumbs={[{ label: t("shell.tasks") }]}>
        <p role="alert" className="text-red">{errorText(task.error)}</p>
      </PageFrame>
    );
  }
  if (data === undefined || mode === null) return <PageFrame crumbs={[{ label: t("shell.tasks") }]}>{null}</PageFrame>;

  // F-155/c8: with a pull request the status follows the bar and names GitHub; otherwise milestone 6's
  // sub-state with the state (`In review · CI running`).
  const barStatus = data.prBar === null ? null : statusOf(data.prBar, data.state);
  const stateText = stopping && !stopped ? t("taskPage.stopping") : (barStatus ?? statusWithSubState(data));
  // A phone's top bar has room for the step alone (`Waiting for Alex Kim on GitHub`).
  const phoneStateText = barStatus === null || stopping ? stateText : phoneStatusOf(barStatus);
  // A limit or a crash ended the session: the line says when it stopped (task-limits.md, "Status").
  const stoppedAt = data.state === "needs_you" && (data.limit !== null || data.reason === "crashed") ? (data.sessions.at(-1)?.endedAt ?? null) : null;
  const organizationAdmin = me.data?.organization?.role === "admin";
  // F-135: queued because no key on the project's list serves the profile's model.
  const noKey: NoKey | null =
    data.waiting?.kind === "no-runner" && data.waiting.reason.code === "no-provider-for-model"
      ? {
          model: data.agent?.model?.name ?? data.waiting.reason.modelName,
          mono: data.agent?.model === null || data.agent === null,
          projectName: project.data?.name ?? "",
          provider: data.waiting.reason.provider ?? null,
        }
      : null;
  // Who can fix a missing key, by name and role only (no-key-for-model.md, open point 3).
  const admins = (members.data ?? []).filter((member) => member.role === "admin").map((member) => member.name);
  // A task that ran before and lost its key holds the member's message (section 3): the marker under it.
  const heldNoKey = noKey !== null && log.state.events.some(({ event }) => event.kind === "turn.started");
  // A plan waiting on its driver says so in the status (`Needs you · plan`): the ended turn isn't said again (task-plan.md).
  const activity = idleHeader(data.box, now) ?? (data.state === "needs_you" && data.reason === "plan" ? "" : headerActivity(view.activity));
  // F-067: a queued task an admin or its member cancelled names who did.
  const cancelled = data.state === "stopped" ? log.state.events.findLast(({ event }) => event.kind === "task.cancelled")?.event : undefined;
  const cancelledBy = cancelled?.kind === "task.cancelled" ? ((members.data ?? []).find((member) => member.memberId === cancelled.memberId)?.name ?? null) : undefined;
  // Milestone 9 (ticket 16): "What the agent got" is the thread's first message once the ticket's files came as message files.
  const contextInThread = (ticketContext.data?.rounds.length ?? 0) > 0;
  const how: ReplyHow = mode.kind === "send" ? "send" : mode.kind === "reopen" ? "reopen" : data.capabilities.takeOver ? "watch" : "none";
  const conflict = data.needsYou.find((item) => item.reason === "restore_conflict");
  const sessionGoing = data.session !== null && ["starting", "running", "waiting", "idle"].includes(data.session.state);
  const changedFiles = prDiff.data?.repos.reduce((sum, repo) => sum + (repo.state === "ready" ? repo.files.length : 0), 0) ?? 0;
  const firstBoard = boards.data?.boards[0];
  const isRefine = data.kind === "refine";
  // Ticket 15 (F-151/c7, s3.md): a review task's key line, title and crumb name what it reviews, and
  // its top bar links to its code task and PR; its `Properties` toggle hides the panel (`?pane=none`),
  // at 1024px and wider, where the toggle shows.
  const heading = headingOf(data);
  // The ticket's tracker, for the key line's mark (milestone 11, ticket-chips.md, "A task's header").
  const ticketConnection = data.ticket?.connection ?? null;
  const reviewed = reviewedOf(data);
  const propertiesShown = data.kind !== "review" || paneParam !== "none" || narrowScreen;
  // The sub-state's place (parts.md part 15): the PR the review loop is at (`PR #483`).
  const loopPrs = data.state === "in_review" ? data.repos.flatMap((repo) => (repo.pr?.state === "open" ? [t("taskPage.prButton", { n: repo.pr.number })] : [])) : [];
  // Ticket 34: the board's ready status by name, from the board's statuses.
  const draftBoard = boards.data?.boards.find((board) => board.id === draft.data?.board?.boardId);
  const readyStatusName =
    draftBoard?.statusGroups?.flatMap((group) => group.statuses).find((status) => status.id === draft.data?.board?.readyStatusId)?.name ?? null;
  const moveWrite = data.sync.findLast((write) => write.kind === "move");
  const ticketGroups = (
    <TicketProperties
      task={{ ticket: data.ticket, sync: isRefine ? [] : data.sync, canRetry: data.capabilities.retrySync }}
      now={now}
      context={data.source === "ticket" ? <TicketContextRows taskId={taskId} agent={agentName} /> : null}
      retry={{ run: () => { retrySync.mutate({ taskId }); }, pending: retrySync.isPending }}
      createTicket={
        // A review or refine task has no ticket of its own to create (the README's choice 10).
        data.source === "prompt" && firstBoard !== undefined && data.kind === "code"
          ? { run: () => { createTicket.mutate({ taskId, boardId: firstBoard.id }); }, pending: createTicket.isPending, error: errorText(createTicket.error) }
          : null
      }
    />
  );
  // The Rounds group's Findings row: automatic review on, or a review has run on the task (rule 8).
  const aiReview = (reviewSettings.data?.aiReview ?? false) || (data.aiReview !== null && data.aiReview.run !== null);
  const roundList = rounds.data?.rounds ?? [];
  const heldNow = roundList.some((round) => round.state === "held");
  const inLoop = data.kind === "code" && data.subState !== null && (data.state === "in_review" || data.state === "needs_you");
  const cap = data.state === "needs_you" && data.reason === "round_cap" ? (capOf(roundList) ?? "turns") : null;
  const lastCi = roundList.findLast((round) => round.cause.kind === "ci");
  const failingCheck = lastCi?.cause.kind === "ci" ? (lastCi.cause.failing[0]?.name ?? null) : null;
  const lastFindings = roundList.findLast((round) => round.cause.kind === "findings");
  const blockingSent = lastFindings?.cause.kind === "findings" ? lastFindings.cause.findings.filter((finding) => finding.severity === "blocking").length : 0;
  // 2026-12-10 (F-100/c6, F-155): the AI review's state is the pull request bar's; its result a history line.
  const roundsTail =
    rounds.data === undefined ? null : (
      <RoundsInThread
        taskId={taskId}
        limits={rounds.data.limits}
        cap={cap}
        capInput={{ agent: agentName, failing: failingCheck, blocking: blockingSent }}
        isDriver={isDriver}
        driver={driverName}
        keep={{ run: () => { keepWorking.mutate({ taskId }); }, pending: keepWorking.isPending, error: errorText(keepWorking.error) }}
        onTakeOver={takeOverNow}
      />
    );
  // F-155: the pull request bar over the message box; its size from the Changes tab's compare of the lead PR's repo.
  const barLead = data.prBar === null ? undefined : leadOf(data.prBar);
  const barRepo = barLead === undefined ? undefined : data.repos.find((repo) => repo.pr?.number === barLead.number && repo.fullName.endsWith(`/${barLead.repoName}`));
  const prBar =
    data.prBar === null ? null : (
      <PrBar
        taskId={taskId}
        bar={data.prBar}
        title={data.title}
        meId={me.data?.memberId ?? null}
        context={{ agent: agentName, tries: data.roundCounts.ci }}
        ai={data.aiReview}
        size={barRepo === undefined ? null : prSizeOf(prDiff.data, barRepo.repoId)}
        summaryOpen={data.prefs.prSummaryOpen}
        onSummaryOpen={saveSummaryOpen}
        aiAsk={data.capabilities.requestReview ? { run: () => { requestReview.mutate({ taskId }); }, pending: requestReview.isPending, error: errorText(requestReview.error) } : null}
        driver={data.driver === null ? null : { memberId: data.driver.memberId, name: data.driver.name }}
        now={now}
      />
    );
  // A review waiting for a runner says why and where it may run, with the way out (F-100/c6).
  const followUpWait =
    data.reviewOf !== null && data.waiting?.kind === "no-runner"
      ? followUpWaitWords(data.waiting.reason, {
          project: projectName,
          poolNames: [],
          poolName: (poolId) => (data.queue?.poolId === poolId ? data.queue.poolName : ""),
          personal: null,
        })
      : null;
  const roundsGroup =
    data.kind === "code" && (roundList.length > 0 || inLoop) ? (
      <RoundsGroup
        counts={data.roundCounts}
        aiReview={aiReview}
        since={data.roundCounts.lastPersonActionAt === null ? null : formatClock(data.roundCounts.lastPersonActionAt)}
        held={heldNow}
      />
    ) : null;
  // The tracker a refine draft is written to (F-152/c4): the ticket's, else the one the project's boards are on.
  const draftTrackerName = draftTracker(data.ticket?.connection?.kind ?? null, (boards.data?.boards ?? []).map((board) => board.connection.kind));
  const draftGroups = isRefine ? (
    isMeetingRefineTask ? (
      <MeetingRefineProperties
        projectId={data.projectId}
        meetingNote={meetingDraft.data?.meetingNote ?? null}
        createdTickets={(meetingDraft.data?.draft?.items ?? []).flatMap((item) =>
          item.createdTicket === null
            ? []
            : [{ draftItemKey: item.draftItemKey, ticketKey: item.createdTicket.ticketKey, ticketUrl: item.createdTicket.ticketUrl }],
        )}
        boards={meetingDraft.data?.boards ?? []}
      />
    ) : (
      <DraftProperties taskId={taskId} meId={me.data?.memberId ?? null} tracker={draftTrackerName} readyStatusName={readyStatusName} moveState={moveWrite === undefined ? null : moveWrite.state === "done" ? "done" : moveWrite.state === "failed" ? "failed" : "pending"} now={now} />
    )
  ) : null;
  // A member who isn't the driver sees who is, and how to take over, where the composer would be.
  const notDriver =
    data.capabilities.send || !data.capabilities.takeOver || finished ? undefined : (
      <WatcherBar driver={data.driver?.name ?? null} onTakeOver={takeOverNow} takingOver={takeOver.isPending} />
    );

  const previewing = side === "preview";
  // The thread shows on every tab but these (a refine task's Draft is its own).
  const threadTab = tab !== "changes" && tab !== "review" && tab !== "events" && tab !== "checks" && !(tab === "draft" && isRefine);
  // From 768px until the column fills the page beside its panel (`xl`, or `lg` beside the preview), the
  // page and the properties under it scroll as one: the thread's column takes at least the window under
  // the top bar, so its docked composer starts on the window's bottom and the properties follow below.
  // The composer's dock keeps the 16px under it (`TaskThread`'s `stackedBelow`).
  const stackedChat = !threadTab ? "" : previewing ? "md:max-lg:min-h-[calc(100dvh-46px)] md:max-lg:pb-0" : "md:max-xl:min-h-[calc(100dvh-46px)] md:max-xl:pb-0";
  // A tab's count (milestone 8's `.tab .n`): Plex Mono 12px `--faint`.
  const eventsMarker = eventRows.data === undefined || eventRows.data.rows === 0 ? null : <span className="font-mono text-xs text-faint" data-testid="event-log-count">{eventRows.data.rows}</span>;
  const previewPane = previewing ? (
    <PreviewPane
      task={{
        id: taskId,
        key: data.key,
        projectId: data.projectId,
        projectName,
        organizationName: me.data?.organization?.name ?? "",
        state: data.state,
        runnerName: data.runner?.name ?? null,
        projectAdmin: organizationAdmin,
      }}
      events={log.state.events}
      previewKey={params.get("preview")}
      path={params.get("path")}
      onAddress={(next) => { setQuery({ pane: "preview", preview: next.preview, path: next.path }); }}
      expanded={expanded}
      onExpand={setExpanded}
      onAskAgent={
        data.capabilities.send
          ? () => {
              if (narrowScreen) setQuery({ pane: null });
              putInComposer(t("task.preview.none.askText"));
            }
          : null
      }
      steer={
        <PreviewSteerBar
          taskId={taskId}
          agent={agentName}
          activity={activity}
          working={running}
          status={`${data.key} · ${stateText}`}
          canSend={data.capabilities.send}
          takeOver={data.capabilities.takeOver && !finished ? { run: takeOverNow, pending: takeOver.isPending } : null}
        />
      }
      members={members.data ?? []}
      now={now}
      phone={narrowScreen}
      mode={params.get("mode")}
      onMode={(next) => { setQuery({ pane: "preview", mode: next }); }}
      memberId={me.data?.memberId ?? null}
      instanceAdmin={me.data?.instanceAdmin ?? false}
    />
  ) : null;

  const activeConnectors: readonly ActiveTaskConnector[] = (orgConnectors.data ?? [])
    .filter(
      (item) =>
        item.healthState === "active" &&
        (item.projectScope === "all" || item.projects.some((p) => p.projectId === data.projectId)),
    )
    .map((item) => ({
      itemId: item.itemId,
      name: item.name,
      gallerySlug: item.gallerySlug,
      writeEnabled: item.writeEnabled,
      builtin: item.authMode === "google_service_account" || item.authMode === "notion_rest_token" || (item.remoteUrl?.includes("mcp-builtin") ?? false),
    }));

  const rawRound = params.get("round");
  const parsedRound = rawRound === null ? Number.NaN : Number.parseInt(rawRound, 10);
  const selectedRound = Number.isFinite(parsedRound) && parsedRound > 0 ? parsedRound : null;
  const reviewOpenCount = (data.reviewPipeline?.openBlocking ?? 0) + (data.reviewPipeline?.openNits ?? 0);
  const reviewAmber =
    data.reviewPipeline !== null &&
    (data.reviewPipeline.state === "awaiting_human" || data.reviewPipeline.pendingInterventionsCount > 0);
  const reviewMarker =
    !reviewAmber && reviewOpenCount === 0 ? null : (
      <span className="inline-flex items-center gap-1.5">
        {reviewAmber ? <span aria-hidden className="size-2 rounded-full bg-amber" data-testid="review-tab-amber-dot" /> : null}
        {reviewOpenCount > 0 ? <span className="font-mono text-xs text-faint" data-testid="review-tab-count">{reviewOpenCount}</span> : null}
      </span>
    );

  const properties = tab === "review" && codeTask ? (
    <ReviewProperties
      taskId={taskId}
      selectedPrId={params.get("pr")}
      selectedRound={selectedRound}
      meId={me.data?.memberId ?? null}
      driverName={driverName}
      isDriver={isDriver}
      canAskGithub={data.capabilities.askForReview}
    />
  ) : (
    <Properties
      task={data}
      meId={me.data?.memberId ?? null}
      checks={checksPropertyOf(checksMarker.data)}
      tokens={view.tokens}
      reasoningTokens={view.reasoningTokens}
      context={view.context}
      now={now}
      takingOver={takeOver.isPending}
      onTakeOver={() => { takeOver.mutate({ taskId }); }}
      ticket={ticketGroups}
      draft={draftGroups}
      rounds={roundsGroup}
      details={details}
      eventLogHref={`/tasks/${taskId}?tab=events`}
      turns={panelTurns}
      activeConnectors={activeConnectors}
      meetingNotesSection={
        <TaskMeetingNotesGroup
          projectId={data.projectId}
          attached={data.meetingNotes}
          available={projectMeetings.data?.notes ?? []}
          busy={attachMeeting.isPending || detachMeeting.isPending}
          error={
            attachMeeting.error !== null
              ? errorText(attachMeeting.error)
              : detachMeeting.error !== null
                ? errorText(detachMeeting.error)
                : null
          }
          onAttach={(meetingNoteId) => {
            attachMeeting.mutate({ projectId: data.projectId, meetingNoteId, taskId });
          }}
          onDetach={(meetingNoteId) => {
            detachMeeting.mutate({ projectId: data.projectId, meetingNoteId, taskId });
          }}
        />
      }
      effort={
        <TaskEffortRow
          effort={effort}
          viewer={{ driver: data.capabilities.setEffort, canTakeOver: data.capabilities.takeOver, finished }}
          pending={setEffort.isPending}
          error={setEffort.error === null ? null : errorText(setEffort.error)}
          onChange={onEffortChange}
          onTakeOver={takeOverNow}
        />
      }
      noKey={noKey !== null}
      projectName={project.data?.name ?? ""}
    />
  );

  return (
    <PageFrame
      padded={false}
      crumbs={[
        { label: project.data?.name ?? "", href: `/projects/${data.projectId}` },
        { label: t("shell.tasks"), href: `/projects/${data.projectId}` },
        { label: heading.crumb },
      ]}
      // A phone's top bar: the title over `CALC-192 · ● Running` (app-shell.md, "Phone"), the status in
      // the sans face, as `task-review-simpler`'s phone target draws it (in mono it read as code).
      phoneTitle={{ title: heading.title, line: <>{heading.key} · <Status tone={stateTone(data.state)} className="min-w-0 gap-1.5 font-sans text-[12.5px]"><span className="truncate">{phoneStateText}</span></Status></> }}
      actions={
        <TaskTopBar
          task={data}
          expanded={expanded}
          side={codeTask ? side : null}
          onSide={(value) => { setQuery({ pane: value, view: null }); }}
          onCollapse={() => { setExpanded(false); }}
          stop={{ stopping, pending: stop.isPending, run: onStop }}
          local={{ load: localLoad, onOpen: onOpenLocal }}
          reviewed={reviewed}
          properties={data.kind === "review" ? { on: propertiesShown, onToggle: () => { setQuery({ pane: propertiesShown ? "none" : null }); } } : null}
        />
      }
      {...(previewPane === null
        ? {}
        : {
            pane: {
              node: previewPane,
              expanded,
              narrow: paneParam === "preview" ? ("pane" as const) : ("page" as const),
              switcher: (
                <ToggleGroup
                  type="single"
                  value={paneParam === "preview" ? "preview" : "chat"}
                  aria-label={t("task.preview.narrowSwitch")}
                  onValueChange={(value) => { if (value === "preview" || value === "chat") setQuery({ pane: value === "preview" ? "preview" : null }); }}
                  className="mx-3 my-2 flex h-11"
                >
                  <ToggleGroupItem value="chat" className="flex flex-1 items-center justify-center gap-1.5 [&_svg]:size-[15px] [&_svg]:stroke-[1.75]"><MessageSquareIcon aria-hidden /> {t("task.preview.chat")}</ToggleGroupItem>
                  <ToggleGroupItem value="preview" className="flex flex-1 items-center justify-center gap-1.5 [&_svg]:size-[15px] [&_svg]:stroke-[1.75]"><AppWindowIcon aria-hidden /> {t("task.preview.sidePreview")}</ToggleGroupItem>
                </ToggleGroup>
              ),
            },
          })}
      {...(propertiesShown ? { properties } : {})}
      // Under 640px they don't stack under the thread: the Details row opens them (m2's `phone-task`).
      phoneProperties="sheet"
    >
      {/* Milestone 9 (ticket 15): the chat column is where files dropped on the page go (`data-chat-column`). */}
      <div data-chat-column className={cn("relative flex min-h-full flex-col", previewing ? "px-4 pb-4 pt-6 sm:px-7 sm:pt-[22px] lg:h-full" : tab === "review" ? "px-4 pb-5 pt-6 sm:px-5 lg:px-6 sm:pb-4 sm:pt-[26px] xl:h-full" : "px-4 pb-5 pt-6 sm:px-9 sm:pb-4 sm:pt-[26px] xl:h-full", stackedChat)}>
        <div className="shrink-0">
          <div className="flex items-center gap-2.5 font-mono text-sm leading-[17px] text-faint" data-testid="task-key-line">
            {/* Milestone 11 (ticket-chips.md, "A task's header"): its tracker's mark, brand colour, then `PROJ-12 · from Jira`. */}
            <span className="inline-flex items-center gap-[7px]">
              {ticketConnection !== null ? (
                <TrackerMark kind={ticketConnection.kind} size={trackerMarkAt.taskHeader.size} label={false} />
              ) : data.source === "meeting_note" ? (
                <GoogleMeetMark size={14} />
              ) : data.slackThread !== null && reviewed === null ? (
                <SlackMark size={13} mono className="text-faint" />
              ) : null}
              <span>{heading.key} · {heading.source}</span>
            </span>
            {waitingTask?.startedBy.kind === "outside" ? <span className="font-sans text-ui">· <StartedInLinear task={waitingTask} /></span> : null}
            {data.kind === "refine" ? <Chip className="font-mono text-muted">{t("draft.chipRefine")}</Chip> : null}
          </div>
          <h1 className={cn("page-title mb-1.5 mt-1 break-words", previewing && "lg:text-[24px]")}>{heading.title}</h1>
          <TaskStatusLine
            task={data}
            label={noKey === null ? stateText : t("noKey.queued")}
            running={running}
            doing={statusDoingOf(liveDoing)}
            place={loopPrs.length === 0 ? null : loopPrs.join(", ")}
            review={data.review}
            stoppedAt={stoppedAt}
            reconnecting={log.state.connection === "reconnecting"}
            followsBar={data.prBar !== null}
          />


          <TaskAppSupportLine taskId={taskId} />
          {data.waiting?.kind === "no-runner" && data.waiting.reason.code === "needs-services-runner" ? (
            <p className="mt-1.5 text-ui text-muted" data-testid="task-dispatch-note">{servicesWaitText(data.waiting.reason.online)}</p>
          ) : null}
          {data.waiting?.kind === "no-runner" && data.waiting.reason.code === "provider-not-allowed" ? (
            <p className="mt-1.5 text-ui text-muted" data-testid="task-dispatch-note">{t("noKey.providerNotAllowed", { project: project.data?.name ?? "" })}</p>
          ) : null}
          {data.waiting?.kind === "no-runner" && data.waiting.reason.code === "installation-not-linked" ? (
            <p className="mt-1.5 text-ui text-muted" data-testid="task-dispatch-note">{t("githubOrgs.installationWait", { repo: data.waiting.reason.repo })}</p>
          ) : null}
          <TaskWaiting
            projectId={data.projectId}
            project={project.data?.name ?? ""}
            waiting={followUpWait !== null || (data.waiting?.kind === "no-runner" && wordedElsewhere.has(data.waiting.reason.code)) ? null : data.waiting}
            queue={followUpWait === null ? data.queue : null}
            boxWaiting={data.box?.waiting ?? null}
            runnerId={data.runner?.kind === "personal" ? data.runner.id : null}
            cancelledBy={cancelledBy}
            now={now}
          />
          {followUpWait === null || data.reviewOf === null ? null : <FollowUpWaiting words={followUpWait} codeTaskId={data.reviewOf.taskId} admin={organizationAdmin} />}
          {noKey === null ? null : (
            <div className="mt-2.5 border-l-2 border-line-2 pl-3" data-testid="task-no-key">
              <p className="text-body text-text"><NoKeySentence noKey={noKey} /></p>
              <p className="text-ui text-muted">
                <WhoPicks projectId={data.projectId} organizationAdmin={organizationAdmin} suffix={t("noKey.startsItself")} provider={noKey.provider} />
              </p>
              {organizationAdmin || admins.length === 0 ? null : <p className="mt-0.5 text-sm text-faint">{adminNames(admins)}</p>}
            </div>
          )}
          {data.waiting?.kind === "no-runner" && (data.waiting.reason.code === "budget-reached" || data.waiting.reason.code === "model-unpriced") ? (
            <p className="mt-1.5 text-ui text-muted" data-testid="task-budget-wait">
              {data.waiting.reason.code === "model-unpriced"
                ? t("taskPage.waitUnpriced")
                : data.waiting.reason.scope === "project"
                  ? t("taskPage.waitBudgetProject", { project: projectName, month: monthWord(now) })
                  : t("taskPage.waitBudgetOrganization", { month: monthWord(now) })}
            </p>
          ) : null}
          {/* Under 640px the ticket, its sync and the PRs are sections of their own (m2's `phone-task`). */}
          <div className="max-sm:hidden">
            {data.source === "ticket" && tab !== "draft" && !contextInThread ? <AgentGot files={data.contextFiles} linkedDocs={data.linkedDocs} /> : null}
            {data.source === "prompt" && tab !== "draft" && data.linkedDocs.length > 0 ? <AgentGot files={[]} linkedDocs={data.linkedDocs} /> : null}
          </div>
          <PhoneTaskSections
            // The phone's Pull requests stay, as the desktop panel's Pull request row does: each repo's
            // PR with its independent-review state (F-104/c7); the bar's row holds where review stands.
            task={{ ticket: data.ticket, sync: data.sync, repos: data.repos, contextFiles: data.contextFiles, kind: data.kind, canRetry: data.capabilities.retrySync }}
            agentGotInThread={contextInThread}
            retry={{ run: () => { retrySync.mutate({ taskId }); }, pending: retrySync.isPending }}
            details={properties}
          />
          {stop.error === null ? null : <p role="alert" className="mt-2 text-sm text-red">{errorText(stop.error)}</p>}
          {/* Milestone 10 (F-151, s1.md): the tabs 12px under the status line, 38px tall at 14px, as milestone 8's `.tab`. */}
          <UnderlineTabs
            className="mt-3 *:h-[38px] *:text-ui"
            label={t("taskAnswers.tabs.activity")}
            idPrefix="task-tab"
            selected={tab}
            onSelect={selectTab}
            // A refine or review task changes nothing: no Changes or Checks tab (refine-draft.md; the README's choice 10).
            // F-151 (2026-12-10): the Event log is a link at Details' end, a tab only while it's open.
            tabs={shownTabsOf(data.kind, tab).map((id) => {
              switch (id) {
                case "activity":
                  return { id, label: t("taskAnswers.tabs.activity") };
                case "changes":
                  return { id, label: t("taskAnswers.tabs.changes"), extra: changedFiles === 0 ? null : <span className="font-mono text-xs text-faint">{changedFiles}</span> };
                case "review":
                  return { id, label: t("taskAnswers.tabs.review"), extra: reviewMarker };
                case "checks":
                  // Milestone 10 (F-151/c6): the marker follows ostra's checks and the code host's CI alike.
                  return { id, label: t("taskAnswers.tabs.checks"), extra: <ChecksTabMarker marker={markerWithCi(checksMarkerOf(checksMarker.data), data.repos.flatMap((repo) => (repo.ci === null ? [] : [repo.ci])))} /> };
                case "draft":
                  return { id, label: t("draft.tab"), extra: draft.data?.draft === null || draft.data?.draft === undefined ? null : <span className="font-mono text-faint">{t("draft.versionShort", { n: draft.data.draft.version })}</span> };
                case "events":
                  return { id, label: t("taskAnswers.tabs.events"), extra: eventsMarker };
                default:
                  return id satisfies never;
              }
            })}
          />
        </div>
        {log.error === null ? null : <p role="alert" className="mt-3 text-red">{log.error}</p>}
        {tab === "draft" && isRefine ? (
          isMeetingRefineTask ? (
            <MeetingRefineDraftView taskId={taskId} projectId={data.projectId} needsYou={data.state === "needs_you"} />
          ) : (
            <DraftView
              taskId={taskId}
              meId={me.data?.memberId ?? null}
              needsYou={data.state === "needs_you"}
              running={running}
              ticket={data.ticket === null ? null : { key: data.ticket.key, url: data.ticket.url }}
              tracker={draftTrackerName}
              boards={(boards.data?.boards ?? []).map((board) => ({ boardId: board.id, name: board.name }))}
              readyStatusName={readyStatusName}
              newRefineHref={`/tasks/new?project=${encodeURIComponent(data.projectId)}&kind=refine`}
              now={now}
            />
          )
        ) : tab === "changes" ? (
          <div className="min-h-0 flex-1" id="task-tab-changes">
            <ChangesTab taskId={taskId} agent={agentName} driver={driverName} isDriver={isDriver} running={running} steersMidTurn={data.capabilities.steersMidTurn} sessionGoing={sessionGoing} terminal={finished} onTakeOver={takeOverNow} onSeeActivity={() => { selectTab("activity"); }} />
          </div>
        ) : tab === "review" && codeTask ? (
          <div className="flex min-h-0 flex-1 flex-col" id="task-tab-review">
            <ReviewTab
              taskId={taskId}
              projectId={data.projectId}
              projectName={projectName}
              taskKey={data.key}
              prId={params.get("pr")}
              round={selectedRound}
              meId={me.data?.memberId ?? null}
              onSelectPr={(nextPr) => { setQuery({ pr: nextPr }); }}
              onSelectRound={(nextRound) => { setQuery({ round: nextRound === null ? null : String(nextRound) }); }}
            />
          </div>
        ) : tab === "events" ? (
          <div className="flex min-h-0 flex-1 flex-col" id="task-tab-events">
            <EventLogTab taskId={taskId} names={names} executor={data.runner?.executor ?? null} seq={Number.isInteger(seqParam) && seqParam > 0 ? seqParam : null} agent={agentName} model={data.agent?.model?.name ?? null} />
          </div>
        ) : tab === "checks" ? (
          <div className="min-h-0 flex-1" id="task-tab-checks">
            <ChecksTab taskId={taskId} projectId={data.projectId} agent={agentName} driver={driverName} isDriver={isDriver} running={running} sessionGoing={sessionGoing} now={now} onTakeOver={takeOverNow} onSeeActivity={() => { selectTab("activity"); }} />
          </div>
        ) : (
        <TaskThread
          projectName={projectName}
          ticketKey={data.ticket?.key ?? null}
          taskId={taskId}
          taskKind={data.kind}
          log={log.state}
          memberId={me.data?.memberId ?? null}
          memberName={memberName}
          canSend={data.capabilities.send}
          canReopen={mode.kind === "reopen"}
          composerWords={composerWords}
          composerNextTurn={composerNextTurn}
          {...(mode.kind === "merged"
            ? { instead: <MergedHint inboxHref={data.ticket === null ? null : `/projects/${data.projectId}/inbox?ticket=${encodeURIComponent(data.ticket.key)}`} /> }
            : mode.kind === "none" && data.capabilities.reopenBlocked === "spend_cap"
              ? { instead: <SpendCapComposer /> }
              : {})}
          composerPhoneMenu={composerPhoneMenu}
          canInterrupt={data.capabilities.interrupt}
          running={running}
          agent={threadAgent}
          approvalSummary={approvalSummary}
          approvalCard={approvalCard}
          approvalReceipt={receiptOf}
          approvalLostRace={approvalLostRace}
          questionCard={questionCard}
          tail={
            <>
              {/* Milestone 10 (ticket 12): an answered plan is its receipt in the plan turn's place, not the tail's. */}
              {heldNoKey ? <HeldNoKey noKey={noKey} /> : data.plan?.approved !== null ? roundsTail : (
                <div>
                  <PlanBlock key={`${data.plan.turnId}:${String(data.plan.proposedAt)}`} taskId={taskId} plan={data.plan} agent={agentName} isDriver={isDriver} driver={driverName} onTakeOver={takeOverNow} takingOver={takeOver.isPending} />
                </div>
              )}
              <NeedsYouCards
                needs={needs}
                agent={agentName}
                how={how}
                limit={{
                  task: limitStateOf(data),
                  reopen: {
                    run: () => { reopen.mutate({ taskId, clientMessageId: clientMessageIdSchema.parse(crypto.randomUUID()) }); },
                    pending: reopen.isPending,
                    error: errorText(reopen.error),
                  },
                }}
                ticketClosed={{
                  stop: { run: () => { closedStop.mutate({ taskId }); }, pending: closedStop.isPending || closedStop.isSuccess, error: errorText(closedStop.error) },
                  keep: { run: () => { closedKeep.mutate({ taskId }); }, pending: closedKeep.isPending || closedKeep.isSuccess, error: errorText(closedKeep.error) },
                }}
                conflict={{
                  canAnswer: data.driver?.memberId === me.data?.memberId,
                  dismiss: { run: () => { if (conflict !== undefined) dismiss.mutate({ taskId, itemId: conflict.id }); }, pending: dismiss.isPending },
                }}
                awaiting={waitingTask}
              />
            </>
          }
          live={<NeedsYouLive needs={needs} agent={agentName} how={how} />}
          {...(notDriver === undefined ? {} : { notDriver })}
          hasEarlier={log.state.olderBefore !== null}
          loadEarlier={log.loadEarlier}
          onFold={recordFold}
          composerFiles={composerFiles}
          usageTurns={usageTurns}
          checkoutDirs={checkoutDirs}
          mcpServers={data.agent?.mcpServers ?? noServers}
          capMicroUsd={data.spend.unit === "usd" ? data.spend.cap : null}
          ciOf={ciOf}
          runnerName={data.runner?.name ?? null}
          title={data.title}
          {...(threadResults === undefined ? {} : { results: threadResults })}
          onLiveDoing={onLiveDoing}
          // The column fills the page beside the preview from `lg` (its `lg:h-full`), else from `xl`.
          stackedBelow={previewing ? "lg" : "xl"}
          bar={prBar}
          origin={
            data.slackThread === null ? null : (
              <TaskSlackOrigin
                slackThread={data.slackThread}
                starterName={data.creator?.name ?? data.driver?.name ?? t("taskPage.someone")}
              />
            )
          }
        />
        )}
      </div>
    </PageFrame>
  );
};
