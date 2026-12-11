import { randomUUID } from "node:crypto";

import { agentProfileIdSchema, claudeSubscriptionIdSchema } from "@ostra/protocol";
import { DropdownMenu as Menu } from "radix-ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { startFacts } from "@/components/agent-profiles/profile-picker";
import type { StartProfile } from "@/components/agent-profiles/profile-picker";
import { KeyRow } from "@/components/tasks/no-key";

import { ClaudeLineNote, NewTaskPaidByFoot, PaidByMenuBody, PaidByPicker, SubscriptionPaidByRow } from "./claude-line";
import { lineBlocks, nextPaidText, orderText, pinToSend } from "./claude-line-words";
import type { ClaudeLine, LineSubscription, ReadyLine } from "./claude-line-words";

// F-018 (milestone 12, ticket 15): New task's Claude line, Paid by in the box and the panel, and
// the profile menu's facts, drawn from `newTask.claudeLine`'s shape. Times are in UTC here; the
// page uses the member's own zone.

const UTC = "UTC";
/** Thursday 10 December 2026, 14:40 UTC. */
const NOW = Date.UTC(2026, 11, 10, 14, 40);
const at = (day: number, hour: number, minute = 0) => Date.UTC(2026, 11, day, hour, minute);
const noop = () => undefined;

/** The text a reader gets: tags dropped, spaces folded. */
const words = (html: string): string =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .replace(/ ([.,:])/g, "$1")
    .trim();

const sub = (name: string, used: number | null, overrides: Partial<LineSubscription> = {}): LineSubscription => ({
  id: claudeSubscriptionIdSchema.parse(randomUUID()),
  name,
  nearer: used === null ? null : { window: "five_hour", used, resetAt: at(10, 15, 40) },
  limit: null,
  ...overrides,
});

const work = sub("Work", 0.62);
const personal = sub("Personal", 0.18, { nearer: { window: "five_hour", used: 0.18, resetAt: at(10, 17, 10) } });

const ready = (overrides: Partial<ReadyLine> = {}): ReadyLine => ({
  state: "ready",
  projectName: "calculator",
  allowed: [work, personal],
  notAllowed: ["Northwind"],
  showPaidBy: true,
  pin: null,
  starts: { kind: "now", on: work.id, nearlyUsed: false, amber: false, next: personal.id, passed: [] },
  ...overrides,
});

const one = (subscription: LineSubscription, starts: ReadyLine["starts"]): ReadyLine =>
  ready({ allowed: [subscription], notAllowed: [], showPaidBy: false, starts });

const unavailable = (reason: Extract<ClaudeLine, { readonly state: "unavailable" }>["reason"], endedAt: number | null = null): ClaudeLine => ({
  state: "unavailable",
  reason,
  organizationName: "Acme Corp",
  projectName: "mobile-app",
  endedAt,
});

const lineHtml = (line: ClaudeLine): string => renderToStaticMarkup(<ClaudeLineNote id="line" line={line} now={NOW} timeZone={UTC} />);
const lineText = (line: ClaudeLine): string => words(lineHtml(line));

/** The menu as it opens: its content rendered in place (no portal), so the static render holds it. */
const menuHtml = (line: ReadyLine): string =>
  renderToStaticMarkup(
    <Menu.Root open modal={false}>
      <Menu.Trigger />
      <Menu.Content>
        <PaidByMenuBody allowed={line.allowed} pin={line.pin} onPick={noop} now={NOW} timeZone={UTC} foot={<NewTaskPaidByFoot line={line} />} />
      </Menu.Content>
    </Menu.Root>,
  );

describe("why a start can't happen (F-018/c9, c16)", () => {
  it("F-018/c9: none connected, none allowed and ended say why and dim Start task; a key-paid profile shows no line", () => {
    const none = lineHtml(unavailable("none-connected"));
    expect(words(none)).toBe("Connect a Claude subscription in Organization › Models to use this profile. Connect it →");
    expect(none).toContain('href="/organization/models"');
    expect(lineText(unavailable("none-for-project"))).toBe("None of this organization's Claude subscriptions is used for mobile-app. Choose one in Organization › Models →");
    expect(lineText(unavailable("switch-off"))).toBe("Acme Corp turned Claude subscriptions off. Pick a profile paid by a key.");
    expect(lineText(unavailable("all-ended", at(9, 8)))).toBe("The organization's Claude sign-in ended on 9 Dec. Sign in again in Organization › Models. Renew it →");
    // Each of them dims Start task, as a missing key does; a line that can pay never does.
    for (const reason of ["none-connected", "none-for-project", "switch-off", "all-ended"] as const) {
      expect(lineBlocks(unavailable(reason))).toBe(true);
    }
    expect(lineBlocks(ready())).toBe(false);
    expect(lineBlocks(one(work, { kind: "later", on: work.id, resetAt: at(10, 15, 40), window: "five_hour", automaticNow: null }))).toBe(false);
    // A key's profile: no line, and the panel's Paid by names its key.
    expect(lineHtml({ state: "key" })).toBe("");
    expect(lineBlocks({ state: "key" })).toBe(false);
    expect(lineBlocks(undefined)).toBe(false);
    const key = renderToStaticMarkup(<KeyRow providerName="Anthropic" projectName="calculator" />);
    expect(words(key)).toBe("Paid by Anthropic · key");
    expect(words(renderToStaticMarkup(<KeyRow providerName={null} projectName="calculator" />))).toBe("Paid by None in calculator");
  });

  it("F-018/c16: an ended sign-in's line says when, and links to Organization › Models to renew, when no other allowed subscription can pay", () => {
    const html = lineHtml(unavailable("all-ended", at(9, 8)));
    expect(html).toContain('data-testid="claude-line-link"');
    expect(html).toMatch(/href="\/organization\/models"[^>]*>Renew it →</);
    expect(lineText(unavailable("all-ended"))).toBe("The organization's Claude sign-in ended. Sign in again in Organization › Models. Renew it →");
    // Another one that can pay: the line is ready, and nothing says ended.
    expect(lineText(ready())).not.toContain("ended");
  });
});

describe("the line's states (F-018/c11)", () => {
  it("F-018/c11: the line's states, amber only from 90%", () => {
    // Under 90%: one quiet line, the session's share used and its reset.
    const quiet = one(work, { kind: "now", on: work.id, nearlyUsed: false, amber: false, next: null, passed: [] });
    expect(lineText(quiet)).toBe("Your Claude: 62% of this session used · resets 15:40");
    expect(lineHtml(quiet)).toContain('data-tone="plain"');
    const at89 = lineHtml(one({ ...work, nearer: { window: "five_hour", used: 0.89, resetAt: at(10, 15, 40) } }, { kind: "now", on: work.id, nearlyUsed: false, amber: false, next: null, passed: [] }));
    expect(words(at89)).toBe("Your Claude: 89% of this session used · resets 15:40");
    expect(at89).not.toContain("amber");
    // From 90%, where the task may pause: amber, the page's one.
    const near = { ...work, nearer: { window: "five_hour" as const, used: 0.94, resetAt: at(10, 15, 40) } };
    const nearHtml = lineHtml(one(near, { kind: "now", on: near.id, nearlyUsed: true, amber: true, next: null, passed: [] }));
    expect(words(nearHtml)).toBe("Nearly used: this task may pause until 15:40 · 94% of this session");
    expect(nearHtml).toContain('data-tone="warn"');
    expect(nearHtml).toContain("text-amber-text");
    // Near, on Automatic with another to move to: plain words, no amber.
    const nearAuto = lineHtml(ready({ allowed: [near, personal], starts: { kind: "now", on: near.id, nearlyUsed: true, amber: false, next: personal.id, passed: [] } }));
    expect(words(nearAuto)).toBe("Starts on Work: 94% of this session used · moves to Personal at the limit");
    expect(nearAuto).not.toContain("amber");
    // Pinned and near: amber, naming the pin.
    expect(lineText(ready({ allowed: [near, personal], pin: near.id, starts: { kind: "now", on: near.id, nearlyUsed: true, amber: true, next: null, passed: [] } }))).toBe(
      "Nearly used: pinned to Work, this task may pause until 15:40 · 94% of this session",
    );
    // Several: the one it starts on, and the one before it at its limit.
    expect(lineText(ready())).toBe("Starts on Work: 62% of this session used · resets 15:40");
    const limited = { ...work, limit: { until: at(10, 15, 40), window: "five_hour" as const } };
    expect(lineText(ready({ allowed: [limited, personal], starts: { kind: "now", on: personal.id, nearlyUsed: false, amber: false, next: null, passed: [limited.id] } }))).toBe(
      "Starts on Personal: 18% of this session used · resets 17:10 · Work is at its limit until 15:40",
    );
    expect(lineText(ready({ pin: personal.id, starts: { kind: "now", on: personal.id, nearlyUsed: false, amber: false, next: null, passed: [] } }))).toBe(
      "Pinned to Personal: 18% of this session used · resets 17:10",
    );
    // At a limit: a muted pause, and when the task starts; it still starts, queued.
    const limitHtml = lineHtml(one(work, { kind: "later", on: work.id, resetAt: at(10, 15, 40), window: "five_hour", automaticNow: null }));
    expect(words(limitHtml)).toBe("Limit reached: the task starts at 15:40, when this session resets.");
    expect(limitHtml).toContain('data-tone="hold"');
    expect(lineText(one(work, { kind: "later", on: work.id, resetAt: at(14, 9), window: "seven_day", automaticNow: null }))).toBe(
      "Weekly limit reached: the task starts on Monday 14 Dec at 09:00.",
    );
    expect(lineText(ready({ starts: { kind: "later", on: work.id, resetAt: at(10, 15, 40), window: "five_hour", automaticNow: null } }))).toBe(
      "All at their limits: the task starts at 15:40, when Work's session resets.",
    );
    expect(lineText(ready({ pin: personal.id, starts: { kind: "later", on: personal.id, resetAt: at(10, 17, 10), window: "five_hour", automaticNow: work.id } }))).toBe(
      "Personal is at its limit: the task starts at 17:10. Automatic would start it now, on Work.",
    );
    // No reply from Claude yet: no figures, no line.
    expect(lineHtml(one(sub("Work", null), { kind: "now", on: work.id, nearlyUsed: false, amber: false, next: null, passed: [] }))).toBe("");
    // Nothing amber anywhere but the 90% line.
    for (const line of [quiet, ready(), one(work, { kind: "later", on: work.id, resetAt: at(10, 15, 40), window: "five_hour", automaticNow: null }), unavailable("all-ended", at(9, 8))]) {
      expect(lineHtml(line)).not.toContain("amber");
    }
  });
});

describe("Paid by (F-018/c13)", () => {
  it("F-018/c13: the Paid by choice shows with two allowed and not with one, defaults to Automatic in the member's order, and a pinned choice reaches tasks.create", () => {
    // The box's trigger: Automatic, in the member's order.
    const trigger = renderToStaticMarkup(<PaidByPicker line={ready()} onPick={noop} disabled={false} now={NOW} timeZone={UTC} />);
    expect(words(trigger)).toBe("Automatic · Work, then Personal");
    expect(orderText(["Work", "Personal", "Northwind"])).toBe("Work, Personal, then Northwind");
    // Its menu: Automatic checked, each allowed one with its share, and the one the project can't use.
    const menu = menuHtml(ready());
    expect(words(menu)).toBe(
      [
        "Paid by",
        "Automatic Work, then Personal At a limit, the next turn moves to the next one.",
        "Work 62% of this session Only Work: the task waits at its limit.",
        "Personal 18% of this session Only Personal: the task waits at its limit.",
        "Northwind isn't used for calculator. Change the order in Organization › Models",
      ].join(" "),
    );
    expect(menu).toMatch(/data-testid="paid-by-automatic"[^>]*data-state="checked"|data-state="checked"[^>]*data-testid="paid-by-automatic"/);
    expect(menu).not.toContain("Northwind 0");
    // Pinned: the trigger and the panel say so, and the pin is what the start sends.
    const pinned = ready({ pin: personal.id, starts: { kind: "now", on: personal.id, nearlyUsed: false, amber: false, next: null, passed: [] } });
    expect(words(renderToStaticMarkup(<PaidByPicker line={pinned} onPick={noop} disabled={false} now={NOW} timeZone={UTC} />))).toBe("Personal · pinned");
    expect(pinToSend(pinned)).toBe(personal.id);
    expect(pinToSend(ready())).toBeNull();
    // With one allowed there's no choice, so nothing is pinned, whatever the line held.
    expect(pinToSend(ready({ allowed: [work], showPaidBy: false, pin: work.id }))).toBeNull();
    expect(pinToSend({ state: "key" })).toBeNull();
    // The panel's Paid by: two lines with several, one with one subscription, `not connected` with none.
    expect(words(renderToStaticMarkup(<SubscriptionPaidByRow line={ready()} />))).toBe("Paid by Organization subscriptions Automatic · Work, then Personal");
    expect(words(renderToStaticMarkup(<SubscriptionPaidByRow line={pinned} />))).toBe("Paid by Organization subscriptions Personal · pinned");
    expect(words(renderToStaticMarkup(<SubscriptionPaidByRow line={one(work, { kind: "now", on: work.id, nearlyUsed: false, amber: false, next: null, passed: [] })} />))).toBe(
      "Paid by Organization Claude subscription",
    );
    expect(words(renderToStaticMarkup(<SubscriptionPaidByRow line={unavailable("none-connected")} />))).toBe("Paid by Organization Claude subscription · not connected");
    // What happens next names what pays.
    expect(nextPaidText(ready(), "Claude Code")).toBe("Claude Code works on its own branch, paid by Work, or by Personal when Work is at a limit.");
    expect(nextPaidText(pinned, "Claude Code")).toBe("Claude Code works on its own branch, paid by Personal.");
    expect(nextPaidText(one(work, { kind: "now", on: work.id, nearlyUsed: false, amber: false, next: null, passed: [] }), "Claude Code")).toBe(
      "Claude Code works on its own branch, paid by your organization's Claude subscription.",
    );
  });

  it("F-018/c13: the profile menu's facts say what pays each profile, after the model", () => {
    const profile = (overrides: Partial<StartProfile>): StartProfile => ({
      profileId: agentProfileIdSchema.parse(randomUUID()),
      name: "Claude Code",
      role: "coding",
      builtIn: true,
      planFirst: false,
      ruleCount: 3,
      isDefault: true,
      agentName: "Claude Code",
      modelName: "Claude Opus 5.5",
      paidBy: "member-subscription",
      providerName: null,
      automationRefusal: null,
      ...overrides,
    });
    expect(startFacts(profile({}))).toBe("Claude Opus 5.5 · your Claude subscription · 3 rules");
    expect(startFacts(profile({ paidBy: "key", providerName: "Anthropic", modelName: "Claude Sonnet 5.5" }))).toBe("Claude Sonnet 5.5 · Anthropic key · 3 rules");
    expect(startFacts(profile({ paidBy: "key", providerName: "Acme gateway", modelName: "DeepSeek V4.1 Flash", ruleCount: 0 }))).toBe("DeepSeek V4.1 Flash · Acme gateway key · no rules");
  });
});
