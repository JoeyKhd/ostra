import { randomUUID } from "node:crypto";

import { claudeConnectWords, duplicateAccountWords } from "@ostra/domain";
import { claudeSubscriptionIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { settingsRows, placeOf } from "@/components/shell/places";
import { formatTokens } from "@/lib/format";

import { ClaudePanel, ConnectSteps, DisconnectBody, ListFoot, ShareLine, SubscriptionRow, UseForMenu } from "./claude-account";
import type { ConnectProps, NameEdit, SubscriptionRowProps } from "./claude-account";
import {
  allLimited,
  asOfText,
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
} from "./claude-words";
import type { ClaudeList, DisconnectTask, ReorderState, Subscription } from "./claude-words";

// F-018 (milestone 12, ticket 14): Account › Claude, the member's own Claude subscriptions, drawn
// from `claude.list`'s shape with every part the page shows: the rows and their states, meters and
// share; the order and its keyboard, drag and phone moves; connecting both ways; Disconnect's
// dialog; Renew and an ended sign-in. Times are in UTC here; the page uses the member's own zone.

const UTC = "UTC";
/** Thursday 10 December 2026, 14:40 UTC. */
const NOW = Date.UTC(2026, 11, 10, 14, 40);
const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour, minute);
const noop = () => undefined;

const calculator = projectIdSchema.parse(randomUUID());
const billing = projectIdSchema.parse(randomUUID());

const subscription = (name: string, email: string | null, overrides: Partial<Subscription> = {}): Subscription => ({
  id: claudeSubscriptionIdSchema.parse(randomUUID()),
  name,
  method: email === null ? "pasted" : "sign-in",
  email,
  plan: null,
  connectedAt: at(9, 10),
  expiresAt: Date.UTC(2027, 11, 9),
  state: { kind: "ready" },
  useFor: { kind: "all-projects" },
  figures: {
    fiveHour: { used: 0.62, resetAt: at(10, 15, 40) },
    sevenDay: { used: 0.38, resetAt: at(14, 9) },
    status: "allowed",
    overageInUse: false,
    at: at(10, 14, 32),
  },
  limit: null,
  share: { since: at(7, 9), turns: 26, tokens: 1_970_000, tasks: 4, top: [] },
  ...overrides,
});

const listOf = (subscriptions: readonly Subscription[], overrides: Partial<ClaudeList> = {}): ClaudeList => ({
  subscriptions: [...subscriptions],
  switchOn: true,
  organizationName: "Acme Corp",
  ...overrides,
});

const rowProps = (one: Subscription, list: ClaudeList, overrides: Partial<SubscriptionRowProps> = {}): SubscriptionRowProps => {
  const look = rowLookOf(one, list);
  const index = list.subscriptions.indexOf(one);
  return {
    subscription: one,
    look,
    position: list.subscriptions.length > 1 ? index + 1 : null,
    count: list.subscriptions.length,
    meters: metersOf(one, NOW, UTC),
    asOf: asOfText(one, NOW, UTC),
    note: rowNote(one, look, list.subscriptions, NOW, UTC),
    unnamed: isUnnamed(one),
    share: one.share === null ? null : { turns: one.share.turns, tokens: formatTokens(one.share.tokens) },
    now: NOW,
    timeZone: UTC,
    handle: list.subscriptions.length > 1 ? { ref: noop, lifted: false, disabled: false, onKeyDown: noop, onPointerDown: noop, onPointerMove: noop, onPointerUp: noop } : null,
    edit: null,
    useFor: <UseForMenu name={one.name} useFor={one.useFor} projects={[]} onChange={noop} disabled={false} />,
    onRename: noop,
    onDisconnect: noop,
    onRenew: noop,
    onMove: noop,
    ...overrides,
  };
};

const row = (one: Subscription, list: ClaudeList, overrides: Partial<SubscriptionRowProps> = {}): string => renderToStaticMarkup(<SubscriptionRow {...rowProps(one, list, overrides)} />);
/** The page's words with the markup taken out, so a phrase reads as a person reads it. */
const words = (html: string): string =>
  html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([.,])/g, "$1");

const connectProps = (overrides: Partial<ConnectProps> = {}): ConnectProps => ({
  purpose: { kind: "first" },
  stage: { kind: "sign-in" },
  startedAt: null,
  value: "",
  onValue: noop,
  onSignIn: noop,
  signingIn: false,
  onConnect: noop,
  connecting: false,
  onPaste: noop,
  onSignInInstead: noop,
  onStartAgain: noop,
  onCancel: null,
  error: null,
  ...overrides,
});

const work = subscription("Work", "sam.rivera@acme.dev");
const personal = subscription("Personal", "sam.rivera@mail.example", {
  figures: { fiveHour: { used: 0.18, resetAt: at(10, 17, 10) }, sevenDay: { used: 0.22, resetAt: at(11, 18) }, status: "allowed", overageInUse: false, at: at(10, 12, 40) },
  share: { since: at(4, 18), turns: 6, tokens: 410_000, tasks: 2, top: [] },
});
const three = listOf([subscription("Northwind", "sam@northwind.example", { useFor: { kind: "chosen-projects", projects: [{ id: billing, name: "billing-platform" }] } }), work, personal]);

describe("Account › Claude: connecting (F-018/c6)", () => {
  it("F-018/c6: both ways to connect: Sign in with Claude in a new tab, then the code; or a pasted token", () => {
    const first = words(renderToStaticMarkup(<ConnectSteps {...connectProps()} />));
    expect(first).toContain("Connect your subscription");
    expect(first).toContain("1 of 2");
    expect(first).toContain("Claude's sign-in opens in a new tab. ostra never sees your password.");
    expect(first).toContain("Sign in with Claude");
    expect(first).toContain("paste a token instead");
    expect(first).toContain("Paste the code Claude shows");
    expect(first).not.toContain("Approve ostra at claude.ai");

    const url = "https://claude.com/cai/oauth/authorize?code=true&state=s1";
    const code = renderToStaticMarkup(<ConnectSteps {...connectProps({ stage: { kind: "code", startedAt: NOW, url }, startedAt: "13:02" })} />);
    expect(words(code)).toContain("Started at 13:02 Start again");
    expect(words(code)).toContain("claude.ai's sign-in opened in a new tab at 13:02.");
    expect(words(code)).toContain("2 of 2");
    expect(words(code)).toContain("Approve ostra at claude.ai, then copy the code Claude shows. It works once.");
    expect(code).toContain(`href="${url.replaceAll("&", "&amp;")}"`);
    expect(code).toMatch(/target="_blank" rel="noopener noreferrer"/);
    expect(code).toContain('data-testid="claude-code-field"');
    expect(code).toMatch(/data-tick="done"/);

    const paste = renderToStaticMarkup(<ConnectSteps {...connectProps({ stage: { kind: "paste" } })} />);
    expect(words(paste)).toContain("Paste a token from claude setup-token");
    expect(words(paste)).toContain("It starts sk-ant-oat01-.");
    expect(words(paste)).toContain("Sign in with Claude instead");
    expect(paste).toMatch(/type="password"[^>]*data-testid="claude-token-field"/);
    // Nothing keeps the code or the token: the field shows only what the view passes, and it passes "" after a send.
    expect(paste).toContain('value=""');
  });

  it("F-018/c6: Connect another subscription: under the list, the same two steps, with Cancel", () => {
    const foot = words(renderToStaticMarkup(<ListFoot several onAdd={noop} adding={false} />));
    expect(foot).toContain("Connect another subscription");
    expect(foot).toContain("Sign in with another Claude account.");
    expect(foot).toContain("Tasks try them from the top, and move down at a limit. Drag a handle to change the order.");
    expect(renderToStaticMarkup(<ListFoot several onAdd={noop} adding />)).not.toContain('data-testid="claude-add"');

    const another = words(renderToStaticMarkup(<ConnectSteps {...connectProps({ purpose: { kind: "another" }, onCancel: noop })} />));
    expect(another).toContain("Connect another subscription");
    expect(another).toContain("Sign in with Claude");
    expect(another).toContain("Cancel");
    // The first one can't be cancelled: there's nothing else on the page.
    expect(words(renderToStaticMarkup(<ConnectSteps {...connectProps()} />))).not.toContain("Cancel");
  });

  it("F-018/c6: the duplicate account's words name the one already connected; a refused code says to sign in again", () => {
    expect(duplicateAccountWords("Work")).toBe("This Claude account is already connected as Work. To add another, sign out at claude.ai, then sign in with Claude again.");
    const duplicate = renderToStaticMarkup(<ConnectSteps {...connectProps({ stage: { kind: "code", startedAt: NOW, url: "https://claude.com/x" }, startedAt: "13:02", error: duplicateAccountWords("Work") })} />);
    expect(words(duplicate)).toContain("This Claude account is already connected as Work. To add another, sign out at claude.ai, then sign in with Claude again.");
    expect(duplicate).toContain('role="alert"');
    expect(duplicate).toMatch(/data-tick="failed"/);
    expect(duplicate).toContain('aria-invalid="true"');

    expect(claudeConnectWords["code-refused"]).toBe("Claude didn't accept the code: it was used already, or it expired. Sign in with Claude again for a new one.");
    const refused = words(renderToStaticMarkup(<ConnectSteps {...connectProps({ stage: { kind: "code", startedAt: NOW, url: "https://claude.com/x" }, error: claudeConnectWords["code-refused"] })} />));
    expect(refused).toContain("Claude didn't accept the code");
  });
});

describe("Account › Claude: the list (F-018/c7)", () => {
  it("F-018/c7: each row: its place, its name with a pencil, the email, the plan only when Claude names it, its state and Use for", () => {
    const html = row(work, three);
    const text = words(html);
    expect(text).toContain("Work");
    expect(html).toContain('aria-label="Rename"');
    expect(html).toContain("sam.rivera@acme.dev");
    expect(html).not.toContain('data-testid="claude-plan"');
    expect(html).toContain('data-state="ready"');
    expect(text).toContain("Ready");
    expect(text).toContain("Use for");
    expect(text).toContain("All projects");
    expect(text).toContain("Disconnect");
    expect(html).toContain('aria-label="Move Work"');
    expect(text).toMatch(/\b2\b/);

    const planned = row(subscription("Work", "sam.rivera@acme.dev", { plan: "Max 20x" }), three);
    expect(planned).toMatch(/data-testid="claude-plan"[^>]*>Max 20x</);

    // Until it's named, the email is its name, in mono, and the pencil says "Name it".
    const unnamed = subscription("sam.rivera@mail.example", "sam.rivera@mail.example");
    expect(isUnnamed(unnamed)).toBe(true);
    expect(isUnnamed(work)).toBe(false);
    const fresh = row(unnamed, listOf([work, unnamed]));
    expect(fresh).toContain('aria-label="Name it"');
    expect(words(fresh).match(/sam\.rivera@mail\.example/g)).toHaveLength(1);

    // A pasted token carries no account: the row says so.
    const pasted = words(row(subscription("Pasted token", null), listOf([work, subscription("Pasted token", null)])));
    expect(pasted).toContain("Pasted token");
    expect(pasted).toContain("no account shown");

    // Use for, chosen projects: the trigger names them.
    const northwind = three.subscriptions[0];
    expect(northwind).toBeDefined();
    if (northwind !== undefined) expect(words(row(northwind, three))).toContain("billing-platform");
    // The only one: no handle and no number, nothing to order.
    const solo = row(work, listOf([work]));
    expect(solo).not.toContain('data-testid="claude-handle"');
    expect(eyebrowOf([work], NOW, UTC)).toBe("Account · connected 9 Dec");
    expect(eyebrowOf(three.subscriptions, NOW, UTC)).toBe("Account · 3 subscriptions");
    expect(eyebrowOf([], NOW, UTC)).toBe("Account · not connected");
  });

  it("F-018/c7: renamed in place: the field with the name, Save, and a name of 1 to 40 characters", () => {
    const edit: NameEdit = { value: "Client seat", onChange: noop, onSave: noop, onCancel: noop, pending: false, error: null, fresh: false };
    const html = row(work, three, { edit });
    expect(html).toMatch(/data-testid="claude-name-field"[^>]*value="Client seat"|value="Client seat"[^>]*data-testid="claude-name-field"/);
    expect(words(html)).toContain("Save");
    expect(html).toContain('maxLength="40"');
    expect(nameDraft("  Client seat  ")).toBe("Client seat");
    expect(nameDraft("   ")).toBeNull();
    expect(nameDraft("x".repeat(41))).toBeNull();

    // Just connected: the field holds the email, and the help says what a name is for, in place of the meters.
    const justNow = subscription("sam.rivera@mail.example", "sam.rivera@mail.example", { figures: null, share: null });
    const naming = words(row(justNow, listOf([work, justNow]), { edit: { ...edit, value: "sam.rivera@mail.example", fresh: true } }));
    expect(naming).toContain("Usage shows after its first task.");
    expect(naming).toContain("Name it, such as Personal");
    expect(naming).toContain("Until then, it shows as its email.");
  });

  it("F-018/c7: reordering from the keyboard: Space lifts, ↓ moves, Space drops and saves; Escape puts it back", () => {
    const start: ReorderState = { order: three.subscriptions, lifted: null };
    const names = (state: ReorderState) => state.order.map((one) => one.name);
    const lifted = reorderKey(start, " ", work.id);
    expect(lifted?.live).toBe("Work lifted, at position 2 of 3. Press ↑ or ↓ to move it, then Space to drop it.");
    expect(lifted?.save).toBeNull();
    if (lifted === null) return;
    const moved = reorderKey(lifted.state, "ArrowDown", work.id);
    expect(moved?.live).toBe("Work moved to position 3 of 3.");
    if (moved === null) return;
    expect(names(moved.state)).toEqual(["Northwind", "Personal", "Work"]);
    // Past the end, nothing moves.
    expect(reorderKey(moved.state, "ArrowDown", work.id)?.state.order).toBe(moved.state.order);
    const dropped = reorderKey(moved.state, " ", work.id);
    expect(dropped?.live).toBe("Work dropped at position 3 of 3.");
    expect(dropped?.save?.map((one) => one.name)).toEqual(["Northwind", "Personal", "Work"]);

    const back = reorderKey(moved.state, "Escape", work.id);
    expect(back?.save).toBeNull();
    expect(back === null ? [] : names(back.state)).toEqual(["Northwind", "Work", "Personal"]);
    // A drop where it was lifted saves nothing.
    expect(reorderKey(lifted.state, " ", work.id)?.save).toBeNull();
    // Arrows do nothing until it's lifted.
    expect(reorderKey(start, "ArrowUp", work.id)).toBeNull();
  });

  it("F-018/c7: reordering by drag, and by the phone's Move up and Move down", () => {
    expect(draggedTo(three.subscriptions, personal.id, 0).map((one) => one.name)).toEqual(["Personal", "Northwind", "Work"]);
    expect(draggedTo(three.subscriptions, personal.id, 2)).toBe(three.subscriptions);
    expect(movedOneStep(three.subscriptions, work.id, -1)?.map((one) => one.name)).toEqual(["Work", "Northwind", "Personal"]);
    expect(movedOneStep(three.subscriptions, personal.id, 1)).toBeNull();
    // The phone's `⋯` holds the moves; the desktop's handle is a sortable button with its hint.
    const html = row(work, three);
    expect(html).toContain('aria-roledescription="sortable"');
    expect(html).toContain("Drag to change the order, or press Space, then ↑ or ↓.");
    expect(html).toContain('aria-label="More for Work"');
  });
});

describe("Account › Claude: the meters (F-018/c11)", () => {
  it("F-018/c11: each row's meters are that subscription's own figures with their time, and there's no Refresh", () => {
    const html = row(work, three);
    const text = words(html);
    expect(text).toContain("5-hour session");
    expect(text).toContain("62%");
    expect(text).toContain("resets 15:40");
    expect(text).toContain("This week");
    expect(text).toContain("38%");
    expect(text).toContain("resets Mon 14 Dec, 09:00");
    expect(text).toContain("As of 14:32");
    expect(html).toContain('aria-valuenow="62"');
    expect(text).not.toMatch(/refresh/i);

    // Personal's own figures, not Work's.
    const other = words(row(personal, three));
    expect(other).toContain("18%");
    expect(other).toContain("resets 17:10");
    expect(other).toContain("As of 12:40");
    expect(other).not.toContain("62%");

    // At the limit: full, and "Limit reached"; before any task, a line in place of the meters and no "As of".
    const full = subscription("Work", "sam.rivera@acme.dev", { state: { kind: "limited", until: at(10, 15, 40), window: "five_hour" }, figures: { fiveHour: { used: 1, resetAt: at(10, 15, 40) }, sevenDay: { used: 0.38, resetAt: at(14, 9) }, status: "rejected", overageInUse: false, at: at(10, 14, 32) } });
    const limited = words(row(full, listOf([full, personal])));
    expect(limited).toContain("At its limit until 15:40");
    expect(limited).toContain("Limit reached · resets 15:40");
    const none = row(subscription("Work", "sam.rivera@acme.dev", { figures: null }), three);
    expect(words(none)).toContain("Usage shows after its first task.");
    expect(none).not.toContain('data-testid="claude-as-of"');
    expect(metersOf(subscription("Work", "w@x.example", { figures: null }), NOW, UTC)).toBeNull();
  });

  it("F-018/c11: extra usage, every one at a limit, and turned off by the organization", () => {
    const extra = subscription("Work", "sam.rivera@acme.dev", { state: { kind: "limited", until: at(10, 15, 40), window: "five_hour" }, figures: { fiveHour: { used: 1, resetAt: at(10, 15, 40) }, sevenDay: { used: 0.64, resetAt: at(14, 9) }, status: "allowed", overageInUse: true, at: at(10, 14, 32) } });
    const text = words(row(extra, listOf([extra, personal])));
    expect(text).toContain("Using extra usage");
    expect(text).toContain("Past its 5-hour limit, Claude bills you for extra use on it, ostra's tasks included.");

    const a = subscription("Work", "w@acme.example", { state: { kind: "limited", until: at(10, 15, 40), window: "five_hour" } });
    const b = subscription("Personal", "p@mail.example", { state: { kind: "limited", until: at(10, 17, 10), window: "five_hour" } });
    expect(allLimited(listOf([a, b]))).toEqual({ until: at(10, 15, 40), name: "Work" });
    expect(allLimited(listOf([a, personal]))).toBeNull();
    const weekly = subscription("Work", "w@acme.example", { state: { kind: "limited", until: at(14, 9), window: "seven_day" } });
    expect(words(row(weekly, listOf([weekly, personal])))).toContain("At its weekly limit until Mon 14 Dec");

    const off = listOf([work, personal], { switchOn: false });
    const offRow = words(row(work, off));
    expect(offRow).toContain("Turned off by Acme Corp");
    expect(offRow).not.toContain("5-hour session");
    expect(offRow).not.toContain("Use for");
    expect(allLimited(listOf([a, b], { switchOn: false }))).toBeNull();
  });
});

describe("Account › Claude: ostra's share (F-018/c14)", () => {
  it("F-018/c14: ostra's share of each subscription's own week: its turns, the tokens on hover", () => {
    const html = row(work, three);
    expect(words(html)).toContain("ostra this week 26 turns");
    expect(html).toContain('title="1.97M tokens since this week&#x27;s window began"');
    expect(words(row(personal, three))).toContain("ostra this week 6 turns");
    expect(renderToStaticMarkup(<ShareLine share={null} />)).toBe("");
    // A cost never shows on a subscription's row.
    expect(html).not.toMatch(/\$\d/);
  });
});

describe("Account › Claude: Disconnect (F-018/c15)", () => {
  const task = (key: string, next: DisconnectTask["next"]): DisconnectTask => ({ taskId: taskIdSchema.parse(randomUUID()), projectId: calculator, title: "Search the history panel", key, next });

  it("F-018/c15: the dialog names each running task and where it goes next, and asks first", () => {
    const lines = [
      disconnectLine(task("CALC-204", { kind: "subscription", subscriptionId: personal.id, name: "Personal" }), NOW, UTC),
      disconnectLine(task("BIL-88", { kind: "wait", resetAt: at(10, 15, 40) }), NOW, UTC),
      disconnectLine(task("WEB-311", { kind: "none-left", reason: "none-connected" }), NOW, UTC),
    ];
    const html = renderToStaticMarkup(<DisconnectBody lines={lines} loading={false} />);
    const text = words(html);
    expect(text).toContain("ostra forgets this sign-in.");
    expect(text).toContain("CALC-204, running on it, moves to Personal from its next turn.");
    expect(text).toContain("BIL-88, running on it, waits until 15:40, when your next one resets.");
    expect(text).toContain("WEB-311, running on it, waits until you connect one again or reopen it on another profile.");
    expect(text).toContain("To end it at Claude too, revoke it at claude.ai");
    expect(html).toMatch(/href="https:\/\/claude\.ai[^"]*" target="_blank" rel="noopener noreferrer"/);
    expect(words(renderToStaticMarkup(<DisconnectBody lines={[]} loading={false} />))).toContain("No task of yours is running on it.");

    expect(disconnectTitle(work, 3)).toBe("Disconnect Work?");
    expect(disconnectTitle(work, 1)).toBe("Disconnect your last Claude subscription?");
    // The row's Disconnect is a plain button that opens the dialog: nothing is deleted from the row itself.
    expect(row(work, three)).toMatch(/<button[^>]*data-testid="claude-disconnect"/);
  });
});

describe("Account › Claude: a sign-in's end (F-018/c16)", () => {
  it("F-018/c16: an ending row shows Renew; an ended row makes Sign in with Claude its action and says where tasks go", () => {
    const ending = subscription("Work", "sam.rivera@acme.dev", { state: { kind: "ending", endsAt: at(23, 10) } });
    const endingHtml = row(ending, listOf([ending, personal]));
    expect(words(endingHtml)).toContain("Sign-in ends 23 Dec");
    expect(endingHtml).toContain('data-testid="claude-renew"');
    expect(words(endingHtml)).toContain("Work's sign-in ends on 23 Dec. Renew it to keep using it; tasks use it as before until then.");
    expect(endingHtml).not.toContain('data-testid="claude-sign-in-again"');

    const ended = subscription("Work", "sam.rivera@acme.dev", { state: { kind: "ended", reason: "expired", endedAt: at(9, 10) } });
    const endedHtml = row(ended, listOf([ended, personal]));
    expect(words(endedHtml)).toContain("Sign-in ended 9 Dec");
    expect(endedHtml).toMatch(/<button[^>]*data-testid="claude-sign-in-again"/);
    expect(endedHtml).toMatch(/bg-primary[^"]*"[^>]*data-testid="claude-sign-in-again"|data-testid="claude-sign-in-again"[^>]*bg-primary/);
    expect(words(endedHtml)).toContain("Its sign-in ended on 9 Dec. Tasks skip Work and use Personal until you sign in again.");
    expect(endedHtml).not.toContain('data-testid="claude-meters"');
    expect(words(row(ended, listOf([ended])))).toContain("Its sign-in ended on 9 Dec. Your Claude Code tasks can't use it until you sign in again.");
  });
});

describe("Account › Claude: the page's place and panel", () => {
  it("F-018/c7: Claude subscriptions live under Organization › Models and /account/claude maps there", () => {
    expect(settingsRows.map((entry) => entry.id)).toEqual(["account", "notifications", "slack", "device"]);
    expect(placeOf("/account/claude")).toEqual({ space: "organization", row: "models" });
  });

  it("F-018/c11: the panel says who sees what, and keeps how a sign-in is kept under a folded Details", () => {
    const connected = words(renderToStaticMarkup(<ClaudePanel connected several organization="Acme Corp" profiles={[]} />));
    expect(connected).toContain("How a task picks one");
    expect(connected).toContain("Only you see this page: your limits, and your subscriptions' names and accounts.");
    expect(connected).toContain("Admins see how much ostra used, never your limits or your sign-in.");
    expect(connected).toContain("Details");
    const notYet = words(renderToStaticMarkup(<ClaudePanel connected={false} several={false} organization="Acme Corp" profiles={["Claude Code", "Claude Code · plan first"]} />));
    expect(notYet).toContain("At Acme Corp, the profiles Claude Code and Claude Code · plan first run on each member's own Claude subscription.");
    expect(notYet).toContain("What ostra sees");
    expect(notYet).not.toContain("How a task picks one");
  });
});
