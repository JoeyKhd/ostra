import { claudeSubscriptionIdSchema, memberIdSchema } from "@ostra/protocol";
import type { ClaudeSubscriptionId } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { agentAcceptsFormat, agentTakesMemberSubscription, catalogEntry, offeredSubscriptionModel, shippedAgentCatalog, subscriptionModelName } from "./agents/catalog.ts";
import { chooseSubscription, payerOf, subscriptionUnavailableWords } from "./claude/choice.ts";
import type { ChoiceSubscription, SubscriptionUnavailableReason } from "./claude/choice.ts";
import { limitResetOf, LIMIT_FALLBACK_MS } from "./claude/moves.ts";
import { dispatchNoteFor, dispatchWaitSchema } from "./dispatch-wait.ts";
import { claudeSubscriptionStateOf, transitionAgentImage, transitionClaudeSubscription, transitionRunnerAgent } from "./lifecycles/m12-claude.ts";
import type { AgentImageInput, AgentImageLifecycle, ClaudeSubscriptionInput, ClaudeSubscriptionLifecycle, RunnerAgentInput, RunnerAgentLifecycle } from "./lifecycles/m12-claude.ts";
import { modelNameSchema } from "./providers/model-name.ts";

// Milestone 12's pure core (ticket 08; F-018, spec sections 4, 5.6): the agent catalog, the three
// lifecycles, the payer, the choice before every turn, a limit's reset and the queue's new waits.
// The Postgres scenarios are `apps/core/src/claude/subscriptions.test.ts`.

const DAY = 86_400_000;
const now = 1_800_000_000_000;
const id = (n: number): ClaudeSubscriptionId => claudeSubscriptionIdSchema.parse(`0193b5a0-0000-7000-8000-00000000000${String(n)}`);
const sam = memberIdSchema.parse("0193b5a0-0000-7000-8000-0000000000aa");

const sub = (n: number, overrides: Partial<ChoiceSubscription> = {}): ChoiceSubscription => ({
  id: id(n),
  state: { state: "connected", expiresAt: now + 300 * DAY },
  forProject: true,
  limitedUntil: null,
  limitWindow: null,
  ...overrides,
});

describe("the agent catalog (F-018, F-021)", () => {
  it("F-018/c5: ships OpenCode and Claude Code from their adapters, and only Claude Code takes a member's subscription, its own models", () => {
    expect([...shippedAgentCatalog.keys()].sort()).toEqual(["claude-code", "opencode"]);
    expect(catalogEntry("claude-code")?.displayName).toBe("Claude Code");
    expect(agentTakesMemberSubscription("claude-code")).toBe(true);
    expect(agentTakesMemberSubscription("opencode")).toBe(false);
    expect(catalogEntry("opencode")?.subscriptionModels).toEqual([]);
    expect(agentAcceptsFormat("claude-code", "anthropic-messages")).toBe(true);
    expect(agentAcceptsFormat("claude-code", "openai-compatible")).toBe(false);
    expect(agentAcceptsFormat("no-such-agent", "anthropic-messages")).toBe(false);
    const claude = catalogEntry("claude-code");
    if (claude === null) {
      throw new Error("no Claude Code");
    }
    const [opus] = claude.subscriptionModels;
    expect(opus === undefined ? null : subscriptionModelName(opus)).toEqual({ kind: "catalog", catalogId: "anthropic/claude-opus-5-5" });
    expect(offeredSubscriptionModel(claude, modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-sonnet-5-5" }))?.endpointModelId).toBe("claude-sonnet-5-5");
    expect(offeredSubscriptionModel(claude, modelNameSchema.parse({ kind: "catalog", catalogId: "openai/gpt-5" }))).toBeNull();
    expect(offeredSubscriptionModel(claude, null)).toBeNull();
  });
});

describe("the lifecycles (F-018)", () => {
  it("F-018: a subscription's lifecycle answers every input in every state", () => {
    const states: readonly ClaudeSubscriptionLifecycle[] = [
      { state: "connected", expiresAt: now + 300 * DAY },
      { state: "ending", expiresAt: now + 3 * DAY },
      { state: "ended", reason: "expired", endedAt: now - DAY },
    ];
    const inputs: readonly ClaudeSubscriptionInput[] = [
      { type: "tick", now: now + 301 * DAY },
      { type: "refused", at: now },
      { type: "renewed", expiresAt: now + 365 * DAY, now },
    ];
    const table = states.map((state) => inputs.map((input) => {
      const moved = transitionClaudeSubscription(state, input);
      return moved.ok ? moved.state.state : "refused";
    }));
    expect(table).toEqual([
      ["ended", "ended", "connected"],
      ["ended", "ended", "connected"],
      ["refused", "refused", "connected"],
    ]);
    // Derived from a row: ending in its last 14 days, ended once its end passed or it was marked so.
    expect(claudeSubscriptionStateOf({ expiresAt: new Date(now + 10 * DAY), endedAt: null, endedReason: null }, now).state).toBe("ending");
    expect(claudeSubscriptionStateOf({ expiresAt: new Date(now - 1), endedAt: null, endedReason: null }, now)).toEqual({ state: "ended", reason: "expired", endedAt: now - 1 });
    expect(claudeSubscriptionStateOf({ expiresAt: new Date(now + 100 * DAY), endedAt: new Date(now), endedReason: "refused" }, now)).toEqual({ state: "ended", reason: "refused", endedAt: now });
  });

  it("F-018/c4: an agent on a runner, and an agent image, answer every input in every state", () => {
    const agents: readonly RunnerAgentLifecycle[] = [{ state: "available" }, { state: "preparing" }, { state: "ready", digest: null }, { state: "failed", reason: "registry" }];
    const agentInputs: readonly RunnerAgentInput[] = [{ type: "preparing" }, { type: "ready", digest: "sha256:abc" }, { type: "failed", reason: "checksum" }];
    expect(agents.map((agent) => agentInputs.map((input) => {
      const moved = transitionRunnerAgent(agent, input);
      return moved.ok ? moved.state.state : "refused";
    }))).toEqual([
      ["preparing", "ready", "failed"],
      ["refused", "ready", "failed"],
      ["preparing", "ready", "refused"],
      ["preparing", "ready", "failed"],
    ]);
    const images: readonly AgentImageLifecycle[] = [{ state: "building" }, { state: "ready", digest: "sha256:abc" }, { state: "failed", failure: "build" }];
    const imageInputs: readonly AgentImageInput[] = [{ type: "built", digest: "sha256:def" }, { type: "failed", failure: "registry" }, { type: "rebuild" }];
    expect(images.map((image) => imageInputs.map((input) => {
      const moved = transitionAgentImage(image, input);
      return moved.ok ? moved.state.state : "refused";
    }))).toEqual([
      ["ready", "failed", "refused"],
      ["refused", "refused", "building"],
      ["refused", "refused", "building"],
    ]);
  });
});

describe("the payer and the choice (F-018/c9, c12, c13)", () => {
  it("F-018/c9: org-shared subscriptions work for member tasks and automations; key profiles have no payer", () => {
    expect(payerOf({ creatorMemberId: sam, origin: "member" }, { paidBy: "member_subscription" })).toBe(sam);
    expect(payerOf({ creatorMemberId: sam, origin: "automation" }, { paidBy: "member_subscription" })).toBe(sam);
    expect(payerOf({ creatorMemberId: null, origin: "member" }, { paidBy: "member_subscription" })).toBeNull();
    expect(payerOf({ creatorMemberId: sam, origin: "member" }, { paidBy: "key" })).toBeNull();
  });

  it("F-018/c12: Automatic takes the first allowed not at a limit, waits for the earliest reset when all are, and is unavailable with its reason when none is allowed", () => {
    const base = { switchOn: true, payer: sam, pinId: null, now } as const;
    expect(chooseSubscription({ ...base, subscriptions: [sub(1), sub(2)] })).toEqual({ kind: "use", subscriptionId: id(1) });
    // An automation or system task (payer: null) uses the org-shared subscription pool too.
    expect(chooseSubscription({ ...base, payer: null, subscriptions: [sub(1)] })).toEqual({ kind: "use", subscriptionId: id(1) });
    expect(chooseSubscription({ ...base, subscriptions: [sub(1, { limitedUntil: now + 1000, limitWindow: "five_hour" }), sub(2)] })).toEqual({ kind: "use", subscriptionId: id(2) });
    // A limit that passed is no limit.
    expect(chooseSubscription({ ...base, subscriptions: [sub(1, { limitedUntil: now - 1, limitWindow: "five_hour" }), sub(2)] })).toEqual({ kind: "use", subscriptionId: id(1) });
    // All at their limits: the earliest reset, never the first in the list when another resets sooner.
    expect(
      chooseSubscription({ ...base, subscriptions: [sub(1, { limitedUntil: now + 5000, limitWindow: "seven_day" }), sub(2, { limitedUntil: now + 2000, limitWindow: "five_hour" })] }),
    ).toEqual({ kind: "wait", resetAt: now + 2000, window: "five_hour", subscriptionId: id(2) });
    // Not for the project, ended: skipped.
    expect(chooseSubscription({ ...base, subscriptions: [sub(1, { forProject: false }), sub(2, { state: { state: "ended", reason: "refused", endedAt: now } }), sub(3)] })).toEqual({ kind: "use", subscriptionId: id(3) });
    const reasons: readonly [SubscriptionUnavailableReason, Parameters<typeof chooseSubscription>[0]][] = [
      ["switch-off", { ...base, switchOn: false, subscriptions: [sub(1)] }],
      ["none-connected", { ...base, subscriptions: [] }],
      ["all-ended", { ...base, subscriptions: [sub(1, { state: { state: "ended", reason: "expired", endedAt: now } })] }],
      ["none-for-project", { ...base, subscriptions: [sub(1, { forProject: false }), sub(2, { state: { state: "ended", reason: "expired", endedAt: now } })] }],
    ];
    for (const [reason, input] of reasons) {
      expect(chooseSubscription(input), reason).toEqual({ kind: "unavailable", reason });
      expect(subscriptionUnavailableWords(reason).length, reason).toBeGreaterThan(0);
    }
  });

  it("F-018/c13: a pin is the only one used and waits at its own limit; a pin no longer allowed is Automatic", () => {
    const base = { switchOn: true, payer: sam, now } as const;
    const limited = sub(2, { limitedUntil: now + 9000, limitWindow: "seven_day" });
    expect(chooseSubscription({ ...base, pinId: id(2), subscriptions: [sub(1), limited] })).toEqual({ kind: "wait", resetAt: now + 9000, window: "seven_day", subscriptionId: id(2) });
    expect(chooseSubscription({ ...base, pinId: id(2), subscriptions: [sub(1), sub(2)] })).toEqual({ kind: "use", subscriptionId: id(2) });
    expect(chooseSubscription({ ...base, pinId: id(2), subscriptions: [sub(1), sub(2, { forProject: false })] })).toEqual({ kind: "use", subscriptionId: id(1) });
  });

  it("F-018/c12: a limit binds until the reply's reset, else the window's latest known reset, else an hour", () => {
    const figures = { fiveHourResetAt: new Date(now + 3000), sevenDayResetAt: new Date(now + 9000) };
    expect(limitResetOf({ resetAt: now + 500, window: "five_hour" }, figures, now)).toBe(now + 500);
    expect(limitResetOf({ resetAt: null, window: "five_hour" }, figures, now)).toBe(now + 3000);
    expect(limitResetOf({ resetAt: null, window: "seven_day_opus" }, figures, now)).toBe(now + 9000);
    expect(limitResetOf({ resetAt: null, window: "other" }, figures, now)).toBe(now + LIMIT_FALLBACK_MS);
    expect(limitResetOf({ resetAt: now - 1, window: "five_hour" }, { fiveHourResetAt: null, sevenDayResetAt: null }, now)).toBe(now + LIMIT_FALLBACK_MS);
  });

  it("F-018/c4: the queue's new waits parse, and each has its note", () => {
    const waits = [
      { code: "agent-preparing", agent: "Claude Code" },
      { code: "agent-missing", agent: "Claude Code" },
      { code: "subscription-limit", resetAt: now, window: "five_hour" },
      { code: "subscription-unavailable", reason: "none-for-project" },
    ];
    for (const wait of waits) {
      const parsed = dispatchWaitSchema.parse(wait);
      expect(dispatchNoteFor(parsed).length, wait.code).toBeGreaterThan(0);
    }
  });
});
