import { describe, expect, expectTypeOf, it } from "vitest";

import { AGENT_PROFILE_ROLES } from "../agent/agents.ts";
import {
  agentProfileRoleSchema,
  profileRoleOfTaskKind,
  taskKindOfProfileRole,
} from "../agent/profile-role.ts";
import { taskEventSchema } from "../events/agent-events.ts";
import { reviewMessageIdSchema } from "../ids.ts";
import type { ReviewMessageId, TaskId } from "../ids.ts";
import {
  encodeReviewRequestForMinor,
  reviewRequestFromTool,
  reviewResultText,
  submitReviewInputSchema,
} from "../mcp/tools.ts";
import {
  encodeTaskSpecForMinor,
  isTaskOfferable,
  taskNotOfferableWords,
  taskSpecMinMinor,
  taskSpecNeedsMinor14,
  taskSpecResponseSchemaFor,
  taskSpecSchema,
  taskSpecSchemaV13,
} from "../task/spec.ts";
import {
  eventFixtures,
  fixtureDigests,
  fixtureIds as ids,
  minor14ReviewRequestFixture,
  minor14ReviewSavedFixture,
  minor5HttpFixtures,
  minor7ReviewRequestFixture,
  submitReviewRevisionInputFixture,
  taskSpecPrLessReviewFixture,
  taskSpecReviewFixture,
  taskSpecRoleOverrideFixture,
} from "../testing/fixtures.ts";
import {
  REVIEW_REVISION_MINOR,
  reviewAnswerFor,
  reviewRequestSchema,
  reviewRequestSchemaV13,
  reviewResponseSchemaV13,
  reviewSavedSchema,
  reviewSavedSchemaV13,
} from "./http.ts";
import { downFrameCodec, httpDownFrameCodec, upFrameCodec } from "./messages.ts";
import { minorWindow, negotiate, PROTOCOL_MAJOR, PROTOCOL_MINOR } from "./version.ts";

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("the version (minor 14)", () => {
  it("F-184: is minor 14; a minor-13 peer is inside the window and a minor-12 peer is outside it", () => {
    expect(PROTOCOL_MINOR).toBe(14);
    expect(minorWindow(PROTOCOL_MINOR)).toEqual({ min: 13, max: 15 });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 13)).toEqual({ ok: true, minor: 13 });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 14)).toEqual({ ok: true, minor: 14 });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 15)).toEqual({ ok: true, minor: 14 });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 12)).toEqual({ ok: false, reason: "minor", window: { min: 13, max: 15 } });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 16)).toEqual({ ok: false, reason: "minor", window: { min: 13, max: 15 } });
    expect(negotiate(13, PROTOCOL_MAJOR, PROTOCOL_MINOR)).toEqual({ ok: true, minor: 13 });
    expect(upFrameCodec.minors).toContain(14);
    expect(downFrameCodec.minors).toContain(14);
    expect(httpDownFrameCodec.minors).toContain(14);
  });
});

describe("AgentProfileRole and ReviewMessageId", () => {
  it("F-184/c1: agentProfileRoleSchema parses coding, review, and refine and maps cleanly to/from TaskKind", () => {
    expect(AGENT_PROFILE_ROLES).toEqual(["coding", "review", "refine"]);
    expect(agentProfileRoleSchema.options).toEqual(["coding", "review", "refine"]);
    expect(agentProfileRoleSchema.safeParse("admin").success).toBe(false);

    expect(profileRoleOfTaskKind("code")).toBe("coding");
    expect(profileRoleOfTaskKind("review")).toBe("review");
    expect(profileRoleOfTaskKind("refine")).toBe("refine");

    expect(taskKindOfProfileRole("coding")).toBe("code");
    expect(taskKindOfProfileRole("review")).toBe("review");
    expect(taskKindOfProfileRole("refine")).toBe("refine");
  });

  it("F-184/c4: reviewMessageIdSchema parses non-empty IDs and stays distinct from TaskId and string", () => {
    expect(reviewMessageIdSchema.parse(ids.reviewMessage)).toBe(ids.reviewMessage);
    for (const bad of ["", " ", "has space", "line\nbreak"]) {
      expect(reviewMessageIdSchema.safeParse(bad).success, bad).toBe(false);
    }
    expectTypeOf<ReviewMessageId>().not.toEqualTypeOf<TaskId>();
    expectTypeOf<ReviewMessageId>().not.toEqualTypeOf<string>();
  });
});

describe("TaskSpec minor 14 role and PR-less review targets", () => {
  it("F-184/c2, F-184/c3: accepts agent.role and nullable prNumber at minor 14, while minor 13 strictly rejects them", () => {
    expect(taskSpecResponseSchemaFor(14)).toBe(taskSpecSchema);
    expect(taskSpecResponseSchemaFor(13)).toBe(taskSpecSchemaV13);

    expect(taskSpecSchema.parse(roundTrip(taskSpecPrLessReviewFixture))).toEqual(taskSpecPrLessReviewFixture);
    expect(taskSpecSchema.parse(roundTrip(taskSpecRoleOverrideFixture))).toEqual(taskSpecRoleOverrideFixture);

    expect(taskSpecSchemaV13.safeParse(roundTrip(taskSpecPrLessReviewFixture)).success).toBe(false);
    expect(taskSpecSchemaV13.safeParse(roundTrip(taskSpecRoleOverrideFixture)).success).toBe(false);
  });

  it("F-184/c2, F-184/c3: gates PR-less reviews and role overrides on minor 14 and encodes matching roles down for minor 13", () => {
    expect(taskSpecNeedsMinor14(taskSpecPrLessReviewFixture)).toBe(true);
    expect(taskSpecMinMinor(taskSpecPrLessReviewFixture)).toBe(14);
    expect(isTaskOfferable(taskSpecPrLessReviewFixture, 13)).toEqual({
      offerable: false,
      reason: "pr-less-review",
      minMinor: 14,
    });
    expect(isTaskOfferable(taskSpecPrLessReviewFixture, 14)).toEqual({ offerable: true });
    expect(taskNotOfferableWords("pr-less-review", 14)).toContain("1.14");
    expect(() => encodeTaskSpecForMinor(taskSpecPrLessReviewFixture, 13)).toThrow(/isTaskOfferable/);

    expect(taskSpecNeedsMinor14(taskSpecRoleOverrideFixture)).toBe(true);
    expect(taskSpecMinMinor(taskSpecRoleOverrideFixture)).toBe(14);
    expect(isTaskOfferable(taskSpecRoleOverrideFixture, 13)).toEqual({
      offerable: false,
      reason: "profile-role",
      minMinor: 14,
    });
    expect(isTaskOfferable(taskSpecRoleOverrideFixture, 14)).toEqual({ offerable: true });
    expect(taskNotOfferableWords("profile-role", 14)).toContain("1.14");

    const matchingRoleSpec = {
      ...taskSpecReviewFixture,
      agent: { ...taskSpecReviewFixture.agent, role: "review" as const },
    };
    expect(taskSpecNeedsMinor14(matchingRoleSpec)).toBe(false);
    expect(isTaskOfferable(matchingRoleSpec, 13)).toEqual({ offerable: true });
    const downEncoded = encodeTaskSpecForMinor(matchingRoleSpec, 13);
    expect("role" in downEncoded.agent).toBe(false);
    expect(taskSpecSchemaV13.parse(roundTrip(downEncoded))).toEqual(downEncoded);

    // Subscription-paid agent specs also support `role` and strip cleanly at minor 13.
    const subscriptionReview = {
      ...taskSpecReviewFixture,
      agent: {
        profileId: ids.profile,
        adapter: "claude-code",
        paidBy: "member-subscription" as const,
        providerId: null,
        modelId: null,
        endpointModelId: "claude-sonnet-4-5",
        apiFormat: "anthropic-messages" as const,
        instructions: "Be thorough.",
        role: "review" as const,
      },
    };
    expect(taskSpecSchema.parse(roundTrip(subscriptionReview))).toEqual(subscriptionReview);
    const downSub = encodeTaskSpecForMinor(subscriptionReview, 13);
    expect("role" in downSub.agent).toBe(false);
    expect(taskSpecSchemaV13.parse(roundTrip(downSub))).toEqual(downSub);
  });

  it("F-184/c3: PR-less review specs allow omitted prNumber as well as null prNumber", () => {
    const omittedPr = {
      ...taskSpecReviewFixture,
      review: {
        codeTaskId: ids.codeTask,
        round: 2,
        repos: [{ repoId: ids.repo, baseSha: fixtureDigests.baseSha, headSha: fixtureDigests.headSha }],
      },
    };
    expect(taskSpecSchema.parse(roundTrip(omittedPr))).toEqual(omittedPr);
    expect(taskSpecNeedsMinor14(omittedPr)).toBe(true);
    expect(isTaskOfferable(omittedPr, 13)).toEqual({ offerable: false, reason: "pr-less-review", minMinor: 14 });
  });
});

describe("submit_review revision and answer down-encoding (minor 14)", () => {
  it("F-184/c4: submit_review accepts revision: true and down-encodes below minor 14", () => {
    expect(REVIEW_REVISION_MINOR).toBe(14);
    expect(submitReviewInputSchema.parse(roundTrip(submitReviewRevisionInputFixture))).toEqual(
      submitReviewRevisionInputFixture,
    );
    expect(
      reviewRequestFromTool(submitReviewRevisionInputFixture, [{ repoId: ids.repo, fullName: "ostra-test/test1" }]),
    ).toEqual({
      ok: true,
      value: minor14ReviewRequestFixture,
    });
    expect(reviewRequestSchema.parse(roundTrip(minor14ReviewRequestFixture))).toEqual(minor14ReviewRequestFixture);
    expect(reviewRequestSchemaV13.safeParse(roundTrip(minor14ReviewRequestFixture)).success).toBe(false);

    expect(encodeReviewRequestForMinor(minor14ReviewRequestFixture, 14)).toEqual(minor14ReviewRequestFixture);
    const encoded13 = encodeReviewRequestForMinor(minor14ReviewRequestFixture, 13);
    expect("revision" in encoded13).toBe(false);
    expect(reviewRequestSchemaV13.parse(roundTrip(encoded13))).toEqual(encoded13);

    const withAttachmentAndRevision = { ...minor7ReviewRequestFixture, revision: true };
    const encoded6 = encodeReviewRequestForMinor(withAttachmentAndRevision, 6);
    expect("revision" in encoded6).toBe(false);
    expect("attachmentIds" in (encoded6.findings[0] ?? {})).toBe(false);
  });

  it("F-184/c4: reviewAnswerFor strips revised below minor 14 and keeps already at 9..13", () => {
    expect(reviewAnswerFor(14, minor14ReviewSavedFixture)).toEqual(minor14ReviewSavedFixture);
    expect(reviewSavedSchema.parse(roundTrip(minor14ReviewSavedFixture))).toEqual(minor14ReviewSavedFixture);
    expect(reviewSavedSchemaV13.safeParse(roundTrip(minor14ReviewSavedFixture)).success).toBe(false);

    const stripped13 = reviewAnswerFor(13, { reviewRunId: ids.reviewRun, already: true, revised: true });
    expect(stripped13).toEqual({ reviewRunId: ids.reviewRun, already: true });
    expect(reviewResponseSchemaV13.parse(roundTrip(stripped13))).toEqual(stripped13);

    const stripped8 = reviewAnswerFor(8, { reviewRunId: ids.reviewRun, already: true, revised: true });
    expect(stripped8).toEqual({ reviewRunId: ids.reviewRun });

    expect(reviewResultText(minor14ReviewSavedFixture)).toContain("Updated the review findings");
    expect(reviewResultText(minor5HttpFixtures.reviewSaved)).toContain("The review is saved");
  });

  it("F-184/c4: review.submitted event accepts optional revised: true", () => {
    const revisedEvent = { ...eventFixtures["review.submitted"], revised: true as const };
    expect(taskEventSchema.parse(roundTrip(revisedEvent))).toEqual(revisedEvent);
  });
});
