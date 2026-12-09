import { fakeMarker, fakeToolArgs, sampleReview, toolSetsByKind } from "@ostra/adapter-sdk/testing";
import { PROTOCOL_MINOR, repoFullNameSchema, REVIEW_ALREADY_MINOR, reviewResultText, reviewRunIdSchema } from "@ostra/protocol";
import type { TaskSpec } from "@ostra/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { startHarness, startShared } from "../testing/task-host-harness.ts";
import type { Harness, HarnessOptions, Shared } from "../testing/task-host-harness.ts";

// Milestone 10 (ticket 06, F-151, protocol minor 9): a review task's repeat `submit_review` (the
// member asked it to check again) is a completed call in the already words, so the thread never draws
// it failed. Every core from minor 9 sends `already`. This runner says its own minor in `hello` and
// speaks the lower of its own and the server's, so the cases are today's core and a core one minor
// behind, the oldest whose window still takes this runner. (Minor 8's refusal of a repeat was tested
// here until minor 10, 2026-11-23: a minor-8 core's window no longer takes this runner.) Either way
// the review task's saves list no repos. On the scripted fake agent, on `host`; neither change reads
// the executor.

let shared: Shared;
let harness: Harness | undefined;

beforeAll(async () => {
  shared = await startShared("repeat-review");
}, 60_000);

afterAll(async () => {
  await shared.close();
}, 60_000);

afterEach(async () => {
  await harness?.close();
  harness = undefined;
}, 60_000);

const start = async (options: HarnessOptions = {}): Promise<Harness> => {
  harness = await startHarness(shared, options);
  return harness;
};

const memoryWithTools = { block: "## Memory\n\nNo notes yet.", indexNoteIds: [], alwaysNoteIds: [], omitted: 0, tools: true };
const submit = fakeMarker("submit-review", fakeToolArgs(sampleReview(repoFullNameSchema.parse("ostra-test/test1"))));

/** The agent's words in the session, in order. */
const said = (h: Harness, spec: TaskSpec): string => h.ofKind(spec, "agent.message").map((event) => event.text).join("\n");

/** How each of the session's `submit_review` calls ended, in order: `completed` or `failed`. */
const reviewCalls = (h: Harness, spec: TaskSpec): readonly string[] => {
  const ids = h.ofKind(spec, "tool.called").flatMap((event) => (event.title.endsWith("submit_review") ? [event.toolCallId] : []));
  return h.eventsOf(spec).flatMap((event) =>
    (event.kind === "tool.completed" || event.kind === "tool.failed") && ids.includes(event.toolCallId) ? [event.kind === "tool.completed" ? "completed" : "failed"] : [],
  );
};

/** A review task's first turn hands in its review; the member's next message asks it to check again. */
const reviewTwice = async (h: Harness, beforeRepeat: () => void): Promise<TaskSpec> => {
  const { spec } = h.taskFor(submit, { kind: "review", tools: [...toolSetsByKind.review], memory: memoryWithTools });
  h.dispatch(spec);
  await h.waitForKind(spec, "session.saved", 1);
  expect(said(h, spec)).toContain(`submit_review: ${reviewResultText({ reviewRunId: reviewRunIdSchema.parse("review-run-1") })}`);
  beforeRepeat();
  h.steer(spec, submit);
  await h.waitForKind(spec, "session.saved", 2);
  return spec;
};

/** A review whose round is already in, against a core at `serverMinor`: both hand-ins complete, and only the first records. */
const repeatAgainst = async (serverMinor: number): Promise<void> => {
  expect(serverMinor).toBeGreaterThanOrEqual(REVIEW_ALREADY_MINOR);
  const h = await start(serverMinor === PROTOCOL_MINOR ? {} : { serverMinor });
  // The round's review is in: core answers the run before, `already`, by the sidecar's minor.
  const spec = await reviewTwice(h, () => {
    h.server.team.reviewIn = true;
  });
  expect(said(h, spec)).toContain("submit_review: This round's review is already handed in, and it stands as it was. Nothing more is needed.");
  expect(reviewCalls(h, spec)).toEqual(["completed", "completed"]);
  expect(h.server.team.reviews).toHaveLength(1);
  // The sidecar's calls carry its own minor, whatever the connection negotiated: core sends `already` to any from minor 9.
  expect(h.server.team.calls.map((call) => call.minor)).toEqual([String(PROTOCOL_MINOR), String(PROTOCOL_MINOR)]);
  expect(h.logs.filter((record) => record.message === "review submitted").map((record) => record.fields["already"])).toEqual([undefined, true]);
  expect(h.gateway.hellos.length).toBeGreaterThan(0);
  expect(h.gateway.hellos.every((hello) => hello.protocolMinor === PROTOCOL_MINOR)).toBe(true);
  // Every frame the runner sent parsed at the negotiated minor, `session.saved` with no repos among them.
  expect(h.gateway.protocolErrors).toEqual([]);
  expect(h.ofKind(spec, "session.saved").map((saved) => saved.repos)).toEqual([[], []]);
  expect(h.everyEventOnce()).toBe(true);
};

describe("a repeat review against today's core and one a minor behind (ticket 06)", () => {
  it("F-151/c7: against today's core, the runner says its minor in hello and speaks it, and a repeat submit_review is a completed call in the already words that records nothing", async () => {
    await repeatAgainst(PROTOCOL_MINOR);
  }, 180_000);

  it("F-151/c7: against a core one minor behind, the runner still says its own minor in hello, the two speak the core's with no protocol error, and the repeat is a completed call in the already words", async () => {
    await repeatAgainst(PROTOCOL_MINOR - 1);
  }, 180_000);
});
