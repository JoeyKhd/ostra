import { describe, expect, it } from "vitest";

import { agentOptionsSchema, AGENT_OPTIONS_MAX } from "../agent/agents.ts";
import {
  eventKindMinMinor,
  eventMinMinor,
  eventSupportedAt,
  isTaskEventKind,
  minor11EventKinds,
  runnerEventSchema,
  serverOnlyKinds,
  taskEventKinds,
  taskEventSchema,
} from "../events/agent-events.ts";
import type { TaskEvent } from "../events/agent-events.ts";
import {
  encodeTaskCredentialsForMinor,
  taskCredentialsResponseSchemaFor,
  taskCredentialsSchema,
  taskCredentialsSchemaV10,
  taskCredentialsSchemaV11,
} from "../task/credentials.ts";
import {
  encodeTaskSpecForMinor,
  isTaskOfferable,
  taskNotOfferableWords,
  taskSpecMinMinor,
  taskSpecNeedsMinor11,
  taskSpecResponseSchemaFor,
  taskSpecSchema,
  taskSpecSchemaV10,
  taskSpecSchemaV12,
} from "../task/spec.ts";
import {
  agentImagePushFixtures,
  commandFixtures,
  eventFixtures,
  fixtureIds as ids,
  minor11EventFixtures,
  minor11HelloFixture,
  minor11StatusFixture,
  runnerAgentEventFixtures,
  runnerAgentsFixture,
  taskCredentialsFixture,
  taskCredentialsSubscriptionFixture,
  taskSpecClaudeCodeKeyFixture,
  taskSpecFixture,
  taskSpecNetworkRulesFixture,
  taskSpecPaidByKeyFixture,
  taskSpecSubscriptionFixture,
} from "../testing/fixtures.ts";
import { commandKindMinMinor, commandSchema, dispatchDeclineReasonSchema, encodeCommandForMinor } from "./commands.ts";
import type { Command } from "./commands.ts";
import {
  agentImagePushRefusalSchema,
  agentImagePushRequestSchema,
  agentImagePushResponseSchema,
  encodeRunnerHttpErrorForMinor,
  runnerHttpErrorSchema,
  runnerPaths,
} from "./http.ts";
import {
  downFrameCodec,
  helloSchema,
  httpDownFrameCodec,
  RUNNER_AGENTS_MAX,
  runnerAgentSchema,
  runnerOnlyEventKinds,
  runnerScopedEventSupportedAt,
  statusSchema,
  upFrameCodec,
} from "./messages.ts";
import type { RunnerScopedEvent, UpFrame } from "./messages.ts";
import { minorWindow, negotiate, PROTOCOL_MAJOR, PROTOCOL_MINOR } from "./version.ts";

// Protocol minor 11 (milestone 12, F-018, ADR 0062): Claude Code, and members' own subscriptions.
// Additive: a minor-10 peer is offered OpenCode tasks only, on a key, never sees an agent's options
// or `paidBy`, the subscription's events, a runner's agents, the agent commands or a credential's
// `subscriptionId`, and its codecs refuse them.

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const eventsFrame = (event: TaskEvent): UpFrame => ({
  type: "events",
  events: [{ sessionId: ids.session, sessionSeq: 1, leaseEpoch: 1, at: 1_900_000_000_000, event }],
});

const runnerEventFrame = (event: RunnerScopedEvent): UpFrame => ({ type: "runner-event", at: 1_900_000_000_000, event });

/** Whether a peer at `minor` reads this raw up frame. */
const upReads = (frame: unknown, minor: number): boolean => upFrameCodec.parse(JSON.stringify(frame), minor).ok;

const subscriptionEvents: readonly TaskEvent[] = [
  eventFixtures["subscription.usage"],
  eventFixtures["turn.limited"],
  eventFixtures["subscription.refused"],
  ...Object.values(minor11EventFixtures),
];

describe("the version", () => {
  it("F-018/c4: a minor-11 server took minors 10 to 12, and minor 11 stays in the codecs after minor 12", () => {
    // Milestone 16 (F-174) moved the build to minor 12 (`minor-12.test.ts`) and milestone 17 (F-182)
    // to minor 13 (`minor-13.test.ts`); a minor-11 build's window is as it was.
    expect(PROTOCOL_MINOR).toBe(13);
    expect(minorWindow(11)).toEqual({ min: 10, max: 12 });
    expect(negotiate(11, PROTOCOL_MAJOR, 10)).toEqual({ ok: true, minor: 10 });
    expect(negotiate(11, PROTOCOL_MAJOR, 11)).toEqual({ ok: true, minor: 11 });
    expect(negotiate(11, PROTOCOL_MAJOR, 12)).toEqual({ ok: true, minor: 11 });
    expect(negotiate(11, PROTOCOL_MAJOR, 9)).toEqual({ ok: false, reason: "minor", window: { min: 10, max: 12 } });
    expect(negotiate(11, PROTOCOL_MAJOR, 13)).toEqual({ ok: false, reason: "minor", window: { min: 10, max: 12 } });
    // A minor-11 runner against a minor-10 server speaks minor 10, against a minor-12 server speaks
    // minor 11, and today's minor-13 server refuses it.
    expect(negotiate(10, PROTOCOL_MAJOR, 11)).toEqual({ ok: true, minor: 10 });
    expect(negotiate(12, PROTOCOL_MAJOR, 11)).toEqual({ ok: true, minor: 11 });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 11)).toEqual({ ok: false, reason: "minor", window: { min: 12, max: 14 } });
    expect(upFrameCodec.minors).toContain(11);
    expect(downFrameCodec.minors).toContain(11);
    expect(httpDownFrameCodec.minors).toContain(11);
  });
});

describe("the offer (F-018/c4)", () => {
  it("F-018/c4: a minor-10 peer is never offered a Claude Code task or a spec with paidBy", () => {
    // Claude Code, on a key or on a member's subscription: another agent than OpenCode.
    expect(isTaskOfferable(taskSpecClaudeCodeKeyFixture, 10)).toEqual({ offerable: false, reason: "other-agent", minMinor: 11 });
    expect(isTaskOfferable(taskSpecSubscriptionFixture, 10)).toEqual({ offerable: false, reason: "other-agent", minMinor: 11 });
    // OpenCode whose profile names who pays, even `key`: a minor-10 runner would never read it.
    expect(isTaskOfferable(taskSpecPaidByKeyFixture, 10)).toEqual({ offerable: false, reason: "paid-by", minMinor: 11 });
    // OpenCode with options: a minor-10 runner would drop them.
    const withOptions = taskSpecSchema.parse(roundTrip({ ...taskSpecFixture, agent: { ...taskSpecFixture.agent, options: { verbose: true } } }));
    expect(isTaskOfferable(withOptions, 10)).toEqual({ offerable: false, reason: "agent-options", minMinor: 11 });
    // Even with network rules (minor 10) besides, the minor-11 reason wins.
    const both = taskSpecSchema.parse(roundTrip({ ...taskSpecClaudeCodeKeyFixture, environment: taskSpecNetworkRulesFixture.environment }));
    expect(isTaskOfferable(both, 9)).toEqual({ offerable: false, reason: "other-agent", minMinor: 11 });
    for (const spec of [taskSpecClaudeCodeKeyFixture, taskSpecSubscriptionFixture, taskSpecPaidByKeyFixture, withOptions]) {
      expect(taskSpecNeedsMinor11(spec)).toBe(true);
      expect(taskSpecMinMinor(spec)).toBe(11);
      expect(isTaskOfferable(spec, 11)).toEqual({ offerable: true });
      expect(isTaskOfferable(spec, 12)).toEqual({ offerable: true });
    }
    // OpenCode on a key, with no options: offered to a minor-10 peer as before, and sent unchanged.
    expect(taskSpecNeedsMinor11(taskSpecFixture)).toBe(false);
    expect(isTaskOfferable(taskSpecFixture, 10)).toEqual({ offerable: true });
    expect(encodeTaskSpecForMinor(taskSpecFixture, 10)).toBe(taskSpecFixture);
    // Empty options need nothing new.
    const emptyOptions = taskSpecSchema.parse(roundTrip({ ...taskSpecFixture, agent: { ...taskSpecFixture.agent, options: {} } }));
    expect(isTaskOfferable(emptyOptions, 10)).toEqual({ offerable: true });

    expect(taskNotOfferableWords("other-agent", 11)).toBe("This task's agent needs a runner at protocol 1.11 or later: update the runner.");
    expect(taskNotOfferableWords("paid-by", 11)).toBe("A profile that names who pays needs a runner at protocol 1.11 or later: update the runner.");
    expect(taskNotOfferableWords("agent-options", 11)).toBe("The agent profile's options need a runner at protocol 1.11 or later: update the runner.");
  });

  it("F-018/c4: encoding for a lower minor drops nothing a lower runner could get, and refuses a subscription's spec outright", () => {
    expect(encodeTaskSpecForMinor(taskSpecSubscriptionFixture, 11)).toBe(taskSpecSubscriptionFixture);
    expect(() => encodeTaskSpecForMinor(taskSpecSubscriptionFixture, 10)).toThrow(/isTaskOfferable/u);
    expect(() => encodeTaskSpecForMinor(taskSpecSubscriptionFixture, 3)).toThrow(/isTaskOfferable/u);
    // A key's spec at 10: without options and paidBy, which minor 10's own schema reads, and refuses with them.
    const at10 = encodeTaskSpecForMinor(taskSpecPaidByKeyFixture, 10);
    expect("paidBy" in at10.agent).toBe(false);
    expect(taskSpecSchemaV10.parse(roundTrip(at10))).toEqual(at10);
    expect(taskSpecSchemaV10.safeParse(roundTrip(taskSpecPaidByKeyFixture)).success).toBe(false);
    expect(taskSpecSchemaV10.safeParse(roundTrip(taskSpecClaudeCodeKeyFixture)).success).toBe(false);
    expect("options" in encodeTaskSpecForMinor(taskSpecClaudeCodeKeyFixture, 10).agent).toBe(false);
    expect(taskSpecResponseSchemaFor(11)).toBe(taskSpecSchemaV12);
    expect(taskSpecResponseSchemaFor(10)).toBe(taskSpecSchemaV10);
  });
});

describe("the spec's agent section at minor 11", () => {
  it("F-018: a subscription's spec and a key's round-trip; with member-subscription there is no provider and no model, both ways", () => {
    for (const spec of [taskSpecSubscriptionFixture, taskSpecClaudeCodeKeyFixture, taskSpecPaidByKeyFixture]) {
      expect(taskSpecSchema.parse(roundTrip(spec))).toEqual(spec);
    }
    const agent = taskSpecSubscriptionFixture.agent;
    const withAgent = (changes: Record<string, unknown>): boolean => taskSpecSchema.safeParse(roundTrip({ ...taskSpecFixture, agent: { ...agent, ...changes } })).success;
    // A member's subscription with a provider, or a model, is refused.
    expect(withAgent({ providerId: ids.provider })).toBe(false);
    expect(withAgent({ modelId: ids.model })).toBe(false);
    expect(withAgent({ providerId: ids.provider, modelId: ids.model })).toBe(false);
    // A key without a provider is refused; so is a payer this build doesn't know.
    expect(withAgent({ paidBy: "key" })).toBe(false);
    expect(withAgent({ paidBy: undefined })).toBe(false);
    expect(withAgent({ paidBy: "organization" })).toBe(false);
    // Strict: a field the protocol doesn't have, such as a token, is refused.
    expect(withAgent({ token: "sk-ant-oat01-fixture" })).toBe(false);
    expect(withAgent({ subscriptionId: ids.claudeSubscription })).toBe(false);
  });

  it("F-018: an agent's options are JSON values by name, at most 32", () => {
    expect(agentOptionsSchema.parse({ stripExperimentalBetas: true, maxTurns: 3, nested: { a: ["b"] } })).toEqual({ stripExperimentalBetas: true, maxTurns: 3, nested: { a: ["b"] } });
    const tooMany = Object.fromEntries(Array.from({ length: AGENT_OPTIONS_MAX + 1 }, (_value, index) => [`option${String(index)}`, true]));
    expect(agentOptionsSchema.safeParse(tooMany).success).toBe(false);
    expect(agentOptionsSchema.safeParse({ "": true }).success).toBe(false);
    expect(agentOptionsSchema.safeParse({ when: new Date() }).success).toBe(false);
  });
});

describe("the credentials at minor 11 (F-018/c8)", () => {
  it("F-018/c8: credentials.changed carries no secret, only the task's ID; a model credential holds one token and its subscriptionId, which a minor-10 encoding drops", () => {
    // The command: a reference only.
    const changed = commandFixtures["credentials.changed"];
    expect(Object.keys(changed.body)).toEqual(["taskId"]);
    expect(commandSchema.parse(roundTrip(changed))).toEqual(changed);
    for (const extra of [{ token: "fixture-subscription-token" }, { subscriptionId: ids.claudeSubscription }, { model: taskCredentialsSubscriptionFixture.model }]) {
      expect(commandSchema.safeParse(roundTrip({ ...changed, body: { ...changed.body, ...extra } })).success).toBe(false);
    }

    // The credential: one token, and the subscription it belongs to.
    const credentials = taskCredentialsSubscriptionFixture;
    expect(taskCredentialsSchema.parse(roundTrip(credentials))).toEqual(credentials);
    expect(credentials.model.token).toBe("fixture-subscription-token");
    expect(credentials.model.subscriptionId).toBe(ids.claudeSubscription);
    expect(Object.keys(credentials.model).sort()).toEqual(["apiFormat", "authScheme", "baseUrl", "subscriptionId", "token"]);
    // Never a second token beside it.
    expect(taskCredentialsSchema.safeParse(roundTrip({ ...credentials, model: { ...credentials.model, nextToken: "fixture-other-token" } })).success).toBe(false);
    expect(taskCredentialsSchema.safeParse(roundTrip({ ...credentials, model: { ...credentials.model, tokens: ["a", "b"] } })).success).toBe(false);
    // A subscription's token goes to an anthropic-messages endpoint as a bearer token, only.
    expect(taskCredentialsSchema.safeParse(roundTrip({ ...credentials, model: { ...credentials.model, authScheme: "x-api-key" } })).success).toBe(false);
    expect(taskCredentialsSchema.safeParse(roundTrip({ ...credentials, model: { ...credentials.model, apiFormat: "openai-compatible" } })).success).toBe(false);

    // A minor-11 runner gets it as it is; a minor-10 runner without the subscription's ID, which its own schema refuses.
    expect(encodeTaskCredentialsForMinor(credentials, 11)).toBe(credentials);
    const at10 = encodeTaskCredentialsForMinor(credentials, 10);
    expect("subscriptionId" in at10.model).toBe(false);
    expect(at10.model.token).toBe(credentials.model.token);
    expect(taskCredentialsSchemaV10.parse(roundTrip(at10))).toEqual(at10);
    expect(taskCredentialsSchemaV10.safeParse(roundTrip(credentials)).success).toBe(false);
    expect("subscriptionId" in encodeTaskCredentialsForMinor(credentials, 1).model).toBe(false);
    expect(taskCredentialsResponseSchemaFor(10)).toBe(taskCredentialsSchemaV10);
    expect(taskCredentialsResponseSchemaFor(11)).toBe(taskCredentialsSchemaV11);
    expect(taskCredentialsSchemaV11.parse(roundTrip(credentials))).toEqual(credentials);
    // A key's credentials are unchanged at every minor from 7.
    expect(encodeTaskCredentialsForMinor(taskCredentialsFixture, 10)).toBe(taskCredentialsFixture);
  });

  it("F-018: the credentials endpoint's subscription-unavailable reads as conflict below minor 11", () => {
    const body = runnerHttpErrorSchema.parse({ error: { code: "subscription-unavailable", message: "No subscription can pay this task's next turn." } });
    expect(encodeRunnerHttpErrorForMinor(body, 11)).toBe(body);
    expect(encodeRunnerHttpErrorForMinor(body, 10)).toEqual({ error: { code: "conflict", message: body.error.message } });
    expect(encodeRunnerHttpErrorForMinor(body, 1)).toEqual({ error: { code: "conflict", message: body.error.message } });
  });
});

describe("the subscription's task events (F-018)", () => {
  it("F-018: subscription.usage, turn.limited and subscription.refused round-trip, are the runner's, and are minor 11's alone", () => {
    expect([...minor11EventKinds].sort()).toEqual(["subscription.moved", "subscription.refused", "subscription.usage", "turn.limited"]);
    // Core's thread line when the paying subscription changes: minor 11's too, and never the runner's.
    expect(serverOnlyKinds.has("subscription.moved")).toBe(true);
    for (const event of subscriptionEvents) {
      expect(taskEventSchema.parse(roundTrip(event)), event.kind).toEqual(event);
      expect(serverOnlyKinds.has(event.kind), event.kind).toBe(false);
      const item = { sessionId: ids.session, sessionSeq: 1, leaseEpoch: 1, at: 1, event };
      expect(runnerEventSchema.parse(roundTrip(item)), event.kind).toEqual(item);
      expect(eventMinMinor(event), event.kind).toBe(11);
      expect(eventSupportedAt(event, 11), event.kind).toBe(true);
      expect(eventSupportedAt(event, 10), event.kind).toBe(false);
      // A minor-11 peer reads it; a minor-10 peer's codec refuses it.
      expect(upFrameCodec.parse(upFrameCodec.encode(eventsFrame(event), 11), 11), event.kind).toEqual({ ok: true, frame: eventsFrame(event) });
      expect(upReads(eventsFrame(event), 10), event.kind).toBe(false);
    }
    for (const kind of minor11EventKinds) {
      expect(eventKindMinMinor(kind)).toBe(11);
    }
  });

  it("F-018: they're strict, numbers, enums and the subscription's ID only: no token, no account, no content", () => {
    const usage = eventFixtures["subscription.usage"];
    const limited = eventFixtures["turn.limited"];
    const refused = eventFixtures["subscription.refused"];
    const reads = (event: unknown): boolean => taskEventSchema.safeParse(event).success;
    for (const event of [usage, limited, refused]) {
      expect(reads({ ...event, token: "sk-ant-oat01-fixture" }), event.kind).toBe(false);
      expect(reads({ ...event, accountId: "acct-1" }), event.kind).toBe(false);
      expect(reads({ ...event, headers: { "anthropic-ratelimit-unified-status": "allowed" } }), event.kind).toBe(false);
      expect(reads({ ...event, subscriptionId: "" }), event.kind).toBe(false);
    }
    expect(reads({ ...usage, fiveHour: { used: 1.2, resetAt: null } })).toBe(false);
    expect(reads({ ...usage, fiveHour: { used: -0.1, resetAt: null } })).toBe(false);
    expect(reads({ ...usage, sevenDay: { used: 0.5, resetAt: null, window: "seven_day" } })).toBe(false);
    expect(reads({ ...usage, status: "blocked" })).toBe(false);
    expect(reads({ ...limited, window: "hourly" })).toBe(false);
    expect(reads({ ...limited, window: "other" })).toBe(true);
    expect(reads({ ...refused, status: 429 })).toBe(false);
    expect(reads({ ...refused, status: 403 })).toBe(true);
    for (const schema of taskEventSchema.options.filter((option) => minor11EventKinds.has(option.shape.kind.value))) {
      expect(schema.description).toMatch(/never a token/u);
    }
  });

  it("F-018: usage.recorded without a provider and a model, for a subscription's call, is minor 11's; one without the other is refused", () => {
    const onSubscription = minor11EventFixtures.usageOnSubscription;
    expect(taskEventSchema.parse(roundTrip(onSubscription))).toEqual(onSubscription);
    expect(eventMinMinor(onSubscription)).toBe(11);
    expect(eventMinMinor(eventFixtures["usage.recorded"])).toBe(0);
    expect(upReads(eventsFrame(onSubscription), 11)).toBe(true);
    expect(upReads(eventsFrame(onSubscription), 10)).toBe(false);
    // A key's call still travels at minor 10.
    expect(upReads(eventsFrame(eventFixtures["usage.recorded"]), 10)).toBe(true);
    expect(taskEventSchema.safeParse({ ...onSubscription, providerId: ids.provider }).success).toBe(false);
    expect(taskEventSchema.safeParse({ ...eventFixtures["usage.recorded"], modelId: null }).success).toBe(false);
  });
});

describe("a runner's agents (F-018)", () => {
  it("F-018: hello and status carry the agents at minor 11, and a minor-10 peer is sent none", () => {
    expect(statusSchema.parse(roundTrip(minor11StatusFixture))).toEqual(minor11StatusFixture);
    expect(helloSchema.parse(roundTrip(minor11HelloFixture))).toEqual(minor11HelloFixture);
    const status: UpFrame = minor11StatusFixture;
    expect(upFrameCodec.parse(upFrameCodec.encode(status, 11), 11)).toEqual({ ok: true, frame: status });
    // Encoded for a minor-10 peer: no agents, which its own codec refuses.
    const at10 = upFrameCodec.encodeValue(status, 10);
    expect(typeof at10 === "object" && at10 !== null && "agents" in at10).toBe(false);
    expect(upFrameCodec.parseValue(at10, 10).ok).toBe(true);
    expect(upReads(status, 10)).toBe(false);
    // An older status, without agents, still reads at 11.
    const withoutAgents: Record<string, unknown> = { ...minor11StatusFixture };
    Reflect.deleteProperty(withoutAgents, "agents");
    expect(upReads(withoutAgents, 11)).toBe(true);
  });

  it("F-018: an agent is strict, each once by name, at most 16, a step within its steps; never a path or a token", () => {
    const [opencode, claudeCode] = runnerAgentsFixture;
    for (const agent of runnerAgentsFixture) {
      expect(runnerAgentSchema.parse(roundTrip(agent))).toEqual(agent);
    }
    const reads = (agent: unknown): boolean => runnerAgentSchema.safeParse(agent).success;
    expect(reads({ ...opencode, path: "/home/runner/.ostra/agents/opencode" })).toBe(false);
    expect(reads({ ...opencode, token: "fixture" })).toBe(false);
    expect(reads({ ...opencode, state: "installed" })).toBe(false);
    expect(reads({ ...opencode, name: "Claude Code" })).toBe(false);
    expect(reads({ ...opencode, image: { digest: "latest" } })).toBe(false);
    expect(reads({ ...claudeCode, progress: { step: 5, of: 4, label: "Building" } })).toBe(false);
    expect(reads({ ...claudeCode, progress: { step: 1, of: 4, label: "Building", detail: "x" } })).toBe(false);
    const withAgents = (agents: unknown): boolean => statusSchema.safeParse({ ...minor11StatusFixture, agents }).success;
    expect(withAgents([opencode, opencode])).toBe(false);
    expect(withAgents(Array.from({ length: RUNNER_AGENTS_MAX + 1 }, (_value, index) => ({ ...opencode, name: `agent-${String(index)}` })))).toBe(false);
    expect(withAgents(Array.from({ length: RUNNER_AGENTS_MAX }, (_value, index) => ({ ...opencode, name: `agent-${String(index)}` })))).toBe(true);
    expect(runnerAgentSchema.description).toMatch(/Never a path, a credential, an environment or a token/u);
  });

  it("F-018: agent.preparing, agent.ready and agent.failed ride the runner-event frame from minor 11, strict", () => {
    for (const event of Object.values(runnerAgentEventFixtures)) {
      const frame = runnerEventFrame(event);
      expect(upFrameCodec.parse(upFrameCodec.encode(frame, 11), 11), event.kind).toEqual({ ok: true, frame });
      expect(upReads(frame, 10), event.kind).toBe(false);
      expect(runnerScopedEventSupportedAt(event, 11), event.kind).toBe(true);
      expect(runnerScopedEventSupportedAt(event, 10), event.kind).toBe(false);
      expect(upReads({ type: "runner-event", at: 1, event: { ...event, path: "/opt/agents" } }, 11), event.kind).toBe(false);
    }
    const failed = runnerAgentEventFixtures.failed;
    for (const reason of ["checksum", "install", "build", "registry", "unsupported"]) {
      expect(upReads({ type: "runner-event", at: 1, event: { ...failed, reason } }, 11), reason).toBe(true);
    }
    expect(upReads({ type: "runner-event", at: 1, event: { ...failed, reason: "network" } }, 11)).toBe(false);
    expect(upReads({ type: "runner-event", at: 1, event: { ...failed, detail: "x".repeat(2001) } }, 11)).toBe(false);
  });

  it("F-018/c3: agent.ready names the base its image was built on, null on host, and a runner built before the field still reads", () => {
    const { kind, agent, version, digest } = runnerAgentEventFixtures.readyImage;
    const beforeTheField = { kind, agent, version, digest };
    for (const event of [runnerAgentEventFixtures.readyImage, runnerAgentEventFixtures.readyOnHost, beforeTheField]) {
      expect(upReads(runnerEventFrame(event), 11), JSON.stringify(event)).toBe(true);
    }
    expect(upReads({ type: "runner-event", at: 1, event: { ...runnerAgentEventFixtures.readyImage, baseDigest: "node:24" } }, 11)).toBe(false);
  });
});

describe("no union holds both the runner's agent events and the task's agent.* kinds (ticket 02)", () => {
  it("F-018: the agent events are no task event, and the task's agent.* kinds are no runner event", () => {
    const taskAgentKinds = taskEventKinds.filter((kind) => kind.startsWith("agent."));
    expect(taskAgentKinds.length).toBeGreaterThan(0);
    const runnerAgentKinds = [...runnerOnlyEventKinds].filter((kind) => kind.startsWith("agent."));
    expect(runnerAgentKinds.sort()).toEqual(["agent.failed", "agent.preparing", "agent.ready"]);
    for (const kind of runnerOnlyEventKinds) {
      expect(isTaskEventKind(kind), kind).toBe(false);
      expect(taskEventKinds, kind).not.toContain(kind);
    }
    // A session's events refuse the runner's agent events, at every minor this build speaks.
    for (const event of Object.values(runnerAgentEventFixtures)) {
      expect(taskEventSchema.safeParse(event).success, event.kind).toBe(false);
      const frame = { type: "events", events: [{ sessionId: ids.session, sessionSeq: 1, leaseEpoch: 1, at: 1, event }] };
      for (const minor of upFrameCodec.minors) {
        expect(upReads(frame, minor), `${event.kind} at ${String(minor)}`).toBe(false);
      }
    }
    // The runner-event frame refuses the task's agent.* kinds.
    for (const kind of taskAgentKinds) {
      const event = eventFixtures[kind];
      for (const minor of upFrameCodec.minors) {
        expect(upReads({ type: "runner-event", at: 1, event }, minor), `${kind} at ${String(minor)}`).toBe(false);
      }
    }
  });
});

describe("the commands at minor 11 (F-018)", () => {
  it("F-018: agent.prepare and credentials.changed travel on both carriers from minor 11, strict, and a minor-10 peer's codecs refuse them", () => {
    const commands: readonly Command[] = [commandFixtures["agent.prepare"], commandFixtures["credentials.changed"]];
    for (const command of commands) {
      expect(commandKindMinMinor(command.kind), command.kind).toBe(11);
      expect(commandSchema.parse(roundTrip(command)), command.kind).toEqual(command);
      expect(encodeCommandForMinor(command, 11), command.kind).toEqual(command);
      for (const codec of [downFrameCodec, httpDownFrameCodec]) {
        expect(codec.parse(codec.encode(command, 11), 11), command.kind).toEqual({ ok: true, frame: command });
        expect(codec.parse(JSON.stringify(command), 10).ok, command.kind).toBe(false);
      }
      expect(commandSchema.safeParse(roundTrip({ ...command, body: { ...command.body, env: { HOME: "/root" } } })).success, command.kind).toBe(false);
    }
    const prepare = commandFixtures["agent.prepare"];
    expect(commandSchema.safeParse({ ...prepare, body: { ...prepare.body, agent: "../opencode" } }).success).toBe(false);
    expect(commandSchema.safeParse({ ...prepare, body: { ...prepare.body, version: "latest; rm -rf /" } }).success).toBe(false);
    // The offer's decline names a missing agent.
    expect(dispatchDeclineReasonSchema.options).toContain("agent-missing");
  });

  it("F-018/c4: a dispatch names its spec's agent from minor 11, so a runner declines one it can't run before it takes it; below 11 the agent is dropped", () => {
    const base = commandFixtures.dispatch;
    const named: Command = { ...base, body: { ...base.body, agent: "claude-code" } };
    expect(commandSchema.parse(roundTrip(named))).toEqual(named);
    for (const codec of [downFrameCodec, httpDownFrameCodec]) {
      expect(codec.parse(codec.encode(named, 11), 11)).toEqual({ ok: true, frame: named });
      // A minor-10 peer's codec refuses the field, and the encoding for it drops it.
      expect(codec.parse(JSON.stringify(named), 10).ok).toBe(false);
      expect(codec.parse(codec.encode(named, 10), 10)).toEqual({ ok: true, frame: base });
    }
    expect(encodeCommandForMinor(named, 10)).toEqual(base);
    expect(encodeCommandForMinor(named, 6)).toEqual(encodeCommandForMinor(base, 6));
    // Missing reads as OpenCode; a name that isn't one is refused.
    expect(commandSchema.parse(roundTrip(base))).toEqual(base);
    expect(commandSchema.safeParse({ ...base, body: { ...base.body, agent: "../claude-code" } }).success).toBe(false);
  });

  it("F-018/c3: a snapshot build names the agent whose image it's built on, by name and version, from minor 11; below 11 the agent is dropped", () => {
    const base = commandFixtures["snapshot-build"];
    const onAgent: Command = { ...base, body: { ...base.body, push: { ref: "registry.example/ostra/project:snap" }, builder: "buildkit", agent: { name: "claude-code", version: "0.116.0" } } };
    expect(commandSchema.parse(roundTrip(onAgent))).toEqual(onAgent);
    for (const codec of [downFrameCodec, httpDownFrameCodec]) {
      expect(codec.parse(codec.encode(onAgent, 11), 11)).toEqual({ ok: true, frame: onAgent });
      // A minor-10 peer's codec refuses the field, and the encoding for it drops it.
      expect(codec.parse(JSON.stringify(onAgent), 10).ok).toBe(false);
      const at10 = codec.parse(codec.encode(onAgent, 10), 10);
      expect(at10.ok && at10.frame.type === "command" && at10.frame.kind === "snapshot-build" && "agent" in at10.frame.body).toBe(false);
    }
    // Names only: no path, no image reference, no extra field.
    const withAgent = (agent: unknown): boolean => commandSchema.safeParse(roundTrip({ ...base, body: { ...base.body, agent } })).success;
    expect(withAgent({ name: "../claude-code", version: "0.116.0" })).toBe(false);
    expect(withAgent({ name: "claude-code" })).toBe(false);
    expect(withAgent({ name: "claude-code", version: "0.116.0", image: "ostra-agent-claude-code:0.116.0" })).toBe(false);
    // Without it, the build is on the base image, as before.
    expect(commandSchema.parse(roundTrip(base))).toEqual(base);
  });
});

describe("a kubernetes runner's agent image in the registry (F-018)", () => {
  it("F-018/c3: the push request names the agent, its version and its base digest only; the answer is the image's digest or one push credential", () => {
    expect(runnerPaths.agentImagePush).toMatch(/\/agent-images\/push$/);
    expect(agentImagePushRequestSchema.parse(roundTrip(agentImagePushFixtures.request))).toEqual(agentImagePushFixtures.request);
    // Strict: never a path, a credential or a reference of the runner's choosing.
    expect(agentImagePushRequestSchema.safeParse({ ...agentImagePushFixtures.request, ref: "elsewhere/image:latest" }).success).toBe(false);
    expect(agentImagePushRequestSchema.safeParse({ ...agentImagePushFixtures.request, baseDigest: "latest" }).success).toBe(false);
    expect(agentImagePushResponseSchema.parse(roundTrip(agentImagePushFixtures.ready))).toEqual(agentImagePushFixtures.ready);
    expect(agentImagePushResponseSchema.parse(roundTrip(agentImagePushFixtures.push))).toEqual(agentImagePushFixtures.push);
    // A ready image carries no credential, and a push no digest.
    expect(agentImagePushResponseSchema.safeParse({ ...agentImagePushFixtures.ready, credential: agentImagePushFixtures.push.credential }).success).toBe(false);
    expect(agentImagePushResponseSchema.safeParse({ ...agentImagePushFixtures.push, digest: agentImagePushFixtures.ready.digest }).success).toBe(false);
    for (const refusal of Object.values(agentImagePushFixtures.refusals)) {
      expect(agentImagePushRefusalSchema.parse(roundTrip(refusal))).toEqual(refusal);
    }
  });
});
