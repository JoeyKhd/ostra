"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

import {
  ConnectFoot,
  ConnectSteps,
  ConnectedLine,
  DisconnectBody,
  ListNote,
  SubscriptionRow,
  UseForMenu,
} from "@/components/claude/claude-account";
import type { ConnectProps, ConnectStage, UseForChoice } from "@/components/claude/claude-account";
import { ClaudeMark } from "@/components/claude/claude-mark";
import {
  allLimited,
  asOfText,
  clockOf,
  disconnectLine,
  disconnectTitle,
  draggedTo,
  isUnnamed,
  metersOf,
  movedOneStep,
  nameDraft,
  reorderKey,
  rowLookOf,
  rowNote,
  whenText,
} from "@/components/claude/claude-words";
import type { ClaudeList, ClaudeSubscriptionId, DisconnectTask, ReorderState, Subscription } from "@/components/claude/claude-words";
import { Section } from "@/components/shell/page-frame";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { errorText } from "@/lib/errors";
import { formatTokens } from "@/lib/format";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { SubscriptionsSetting } from "./claude-subscriptions";
import type { SubscriptionsView } from "./claude-subscriptions";
import { switchMove, turnOffBody } from "./claude-subscriptions-words";

export type ConnectClaudeRequest = {
  readonly renews: ClaudeSubscriptionId | null;
  readonly renewName?: string;
};

type Editing = { readonly id: ClaudeSubscriptionId; readonly value: string; readonly fresh: boolean };
type ConnectedBanner = { readonly id: ClaudeSubscriptionId; readonly renewed: boolean };

/**
 * Right-hand properties panel flow for connecting or renewing an organization-shared Claude Code
 * subscription via PKCE Sign in with Claude or pasted `claude setup-token`.
 */
export const ConnectClaudePanel = ({
  request,
  hasExisting,
  onConnected,
  onCancel,
}: {
  readonly request: ConnectClaudeRequest;
  readonly hasExisting: boolean;
  readonly onConnected: (id: ClaudeSubscriptionId, renewed: boolean) => void;
  readonly onCancel: () => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<ConnectStage>({ kind: "sign-in" });
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  const start = useMutation(trpc.claude.signIn.start.mutationOptions());
  const finish = useMutation(trpc.claude.signIn.finish.mutationOptions());
  const paste = useMutation(trpc.claude.paste.mutationOptions());

  const purpose: ConnectProps["purpose"] =
    request.renews !== null
      ? { kind: "renew", name: request.renewName ?? "" }
      : hasExisting
        ? { kind: "another" }
        : { kind: "first" };

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.claude.list.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.models.subscriptions.get.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.agentProfiles.list.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.setup.status.queryKey() }),
    ]);
  };

  const signIn = () => {
    setError(null);
    const tab = window.open("about:blank", "_blank");
    if (tab !== null) tab.opener = null;
    start.mutate(
      { renews: request.renews },
      {
        onSuccess: (started) => {
          tab?.location.replace(started.url);
          setValue("");
          setStage({ kind: "code", startedAt: Date.now(), url: started.url });
        },
        onError: (err) => {
          tab?.close();
          setStage({ kind: "sign-in" });
          setError(errorText(err));
        },
      },
    );
  };

  const connect = () => {
    const sent = value;
    setValue("");
    setError(null);
    if (stage.kind === "paste") {
      paste.mutate(
        { token: sent },
        {
          onSuccess: (pasted) => {
            void invalidate();
            onConnected(pasted.subscriptionId, false);
          },
          onError: (err) => { setError(errorText(err)); },
        },
      );
      return;
    }
    finish.mutate(
      { pasted: sent },
      {
        onSuccess: (done) => {
          void invalidate();
          onConnected(done.subscriptionId, done.renewed);
        },
        onError: (err) => { setError(errorText(err)); },
      },
    );
  };

  return (
    <div data-testid="connect-claude-panel">
      <div className="mb-3 flex items-center gap-2.5">
        <span aria-hidden className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] border border-line-2 bg-bg">
          <ClaudeMark size={14} />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-medium text-faint">{t("models.directory.claudePanelEyebrow")}</p>
          <p className="truncate text-[14.5px] font-semibold text-text">{t("models.directory.items.claudeSubscription.title")}</p>
        </div>
      </div>
      <ConnectSteps
        purpose={purpose}
        stage={stage}
        startedAt={stage.kind === "code" ? clockOf(stage.startedAt) : null}
        value={value}
        onValue={setValue}
        onSignIn={signIn}
        signingIn={start.isPending}
        onConnect={connect}
        connecting={finish.isPending || paste.isPending}
        onPaste={() => { setError(null); setValue(""); setStage({ kind: "paste" }); }}
        onSignInInstead={() => { setError(null); setValue(""); setStage({ kind: "sign-in" }); }}
        onStartAgain={() => { setError(null); setValue(""); setStage({ kind: "sign-in" }); }}
        onCancel={onCancel}
        error={error}
      />
      <ConnectFoot codeStep={stage.kind === "code"} />
    </div>
  );
};

const DisconnectBodyFor = ({ tasks, loading, now }: { readonly tasks: readonly DisconnectTask[]; readonly loading: boolean; readonly now: number }) => (
  <DisconnectBody lines={tasks.map((task) => disconnectLine(task, now))} loading={loading} />
);

/**
 * Organization › Models' inline shared Claude Code subscriptions section: org enable/disable
 * switch, + Connect subscription action, failover drag/keyboard ordering, inline rename, per-project
 * `Use for` scoping, 5-hour/7-day meters, Renew, and Disconnect with affected-tasks preview.
 */
export const OrgClaudeSubscriptionsSection = ({
  view,
  list,
  listLoading,
  listError,
  justConnected,
  onClearConnected,
  onSelectOverview,
  onConnect,
}: {
  readonly view: SubscriptionsView | undefined;
  readonly list: ClaudeList | undefined;
  readonly listLoading: boolean;
  readonly listError: string | null;
  readonly justConnected: ConnectedBanner | null;
  readonly onClearConnected: () => void;
  readonly onSelectOverview: () => void;
  readonly onConnect: (request: ConnectClaudeRequest) => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const switchRef = useRef<HTMLButtonElement | null>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const rowsRef = useRef<HTMLUListElement>(null);

  const projects = useQuery(trpc.projects.list.queryOptions());
  const [askingOff, setAskingOff] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [reorder, setReorder] = useState<ReorderState | null>(null);
  const [dragging, setDragging] = useState<{ readonly id: ClaudeSubscriptionId; readonly original: readonly Subscription[] } | null>(null);
  const [live, setLive] = useState("");
  const [disconnecting, setDisconnecting] = useState<Subscription | null>(null);
  const [useForError, setUseForError] = useState<string | null>(null);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()); }, 60_000);
    return () => { clearInterval(timer); };
  }, []);

  const switchQueryKey = trpc.models.subscriptions.get.queryKey();
  const refreshAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.claude.list.queryKey() }),
      queryClient.invalidateQueries({ queryKey: switchQueryKey }),
    ]);
  };

  const saveSwitch = useMutation(
    trpc.models.subscriptions.set.mutationOptions({
      onSuccess: async (answer) => {
        queryClient.setQueryData(switchQueryKey, (old) => (old === undefined ? old : { ...old, on: answer.on, runningTasks: answer.runningTasks }));
        setAskingOff(false);
        await refreshAll();
      },
    }),
  );

  const rename = useMutation(trpc.claude.rename.mutationOptions({ onSettled: refreshAll }));
  const saveReorder = useMutation(trpc.claude.reorder.mutationOptions({ onSettled: async () => { await refreshAll(); setReorder(null); } }));
  const saveUseForMut = useMutation(trpc.claude.useFor.mutationOptions({ onSettled: refreshAll }));
  const disconnect = useMutation(trpc.claude.disconnect.confirm.mutationOptions({ onSettled: refreshAll }));
  const preview = useQuery(trpc.claude.disconnect.preview.queryOptions(disconnecting === null ? skipToken : { subscriptionId: disconnecting.id }));

  const subscriptions = list?.subscriptions ?? [];
  const shown = reorder?.order ?? subscriptions;
  const several = subscriptions.length > 1;
  const switchOn = saveSwitch.isPending ? saveSwitch.variables.on : (view?.on ?? true);

  const saveName = () => {
    if (editing === null) return;
    const name = nameDraft(editing.value);
    if (name === null) return;
    rename.mutate({ subscriptionId: editing.id, name }, { onSuccess: () => { setEditing(null); } });
  };

  const saveOrder = (next: readonly Subscription[], name: string) => {
    saveReorder.mutate({ subscriptionIds: next.map((subscription) => subscription.id) }, { onSuccess: () => { setLive(t("claude.row.saved", { name })); } });
  };

  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, id: ClaudeSubscriptionId) => {
    if (saveReorder.isPending) return;
    const step = reorderKey(reorder ?? { order: subscriptions, lifted: null }, event.key, id);
    if (step === null) return;
    event.preventDefault();
    setReorder(step.state.lifted === null && step.save === null ? null : step.state);
    if (step.live !== null) setLive(step.live);
    if (step.save !== null) saveOrder(step.save, step.save[0]?.name ?? "");
    requestAnimationFrame(() => { handles.current.get(id)?.focus(); });
  };

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, id: ClaudeSubscriptionId) => {
    if (!several || saveReorder.isPending || (reorder?.lifted ?? null) !== null) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging({ id, original: subscriptions });
    setReorder({ order: subscriptions, lifted: null });
  };

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (dragging === null || rowsRef.current === null || reorder === null) return;
    const rows = [...rowsRef.current.querySelectorAll<HTMLElement>("[data-claude-row]")];
    const target = rows.findIndex((row) => {
      const box = row.getBoundingClientRect();
      return event.clientY >= box.top && event.clientY < box.bottom;
    });
    if (target >= 0) setReorder({ order: draggedTo(reorder.order, dragging.id, target), lifted: null });
  };

  const onPointerUp = () => {
    if (dragging === null) return;
    const next = reorder?.order ?? dragging.original;
    const changed = next.some((item, i) => item.id !== dragging.original[i]?.id);
    setDragging(null);
    if (changed) saveOrder(next, next[0]?.name ?? "");
    else setReorder(null);
  };

  const moveStep = (id: ClaudeSubscriptionId, step: -1 | 1) => {
    const next = movedOneStep(subscriptions, id, step);
    if (next === null) return;
    setReorder({ order: next, lifted: null });
    const index = next.findIndex((subscription) => subscription.id === id);
    const moved = next[index];
    if (moved !== undefined) setLive(t("claude.row.moved", { name: moved.name, position: index + 1, count: next.length }));
    saveOrder(next, next[0]?.name ?? "");
  };

  const projectOptions = (projects.data ?? []).map((project) => ({ id: project.id, name: project.name }));
  const saveUseFor = (subscription: Subscription, choice: UseForChoice) => {
    setUseForError(null);
    const chosen = choice.kind === "all-projects" ? null : (projects.data ?? []).filter((project) => choice.projectIds.includes(project.id)).map((project) => project.id);
    saveUseForMut.mutate(
      { subscriptionId: subscription.id, useFor: chosen === null ? { kind: "all-projects" } : { kind: "chosen-projects", projectIds: chosen } },
      { onError: (error) => { setUseForError(errorText(error)); } },
    );
  };

  const connectedLine = (() => {
    if (justConnected === null) return null;
    const index = subscriptions.findIndex((subscription) => subscription.id === justConnected.id);
    const one = subscriptions[index];
    if (one === undefined) return null;
    if (justConnected.renewed) return t("claude.naming.renewed", { name: one.name });
    const before = index > 0 ? subscriptions[index - 1] : undefined;
    const who = one.email ?? one.name;
    return before === undefined ? t("claude.naming.connected", { email: who }) : t("claude.naming.connectedAfter", { email: who, name: before.name });
  })();

  const waiting = list === undefined ? null : allLimited(list);
  const off = list !== undefined && !list.switchOn;

  return (
    <Section
      title={t("models.subscriptions.title")}
      count={subscriptions.length}
      note={t("models.subscriptions.note")}
      end={
        <Button
          size="sm"
          onClick={() => { onClearConnected(); onConnect({ renews: null }); }}
          data-action="connect-org-claude"
          className="h-[26px] px-2.5 text-[12.5px]"
        >
          <PlusIcon aria-hidden className="size-3.5" />
          {subscriptions.length > 0 ? t("models.directory.addAnother") : t("models.directory.connect")}
        </Button>
      }
      className="mt-7"
    >
      {view === undefined ? (
        <Skeleton className="h-[92px] w-full" />
      ) : (
        <SubscriptionsSetting
          view={view}
          on={switchOn}
          pending={saveSwitch.isPending}
          switchRef={switchRef}
          onSelect={onSelectOverview}
          onCheckedChange={(next) => {
            if (switchMove(next) === "ask") {
              setAskingOff(true);
              void queryClient.invalidateQueries({ queryKey: switchQueryKey });
            } else {
              saveSwitch.mutate({ on: true });
            }
          }}
        />
      )}
      {saveSwitch.error === null || askingOff ? null : <p role="alert" className="mt-2 text-sm text-red">{errorText(saveSwitch.error)}</p>}
      {listError === null ? null : <p role="alert" className="mt-2 text-sm text-red">{listError}</p>}

      {listLoading ? (
        <div className="mt-3"><SkeletonRows rows={2} height="h-[88px]" /></div>
      ) : subscriptions.length > 0 && list !== undefined ? (
        <div className="mt-3">
          {several ? <p className="mb-1.5 text-sm text-muted">{t("claude.list.order")}</p> : null}
          {connectedLine === null ? null : <ConnectedLine>{connectedLine}</ConnectedLine>}
          <p aria-live="polite" className="sr-only" data-testid="claude-live">{live}</p>
          <ul ref={rowsRef} aria-label={t("claude.list.label")} className="border-t border-line" data-testid="org-claude-subscriptions">
            {shown.map((subscription, index) => {
              const look = rowLookOf(subscription, list);
              const edit = editing?.id === subscription.id ? editing : null;
              const lifted = reorder?.lifted?.id === subscription.id || dragging?.id === subscription.id;
              return (
                <SubscriptionRow
                  key={subscription.id}
                  subscription={subscription}
                  look={look}
                  position={several ? index + 1 : null}
                  count={shown.length}
                  meters={metersOf(subscription, now)}
                  asOf={asOfText(subscription, now)}
                  note={rowNote(subscription, look, subscriptions, now)}
                  unnamed={isUnnamed(subscription)}
                  share={subscription.share === null ? null : { turns: subscription.share.turns, tokens: formatTokens(subscription.share.tokens) }}
                  now={now}
                  handle={
                    several
                      ? {
                          ref: (element) => { if (element === null) handles.current.delete(subscription.id); else handles.current.set(subscription.id, element); },
                          lifted,
                          disabled: saveReorder.isPending,
                          onKeyDown: (event) => { onHandleKey(event, subscription.id); },
                          onPointerDown: (event) => { onPointerDown(event, subscription.id); },
                          onPointerMove,
                          onPointerUp,
                        }
                      : null
                  }
                  edit={
                    edit === null
                      ? null
                      : {
                          value: edit.value,
                          fresh: edit.fresh,
                          onChange: (next) => { setEditing({ ...edit, value: next }); },
                          onSave: saveName,
                          onCancel: () => { setEditing(null); rename.reset(); },
                          pending: rename.isPending,
                          error: nameDraft(edit.value) === null ? t("claude.row.nameInvalid") : rename.error === null ? null : errorText(rename.error),
                        }
                  }
                  useFor={
                    <UseForMenu
                      name={subscription.name}
                      useFor={subscription.useFor}
                      projects={projectOptions}
                      disabled={saveUseForMut.isPending}
                      onChange={(choice) => { saveUseFor(subscription, choice); }}
                    />
                  }
                  onRename={() => { rename.reset(); setEditing({ id: subscription.id, value: subscription.name, fresh: false }); }}
                  onDisconnect={() => { disconnect.reset(); setDisconnecting(subscription); }}
                  onRenew={() => { onClearConnected(); onConnect({ renews: subscription.id, renewName: subscription.name }); }}
                  onMove={(step) => { moveStep(subscription.id, step); }}
                />
              );
            })}
          </ul>
          {useForError === null ? null : <p role="alert" className="mt-2 text-sm text-red">{useForError}</p>}
          {saveReorder.error === null ? null : <p role="alert" className="mt-2 text-sm text-red">{errorText(saveReorder.error)}</p>}
          {waiting === null ? null : (
            <ListNote kind="wait">{t("claude.note.allLimited", { time: whenText(waiting.until, now), name: waiting.name })}</ListNote>
          )}
          {off ? <ListNote kind="off">{t("claude.note.off", { organization: list.organizationName })}</ListNote> : null}
        </div>
      ) : null}

      <AlertDialog open={askingOff} onOpenChange={(open) => { if (!open && !saveSwitch.isPending) setAskingOff(false); }}>
        <AlertDialogContent
          title={t("models.subscriptions.confirmTitle")}
          body={<span data-testid="claude-subscriptions-confirm">{turnOffBody(view?.profilesPaid ?? 0, view?.runningTasks ?? 0)}</span>}
          cancel={t("models.subscriptions.cancel")}
          action={t("models.subscriptions.confirm")}
          onAction={() => { saveSwitch.mutate({ on: false }); }}
          pending={{ busy: saveSwitch.isPending, label: t("models.subscriptions.turningOff"), error: saveSwitch.error === null ? null : errorText(saveSwitch.error) }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            switchRef.current?.focus();
          }}
        />
      </AlertDialog>

      <AlertDialog open={disconnecting !== null} onOpenChange={(open) => { if (!open) setDisconnecting(null); }}>
        {disconnecting === null ? null : (
          <AlertDialogContent
            title={disconnectTitle(disconnecting, subscriptions.length)}
            body={<DisconnectBodyFor tasks={preview.data?.tasks ?? []} loading={preview.isPending} now={now} />}
            cancel={t("claude.disconnect.keep")}
            action={t("claude.disconnect.confirm")}
            pending={{ busy: disconnect.isPending, label: t("claude.disconnect.busy"), error: disconnect.error === null ? null : errorText(disconnect.error) }}
            onAction={() => {
              disconnect.mutate({ subscriptionId: disconnecting.id }, { onSuccess: () => { setDisconnecting(null); onClearConnected(); } });
            }}
          />
        )}
      </AlertDialog>
    </Section>
  );
};
