import { describe, expect, it } from "vitest";

import type { TaskEvent } from "@ostra/protocol";
import { eventFixtures } from "@ostra/protocol/testing";

import { foldTaskEvents } from "./fold.ts";
import { storeEvents } from "./testing/index.ts";
import type { TaskUIMessage } from "./ui-types.ts";

// F-155 (2026-12-10): the pull request bar keeps the state, so the thread keeps only history lines:
// a person's approval on the code host, and a code task's AI review result (F-100/c6's line moved).

const f = eventFixtures;

const systemKinds = (messages: readonly TaskUIMessage[]): readonly string[] =>
  messages.flatMap((message) => message.parts.flatMap((part) => (part.type === "data-system" ? [part.data.event.kind] : [])));

const fold = (events: readonly TaskEvent[], taskKind: "code" | "review"): TaskUIMessage[] => foldTaskEvents(storeEvents(events), [], { taskKind });

describe("the thread's history lines for a pull request", () => {
  it("F-155/c8: an approval on the code host is a history line; a change request and a dismissal draw none", () => {
    const approved: TaskEvent = f["pr.reviewed"];
    expect(systemKinds(fold([approved], "code"))).toEqual(["pr.reviewed"]);
    expect(systemKinds(fold([{ ...approved, state: "changes_requested" }], "code"))).toEqual([]);
    expect(systemKinds(fold([{ ...approved, state: "dismissed" }], "code"))).toEqual([]);
  });

  it("F-155/c8: a code task's AI review result is a history line outside its turns, once per round", () => {
    const submitted = f["review.submitted"];
    const messages = fold([f["turn.started"], submitted, { ...submitted, repeat: true }], "code");
    expect(systemKinds(messages)).toEqual(["review.submitted"]);
    // A review task keeps its hand-in as its turn's result (F-151/c7), never a history line.
    expect(systemKinds(fold([f["turn.started"], submitted], "review"))).toEqual([]);
  });
});
