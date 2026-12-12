"use client";

import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { clientMessageIdSchema } from "@ostra/protocol";
import type { SessionId, TaskId, TaskKind } from "@ostra/protocol";
import type { MemberId } from "@ostra/protocol";
import { foldTaskEvents, liveStepOf, turnOrdinalsOf, turnSpendOf, visibleLiveText } from "@ostra/task-view";
import type { LiveDoing, OptimisticMessage, TaskUIMessage } from "@ostra/task-view";

import { isTypingTarget } from "@/components/shell/actions/use-shortcuts";
import { AttachmentsProvider, useAttachments as useThreadAttachments } from "@/components/tasks/attachments/attachments-context";
import { ThreadTicketContext } from "@/components/tasks/attachments/ticket-context-thread";
import { SubagentsWindow } from "@/components/tasks/subagents-window";
import type { SubagentsAt } from "@/components/tasks/subagents-window";
import type { RememberResult } from "@/components/tasks/task-changes/diff-view";
import { Button } from "@/components/ui/button";
import { NeedsYouInThread } from "@/components/ui/needs-you";
import { cn } from "@/lib/cn";
import { unknownErrorText } from "@/lib/errors";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { agentMessageOf, agentMessageSummary, isAutomatic } from "./agent-message-view";
import { toThreadMessageLike } from "./convert";
import { SentDiffCommentsContext, sentBySeq } from "./diff-comments-message";
import type { TaskStreamState } from "./stream-state";
import { createTaskIndexStore, indexMessages, TaskContext, useTaskContext, useTaskDayBreak, useTaskMessage } from "./task-context";
import type { TaskContextValue } from "./task-context";
import { answersOf } from "./thread/answers";
import { Bubble } from "./thread/bubble";
import { Composer } from "./thread/composer";
import type { ComposerFiles, PhoneMenuActions, SentFiles } from "./thread/composer";
import { showsInterrupt } from "./thread/composer-words";
import type { ComposerWords } from "./thread/composer-words";
import { Divider } from "./thread/divider";
import { headVerdictsKey, headVerdictsOf, withHeadCi } from "./thread/head-ci";
import { JumpBand } from "./thread/jump-pill";
import { ThreadParts } from "./thread/thread-context";
import type { ThreadPartsValue, ThreadResults } from "./thread/thread-context";
import { TurnItems } from "./thread/turn-items";
import { pricedTurnsOf } from "./thread/turn-spend";
import type { UsageTurn } from "./thread/turn-spend";
import type { HeadCi } from "./thread/words";

// The thread (ADR 0036): assistant-ui through `useExternalStoreRuntime` only, its primitives and
// render-only parts. ostra's own store feeds it: the fold of the task's events, the partial text
// and the driver's unsent messages. This folder is the only place that imports assistant-ui.

/**
 * One message of the thread (milestone 10, F-151, ticket 09): a member's as its bubble
 * (`thread/bubble.tsx`), an agent's turn or a row outside any turn as its items, each through its
 * part (`thread/turn-items.tsx`). No avatar, no header, no token line: the run's line carries the
 * turn's time, and its numbers are in the opened run's footer, the time's tooltip and the panel.
 */
export const MessageView = memo(({ id, fallbackRole, dayAt }: { readonly id: string; readonly fallbackRole: string; readonly dayAt?: number | null }) => {
  const own = useTaskMessage(id);
  const storeDayAt = useTaskDayBreak(id);
  const effectiveDayAt = dayAt === undefined ? storeDayAt : dayAt;
  const { memberName } = useTaskContext();
  const taskTitle = useContext(ThreadParts)?.taskTitle ?? null;
  const role = own?.role ?? fallbackRole;
  const meta = own?.metadata;
  const attachments = useThreadAttachments();
  // F-072: a message ostra wrote for the agent is drawn from what it carried, never its prompt.
  const agentMessage = useMemo(() => (own === undefined ? null : agentMessageOf(own)), [own]);
  // F-149: a ticket task's first message is "What the agent got", drawn from the ticket's context.
  const ticketStart = attachments?.ticketContext?.rounds[0]?.messageSeq;
  // Milestone 10 (ticket 12): a day divider before the first message of a new day (`Yesterday`, `Mon 17 Nov`).
  const day = effectiveDayAt === null ? null : <Divider divider={{ kind: "day", at: effectiveDayAt }} now={Date.now()} />;
  if (role === "user" && ticketStart !== undefined && ticketStart !== null && meta?.firstSeq === ticketStart && attachments !== null) {
    return (
      <>
        {day}
        <div data-message-id={id} data-role="ticket-context" data-first-seq={meta.firstSeq} data-last-seq={meta.lastSeq}>
          <ThreadTicketContext taskId={attachments.taskId} now={Date.now()} by={meta.author === undefined ? null : memberName(meta.author.memberId)} at={meta.at ?? null} title={taskTitle} />
        </div>
      </>
    );
  }
  return (
    <>
      {day}
      <MessagePrimitive.Root
        data-message-id={id}
        data-role={role}
        data-turn-state={meta?.turnState}
        data-optimistic={meta?.optimistic === true ? "true" : undefined}
        data-first-seq={meta?.firstSeq}
        data-last-seq={meta?.lastSeq}
        className="rounded-md data-[event-focus=true]:bg-sel"
      >
        {own === undefined ? null : role === "user" ? <Bubble message={own} agentMessage={agentMessage} /> : <TurnItems message={own} />}
      </MessagePrimitive.Root>
    </>
  );
});
MessageView.displayName = "MessageView";

/**
 * Module-level propless slot for `ThreadPrimitive.Messages` so assistant-ui's `React.memo` and
 * `RenderChildrenWithAccessor` keep sibling messages unrendered when the active turn streams.
 */
const ThreadMessageSlot = memo(() => {
  const id = useAuiState((s) => s.message.id);
  const role = useAuiState((s) => s.message.role);
  return <MessageView id={id} fallbackRole={role} />;
});
ThreadMessageSlot.displayName = "ThreadMessageSlot";

const renderThreadMessage = () => <ThreadMessageSlot />;

/**
 * "What the agent got" at the thread's start while the ticket is still being read, or for a ticket
 * task started outside the panel, whose first read has no message of its own to take the place of.
 */
const TicketContextAtStart = ({ taskId }: { readonly taskId: TaskId }) => {
  const attachments = useThreadAttachments();
  const title = useContext(ThreadParts)?.taskTitle ?? null;
  const view = attachments?.ticketContext ?? null;
  if (view === null) return null;
  const first = view.rounds[0];
  if (first !== undefined && first.messageSeq !== null) return null;
  return <ThreadTicketContext taskId={taskId} now={Date.now()} title={title} />;
};

export type TaskThreadProps = {
  readonly taskId: TaskId;
  /** The task's kind: only a review task's turn hands in a review (milestone 10, F-151). */
  readonly taskKind: TaskKind;
  /** The task's project, for the budget's held row (F-037). */
  readonly projectName?: string;
  /** The task's ticket's key, for a Linear follow-up's header; `null` for a prompt task. */
  readonly ticketKey?: string | null;
  readonly log: TaskStreamState;
  readonly memberId: MemberId | null;
  readonly memberName: (memberId: string) => string;
  readonly canSend: boolean;
  /** The driver may interrupt the running turn (`capabilities.interrupt`). */
  readonly canInterrupt: boolean;
  readonly running: boolean;
  /** The agent's display name and model, for its message headers. */
  readonly agent: { readonly name: string; readonly model: string | null };
  readonly approvalSummary: (approvalId: string) => string | null;
  /** Milestone 3 (ticket 43): the answerable cards and the worded receipts, from `tasks.get`. */
  readonly approvalCard?: (approvalId: string) => ReactNode;
  readonly approvalReceipt?: (approvalId: string) => string | null;
  readonly approvalLostRace?: (approvalId: string) => boolean;
  readonly questionCard?: (questionId: string) => ReactNode;
  /** After the last message, inside the scroll: the plan waiting for the driver, or its receipt, and what needs you. */
  readonly tail?: ReactNode;
  /** The polite live region that reads out a need as it appears (always mounted beside the thread). */
  readonly live?: ReactNode;
  /** In place of the composer when the viewer can't send: the take-over line, or nothing. */
  readonly notDriver?: ReactNode;
  /** The composer reopens the task (`tasks.reopen`) instead of sending (ticket 36). */
  readonly canReopen?: boolean;
  /** Milestone 10 (ticket 11): the composer's placeholder, the hint under it and Send's name (`composerWordsOf`). */
  readonly composerWords?: ComposerWords | null;
  /** Milestone 10 (ticket 11, F-137): under the composer at its right, the next turn's model and level (`NextTurnMenu`). */
  readonly composerNextTurn?: ReactNode;
  /** Milestone 10 (ticket 17, s6.md): the phone's `…` menu beside the composer's own Interrupt and send. */
  readonly composerPhoneMenu?: PhoneMenuActions | null;
  /** A line in the composer's place when neither send nor reopen applies (a merged task). */
  readonly instead?: ReactNode;
  readonly hasEarlier: boolean;
  readonly loadEarlier: () => Promise<void>;
  /** Called after the fold with how long it took, for the render budget's record. */
  readonly onFold?: (ms: number, messages: number) => void;
  /** Milestone 9 (ticket 15): what the composer needs to take files; `null` takes none. */
  readonly composerFiles?: ComposerFiles | null;
  /**
   * Milestone 10 (F-151): what the compact thread reads of the task, from `tasks.get`: each turn's
   * figures (`usage.turns`, for the fold's spend and turn numbers), its repos' checkout folders
   * and CI, its agent's MCP servers, and its spend cap.
   */
  readonly usageTurns?: readonly UsageTurn[];
  readonly checkoutDirs?: readonly string[];
  readonly mcpServers?: readonly string[];
  readonly capMicroUsd?: number | null;
  readonly ciOf?: (repoId: string) => HeadCi | null;
  /** Ticket 12: the task's runner now (its active lease's), for how its last session came back; and its title, for "What the agent got". */
  readonly runnerName?: string | null;
  readonly title?: string;
  /** Milestone 10 (ticket 14): what the results read beyond the CI (the PRs, the AI review, the links); the thread adds CI on older heads from the log. */
  readonly results?: Omit<ThreadResults, "ciOnHead">;
  /** Ticket 15: what the agent does now, from the running turn's live step, for the status line; `null` when no step runs. */
  readonly onLiveDoing?: (doing: LiveDoing | null) => void;
  /**
   * Under this width the page and its properties stack and scroll as one (`PageFrame`), so the thread
   * grows with the page and the composer docks at the window's bottom (m2's `phone-task`: "the page
   * scrolls as a whole, and only the composer is fixed"). `lg` beside a side pane, `xl` otherwise.
   */
  readonly stackedBelow?: "lg" | "xl";
  /** F-155: the pull request bar, directly above the message box (or what stands in its place). */
  readonly bar?: ReactNode;
  /** Milestone 15 (F-169/c6): compact Slack origin divider at the top of the thread. */
  readonly origin?: ReactNode;
};

/**
 * The composer's place while the page scrolls as a whole: on the window's bottom edge, over the
 * thread scrolling behind it, 16px under the box as the column leaves it (`gap`: 8px over it).
 */
const docks = {
  lg: { box: "md:max-lg:sticky md:max-lg:bottom-0 md:max-lg:z-[5] md:max-lg:bg-bg md:max-lg:pb-4", gap: "md:max-lg:pt-2" },
  xl: { box: "md:max-xl:sticky md:max-xl:bottom-0 md:max-xl:z-[5] md:max-xl:bg-bg md:max-xl:pb-4", gap: "md:max-xl:pt-2" },
} as const;

/** The first message of each day after the first (the day divider's place, milestone 2's rule), with its time. */
export const dayBreaksOf = (messages: readonly TaskUIMessage[]): ReadonlyMap<string, number> => {
  const breaks = new Map<string, number>();
  let previous: string | null = null;
  for (const message of messages) {
    const at = message.metadata?.at;
    if (at === undefined) continue;
    const day = new Date(at).toDateString();
    if (previous !== null && day !== previous) breaks.set(message.id, at);
    previous = day;
  }
  return breaks;
};

const NO_TURNS: readonly UsageTurn[] = [];
const NO_NAMES: readonly string[] = [];
const noCi = (): HeadCi | null => null;

export const TaskThread = ({ taskId, taskKind, projectName, ticketKey = null, log, memberId, memberName, canSend, canInterrupt, running, agent, approvalSummary, approvalCard, approvalReceipt, approvalLostRace, questionCard, tail, live, notDriver, canReopen = false, composerWords = null, composerNextTurn = null, composerPhoneMenu = null, instead, hasEarlier, loadEarlier, onFold, composerFiles = null, usageTurns = NO_TURNS, checkoutDirs = NO_NAMES, mcpServers = NO_NAMES, capMicroUsd = null, ciOf = noCi, runnerName = null, title, results, onLiveDoing, stackedBelow = "xl", bar = null, origin = null }: TaskThreadProps) => {
  const trpc = useTRPC();
  const dock = docks[stackedBelow];
  const [optimistic, setOptimistic] = useState<readonly OptimisticMessage[]>([]);
  const previous = useRef<readonly TaskUIMessage[]>([]);
  // F-138: the subagents window, on a turn, and what opened it (the focus goes back there).
  const [subagentsAt, setSubagentsAt] = useState<(SubagentsAt & { readonly opener: HTMLElement | null }) | null>(null);
  const openSubagents = useCallback((messageId: string, subagentId: string | null) => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSubagentsAt({ messageId, subagentId, opener });
  }, []);
  const send = useMutation(trpc.tasks.send.mutationOptions());
  const reopen = useMutation(trpc.tasks.reopen.mutationOptions());
  const remember = useMutation(trpc.memory.rememberThis.mutationOptions());

  // F-080 (ticket 35): `?event={seq}` opens the thread at the message holding that event (a search hit).
  const focusParam = Number.parseInt(useSearchParams().get("event") ?? "", 10);
  const focusSeq = Number.isInteger(focusParam) && focusParam > 0 ? focusParam : null;
  const focused = useRef<number | null>(null);
  // Milestone 10 (ticket 13): the thread's scroll, for the pill that brings back a block scrolled away.
  const viewport = useRef<HTMLDivElement>(null);

  // Milestone 10 (ticket 17, parts.md "Keyboard and screen readers"): `j` and `k` move between the
  // runs' lines and the blocks that wait on the member, in reading order. A field keeps its keys.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (event.key !== "j" && event.key !== "k") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (document.querySelector("[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [data-radix-popper-content-wrapper]") !== null) return;
      const root = document.querySelector("[data-part='thread']");
      if (root === null) return;
      const stops = [...root.querySelectorAll<HTMLElement>("[data-nav='run-line'], [data-waits]")];
      if (stops.length === 0) return;
      const at = stops.findIndex((node) => node.contains(document.activeElement));
      const next = at === -1 ? (event.key === "j" ? 0 : stops.length - 1) : event.key === "j" ? Math.min(at + 1, stops.length - 1) : Math.max(at - 1, 0);
      const stop = stops[next];
      if (stop === undefined) return;
      event.preventDefault();
      if (stop.matches("[data-waits]")) {
        const control = stop.querySelector<HTMLElement>("button, input, textarea, select, [tabindex='0']");
        if (control !== null) {
          control.focus();
          control.scrollIntoView({ block: "nearest" });
          return;
        }
      }
      stop.focus();
      stop.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, []);

  // F-121: how many pictures the log holds, so the thread reads the attachments again when one comes.
  const attachmentsAdded = useMemo(() => log.events.filter(({ event }) => event.kind === "attachment.added").length, [log.events]);

  // Milestone 9 (ticket 16): the task's files, so a removed one's chip loses its link, and how many messages brought files.
  const taskFiles = useQuery(trpc.tasks.files.queryOptions({ taskId }));
  const removedFiles = useMemo(() => new Set((taskFiles.data?.files ?? []).flatMap((file) => (file.downloadPath === null ? [file.fileId] : []))), [taskFiles.data]);
  const filesAdded = useMemo(() => log.events.filter(({ event }) => event.kind === "user.message" && ((event.files?.length ?? 0) > 0 || event.intent === "ticket-update")).length, [log.events]);
  const messageOf = useCallback(
    (seq: number) => {
      const found = log.events.find((stored) => stored.seq === seq);
      return found?.event.kind === "user.message" ? { memberName: memberName(found.event.memberId), at: found.at, imagesNotSent: found.event.imagesNotSent ?? null } : null;
    },
    [log.events, memberName],
  );

  // Milestone 10 (F-151): each turn's spend and its number in the task, from `tasks.get`'s turns,
  // matched to the log's turns (core's turn rows have IDs of their own).
  const priced = useMemo(() => pricedTurnsOf(log.events, usageTurns), [log.events, usageTurns]);
  const turnSpend = useMemo(() => turnSpendOf(priced), [priced]);
  const turnOrdinals = useMemo(() => turnOrdinalsOf(priced), [priced]);
  const messages = useMemo(() => {
    const started = performance.now();
    const next = foldTaskEvents(log.events, visibleLiveText(log.live), { optimistic, previous: previous.current, removedFiles, taskKind, turnSpend, turnOrdinals });
    onFold?.(performance.now() - started, next.length);
    previous.current = next;
    return next;
  }, [log.events, log.live, optimistic, onFold, removedFiles, taskKind, turnSpend, turnOrdinals]);

  // F-072: a diff-comments message is drawn from the comments it carried (`diff.comments.list`), read
  // only once the thread has one. A task's notice refreshes them (`change-scopes.ts`); a message whose
  // comments aren't in the list yet asks once more, in case its notice came before the list was read.
  const diffCommentSeqs = useMemo(
    () => log.events.flatMap(({ seq, event }) => (event.kind === "user.message" && event.intent === "diff-comments" ? [seq] : [])),
    [log.events],
  );
  const sentList = useQuery(trpc.diff.comments.list.queryOptions({ taskId }, { enabled: diffCommentSeqs.length > 0 }));
  const sentDiffComments = useMemo(() => (sentList.data === undefined ? null : sentBySeq(sentList.data.comments)), [sentList.data]);
  const { refetch: refetchSent, isFetching: fetchingSent } = sentList;
  const askedAgain = useRef(new Set<number>());
  useEffect(() => {
    if (sentDiffComments === null || fetchingSent) return;
    const missing = diffCommentSeqs.filter((seq) => !sentDiffComments.has(seq) && !askedAgain.current.has(seq));
    if (missing.length === 0) return;
    for (const seq of missing) askedAgain.current.add(seq);
    void refetchSent();
  }, [diffCommentSeqs, sentDiffComments, fetchingSent, refetchSent]);

  // Forget an optimistic send once its committed message is in the log.
  useEffect(() => {
    const committed = new Set<string>();
    for (const { event } of log.events) if (event.kind === "user.message") committed.add(event.clientMessageId);
    setOptimistic((list) => (list.some((m) => committed.has(m.clientMessageId)) ? list.filter((m) => !committed.has(m.clientMessageId)) : list));
  }, [log.events]);

  const sendText = useCallback(
    async (text: string, interrupt: boolean, sent: SentFiles = { fileIds: [], previews: [] }) => {
      if (memberId === null) return;
      const clientMessageId = clientMessageIdSchema.parse(crypto.randomUUID());
      setOptimistic((list) => [...list, { clientMessageId, memberId, text, delivery: interrupt ? "after-interrupt" : running ? "queued" : "immediate", ...(sent.previews.length === 0 ? {} : { files: sent.previews }) }]);
      const fileIds = sent.fileIds.length === 0 ? {} : { fileIds: [...sent.fileIds] };
      try {
        if (canReopen && !canSend) await reopen.mutateAsync({ taskId, clientMessageId, ...(text === "" ? {} : { text }), ...fileIds });
        else await send.mutateAsync({ taskId, clientMessageId, text, delivery: interrupt ? "interrupt" : "queue", ...fileIds });
      } catch (cause) {
        setOptimistic((list) => list.filter((m) => m.clientMessageId !== clientMessageId));
        throw new Error(unknownErrorText(cause));
      }
    },
    [memberId, running, send, reopen, canReopen, canSend, taskId],
  );

  const runtime = useExternalStoreRuntime<TaskUIMessage>({
    messages,
    convertMessage: toThreadMessageLike,
    isRunning: running,
    isDisabled: !canSend && !canReopen,
    // ostra's own Send button sends; this only runs if assistant-ui's composer submits on Enter.
    onNew: async (message) => {
      const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
      if (text.trim() !== "") await sendText(text, false);
    },
  });

  // Rows read their own part from a store whose identity never changes (spike 7).
  const store = useMemo(() => createTaskIndexStore(), []);
  const index = useMemo(() => {
    const built = indexMessages(messages);
    store.set(built);
    return built;
  }, [messages, store]);
  useLayoutEffect(() => {
    store.publish();
  }, [index, store]);
  const agentName = agent.name;
  const agentModel = agent.model;
  const { mutateAsync: rememberAsync } = remember;
  // F-111: "Remember this" on an accepted `@ostra` comment, by its event, with the member's words.
  const rememberPrComment = useCallback(
    async (seq: number, draft: { readonly title: string; readonly body: string }): Promise<RememberResult> => {
      try {
        await rememberAsync({ source: { taskId, prCommentEventSeq: seq }, title: draft.title, body: draft.body });
        return { kind: "proposed" };
      } catch (cause) {
        return { kind: "refused", message: unknownErrorText(cause) };
      }
    },
    [rememberAsync, taskId],
  );
  const context = useMemo<TaskContextValue>(
    () => ({
      store,
      memberName,
      agent: { name: agentName, model: agentModel },
      approvalSummary,
      rememberPrComment,
      openSubagents,
      ...(approvalCard === undefined ? {} : { approvalCard }),
      ...(approvalReceipt === undefined ? {} : { approvalReceipt }),
      ...(approvalLostRace === undefined ? {} : { approvalLostRace }),
      ...(questionCard === undefined ? {} : { questionCard }),
      ...(projectName === undefined ? {} : { projectName }),
      ...(ticketKey === null ? {} : { ticketKey }),
    }),
    [store, memberName, agentName, agentModel, approvalSummary, rememberPrComment, openSubagents, approvalCard, approvalReceipt, approvalLostRace, questionCard, projectName, ticketKey],
  );

  // Ticket 14: the code host's latest verdict on each pushed head, from the log's `ci.updated`, for a
  // later push's line (`Pushed 9a03d1e · CI passed`); keyed by its words, so a new event that
  // changes no verdict keeps the thread's parts as they are.
  const verdictsKey = useMemo(() => headVerdictsKey(log.events), [log.events]);
  const threadResults = useMemo<ThreadResults | undefined>(
    () => (results === undefined ? undefined : withHeadCi(results, ciOf, headVerdictsOf(verdictsKey))),
    [results, ciOf, verdictsKey],
  );
  // Ticket 12: what members answered (the plan's receipts and markers, late answers), read from the log;
  // the runner the task's last session came back on; and a day divider where the day changes.
  const answers = useMemo(() => answersOf(log.events), [log.events]);
  const lastSession = useMemo(() => messages.findLast((message) => message.metadata?.sessionId !== undefined)?.metadata?.sessionId, [messages]);
  const runnerOf = useCallback((sessionId: SessionId | undefined) => (sessionId !== undefined && sessionId === lastSession ? runnerName : null), [lastSession, runnerName]);
  const threadParts = useMemo<ThreadPartsValue>(
    () => ({ taskKind, workspace: { taskId, checkoutDirs, mcpServers }, project: projectName ?? "", capMicroUsd, ciOf, answers, runnerOf, ...(title === undefined ? {} : { taskTitle: title }), ...(threadResults === undefined ? {} : { results: threadResults }) }),
    [taskKind, taskId, checkoutDirs, mcpServers, projectName, capMicroUsd, ciOf, answers, runnerOf, title, threadResults],
  );
  // Ticket 15 (parts.md part 15): what the agent does now, for the page's status line, from the same
  // live step the thread draws.
  const liveDoing = useMemo(() => {
    const last = messages.findLast((message) => message.role !== "user");
    return last === undefined ? null : (liveStepOf(last, threadParts.workspace)?.doing ?? null);
  }, [messages, threadParts.workspace]);
  const lastLiveDoingKey = useRef<string>("");
  useEffect(() => {
    const key = JSON.stringify(liveDoing);
    if (key === lastLiveDoingKey.current) return;
    lastLiveDoingKey.current = key;
    onLiveDoing?.(liveDoing);
  }, [liveDoing, onLiveDoing]);

  // F-138: the member's message the turn answered, for the main agent's pane of the window.
  const askedOf = (messageId: string): { readonly name: string; readonly text: string } | null => {
    const at = messages.findIndex((message) => message.id === messageId);
    for (let i = at - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message?.role === "user") {
        const name = message.metadata?.author === undefined ? "" : memberName(message.metadata.author.memberId);
        // F-072: a fenced prompt is the agent's to read; the window says what the member sent.
        if (message.metadata?.author?.intent === "diff-comments") {
          const sent = sentDiffComments?.get(message.metadata.author.replayOf ?? message.metadata.firstSeq);
          return { name, text: sent === undefined || sent.length === 0 ? t("taskAnswers.intent.diff-comments") : plural(sent.length, "task.diffComments.one", "task.diffComments.other") };
        }
        const agentMessage = agentMessageOf(message);
        if (agentMessage !== null) {
          return { name: isAutomatic(agentMessage) ? t("task.agentMessage.ostra") : name, text: agentMessageSummary(agentMessage) };
        }
        const text = message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
        return { name, text };
      }
    }
    return null;
  };

  useEffect(() => {
    if (focusSeq === null || focused.current === focusSeq) return;
    let frame = 0;
    let tries = 0;
    const find = () => {
      const holder = [...document.querySelectorAll<HTMLElement>("[data-first-seq]")].find((element) => {
        const first = Number(element.dataset["firstSeq"]);
        const last = Number(element.dataset["lastSeq"]);
        return first <= focusSeq && focusSeq <= last;
      });
      if (holder === undefined) {
        // The runtime draws the messages a frame or two after the fold; look again for a moment.
        tries += 1;
        if (tries < 30) frame = requestAnimationFrame(find);
        return;
      }
      focused.current = focusSeq;
      for (const element of document.querySelectorAll<HTMLElement>("[data-event-focus]")) element.removeAttribute("data-event-focus");
      holder.dataset["eventFocus"] = "true";
      holder.scrollIntoView({ block: "center" });
    };
    find();
    return () => { cancelAnimationFrame(frame); };
  }, [focusSeq, messages]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <TaskContext.Provider value={context}>
        <AttachmentsProvider taskId={taskId} added={attachmentsAdded} filesAdded={filesAdded} agentName={agentName} messageOf={messageOf}>
        <SentDiffCommentsContext.Provider value={sentDiffComments}>
          <ThreadParts.Provider value={threadParts}>
          <NeedsYouInThread.Provider value>
          <ThreadPrimitive.Root data-part="thread" className="flex min-h-0 flex-1 flex-col">
            {live}
            {/* parts.md part 11: the pill's band lies over the thread's bottom, so the text scrolls behind it and the composer doesn't move. */}
            <div className="relative flex min-h-0 flex-1 flex-col">
            {/* `relative`: what the thread places absolutely (each `sr-only` label) is placed and clipped
                here. Placed by the frame above instead, those labels sat at their place in the whole
                thread, under the composer, and gave the page a second scroll and empty space.
                With `?event=` the thread opens at that event, so it neither follows new messages nor
                goes to its end once its messages first draw (assistant-ui does both by default). */}
            <ThreadPrimitive.Viewport ref={viewport} autoScroll={focusSeq === null} scrollToBottomOnInitialize={focusSeq === null} className="relative min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
              {/* Milestone 10 (F-151, parts.md part 1): one column in the page's padding, as wide as the header
                  and the tabs since 2026-12-10 (the maintainer: no 720px cap and no empty band beside it); the
                  agent's prose keeps its reading measure inside it (`.thread-prose`). A member's message 24px
                  under what came before, 8px when it opens the column. */}
              <div data-part="thread-column" className="pb-2.5 pt-1.5 [&>[data-message-id]:first-child>[data-part=bubble]]:mt-2">
                {origin}
                {hasEarlier ? (
                  <div className="py-2">
                    <Button size="sm" variant="ghost" data-action="load-earlier" onClick={() => void loadEarlier()}>
                      {t("task.loadEarlier")}
                    </Button>
                  </div>
                ) : null}
                {hasEarlier ? null : <TicketContextAtStart taskId={taskId} />}
                <ThreadPrimitive.Messages>{renderThreadMessage}</ThreadPrimitive.Messages>
                {tail}
              </div>
            </ThreadPrimitive.Viewport>
            <JumpBand viewport={viewport} />
            </div>
            {canSend || canReopen ? (
              // parts.md part 1: the box sits right under the thread's 10px end, the composer as wide as the column.
              // s6.md: at a phone's width the dock spans the page, 10px in (the column's 16px sides undone).
              <div data-dock className={cn("shrink-0 max-md:-mx-4", dock.box, dock.gap, bar !== null && "max-md:[&>[data-part=composer-dock]]:border-t-0 max-md:[&>[data-part=composer-dock]]:pt-0")}>
                {/* F-155/c9: on a phone the bar sits 10px in like the message box, the dock's line over it. */}
                {bar === null ? null : <div className="max-md:border-t max-md:border-line max-md:bg-bg max-md:px-2.5 max-md:pt-2" data-part="dock-bar">{bar}</div>}
                <Composer interrupt={showsInterrupt({ canSend, running, canInterrupt })} onSend={sendText} reopen={!canSend} words={composerWords} nextTurn={composerNextTurn} phoneMenu={composerPhoneMenu} files={composerFiles} />
              </div>
            ) : instead !== undefined ? (
              <div data-dock className={cn("shrink-0", dock.box, dock.gap)}>{bar}{instead}</div>
            ) : notDriver === undefined ? (
              bar === null ? null : <div data-dock className={cn("shrink-0", dock.box, dock.gap)}>{bar}</div>
            ) : (
              <div data-dock className={cn("shrink-0 pt-3", dock.box)}>
                {bar}
                <div className="text-sm" data-part="not-driver">{notDriver}</div>
              </div>
            )}
          </ThreadPrimitive.Root>
          </NeedsYouInThread.Provider>
          </ThreadParts.Provider>
          {subagentsAt === null ? null : (
            <SubagentsWindow
              key={`${subagentsAt.messageId}:${subagentsAt.subagentId ?? ""}`}
              at={subagentsAt}
              opener={subagentsAt.opener}
              asked={askedOf(subagentsAt.messageId)}
              onClose={() => { setSubagentsAt(null); }}
            />
          )}
        </SentDiffCommentsContext.Provider>
        </AttachmentsProvider>
      </TaskContext.Provider>
    </AssistantRuntimeProvider>
  );
};
