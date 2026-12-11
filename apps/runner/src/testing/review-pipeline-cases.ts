import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { PrepareLaunchInput } from "@ostra/adapter-sdk";
import { FakeAgentAdapter, fakeMarker, fakeToolArgs, sampleReview, toolSetsByKind } from "@ostra/adapter-sdk/testing";
import { gitShaSchema, repoFullNameSchema, repoIdSchema, taskIdSchema } from "@ostra/protocol";
import type { TaskSpec } from "@ostra/protocol";
import { expect } from "vitest";
import { createAgentRegistry } from "../task-host/agents.ts";
import { harnessAgents, startHarness, startShared } from "./task-host-harness.ts";
import type { Harness, HarnessOptions, Shared } from "./task-host-harness.ts";

// Milestone 2A (F-184/c2, ADR 0081): runner integration cases for the separated review pipeline:
// - `submit_review` supports initial submission ("The review is saved.") and conversational
//   `revision: true` follow-up ("Updated the review findings."), including on PR-less review branches.
// - `task-run` passes `profileRole: spec.agent.role ?? profileRoleOfTaskKind(spec.kind)` into
//   `adapter.prepareLaunch(...)` so every adapter enforces strict role isolation.

export type ReviewPipelineMode = {
  readonly name: "host" | "docker" | "kubernetes";
  readonly makeExecutor?: HarnessOptions["makeExecutor"];
};

const run = promisify(execFile);
const git = async (cwd: string, ...args: readonly string[]): Promise<string> => (await run("git", [...args], { cwd, windowsHide: true })).stdout.trim();

const said = (h: Harness, spec: TaskSpec): string => h.ofKind(spec, "agent.message").map((event) => event.text).join("\n");

const memoryWithTools = { block: "## Memory\n\nNo notes yet.", indexNoteIds: [], alwaysNoteIds: [], omitted: 0, tools: true };

export const reviewPipelineCases = (mode: ReviewPipelineMode) => {
  let current: Shared | undefined;
  let harness: Harness | undefined;

  const shared = (): Shared => {
    if (current === undefined) {
      throw new Error("the cases' setup didn't run");
    }
    return current;
  };

  const bareOf = (name: string): string => path.join(shared().root, "upstream", "repos", "ostra-test", `${name}.git`);

  const pushBranchHead = async (name: string, branch: string, file: string): Promise<{ readonly baseSha: string; readonly headSha: string }> => {
    const work = await mkdtemp(path.join(shared().root, `branch-${name}-`));
    try {
      await git(shared().root, "clone", "--quiet", bareOf(name), work);
      const baseSha = await git(work, "rev-parse", "HEAD");
      await writeFile(path.join(work, file), `Branch change on ${branch}.\n`);
      await git(work, "add", "--all");
      await git(work, "-c", "user.name=Member", "-c", "user.email=member@example.test", "commit", "--quiet", "-m", "branch commit");
      const headSha = await git(work, "rev-parse", "HEAD");
      await git(work, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
      return { baseSha, headSha };
    } finally {
      await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  };

  const start = async (extra: Partial<HarnessOptions> = {}): Promise<Harness> => {
    harness = await startHarness(shared(), {
      ...(mode.makeExecutor === undefined ? {} : { makeExecutor: mode.makeExecutor }),
      ...extra,
    });
    return harness;
  };

  return {
    setup: async (): Promise<void> => {
      current = await startShared(`review-pipeline-${mode.name}`);
    },
    teardown: async (): Promise<void> => {
      await current?.close();
      current = undefined;
    },
    cleanup: async (): Promise<void> => {
      await harness?.close();
      harness = undefined;
    },
    /** F-184/c2: submit_review initial submission and follow-up revision: true on a PR-less review task. */
    submitReviewInitialAndRevision: async (): Promise<void> => {
      const h = await start();
      const branch = "feature/prless-review";
      const commits = await pushBranchHead("test1", branch, "prless.ts");
      const repoName = repoFullNameSchema.parse("ostra-test/test1");
      const base = h.taskFor("unused").spec.repos[0];
      if (base === undefined) throw new Error("no repo in the fixture");
      const reviewRepo = {
        ...base,
        repoId: repoIdSchema.parse("repo-test1"),
        fullName: repoName,
        checkoutDir: "test1",
        branchName: branch,
      };
      const reviewPayload = sampleReview(repoName);
      const { spec } = h.taskFor(fakeMarker("submit-review", fakeToolArgs(reviewPayload)), {
        kind: "review",
        tools: [...toolSetsByKind.review],
        memory: memoryWithTools,
        repos: [reviewRepo],
        review: {
          codeTaskId: taskIdSchema.parse("0196f1a0-code-task-prless"),
          round: 1,
          repos: [{ repoId: reviewRepo.repoId, prNumber: null, baseSha: gitShaSchema.parse(commits.baseSha), headSha: gitShaSchema.parse(commits.headSha) }],
        },
      });

      h.dispatch(spec);
      await h.waitForKind(spec, "session.saved", 1);
      expect(said(h, spec)).toContain("submit_review: The review is saved.");
      expect(h.server.team.reviews).toHaveLength(1);
      expect(h.server.team.reviews[0]?.body.revision).toBeUndefined();

      h.steer(spec, fakeMarker("submit-review", fakeToolArgs({ ...reviewPayload, revision: true })));
      await h.waitForKind(spec, "session.saved", 2);
      expect(said(h, spec)).toContain("submit_review: Updated the review findings.");
      expect(h.server.team.reviews).toHaveLength(2);
      expect(h.server.team.reviews[1]?.body.revision).toBe(true);
      expect(h.logs.some((record) => record.message === "review submitted" && record.fields["revised"] === true)).toBe(true);
      expect(JSON.stringify(h.logs)).not.toContain("whoami");
    },
    /** F-184/c2: task-run passes profileRole (spec.agent.role ?? profileRoleOfTaskKind(spec.kind)) to adapter.prepareLaunch. */
    roleIsolatedExecution: async (): Promise<void> => {
      const preparedInputs: PrepareLaunchInput[] = [];
      const recordingAgents = createAgentRegistry({
        ...harnessAgents,
        "fake-acp-agent-rich": (driver) => {
          const adapter = new FakeAgentAdapter("rich", driver);
          const original = adapter.prepareLaunch.bind(adapter);
          adapter.prepareLaunch = (input) => {
            preparedInputs.push(input);
            return original(input);
          };
          return adapter;
        },
      });
      const h = await start({ agents: recordingAgents });

      const cases: readonly { readonly kind: TaskSpec["kind"]; readonly role?: "coding" | "review" | "refine"; readonly expectedRole: "coding" | "review" | "refine" }[] = [
        { kind: "code", expectedRole: "coding" },
        { kind: "review", expectedRole: "review" },
        { kind: "refine", expectedRole: "refine" },
        { kind: "code", role: "review", expectedRole: "review" },
      ];

      for (const entry of cases) {
        const base = h.taskFor(fakeMarker("say", entry.expectedRole), {
          kind: entry.kind,
          tools: [...toolSetsByKind[entry.kind]],
        });
        const spec: TaskSpec =
          entry.role === undefined ? base.spec : { ...base.spec, agent: { ...base.spec.agent, role: entry.role } };
        if (entry.role !== undefined) {
          h.server.tasks.set(spec.taskId, { spec, credentials: base.credentials });
        }
        h.dispatch(spec);
        await h.waitForKind(spec, "session.saved", 1);
      }

      expect(preparedInputs.map((input) => input.profileRole)).toEqual(cases.map((entry) => entry.expectedRole));
    },
  };
};
