"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

import { PageFrame } from "@/components/shell/page-frame";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { SkeletonRows } from "@/components/ui/skeleton";
import { errorText } from "@/lib/errors";
import { formatTokens } from "@/lib/format";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { ClaudeHeading, ClaudePanel, ConnectFoot, ConnectSteps, ConnectedLine, DisconnectBody, ListFoot, ListNote, SubscriptionRow, UseForMenu } from "./claude-account";
import type { ConnectProps, ConnectStage, UseForChoice } from "./claude-account";
import {
  allLimited,
  asOfText,
  clockOf,
  disconnectLine,
  disconnectTitle,
  draggedTo,
  eyebrowOf,
  isUnnamed,
  metersOf,
  movedOneStep,
  nameDraft,
  reorderKey,
  rowLookOf,
  rowNote,
  whenText,
} from "./claude-words";
import type { ClaudeSubscriptionId, DisconnectTask, ReorderState, Subscription } from "./claude-words";

// Account › Claude wired (milestone 12, F-018; ticket 14): `claude.list` in the member's order, each
// row's rename, Use for, reorder (drag, keyboard, the phone's menu) and Disconnect; connecting by
// Sign in with Claude or a pasted token, and renewing one. The code and the token live only in the
// field, which clears on each send: nothing stores them, and no answer carries one back.

type Connecting = { readonly purpose: ConnectProps["purpose"]; readonly stage: ConnectStage; readonly renews: ClaudeSubscriptionId | null };
type Editing = { readonly id: ClaudeSubscriptionId; readonly value: string; readonly fresh: boolean };
type Connected = { readonly id: ClaudeSubscriptionId; readonly renewed: boolean };

export const ClaudeAccountView = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const list = useQuery(trpc.claude.list.queryOptions());
  const projects = useQuery(trpc.projects.list.queryOptions());
  const subscriptions = list.data?.subscriptions ?? [];
  const profiles = useQuery({ ...trpc.agentProfiles.list.queryOptions(), enabled: list.data !== undefined && subscriptions.length === 0 });

  const [connecting, setConnecting] = useState<Connecting | null>(null);
  const [value, setValue] = useState("");
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connected, setConnected] = useState<Connected | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [reorder, setReorder] = useState<ReorderState | null>(null);
  const [dragging, setDragging] = useState<{ readonly id: ClaudeSubscriptionId; readonly original: readonly Subscription[] } | null>(null);
  const [live, setLive] = useState("");
  const [disconnecting, setDisconnecting] = useState<Subscription | null>(null);
  const [useForError, setUseForError] = useState<string | null>(null);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const rowsRef = useRef<HTMLUListElement>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.claude.list.queryKey() });
  const start = useMutation(trpc.claude.signIn.start.mutationOptions());
  const finish = useMutation(trpc.claude.signIn.finish.mutationOptions());
  const paste = useMutation(trpc.claude.paste.mutationOptions());
  const rename = useMutation(trpc.claude.rename.mutationOptions({ onSettled: refresh }));
  const save = useMutation(trpc.claude.reorder.mutationOptions({ onSettled: async () => { await refresh(); setReorder(null); } }));
  const useFor = useMutation(trpc.claude.useFor.mutationOptions({ onSettled: refresh }));
  const disconnect = useMutation(trpc.claude.disconnect.confirm.mutationOptions({ onSettled: refresh }));
  const preview = useQuery(trpc.claude.disconnect.preview.queryOptions(disconnecting === null ? skipToken : { subscriptionId: disconnecting.id }));

  // The figures change only while a task runs; a minute's tick keeps "As of" and the resets' days right.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()); }, 60_000);
    return () => { clearInterval(timer); };
  }, []);

  const data = list.data;
  const shown = reorder?.order ?? subscriptions;
  const several = subscriptions.length > 1;
  const flow: Connecting | null = connecting ?? (data !== undefined && subscriptions.length === 0 ? { purpose: { kind: "first" }, stage: { kind: "sign-in" }, renews: null } : null);

  // ---- connecting ----
  const signIn = (purpose: ConnectProps["purpose"], renews: ClaudeSubscriptionId | null) => {
    setConnectError(null);
    // The tab opens on the click, so a popup blocker lets it through; it goes to claude.ai's page once core has made it.
    const tab = window.open("about:blank", "_blank");
    if (tab !== null) tab.opener = null;
    start.mutate(
      { renews },
      {
        onSuccess: (started) => {
          tab?.location.replace(started.url);
          setValue("");
          setConnecting({ purpose, stage: { kind: "code", startedAt: Date.now(), url: started.url }, renews });
        },
        onError: (error) => {
          tab?.close();
          setConnecting({ purpose, stage: { kind: "sign-in" }, renews });
          setConnectError(errorText(error));
        },
      },
    );
  };
  const finished = (id: ClaudeSubscriptionId, renewed: boolean) => {
    setConnecting(null);
    setConnectError(null);
    setConnected({ id, renewed });
    void refresh().then(() => {
      if (renewed) return;
      const fresh = queryClient.getQueryData(trpc.claude.list.queryKey())?.subscriptions.find((subscription) => subscription.id === id);
      if (fresh !== undefined) setEditing({ id, value: fresh.name, fresh: true });
    });
  };
  const connect = () => {
    if (flow === null) return;
    const sent = value;
    // The field clears on each send: the code or the token is in no state after this.
    setValue("");
    setConnectError(null);
    if (flow.stage.kind === "paste") {
      paste.mutate({ token: sent }, { onSuccess: (pasted) => { finished(pasted.subscriptionId, false); }, onError: (error) => { setConnectError(errorText(error)); } });
      return;
    }
    finish.mutate({ pasted: sent }, { onSuccess: (done) => { finished(done.subscriptionId, done.renewed); }, onError: (error) => { setConnectError(errorText(error)); } });
  };
  const restart = () => {
    setValue("");
    setConnectError(null);
    if (flow !== null) setConnecting({ ...flow, stage: { kind: "sign-in" } });
  };

  // ---- rename in place ----
  const saveName = () => {
    if (editing === null) return;
    const name = nameDraft(editing.value);
    if (name === null) return;
    rename.mutate({ subscriptionId: editing.id, name }, { onSuccess: () => { setEditing(null); } });
  };

  // ---- reorder ----
  const saveOrder = (next: readonly Subscription[], name: string) => {
    save.mutate({ subscriptionIds: next.map((subscription) => subscription.id) }, { onSuccess: () => { setLive(t("claude.row.saved", { name })); } });
  };
  const onHandleKey = (event: KeyboardEvent<HTMLButtonElement>, id: ClaudeSubscriptionId) => {
    if (save.isPending) return;
    const step = reorderKey(reorder ?? { order: subscriptions, lifted: null }, event.key, id);
    if (step === null) return;
    event.preventDefault();
    setReorder(step.state.lifted === null && step.save === null ? null : step.state);
    if (step.live !== null) setLive(step.live);
    if (step.save !== null) saveOrder(step.save, step.save[0]?.name ?? "");
    requestAnimationFrame(() => { handles.current.get(id)?.focus(); });
  };
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, id: ClaudeSubscriptionId) => {
    if (!several || save.isPending || (reorder?.lifted ?? null) !== null) return;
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

  // ---- Use for ----
  const projectOptions = (projects.data ?? []).map((project) => ({ id: project.id, name: project.name }));
  const saveUseFor = (subscription: Subscription, choice: UseForChoice) => {
    setUseForError(null);
    const chosen = choice.kind === "all-projects" ? null : (projects.data ?? []).filter((project) => choice.projectIds.includes(project.id)).map((project) => project.id);
    useFor.mutate(
      { subscriptionId: subscription.id, useFor: chosen === null ? { kind: "all-projects" } : { kind: "chosen-projects", projectIds: chosen } },
      { onError: (error) => { setUseForError(errorText(error)); } },
    );
  };

  // ---- the words above the list, right after connecting ----
  const justConnected = (() => {
    if (connected === null) return null;
    const index = subscriptions.findIndex((subscription) => subscription.id === connected.id);
    const one = subscriptions[index];
    if (one === undefined) return null;
    if (connected.renewed) return t("claude.naming.renewed", { name: one.name });
    const before = index > 0 ? subscriptions[index - 1] : undefined;
    const who = one.email ?? one.name;
    return before === undefined ? t("claude.naming.connected", { email: who }) : t("claude.naming.connectedAfter", { email: who, name: before.name });
  })();

  const waiting = data === undefined ? null : allLimited(data);
  const off = data !== undefined && !data.switchOn;
  const connectSteps =
    flow === null ? null : (
      <ConnectSteps
        purpose={flow.purpose}
        stage={flow.stage}
        startedAt={flow.stage.kind === "code" ? clockOf(flow.stage.startedAt) : null}
        value={value}
        onValue={setValue}
        onSignIn={() => { signIn(flow.purpose, flow.renews); }}
        signingIn={start.isPending}
        onConnect={connect}
        connecting={finish.isPending || paste.isPending}
        onPaste={() => { setConnectError(null); setValue(""); setConnecting({ ...flow, stage: { kind: "paste" } }); }}
        onSignInInstead={() => { setConnectError(null); setValue(""); setConnecting({ ...flow, stage: { kind: "sign-in" } }); }}
        onStartAgain={restart}
        onCancel={subscriptions.length === 0 ? null : () => { setConnecting(null); setValue(""); setConnectError(null); }}
        error={connectError}
      />
    );

  return (
    <PageFrame
      crumbs={[{ label: t("shell.account"), href: "/account" }, { label: t("shell.claude") }]}
      properties={
        data === undefined ? undefined : (
          <ClaudePanel
            connected={subscriptions.length > 0}
            several={several}
            organization={data.organizationName}
            profiles={(profiles.data ?? []).filter((profile) => profile.paidBy === "member-subscription").map((profile) => profile.name)}
          />
        )
      }
    >
      <ClaudeHeading eyebrow={eyebrowOf(subscriptions, now)} lede={several ? t("claude.ledeSeveral") : t("claude.ledeOne")} />
      {list.isPending ? <div className="mt-6"><SkeletonRows rows={3} height="h-[120px]" /></div> : null}
      {list.error === null ? null : <p role="alert" className="mt-4 text-sm text-red">{errorText(list.error)}</p>}
      {data !== undefined && subscriptions.length === 0 ? (
        <>
          {off ? <ListNote kind="off">{t("claude.note.off", { organization: data.organizationName })}</ListNote> : null}
          {connectSteps}
          <ConnectFoot codeStep={flow?.stage.kind === "code"} />
        </>
      ) : null}
      {data !== undefined && subscriptions.length > 0 ? (
        <section className="mt-[26px] max-sm:mt-3">
          <div className="mb-1.5 flex h-[30px] items-center gap-2">
            <h2 className="text-body font-semibold">{t("claude.list.title")}</h2>
            <span className="font-mono text-[12.5px] text-faint max-sm:hidden">{subscriptions.length}</span>
            {several ? <span className="ml-1.5 truncate text-sm text-muted">{t("claude.list.order")}</span> : null}
          </div>
          {justConnected === null ? null : <ConnectedLine>{justConnected}</ConnectedLine>}
          <p aria-live="polite" className="sr-only" data-testid="claude-live">{live}</p>
          <ul ref={rowsRef} aria-label={t("claude.list.label")} className="border-t border-line" data-testid="claude-subscriptions">
            {shown.map((subscription, index) => {
              const look = rowLookOf(subscription, data);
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
                          disabled: save.isPending,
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
                      disabled={useFor.isPending}
                      onChange={(choice) => { saveUseFor(subscription, choice); }}
                    />
                  }
                  onRename={() => { rename.reset(); setEditing({ id: subscription.id, value: subscription.name, fresh: false }); }}
                  onDisconnect={() => { disconnect.reset(); setDisconnecting(subscription); }}
                  onRenew={() => { signIn({ kind: "renew", name: subscription.name }, subscription.id); }}
                  onMove={(step) => { moveStep(subscription.id, step); }}
                />
              );
            })}
          </ul>
          {useForError === null ? null : <p role="alert" className="mt-2 text-sm text-red">{useForError}</p>}
          {save.error === null ? null : <p role="alert" className="mt-2 text-sm text-red">{errorText(save.error)}</p>}
          {waiting === null ? null : (
            <ListNote kind="wait">{t("claude.note.allLimited", { time: whenText(waiting.until, now), name: waiting.name })}</ListNote>
          )}
          {off ? <ListNote kind="off">{t("claude.note.off", { organization: data.organizationName })}</ListNote> : null}
          {connectSteps}
          <ListFoot several={several} adding={flow !== null} onAdd={() => { setConnected(null); setConnecting({ purpose: { kind: "another" }, stage: { kind: "sign-in" }, renews: null }); }} />
        </section>
      ) : null}
      <AlertDialog open={disconnecting !== null} onOpenChange={(open) => { if (!open) setDisconnecting(null); }}>
        {disconnecting === null ? null : (
          <AlertDialogContent
            title={disconnectTitle(disconnecting, subscriptions.length)}
            body={<DisconnectBodyFor tasks={preview.data?.tasks ?? []} loading={preview.isPending} now={now} />}
            cancel={t("claude.disconnect.keep")}
            action={t("claude.disconnect.confirm")}
            pending={{ busy: disconnect.isPending, label: t("claude.disconnect.busy"), error: disconnect.error === null ? null : errorText(disconnect.error) }}
            onAction={() => {
              disconnect.mutate({ subscriptionId: disconnecting.id }, { onSuccess: () => { setDisconnecting(null); setConnected(null); } });
            }}
          />
        )}
      </AlertDialog>
    </PageFrame>
  );
};

const DisconnectBodyFor = ({ tasks, loading, now }: { readonly tasks: readonly DisconnectTask[]; readonly loading: boolean; readonly now: number }) => (
  <DisconnectBody lines={tasks.map((task) => disconnectLine(task, now))} loading={loading} />
);
