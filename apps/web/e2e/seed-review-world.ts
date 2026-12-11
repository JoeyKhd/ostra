// What the review spec needs (F-102, F-100, F-101, F-035, F-111; milestone 6's ticket 34's sibling,
// ticket 35), in a project the spec made through New project on the fake GitHub's `test1`: the rows
// core's review loop leaves once a task went through a CI round and a findings round to "waiting
// for a reviewer", written as core writes them. The PR's head diff is milestone 3's stored compare;
// CI round 1 failed `test` (its log tail a blob), the AI review's round 1 found a blocking finding
// the agent fixed, its round 2 the reviewing fake's nit, still open; the admin is a requested
// reviewer and a team owns the code. A second task waits at the CI round limit. The throwaway e2e
// database only. Run as `node e2e/seed-review-world.ts '<json>'`; prints one JSON line.

import { createHash, randomUUID } from "node:crypto";

import { sampleReview } from "@ostra/adapter-sdk/testing";
import { createDb } from "@ostra/db";
import { appendServerEvent, fixCiPrompt, fixFindingsPrompt, toStoredDiff } from "@ostra/domain";
import { clientMessageIdSchema, memberIdSchema, repoFullNameSchema, sessionIdSchema, organizationIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import type { SessionId, TaskId } from "@ostra/protocol";
import { z } from "zod";

const args = z
  .discriminatedUnion("action", [
    z.strictObject({ action: z.literal("legacy").optional(), databaseUrl: z.string(), projectId: z.string() }),
    z.strictObject({ action: z.literal("pipeline"), databaseUrl: z.string(), projectId: z.string() }),
    z.strictObject({ action: z.literal("ai-reply"), databaseUrl: z.string(), taskId: z.string(), findingId: z.string().nullable().optional(), body: z.string() }),
    z.strictObject({ action: z.literal("round-2"), databaseUrl: z.string(), taskId: z.string() }),
    z.strictObject({ action: z.literal("github-reviewer"), databaseUrl: z.string(), taskId: z.string(), username: z.string() }),
  ])
  .parse(JSON.parse(process.argv[2] ?? "{}"));
const db = createDb(args.databaseUrl);

const sha = (seed: string): string => createHash("sha1").update(`${seed}-${randomUUID()}`).digest("hex");
const limits = { maxFiles: 300, maxPatchBytes: 1024 * 1024 };

/** The PR's diff on its head, as `diff.fetch` stores it. */
const storeDiffFor = async (organizationId: string, projectId: string, repoId: string, repoFullName: string, head: string) => {
  const stored = toStoredDiff(
    {
      aheadBy: 2,
      behindBy: 0,
      mergeBase: "e".repeat(40),
      files: [
        {
          path: "src/settings/about-section.tsx",
          previousPath: null,
          status: "added",
          additions: 6,
          deletions: 0,
          patch: ["@@ -0,0 +1,6 @@", '+import { appVersion } from "../version";', "+", "+export const AboutSection = () => (", '+  <section aria-labelledby="about">', "+    <p>Version {appVersion}</p>", "+  </section>"].join("\n"),
          truncated: false,
        },
        { path: "src/version.ts", previousPath: null, status: "added", additions: 2, deletions: 0, patch: ["@@ -0,0 +1,2 @@", "+export const appVersion =", '+  import.meta.env.VITE_APP_VERSION ?? "dev";'].join("\n"), truncated: false },
      ],
      filesTruncated: false,
      limits,
    },
    { headSha: head, hostUrl: `https://github.com/${repoFullName}/pull/12/files`, limits },
  );
  await db.diffCache.create({ data: { organizationId, projectId, repoId, baseSha: "e".repeat(40), headSha: head, result: stored } });
};

if (args.action === "ai-reply") {
  const task = await db.task.findUniqueOrThrow({ where: { id: args.taskId }, select: { id: true, organizationId: true, projectId: true } });
  const latestRun = await db.reviewRun.findFirst({ where: { codeTaskId: task.id }, orderBy: { round: "desc" }, select: { id: true } });
  const reviewTask = await db.task.findFirst({ where: { reviewOfTaskId: task.id, kind: "review" }, select: { id: true } });
  await db.reviewMessage.create({
    data: {
      organizationId: task.organizationId,
      projectId: task.projectId,
      codeTaskId: task.id,
      reviewRunId: latestRun?.id ?? null,
      authorKind: "review_ai",
      findingId: args.findingId ?? null,
      body: args.body,
    },
  });
  if (reviewTask !== null) {
    await db.task.update({ where: { id: reviewTask.id }, data: { state: "done" } });
    await db.session.updateMany({ where: { taskId: reviewTask.id, state: { in: ["starting", "running", "waiting", "idle"] } }, data: { state: "ended", outcome: "without_changes", endedAt: new Date() } });
  }
  process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
  await db.$disconnect();
  process.exit(0);
}

if (args.action === "round-2") {
  const task = await db.task.findUniqueOrThrow({ where: { id: args.taskId }, select: { id: true, organizationId: true, projectId: true } });
  const taskRepo = await db.taskRepo.findFirstOrThrow({ where: { taskId: task.id }, include: { repo: true } });
  const reviewTask = await db.task.findFirstOrThrow({ where: { reviewOfTaskId: task.id, kind: "review" }, select: { id: true } });
  const run1 = await db.reviewRun.findFirstOrThrow({ where: { codeTaskId: task.id, round: 1 }, select: { id: true } });
  const head2 = sha("pipeline-head-2");
  await db.taskRepo.update({ where: { id: taskRepo.id }, data: { headSha: head2 } });
  await storeDiffFor(task.organizationId, task.projectId, taskRepo.repoId, taskRepo.repo.fullName, head2);
  const run2 = await db.reviewRun.create({
    data: {
      organizationId: task.organizationId,
      projectId: task.projectId,
      codeTaskId: task.id,
      reviewTaskId: reviewTask.id,
      round: 2,
      state: "ready",
      summary: "Round 2 verified: `src/version.ts` now reads `import.meta.env.VITE_APP_VERSION`. No blocking findings remain.",
      blocking: 0,
      nits: 1,
      heads: [{ repoId: taskRepo.repoId, prNumber: taskRepo.prNumber, baseSha: "e".repeat(40), headSha: head2 }],
    },
  });
  await db.finding.updateMany({
    where: { reviewRunId: run1.id, severity: "blocking" },
    data: { state: "resolved", resolvedInRunId: run2.id },
  });
  await db.finding.create({
    data: {
      organizationId: task.organizationId,
      projectId: task.projectId,
      reviewRunId: run2.id,
      taskRepoId: taskRepo.id,
      path: "src/settings/about-section.tsx",
      line: 4,
      side: "new",
      severity: "nit",
      title: "Add an aria-label to the version badge",
      body: "Round 2 note: consider adding a short accessible label for screen readers.",
      suggestion: null,
      state: "open",
      disposition: "open",
    },
  });
  await db.reviewMessage.create({
    data: {
      organizationId: task.organizationId,
      projectId: task.projectId,
      codeTaskId: task.id,
      reviewRunId: run2.id,
      authorKind: "review_ai",
      body: "Round 2 complete: the blocking issue in `src/version.ts` is resolved. Zero blocking findings remain.",
    },
  });
  await db.task.update({
    where: { id: task.id },
    data: { state: "in_review", subState: "awaiting_human", reviewPipelineState: "awaiting_human" },
  });
  await db.session.updateMany({ where: { taskId: task.id, state: { in: ["starting", "running", "waiting", "idle"] } }, data: { state: "ended", outcome: "with_changes", endedAt: new Date() } });
  process.stdout.write(`${JSON.stringify({ ok: true, run2Id: run2.id })}\n`);
  await db.$disconnect();
  process.exit(0);
}

if (args.action === "github-reviewer") {
  const task = await db.task.findUniqueOrThrow({ where: { id: args.taskId }, select: { id: true, organizationId: true, projectId: true } });
  const taskRepo = await db.taskRepo.findFirstOrThrow({ where: { taskId: task.id }, select: { id: true } });
  const user = await db.user.findFirstOrThrow({ where: { username: args.username }, select: { id: true, githubUserId: true, githubLogin: true } });
  const member = await db.member.findFirstOrThrow({ where: { organizationId: task.organizationId, userId: user.id }, select: { id: true } });
  await db.taskReviewer.upsert({
    where: { taskRepoId_githubUserId: { taskRepoId: taskRepo.id, githubUserId: user.githubUserId ?? "9002" } },
    create: { organizationId: task.organizationId, projectId: task.projectId, taskRepoId: taskRepo.id, githubUserId: user.githubUserId ?? "9002", login: user.githubLogin ?? "alex-gh", memberId: member.id, source: "requested", lastReviewState: null },
    update: { memberId: member.id, source: "requested" },
  });
  process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
  await db.$disconnect();
  process.exit(0);
}

const project = await db.project.findUniqueOrThrow({ where: { id: args.projectId }, include: { repos: { orderBy: { position: "asc" } } } });
const organizationId = organizationIdSchema.parse(project.organizationId);
const projectId = projectIdSchema.parse(project.id);
const repo = project.repos[0];
if (repo === undefined) throw new Error("the project has no repo");
const admin = await db.member.findFirstOrThrow({ where: { organizationId, role: "admin" }, orderBy: { createdAt: "asc" } });

/** A code task with an ended session, in the state given. */
const codeTask = async (
  title: string,
  data: {
    readonly state: "in_review" | "needs_you";
    readonly subState?: "waiting_for_reviewer" | "awaiting_human" | "ai_review";
    readonly reviewPipelineState?: "none" | "ai_reviewing" | "awaiting_human" | "fixing" | "completed";
    readonly reviewCompletedAt?: Date;
    readonly reviewCompletedByMemberId?: string;
    readonly needsYouReason?: "round_cap";
    readonly ciRounds: number;
    readonly reviewRounds: number;
    readonly automaticTurns: number;
  },
) => {
  const task = await db.task.create({
    data: {
      organizationId,
      projectId,
      kind: "code",
      source: "prompt",
      title,
      prompt: title,
      branchName: `ostra/${randomUUID().slice(0, 8)}-review`,
      driverMemberId: admin.id,
      creatorMemberId: admin.id,
      ...data,
    },
  });
  const session = await db.session.create({ data: { organizationId, projectId, taskId: task.id, origin: "new", state: "ended", outcome: "with_changes", endedAt: new Date() } });
  return { taskId: taskIdSchema.parse(task.id), sessionId: sessionIdSchema.parse(session.id), branchName: task.branchName };
};

/** The PR's diff on its head, as `diff.fetch` stores it. */
const storeDiff = async (head: string) => storeDiffFor(organizationId, projectId, repo.id, repo.fullName, head);

if (args.action === "pipeline") {
  // Ensure a review profile exists with a listed model + allowed provider on this project
  const listedEntry = await db.providerListEntry.findFirst({ where: { organizationId, projectId: null }, orderBy: { createdAt: "asc" } });
  const model =
    (listedEntry === null ? null : await db.model.findFirst({ where: { organizationId, providerId: listedEntry.providerId, listed: true }, include: { provider: { select: { name: true } } }, orderBy: { createdAt: "asc" } })) ??
    (await db.model.findFirst({ where: { organizationId, listed: true }, include: { provider: { select: { name: true } } }, orderBy: { createdAt: "asc" } })) ??
    (await db.model.findFirst({ where: { organizationId }, include: { provider: { select: { name: true } } }, orderBy: { createdAt: "asc" } }));
  const reviewProfile =
    (await db.agentProfile.findFirst({ where: { organizationId, role: "review", archivedAt: null }, orderBy: { createdAt: "asc" } })) ??
    (await db.agentProfile.create({
      data: {
        organizationId,
        name: "Review",
        role: "review",
        builtIn: true,
        builtInKind: "review",
        adapter: "opencode",
        modelId: model?.id ?? null,
        modelCatalogId: model?.catalogId ?? "anthropic/claude-sonnet-4-5",
        providerId: model?.providerId ?? null,
      },
    }));
  if (model !== null) {
    if (reviewProfile.modelId === null) {
      await db.agentProfile.update({ where: { id: reviewProfile.id }, data: { modelId: model.id, modelCatalogId: model.catalogId, providerId: model.providerId } });
    }
    const inOrg = await db.providerListEntry.findFirst({ where: { organizationId, projectId: null, providerId: model.providerId } });
    if (inOrg === null) {
      await db.providerListEntry.create({ data: { organizationId, projectId: null, providerId: model.providerId } });
    }
    if (project.ownProviders) {
      const inProj = await db.providerListEntry.findFirst({ where: { organizationId, projectId, providerId: model.providerId } });
      if (inProj === null) {
        await db.providerListEntry.create({ data: { organizationId, projectId, providerId: model.providerId } });
      }
    }
  }
  await db.project.update({ where: { id: projectId }, data: { defaultReviewProfileId: reviewProfile.id } });

  // Seed a second active member with a verified GitHub link so optional Ask on GitHub works
  const reviewerUser =
    (await db.user.findFirst({ where: { username: "e2e-gh-reviewer" } })) ??
    (await db.user.create({
      data: {
        id: randomUUID(),
        name: "Alex Reviewer",
        email: `alex-reviewer-${randomUUID().slice(0, 6)}@example.com`,
        username: "e2e-gh-reviewer",
        emailVerified: true,
        githubUserId: "9002",
        githubLogin: "alex-gh",
        githubLinkedAt: new Date(),
      },
    }));
  if (reviewerUser.githubUserId === null) {
    await db.user.update({
      where: { id: reviewerUser.id },
      data: { githubUserId: "9002", githubLogin: "alex-gh", githubLinkedAt: new Date() },
    });
  }
  const existingReviewerMember = await db.member.findFirst({ where: { organizationId, userId: reviewerUser.id } });
  if (existingReviewerMember === null) {
    await db.member.create({ data: { id: randomUUID(), organizationId, userId: reviewerUser.id, role: "member", state: "active", createdAt: new Date() } });
  }

  // 1. A code task in `awaiting_human` with zero GitHub reviewers, 1 blocking finding + 1 nit
  const awaiting = await codeTask("Add settings version badge", {
    state: "in_review",
    subState: "awaiting_human",
    reviewPipelineState: "awaiting_human",
    ciRounds: 0,
    reviewRounds: 0,
    automaticTurns: 0,
  });
  const head1 = sha("pipeline-head-1");
  const prUrl = `https://github.com/${repo.fullName}/pull/21`;
  const taskRepo = await db.taskRepo.create({
    data: { organizationId, projectId, taskId: awaiting.taskId, repoId: repo.id, branchName: awaiting.branchName, baseBranch: "main", state: "pr_open", headSha: head1, ahead: true, prNumber: 21, prUrl, prTitle: "Add settings version badge" },
  });
  await db.taskPullRequest.create({ data: { organizationId, projectId, taskRepoId: taskRepo.id, number: 21, url: prUrl, branchName: awaiting.branchName } });
  await storeDiff(head1);
  await db.ciRun.create({
    data: { organizationId, projectId, taskRepoId: taskRepo.id, headSha: head1, state: "passed", checks: [{ name: "test", conclusion: "success", externalId: "11" }], completedAt: new Date() },
  });
  const reviewTask = await db.task.create({
    data: {
      organizationId,
      projectId,
      kind: "review",
      source: "prompt",
      title: "Review: Add settings version badge",
      prompt: "Review PR #21 read-only.",
      branchName: `${awaiting.branchName}--review`,
      state: "done",
      reviewOfTaskId: awaiting.taskId,
      origin: "pr_review",
      driverMemberId: admin.id,
      creatorMemberId: admin.id,
      agentProfileId: reviewProfile.id,
    },
  });
  const run1 = await db.reviewRun.create({
    data: {
      organizationId,
      projectId,
      codeTaskId: awaiting.taskId,
      reviewTaskId: reviewTask.id,
      round: 1,
      state: "ready",
      summary: "Found 1 blocking issue in `src/version.ts` and 1 minor cleanup note in `src/settings/about-section.tsx`.",
      blocking: 1,
      nits: 1,
      heads: [{ repoId: repo.id, prNumber: 21, baseSha: "e".repeat(40), headSha: head1 }],
    },
  });
  const blockingFinding = await db.finding.create({
    data: {
      organizationId,
      projectId,
      reviewRunId: run1.id,
      taskRepoId: taskRepo.id,
      path: "src/version.ts",
      line: 2,
      side: "new",
      severity: "blocking",
      title: "Read the version at build time",
      body: "Ensure `VITE_APP_VERSION` is injected safely at build time instead of relying on runtime env.",
      suggestion: 'export const appVersion = import.meta.env.VITE_APP_VERSION ?? "0.0.0";',
      state: "open",
      disposition: "fix",
    },
  });
  const nitFinding = await db.finding.create({
    data: {
      organizationId,
      projectId,
      reviewRunId: run1.id,
      taskRepoId: taskRepo.id,
      path: "src/settings/about-section.tsx",
      line: 4,
      side: "new",
      severity: "nit",
      title: "Name the version region explicitly",
      body: "Use a clear heading inside `<section aria-labelledby=\"about\">` so the landmark is named.",
      suggestion: null,
      state: "open",
      disposition: "open",
    },
  });
  await db.reviewMessage.create({
    data: {
      organizationId,
      projectId,
      codeTaskId: awaiting.taskId,
      reviewRunId: run1.id,
      authorKind: "review_ai",
      body: "Round 1 complete: found 1 blocking issue in `src/version.ts` and 1 nit in `src/settings/about-section.tsx`. Ask about any finding or queue fixes to send back to coding.",
    },
  });

  // 2. A second code task actively in `ai_reviewing` for visual inspection
  const reviewing = await codeTask("Verify payment rounding guard", {
    state: "in_review",
    subState: "ai_review",
    reviewPipelineState: "ai_reviewing",
    ciRounds: 0,
    reviewRounds: 0,
    automaticTurns: 0,
  });
  const revHead = sha("pipeline-rev-head");
  const revPrUrl = `https://github.com/${repo.fullName}/pull/22`;
  const revRepo = await db.taskRepo.create({
    data: { organizationId, projectId, taskId: reviewing.taskId, repoId: repo.id, branchName: reviewing.branchName, baseBranch: "main", state: "pr_open", headSha: revHead, ahead: true, prNumber: 22, prUrl: revPrUrl, prTitle: "Verify payment rounding guard" },
  });
  await db.taskPullRequest.create({ data: { organizationId, projectId, taskRepoId: revRepo.id, number: 22, url: revPrUrl, branchName: reviewing.branchName } });
  await storeDiff(revHead);
  const revReviewTask = await db.task.create({
    data: {
      organizationId,
      projectId,
      kind: "review",
      source: "prompt",
      title: "Review: Verify payment rounding guard",
      prompt: "Review PR #22 read-only.",
      branchName: `${reviewing.branchName}--review`,
      state: "running",
      reviewOfTaskId: reviewing.taskId,
      origin: "pr_review",
      driverMemberId: admin.id,
      creatorMemberId: admin.id,
      agentProfileId: reviewProfile.id,
    },
  });
  await db.reviewRun.create({
    data: {
      organizationId,
      projectId,
      codeTaskId: reviewing.taskId,
      reviewTaskId: revReviewTask.id,
      round: 1,
      state: "running",
      heads: [{ repoId: repo.id, prNumber: 22, baseSha: "e".repeat(40), headSha: revHead }],
    },
  });

  process.stdout.write(
    `${JSON.stringify({
      taskId: awaiting.taskId,
      taskRepoId: taskRepo.id,
      blockingFindingId: blockingFinding.id,
      nitFindingId: nitFinding.id,
      aiReviewingTaskId: reviewing.taskId,
      reviewerName: reviewerUser.name,
      providerName: model?.provider.name ?? null,
    })}\n`,
  );
  await db.$disconnect();
  process.exit(0);
}

// ---- the task waiting for a reviewer (legacy 19-review.spec.ts) ----
const reviewed = await codeTask("Show the app version in Settings", {
  state: "in_review",
  subState: "waiting_for_reviewer",
  reviewPipelineState: "completed",
  reviewCompletedAt: new Date(),
  reviewCompletedByMemberId: admin.id,
  ciRounds: 1,
  reviewRounds: 1,
  automaticTurns: 2,
});
const head1 = sha("head-1");
const head2 = sha("head-2");
const head3 = sha("head-3");
const prUrl = `https://github.com/${repo.fullName}/pull/12`;
const taskRepo = await db.taskRepo.create({
  data: { organizationId, projectId, taskId: reviewed.taskId, repoId: repo.id, branchName: reviewed.branchName, baseBranch: "main", state: "pr_open", headSha: head3, prNumber: 12, prUrl, prTitle: "Show the app version in Settings" },
});
await db.taskPullRequest.create({ data: { organizationId, projectId, taskRepoId: taskRepo.id, number: 12, url: prUrl, branchName: reviewed.branchName } });
await storeDiff(head3);
// CI round 1: `test` failed on the first head, its log tail handed to the agent.
const log = await db.blob.create({ data: { organizationId, store: "postgres", key: `ci-${randomUUID()}`, purpose: "ci-log", contentType: "text/plain", size: 64, sha256: "0".repeat(64) } });
await db.ciRun.create({ data: { organizationId, projectId, taskRepoId: taskRepo.id, headSha: head1, state: "failed", checks: [{ name: "test", conclusion: "failure", externalId: "1" }, { name: "lint", conclusion: "success", externalId: "2" }], logBlobIds: [{ name: "test", blobId: log.id }], completedAt: new Date(Date.now() - 30 * 60_000) } });
await db.ciRun.create({ data: { organizationId, projectId, taskRepoId: taskRepo.id, headSha: head3, state: "passed", checks: [{ name: "build", conclusion: "success", externalId: "3" }, { name: "test", conclusion: "success", externalId: "4" }, { name: "lint", conclusion: "success", externalId: "5" }], completedAt: new Date() } });
// The AI review's two rounds: round 1's blocking finding fixed, round 2's nit (the reviewing fake's) open.
const heads = (head: string) => [{ repoId: repo.id, prNumber: 12, baseSha: "e".repeat(40), headSha: head }];
const run1 = await db.reviewRun.create({ data: { organizationId, projectId, codeTaskId: reviewed.taskId, round: 1, state: "posted", summary: "One problem.", blocking: 1, nits: 0, postedAt: new Date(Date.now() - 20 * 60_000), heads: heads(head2) } });
const run2 = await db.reviewRun.create({ data: { organizationId, projectId, codeTaskId: reviewed.taskId, round: 2, state: "posted", summary: "Nothing blocking.", blocking: 0, nits: 1, postedAt: new Date(), heads: heads(head3) } });
const fakeReview = sampleReview(repoFullNameSchema.parse(repo.fullName));
const nit = fakeReview.findings.find((finding) => finding.severity === "nit");
const blocking = fakeReview.findings.find((finding) => finding.severity === "blocking");
if (nit === undefined || blocking === undefined) throw new Error("the reviewing fake's sample has no nit or blocking finding");
await db.finding.create({
  data: { organizationId, projectId, reviewRunId: run1.id, taskRepoId: taskRepo.id, path: "src/version.ts", line: 2, side: "new", severity: "blocking", title: "Read the version at build time", body: "`process.env` isn't defined in the browser bundle.", suggestion: null, postedAs: "line_comment", state: "resolved", resolvedInRunId: run2.id },
});
const openNit = await db.finding.create({
  data: { organizationId, projectId, reviewRunId: run2.id, taskRepoId: taskRepo.id, path: "src/settings/about-section.tsx", line: 4, side: "new", severity: "nit", title: nit.title, body: nit.body, suggestion: nit.suggestion, postedAs: "line_comment", state: "open" },
});
await db.reviewMessage.create({ data: { organizationId, projectId, codeTaskId: reviewed.taskId, reviewRunId: run1.id, authorKind: "review_ai", body: "One problem." } });
await db.reviewMessage.create({ data: { organizationId, projectId, codeTaskId: reviewed.taskId, reviewRunId: run2.id, authorKind: "review_ai", body: "Nothing blocking." } });
await db.taskReviewer.create({ data: { organizationId, projectId, taskRepoId: taskRepo.id, githubUserId: "9001", login: "demo-gh", memberId: admin.id, source: "requested", lastReviewState: null } });
await db.taskReviewer.create({ data: { organizationId, projectId, taskRepoId: taskRepo.id, teamSlug: "fake-org/frontend", source: "codeowners" } });
/**
 * Milestone 10 (ticket 12): a round's message, written with its round as `start-round.ts` does, which
 * the thread draws as ostra's outlined bubble with its round (a capped round has none).
 */
const roundMessage = async (taskId: TaskId, sessionId: SessionId, at: number, intent: "fix-ci" | "fix-findings", text: string): Promise<void> => {
  await db.$transaction((tx) =>
    appendServerEvent(tx, { organizationId, projectId, taskId, sessionId, at, event: { kind: "user.message", memberId: memberIdSchema.parse(admin.id), clientMessageId: clientMessageIdSchema.parse(randomUUID()), text, delivery: "queued", intent } }),
  );
};
const ciAt = Date.now() - 29 * 60_000;
const findingsAt = Date.now() - 19 * 60_000;
await db.taskRound.create({ data: { organizationId, projectId, taskId: reviewed.taskId, kind: "ci", number: 1, automatic: true, causeRef: `${head1}.1`, state: "started", createdAt: new Date(ciAt) } });
await roundMessage(reviewed.taskId, reviewed.sessionId, ciAt, "fix-ci", fixCiPrompt([{ name: "test", conclusion: "failure", logFile: `${log.id}.log` }]));
await db.taskRound.create({ data: { organizationId, projectId, taskId: reviewed.taskId, kind: "findings", number: 1, automatic: true, causeRef: run1.id, state: "started", createdAt: new Date(findingsAt) } });
await roundMessage(
  reviewed.taskId,
  reviewed.sessionId,
  findingsAt,
  "fix-findings",
  fixFindingsPrompt([{ repo: repo.fullName, path: "src/version.ts", line: 2, side: "new", severity: "blocking", title: "Read the version at build time", body: "`process.env` isn't defined in the browser bundle." }]),
);
await db.needsYouItem.create({ data: { organizationId, projectId, taskId: reviewed.taskId, reason: "waiting_for_reviewer", audience: "reviewer" } });

// ---- the task at the CI round limit ----
const capped = await codeTask("Fix the flaky date test", { state: "needs_you", needsYouReason: "round_cap", ciRounds: 2, reviewRounds: 0, automaticTurns: 2 });
const cappedHead = sha("capped");
const cappedRepo = await db.taskRepo.create({
  data: { organizationId, projectId, taskId: capped.taskId, repoId: repo.id, branchName: capped.branchName, baseBranch: "main", state: "pr_open", headSha: cappedHead, prNumber: 13, prUrl: `https://github.com/${repo.fullName}/pull/13`, prTitle: "Fix the flaky date test" },
});
await db.ciRun.create({ data: { organizationId, projectId, taskRepoId: cappedRepo.id, headSha: cappedHead, state: "failed", checks: [{ name: "e2e", conclusion: "failure", externalId: "9" }], logBlobIds: [{ name: "e2e", blobId: log.id }], completedAt: new Date() } });
for (const [number, state] of [[1, "started"], [2, "started"], [3, "capped"]] as const) {
  const at = Date.now() - (4 - number) * 10 * 60_000;
  await db.taskRound.create({ data: { organizationId, projectId, taskId: capped.taskId, kind: "ci", number, automatic: true, causeRef: `${cappedHead}.${String(number)}`, state, createdAt: new Date(at) } });
  if (state === "started") await roundMessage(capped.taskId, capped.sessionId, at, "fix-ci", fixCiPrompt([{ name: "e2e", conclusion: "failure", logFile: `${log.id}.log` }]));
}
await db.$transaction((tx) => appendServerEvent(tx, { organizationId, projectId, taskId: capped.taskId, sessionId: capped.sessionId, at: Date.now(), event: { kind: "round.capped", round: "ci", reason: "rounds" } }));
await db.needsYouItem.create({ data: { organizationId, projectId, taskId: capped.taskId, reason: "round_cap", audience: "driver" } });

process.stdout.write(`${JSON.stringify({ taskId: reviewed.taskId, cappedTaskId: capped.taskId, findingId: openNit.id, taskRepoId: taskRepo.id, logFile: `${log.id}.log` })}\n`);
await db.$disconnect();
