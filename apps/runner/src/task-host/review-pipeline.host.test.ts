import { afterAll, afterEach, beforeAll, describe, it } from "vitest";
import { reviewPipelineCases } from "../testing/review-pipeline-cases.ts";

const cases = reviewPipelineCases({ name: "host" });

beforeAll(cases.setup, 60_000);
afterAll(cases.teardown, 60_000);
afterEach(cases.cleanup, 120_000);

describe("review pipeline and role parity on host (F-184/c2)", () => {
  it("F-184/c2: submit_review handles initial save and revision: true on a PR-less review task", cases.submitReviewInitialAndRevision, 180_000);
  it("F-184/c2: passes profileRole from spec.agent.role with task kind fallback into adapter.prepareLaunch", cases.roleIsolatedExecution, 180_000);
});
