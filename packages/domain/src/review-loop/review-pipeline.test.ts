import { randomUUID } from "node:crypto";

import { createTestDatabase, seedIsolationFixture } from "@ostra/db/testing";
import type { IsolationFixture, TestDatabase } from "@ostra/db/testing";
import {
  agentProfileIdSchema,
  claudeSubscriptionIdSchema,
  clientMessageIdSchema,
  commandIdSchema,
  connectionIdSchema,
  findingIdSchema,
  gitShaSchema,
  memberIdSchema,
  organizationIdSchema,
  providerIdSchema,
  repoFullNameSchema,
  repoIdSchema,
  reviewRunIdSchema,
  segmentIdSchema,
  sessionIdSchema,
  taskIdSchema,
  turnIdSchema,
} from "@ostra/protocol";
import type { MemberId, OrganizationId, ProjectId } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MemberScope } from "../access.ts";
import { ensureClaudeCodeSubscriptionProfile } from "../claude/setup.ts";
import type { JobName, JobPayload } from "../jobs.ts";
import type { CommandOutbox, JobQueue, Ports } from "../ports.ts";
import { postgresAuditLog, postgresChangeNotices } from "../postgres-ports.ts";
import { modelNameSchema } from "../providers/model-name.ts";
import { FakeModelProvider, FakeReviewCodeHost, FakeSecretStore } from "../testing/fake-adapters.ts";
import { archiveAgentProfile, profilesForMember, saveAgentProfile, setProjectDefaultProfile } from "../use-cases/agent-profile-setup.ts";
import { createProject } from "../use-cases/create-project.ts";
import { moveTaskInTx } from "../use-cases/moves.ts";
import { ensureBuiltInKindProfilesInTx } from "../use-cases/refine-drafts.ts";
import { recordWorkSaved } from "../use-cases/sessions-m2.ts";
import { resolveStartProfileInTx } from "../use-cases/task-profile.ts";
import { reviewableTaskReposInTx } from "./loop.ts";
import { requestAiReview } from "./request-review.ts";
import { postReview, reviewProfileInTx, startReview, submitReview } from "./review.ts";
import { completeReview, isHeadsStale, publishReviewToGithub, reopenReviewPipeline, replyToReview, sendCiFixes, sendReviewFixes, setFindingDisposition } from "./review-pipeline.ts";
import { settleReviewTaskInTx } from "./review-rests.ts";

type EnqueuedJob = { readonly name: JobName; readonly payload: unknown };
type EnqueuedCommand = { readonly kind: string; readonly body: unknown };

let test: TestDatabase;
let fixture: IsolationFixture;
let organizationId: OrganizationId;
let projectId: ProjectId;
let memberId: MemberId;
let adminScope: MemberScope;

const NOW = Date.parse("2026-12-11T12:00:00Z");
const clock = { now: () => NOW };
const secretStore = new FakeSecretStore();
const codeHost = new FakeReviewCodeHost();
const modelProvider = new FakeModelProvider();

const enqueuedJobs: EnqueuedJob[] = [];
const enqueuedCommands: EnqueuedCommand[] = [];

const jobs: JobQueue = {
  enqueueInTx: (_tx, name, payload) => {
    enqueuedJobs.push({ name, payload });
    return Promise.resolve();
  },
};

const outbox: CommandOutbox = {
  enqueueInTx: (_tx, _orgId, _runnerId, command) => {
    enqueuedCommands.push({ kind: command.kind, body: command.body });
    return Promise.resolve({ commandId: commandIdSchema.parse(randomUUID()), seq: enqueuedCommands.length });
  },
};

const ports: Ports = {
  audit: postgresAuditLog,
  notices: postgresChangeNotices,
  clock,
  jobs,
  outbox,
  adapters: { codeHost, modelProvider, secretStore },
};

beforeAll(async () => {
  test = await createTestDatabase();
  fixture = await seedIsolationFixture(test.db);
  organizationId = fixture.a.organization.id;
  projectId = fixture.a.openProject.id;
  memberId = fixture.a.admin.id;
  adminScope = { organizationId, memberId, role: "admin", projectRoles: new Map() };
});

afterAll(async () => {
  await test.dispose();
});

const seedInstallationAndRepo = async (targetProjectId: ProjectId): Promise<{ readonly repoId: ReturnType<typeof repoIdSchema.parse>; readonly connectionId: ReturnType<typeof connectionIdSchema.parse> }> => {
  const pkStored = await secretStore.put({ organizationId, purpose: "github-app" }, "private-key-pem");
  const wsStored = await secretStore.put({ organizationId, purpose: "github-app" }, "webhook-secret");
  if (!pkStored.ok || !wsStored.ok) throw new Error("secret put failed");
  const connection = await test.db.connection.create({
    data: {
      organizationId,
      kind: "github",
      name: `GitHub ${randomUUID().slice(0, 6)}`,
      appId: `app-${randomUUID().slice(0, 6)}`,
      slug: "fake",
      state: "active",
      privateKeySecretRef: pkStored.value,
      webhookSecretSecretRef: wsStored.value,
    },
    select: { id: true },
  });
  const installation = await test.db.codeHostInstallation.create({
    data: {
      organizationId,
      connectionId: connection.id,
      installationId: "7",
      accountLogin: "acme",
      accountId: "1",
      accountKind: "organization",
      state: "linked",
    },
    select: { installationId: true },
  });
  const repo = await test.db.repo.create({
    data: {
      organizationId,
      projectId: targetProjectId,
      connectionId: connection.id,
      installationId: installation.installationId,
      hostRepoId: `hr-${randomUUID().slice(0, 6)}`,
      fullName: "acme/web",
      defaultBranch: "main",
      checkoutDir: `web-${randomUUID().slice(0, 6)}`,
      position: 0,
    },
    select: { id: true },
  });
  return { repoId: repoIdSchema.parse(repo.id), connectionId: connectionIdSchema.parse(connection.id) };
};

const seedModelAndProvider = async () => {
  const secret = await secretStore.put({ organizationId, purpose: "provider" }, "sk-test");
  if (!secret.ok) throw new Error("secret failed");
  const provider = await test.db.modelProvider.create({
    data: {
      organizationId,
      name: `OpenAI ${randomUUID().slice(0, 6)}`,
      apiFormat: "openai_compatible",
      authScheme: "bearer",
      baseUrl: "https://api.openai.com/v1",
      tokenSecretRef: secret.value,
    },
    select: { id: true },
  });
  const model = await test.db.model.create({
    data: {
      organizationId,
      providerId: provider.id,
      catalogId: "gpt-5",
      endpointModelId: "gpt-5",
      displayName: "GPT-5",
      listed: true,
    },
    select: { id: true },
  });
  return { providerId: providerIdSchema.parse(provider.id), modelId: model.id };
};

describe("F-184: agent profile roles and separated review pipeline", () => {
  it("F-184/c1: enforces profile roles across createProject, saveAgentProfile, profilesForMember, setProjectDefaultProfile, archiveAgentProfile, resolveStartProfileInTx, and reviewProfileInTx", async () => {
    const pkSecret = await secretStore.put({ organizationId, purpose: "github-app" }, "pk");
    const wsSecret = await secretStore.put({ organizationId, purpose: "github-app" }, "ws");
    if (!pkSecret.ok || !wsSecret.ok) throw new Error("secret failed");
    const conn = await test.db.connection.create({
      data: {
        organizationId,
        kind: "github",
        name: `GH-${randomUUID().slice(0, 6)}`,
        appId: `app-${randomUUID().slice(0, 6)}`,
        slug: "fake",
        state: "active",
        privateKeySecretRef: pkSecret.value,
        webhookSecretSecretRef: wsSecret.value,
      },
      select: { id: true },
    });
    await test.db.codeHostInstallation.create({
      data: { organizationId, connectionId: conn.id, installationId: "7", accountLogin: "acme", accountId: "1", accountKind: "organization", state: "linked" },
    });
    const { providerId, modelId } = await seedModelAndProvider();
    await test.db.agentProfile.updateMany({ where: { organizationId, OR: [{ builtIn: true }, { builtInKind: { not: null } }] }, data: { modelId, providerId } });
    await test.db.project.updateMany({ where: { organizationId }, data: { aiReview: false } });

    const created = await test.db.$transaction((tx) =>
      createProject(
        { tx, scope: adminScope, ...ports },
        {
          name: `Role Project ${randomUUID().slice(0, 6)}`,
          slug: `role-proj-${randomUUID().slice(0, 6)}`,
          access: "open",
          repo: { connectionId: connectionIdSchema.parse(conn.id), installationId: "7", fullName: repoFullNameSchema.parse("acme/web") },
        },
      ),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await test.db.agentProfile.updateMany({ where: { organizationId, OR: [{ builtIn: true }, { builtInKind: { not: null } }] }, data: { modelId, providerId } });

    const proj = await test.db.project.findUniqueOrThrow({
      where: { id: created.projectId },
      select: { organizationId: true, defaultCodeProfileId: true, defaultRefineProfileId: true, defaultReviewProfileId: true },
    });
    const defaults = await test.db.agentProfile.findMany({
      where: { id: { in: [proj.defaultCodeProfileId, proj.defaultRefineProfileId, proj.defaultReviewProfileId].filter((x): x is string => x !== null) } },
      select: { id: true, role: true },
    });
    const roleById = new Map(defaults.map((d) => [d.id, d.role]));
    expect(roleById.get(proj.defaultCodeProfileId ?? "")).toBe("coding");
    expect(roleById.get(proj.defaultRefineProfileId ?? "")).toBe("refine");
    expect(roleById.get(proj.defaultReviewProfileId ?? "")).toBe("review");

    // saveAgentProfile defaults role to "coding" when omitted, and accepts explicit "review".
    const savedCoding = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
      profileId: null,
      name: `Custom Coder ${randomUUID().slice(0, 6)}`,
      adapter: "opencode",
      modelId,
      instructions: null,
      approvalRules: [],
      planFirst: false,
      access: { kind: "everyone" },
      mcpServers: [],
      skills: [],
    });
    expect(savedCoding.ok).toBe(true);
    if (!savedCoding.ok) return;

    const savedReview = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
      profileId: null,
      name: `Custom Reviewer ${randomUUID().slice(0, 6)}`,
      adapter: "opencode",
      role: "review",
      modelId,
      instructions: null,
      approvalRules: [],
      planFirst: false,
      access: { kind: "everyone" },
      mcpServers: [],
      skills: [],
    });
    expect(savedReview.ok).toBe(true);
    if (!savedReview.ok) return;

    // Built-in profiles reject role edits cleanly.
    const builtInReviewId = proj.defaultReviewProfileId;
    expect(builtInReviewId).not.toBeNull();
    if (builtInReviewId !== null) {
      const badBuiltInEdit = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
        profileId: agentProfileIdSchema.parse(builtInReviewId),
        name: "Review",
        adapter: "opencode",
        role: "coding",
        modelId,
        instructions: null,
        approvalRules: [],
        planFirst: false,
        access: { kind: "everyone" },
        mcpServers: [],
        skills: [],
      });
      expect(badBuiltInEdit).toMatchObject({ ok: false, error: "invalid-input" });
    }

    // profilesForMember filters by role / kind.
    const reviewProfiles = await profilesForMember(test.db, adminScope, { projectId: created.projectId, kind: "review" });
    expect(reviewProfiles.some((p) => p.profileId === savedReview.profileId && p.role === "review")).toBe(true);
    expect(reviewProfiles.some((p) => p.profileId === savedCoding.profileId)).toBe(false);

    // setProjectDefaultProfile rejects role-mismatch and accepts role-matched defaults.
    const mismatchDefault = await setProjectDefaultProfile({ db: test.db, ...ports }, adminScope, {
      projectId: created.projectId,
      kind: "review",
      profileId: savedCoding.profileId,
    });
    expect(mismatchDefault).toMatchObject({ ok: false, error: "role-mismatch" });

    const matchedDefault = await setProjectDefaultProfile({ db: test.db, ...ports }, adminScope, {
      projectId: created.projectId,
      kind: "review",
      profileId: savedReview.profileId,
    });
    expect(matchedDefault).toEqual({ ok: true, profileId: savedReview.profileId });

    // resolveStartProfileInTx rejects explicit role mismatch and safely upgrades legacy default mismatch.
    await test.db.$transaction(async (tx) => {
      const explicitMismatch = await resolveStartProfileInTx(tx, adminScope, {
        project: proj,
        kind: "code",
        chosen: savedReview.profileId,
      });
      expect(explicitMismatch).toMatchObject({ ok: false, error: "profile-role-mismatch" });

      const legacyProj = { ...proj, defaultReviewProfileId: savedCoding.profileId };
      const upgradedReview = await resolveStartProfileInTx(tx, adminScope, {
        project: legacyProj,
        kind: "review",
        chosen: undefined,
      });
      expect(upgradedReview.ok).toBe(true);
      if (upgradedReview.ok) {
        expect(upgradedReview.profile.role).toBe("review");
      }

      // reviewProfileInTx never falls back to a coding profileId.
      const pickedReview = await reviewProfileInTx(tx, { organizationId, defaultReviewProfileId: savedCoding.profileId }, savedCoding.profileId);
      expect(pickedReview).not.toBe(savedCoding.profileId);
      if (pickedReview !== null) {
        const row = await tx.agentProfile.findUniqueOrThrow({ where: { id: pickedReview }, select: { role: true } });
        expect(row.role).toBe("review");
      }
    });

    // archiveAgentProfile replaces archived review default with the role-matched built-in review profile.
    const archived = await archiveAgentProfile({ db: test.db, ...ports }, adminScope, { profileId: savedReview.profileId });
    expect(archived.ok).toBe(true);
    const afterArchive = await test.db.project.findUniqueOrThrow({
      where: { id: created.projectId },
      select: { defaultReviewProfileId: true },
    });
    expect(afterArchive.defaultReviewProfileId).toBe(proj.defaultReviewProfileId);
  });

  it("F-184/c3: runs AI-first review on PR-less branch changes without reviewComments, writes ReviewRun ready with default dispositions, rests review task, and never auto-posts", async () => {
    enqueuedJobs.length = 0;
    const { repoId } = await seedInstallationAndRepo(projectId);
    const { providerId, modelId } = await seedModelAndProvider();
    const reviewProf = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
      profileId: null,
      name: `PR-less Reviewer ${randomUUID().slice(0, 6)}`,
      adapter: "opencode",
      role: "review",
      providerId,
      modelId,
      instructions: null,
      approvalRules: [],
      planFirst: false,
      access: { kind: "everyone" },
      mcpServers: [],
      skills: [],
    });
    expect(reviewProf.ok).toBe(true);
    if (!reviewProf.ok) return;
    await test.db.project.update({ where: { id: projectId }, data: { defaultReviewProfileId: reviewProf.profileId } });

    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "PR-less change",
        prompt: "Implement feature",
        branchName: `ostra/prless-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "waiting_for_reviewer",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    const headSha = gitShaSchema.parse("b".repeat(40));
    await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/prless",
        baseBranch: "main",
        state: "branch_pushed",
        prNumber: null,
        ahead: true,
        headSha,
      },
    });

    // capabilities.reviewComments === false and prNumber === null
    codeHost.capabilities = { ...codeHost.capabilities, reviewComments: false };
    const reviewable = await reviewableTaskReposInTx(test.db, codeTaskId);
    expect(reviewable).toHaveLength(1);
    expect(reviewable[0]?.prNumber).toBeNull();

    const asked = await requestAiReview(
      { db: test.db, ...ports },
      adminScope,
      { taskId: codeTaskId },
    );
    expect(asked).toEqual({ ok: true, round: 1 });

    const started = await startReview(
      { db: test.db, ...ports },
      { organizationId, codeTaskId, round: 1, askedBy: memberId },
    );
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(enqueuedJobs.some((j) => j.name === "task.dispatch")).toBe(true);

    const runRow = await test.db.reviewRun.findUniqueOrThrow({ where: { id: started.reviewRunId } });
    expect(runRow.state).toBe("running");
    const reviewTaskRow = await test.db.task.findUniqueOrThrow({ where: { id: started.reviewTaskId } });
    expect(reviewTaskRow.prompt).toContain("The branches:");

    // Simulate review task running before submit_review
    await test.db.task.update({ where: { id: started.reviewTaskId }, data: { state: "running" } });
    const session = await test.db.session.findFirstOrThrow({ where: { taskId: started.reviewTaskId } });
    await test.db.session.update({ where: { id: session.id }, data: { state: "running" } });

    enqueuedJobs.length = 0;
    const submitted = await test.db.$transaction((tx) =>
      submitReview(
        { tx, ...ports },
        {
          organizationId,
          reviewTaskId: started.reviewTaskId,
          review: {
            summary: "Found one bug and one nit.",
            findings: [
              { repoId, path: "src/app.ts", line: 12, side: "new", severity: "blocking", title: "Null deref", body: "Guard null.", suggestion: null },
              { repoId, path: "src/app.ts", line: 20, side: "new", severity: "nit", title: "Naming", body: "Rename variable.", suggestion: null },
            ],
          },
        },
      ),
    );
    expect(submitted).toEqual({ ok: true, reviewRunId: started.reviewRunId });

    // Never auto-enqueues review.post or automatic round.start
    expect(enqueuedJobs.some((j) => j.name === "review.post")).toBe(false);
    expect(enqueuedJobs.some((j) => j.name === "round.start")).toBe(false);

    const afterCode = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterCode.state).toBe("in_review");
    expect(afterCode.subState).toBe("awaiting_human");
    expect(afterCode.reviewPipelineState).toBe("awaiting_human");

    const afterReview = await test.db.task.findUniqueOrThrow({ where: { id: started.reviewTaskId } });
    expect(afterReview.state).toBe("done");

    const afterRun = await test.db.reviewRun.findUniqueOrThrow({ where: { id: started.reviewRunId } });
    expect(afterRun.state).toBe("ready");

    const findings = await test.db.finding.findMany({ where: { reviewRunId: started.reviewRunId }, orderBy: { line: "asc" } });
    expect(findings.map((f) => [f.severity, f.disposition])).toEqual([
      ["blocking", "fix"],
      ["nit", "open"],
    ]);

    const messages = await test.db.reviewMessage.findMany({ where: { codeTaskId } });
    expect(messages.some((m) => m.authorKind === "review_ai" && m.body === "Found one bug and one nit.")).toBe(true);
  });

  it("F-184/c4: supports member reply with Claude subscription parity, conversational capture, revision preserving human dispositions, batched sendReviewFixes bypassing automatic cap, and review crash recovery", async () => {
    enqueuedJobs.length = 0;
    enqueuedCommands.length = 0;
    const { repoId } = await seedInstallationAndRepo(projectId);
    const { providerId, modelId } = await seedModelAndProvider();

    // Create a Claude Code subscription review profile and active subscription for memberId
    const subReviewProfile = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
      profileId: null,
      name: `Claude Reviewer ${randomUUID().slice(0, 6)}`,
      adapter: "claude-code",
      role: "review",
      paidBy: "member-subscription",
      modelId: null,
      modelName: modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-sonnet-5-5" }),
      providerId: null,
      instructions: null,
      approvalRules: [],
      planFirst: false,
      access: { kind: "everyone" },
      mcpServers: [],
      skills: [],
    });
    expect(subReviewProfile.ok).toBe(true);
    if (!subReviewProfile.ok) return;

    const codeProfile = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
      profileId: null,
      name: `OpenCode Coder ${randomUUID().slice(0, 6)}`,
      adapter: "opencode",
      role: "coding",
      providerId,
      modelId,
      instructions: null,
      approvalRules: [],
      planFirst: false,
      access: { kind: "everyone" },
      mcpServers: [],
      skills: [],
    });
    expect(codeProfile.ok).toBe(true);
    if (!codeProfile.ok) return;

    const credRef = await secretStore.put({ organizationId, purpose: "claude-sub" }, "oauth-json");
    if (!credRef.ok) throw new Error("secret failed");
    const claudeSub = await test.db.claudeSubscription.create({
      data: {
        organizationId,
        memberId,
        name: "Test Claude",
        position: 0,
        tokenSecretRef: credRef.value,
        method: "pasted",
        expiresAt: new Date(NOW + 86_400_000),
        useFor: "all_projects",
      },
      select: { id: true },
    });
    const subId = claudeSubscriptionIdSchema.parse(claudeSub.id);

    await test.db.project.update({ where: { id: projectId }, data: { defaultReviewProfileId: subReviewProfile.profileId, aiReview: false } });

    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Conversational review task",
        prompt: "Build feature",
        branchName: `ostra/conv-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "waiting_for_reviewer",
        reviewRounds: 2,
        automaticTurns: 4,
        agentProfileId: codeProfile.profileId,
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    const taskRepo = await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/conv",
        baseBranch: "main",
        state: "branch_pushed",
        headSha: gitShaSchema.parse("c".repeat(40)),
        ahead: true,
      },
      select: { id: true },
    });

    await requestAiReview({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    const started = await startReview({ db: test.db, ...ports }, { organizationId, codeTaskId, round: 1, askedBy: memberId });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    // Verify Claude Code member_subscription parity on initial review session
    const initialSession = await test.db.session.findFirstOrThrow({ where: { taskId: started.reviewTaskId }, orderBy: { startedAt: "desc" } });
    expect(initialSession.paidByMemberId).toBe(memberId);
    expect(initialSession.claudeSubscriptionId).toBe(subId);

    // Hand in findings: blocking defaults to "fix", nit defaults to "open"
    await test.db.task.update({ where: { id: started.reviewTaskId }, data: { state: "running" } });
    await test.db.$transaction((tx) =>
      submitReview(
        { tx, ...ports },
        {
          organizationId,
          reviewTaskId: started.reviewTaskId,
          review: {
            summary: "Initial review",
            findings: [
              { repoId, path: "src/app.ts", line: 10, side: "new", severity: "blocking", title: "Handle edge", body: "Edge case.", suggestion: null },
              { repoId, path: "src/app.ts", line: 25, side: "new", severity: "nit", title: "Style nit", body: "Extract helper.", suggestion: null },
            ],
          },
        },
      ),
    );

    const initialFindings = await test.db.finding.findMany({ where: { reviewRunId: started.reviewRunId }, orderBy: { line: "asc" } });
    const blockingId = findingIdSchema.parse(initialFindings[0]?.id ?? "");
    const nitId = findingIdSchema.parse(initialFindings[1]?.id ?? "");

    // Human flips dispositions: dismiss blocking, mark nit to fix
    const disp1 = await setFindingDisposition({ db: test.db, notices: postgresChangeNotices }, adminScope, { findingId: blockingId, disposition: "dismissed" });
    const disp2 = await setFindingDisposition({ db: test.db, notices: postgresChangeNotices }, adminScope, { findingId: nitId, disposition: "fix" });
    expect(disp1).toEqual({ ok: true, findingId: blockingId, disposition: "dismissed" });
    expect(disp2).toEqual({ ok: true, findingId: nitId, disposition: "fix" });

    // Member replies in review discussion with findingId -> validates ownership, persists findingId, injects finding header, idempotent via clientMessageId
    const badReply = await replyToReview({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      body: "What about this?",
      findingId: findingIdSchema.parse(randomUUID()),
    });
    expect(badReply).toMatchObject({ ok: false, error: "not-found" });

    const clientReplyId = clientMessageIdSchema.parse(randomUUID());
    const reply1 = await replyToReview({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      body: "Why did you flag line 25?",
      findingId: nitId,
      clientMessageId: clientReplyId,
    });
    const reply2 = await replyToReview({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      body: "Why did you flag line 25?",
      findingId: nitId,
      clientMessageId: clientReplyId,
    });
    expect(reply1.ok).toBe(true);
    expect(reply2).toMatchObject({ ok: true, already: true });
    if (reply1.ok) {
      const msgRow = await test.db.reviewMessage.findUniqueOrThrow({ where: { id: reply1.messageId } });
      expect(msgRow.findingId).toBe(nitId);
    }
    const reviewTaskAfterReply = await test.db.task.findUniqueOrThrow({ where: { id: started.reviewTaskId }, select: { prompt: true } });
    expect(reviewTaskAfterReply.prompt).toContain("Finding: nit — Style nit (src/app.ts:25)");

    const replySession = await test.db.session.findFirstOrThrow({ where: { taskId: started.reviewTaskId }, orderBy: { startedAt: "desc" } });
    expect(replySession.paidByMemberId).toBe(memberId);
    expect(replySession.claudeSubscriptionId).toBe(subId);

    const codeDuringReply = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(codeDuringReply.state).toBe("in_review");
    expect(codeDuringReply.subState).toBe("awaiting_human");

    // Simulate conversational turn without calling submit_review -> settleReviewTaskInTx captures reply idempotently
    await test.db.task.update({ where: { id: started.reviewTaskId }, data: { state: "running" } });
    await test.db.session.update({ where: { id: replySession.id }, data: { state: "idle" } });
    await test.db.$transaction(async (tx) => {
      await tx.event.create({
        data: {
          organizationId,
          projectId,
          taskId: started.reviewTaskId,
          sessionId: sessionIdSchema.parse(replySession.id),
          seq: 99,
          kind: "agent.message",
          occurredAt: new Date(NOW),
          payload: { kind: "agent.message", turnId: turnIdSchema.parse("t1"), segmentId: segmentIdSchema.parse("s1"), text: "Because the function gets long." },
        },
      });
      const rRow = await tx.task.findUniqueOrThrow({ where: { id: started.reviewTaskId } });
      const first = await settleReviewTaskInTx(ports, tx, { ...rRow, id: started.reviewTaskId, organizationId, projectId, driverMemberId: memberIdSchema.parse(rRow.driverMemberId ?? memberId) }, "turn");
      // Second call on session end does not duplicate ReviewMessage
      await settleReviewTaskInTx(ports, tx, { ...rRow, id: started.reviewTaskId, state: "running", organizationId, projectId, driverMemberId: memberIdSchema.parse(rRow.driverMemberId ?? memberId) }, "session");
      expect(first).toBe("done");
    });
    const capturedReplies = await test.db.reviewMessage.findMany({ where: { codeTaskId, body: "Because the function gets long." } });
    expect(capturedReplies).toHaveLength(1);

    // Revision via submit_review preserves human dispositions within 10 lines
    await test.db.task.update({ where: { id: started.reviewTaskId }, data: { state: "running" } });
    const revised = await test.db.$transaction((tx) =>
      submitReview(
        { tx, ...ports },
        {
          organizationId,
          reviewTaskId: started.reviewTaskId,
          review: {
            revision: true,
            summary: "Revised: keep nit, add new blocking.",
            findings: [
              { repoId, path: "src/app.ts", line: 27, side: "new", severity: "nit", title: "Style nit", body: "Extract helper.", suggestion: null },
              { repoId, path: "src/app.ts", line: 40, side: "new", severity: "blocking", title: "Missing check", body: "Check permissions.", suggestion: null },
            ],
          },
        },
      ),
    );
    expect(revised).toEqual({ ok: true, reviewRunId: started.reviewRunId, revised: true });
    const afterRevision = await test.db.finding.findMany({ where: { reviewRunId: started.reviewRunId } });
    const nitAfter = afterRevision.find((f) => f.id === nitId);
    const blockingDismissed = afterRevision.find((f) => f.id === blockingId);
    const brandNew = afterRevision.find((f) => f.title === "Missing check");
    expect(nitAfter?.disposition).toBe("fix");
    expect(nitAfter?.line).toBe(27);
    expect(blockingDismissed?.state).toBe("resolved");
    expect(brandNew?.disposition).toBe("fix");

    // Draft diff comment + human instructions + "fix" findings batched into sendReviewFixes even though reviewRounds=2, automaticTurns=4
    const diffComment = await test.db.diffComment.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        taskRepoId: taskRepo.id,
        memberId,
        path: "src/app.ts",
        side: "new",
        line: 30,
        headSha: gitShaSchema.parse("c".repeat(40)),
        body: "Use strict equality here.",
        state: "draft",
      },
      select: { id: true },
    });

    const fixesClientId = clientMessageIdSchema.parse(randomUUID());
    const fixes = await sendReviewFixes({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      findingIds: [nitId],
      instructions: "Please also add unit test coverage.",
      includeDraftDiffComments: true,
      clientMessageId: fixesClientId,
    });
    expect(fixes.ok).toBe(true);
    if (!fixes.ok) return;
    const fixesDuplicate = await sendReviewFixes({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      findingIds: [nitId],
      instructions: "Please also add unit test coverage.",
      includeDraftDiffComments: true,
      clientMessageId: fixesClientId,
    });
    expect(fixesDuplicate).toMatchObject({ ok: true, round: fixes.round, sessionId: fixes.sessionId, already: true });

    const codeAfterFixes = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(codeAfterFixes.state).toBe("queued");
    expect(codeAfterFixes.subState).toBeNull();
    expect(codeAfterFixes.reviewPipelineState).toBe("fixing");
    expect(codeAfterFixes.reviewRounds).toBe(0);
    expect(codeAfterFixes.automaticTurns).toBe(0);

    const roundRow = await test.db.taskRound.findFirstOrThrow({ where: { taskId: codeTaskId, kind: "findings", number: fixes.round } });
    expect(roundRow.automatic).toBe(false);

    const updatedDiff = await test.db.diffComment.findUniqueOrThrow({ where: { id: diffComment.id } });
    expect(updatedDiff.state).toBe("sent");

    const addressedFinding = await test.db.finding.findUniqueOrThrow({ where: { id: nitId } });
    expect(addressedFinding.addressedInRound).toBe(fixes.round);

    // Coding agent saves work on open PR -> recordWorkSaved handles reviewPipelineState === "fixing" (with project.aiReview = false -> back to awaiting_human)
    await test.db.task.update({ where: { id: codeTaskId }, data: { state: "running" } });
    await test.db.taskRepo.update({
      where: { id: taskRepo.id },
      data: { state: "pr_open", prNumber: 99, prUrl: "https://github.com/acme/web/pull/99", headSha: gitShaSchema.parse("d".repeat(40)), ahead: true },
    });
    await test.db.$transaction((tx) =>
      recordWorkSaved(
        { tx, ...ports, reviewLoop: codeHost.capabilities },
        {
          organizationId,
          taskId: codeTaskId,
          sessionId: fixes.sessionId,
          eventSeq: 1,
          event: {
            kind: "session.saved",
            turnOrdinal: 1,
            archive: null,
            repos: [{ repoId, headSha: gitShaSchema.parse("d".repeat(40)), hiddenRefSha: null, ahead: true }],
          },
        },
      ),
    );
    const codeAfterFixSaved = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(codeAfterFixSaved.state).toBe("in_review");
    expect(codeAfterFixSaved.subState).toBe("awaiting_human");
    expect(codeAfterFixSaved.reviewPipelineState).toBe("awaiting_human");

    // Review task crash during a new review round recovers codeTask.reviewPipelineState back to awaiting_human
    await requestAiReview({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    const round2 = await startReview({ db: test.db, ...ports }, { organizationId, codeTaskId, round: 2, askedBy: memberId });
    expect(round2.ok).toBe(true);
    if (!round2.ok) return;
    await test.db.task.update({ where: { id: round2.reviewTaskId }, data: { state: "running" } });
    await test.db.$transaction(async (tx) => {
      const rTask = await tx.task.findUniqueOrThrow({ where: { id: round2.reviewTaskId } });
      await moveTaskInTx({ tx, notices: postgresChangeNotices, jobs }, { ...rTask, id: round2.reviewTaskId, organizationId, projectId }, { type: "crashed" });
    });
    const codeAfterCrash = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(codeAfterCrash.state).toBe("in_review");
    expect(codeAfterCrash.subState).toBe("awaiting_human");
    expect(codeAfterCrash.reviewPipelineState).toBe("awaiting_human");
    const run2AfterCrash = await test.db.reviewRun.findUniqueOrThrow({ where: { id: round2.reviewRunId } });
    expect(run2AfterCrash.state).toBe("failed");
  });

  it("F-184/c5: completes review with zero GitHub reviewers, reopens pipeline, detects stale heads, and publishes explicitly to GitHub", async () => {
    enqueuedJobs.length = 0;
    codeHost.createdReviews.length = 0;
    const { repoId } = await seedInstallationAndRepo(projectId);
    const { providerId, modelId } = await seedModelAndProvider();
    const reviewProf = await saveAgentProfile({ db: test.db, ...ports }, adminScope, {
      profileId: null,
      name: `Publish Reviewer ${randomUUID().slice(0, 6)}`,
      adapter: "opencode",
      role: "review",
      providerId,
      modelId,
      instructions: null,
      approvalRules: [],
      planFirst: false,
      access: { kind: "everyone" },
      mcpServers: [],
      skills: [],
    });
    if (!reviewProf.ok) return;
    await test.db.project.update({ where: { id: projectId }, data: { defaultReviewProfileId: reviewProf.profileId } });

    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Publish review task",
        prompt: "Ship feature",
        branchName: `ostra/pub-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "awaiting_human",
        reviewPipelineState: "awaiting_human",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    const headSha = gitShaSchema.parse("e".repeat(40));
    const taskRepo = await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/pub",
        baseBranch: "main",
        state: "pr_open",
        prNumber: 42,
        prUrl: "https://github.com/acme/web/pull/42",
        headSha,
        ahead: true,
      },
      select: { id: true },
    });

    const run = await test.db.reviewRun.create({
      data: {
        organizationId,
        projectId,
        codeTaskId,
        round: 1,
        state: "ready",
        summary: "Looks solid",
        blocking: 0,
        nits: 1,
        heads: [{ repoId, prNumber: 42, baseSha: "a".repeat(40), headSha }],
      },
      select: { id: true, heads: true },
    });
    const runId = reviewRunIdSchema.parse(run.id);
    await test.db.finding.create({
      data: {
        organizationId,
        projectId,
        reviewRunId: runId,
        taskRepoId: taskRepo.id,
        path: "src/app.ts",
        line: 5,
        side: "new",
        severity: "nit",
        disposition: "open",
        title: "Minor naming",
        body: "Consider renaming.",
      },
    });

    // completeReview with 0 GitHub reviewers keeps awaiting_human and creates zero waiting_for_reviewer items
    const completed = await completeReview({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    expect(completed.ok).toBe(true);
    const afterComplete = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterComplete.state).toBe("in_review");
    expect(afterComplete.subState).toBe("awaiting_human");
    expect(afterComplete.reviewPipelineState).toBe("completed");
    expect(afterComplete.reviewCompletedByMemberId).toBe(memberId);
    const waitingItems = await test.db.needsYouItem.count({ where: { taskId: codeTaskId, reason: "waiting_for_reviewer", state: "open" } });
    expect(waitingItems).toBe(0);

    // reopenReviewPipeline returns to awaiting_human
    const reopened = await reopenReviewPipeline({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    expect(reopened).toEqual({ ok: true, reopened: true });
    const afterReopen = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterReopen.subState).toBe("awaiting_human");
    expect(afterReopen.reviewPipelineState).toBe("awaiting_human");

    // completeReview succeeds even during ci_running (keeping ci_running when 0 GitHub reviewers), and enters waiting_for_reviewer when an open PR + GitHub reviewer exist
    await test.db.task.update({ where: { id: codeTaskId }, data: { subState: "ci_running" } });
    const ciCompleted = await completeReview({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    expect(ciCompleted.ok).toBe(true);
    const afterCiComplete = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterCiComplete.subState).toBe("ci_running");
    expect(afterCiComplete.reviewPipelineState).toBe("completed");
    await reopenReviewPipeline({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });

    await test.db.task.update({ where: { id: codeTaskId }, data: { subState: "awaiting_human" } });
    await test.db.taskRepo.update({ where: { id: taskRepo.id }, data: { state: "pr_open" } });
    await test.db.taskReviewer.create({
      data: {
        organizationId,
        projectId,
        taskRepoId: taskRepo.id,
        githubUserId: "99",
        login: "alice-reviewer",
        source: "requested",
      },
    });
    const completedWithReviewer = await completeReview({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    expect(completedWithReviewer.ok).toBe(true);
    const afterWithReviewer = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterWithReviewer.subState).toBe("waiting_for_reviewer");
    expect(afterWithReviewer.reviewPipelineState).toBe("completed");

    // Reopen back to awaiting_human before continuing publish tests
    await reopenReviewPipeline({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });

    // isHeadsStale detects matching vs changed heads
    expect(isHeadsStale(run.heads, [{ repoId, state: "pr_open", prNumber: 42, headSha }])).toBe(false);
    expect(isHeadsStale(run.heads, [{ repoId, state: "pr_open", prNumber: 42, headSha: "f".repeat(40) }])).toBe(true);

    // Explicit publishReviewToGithub enqueues review.post when codeHost.capabilities.reviewComments === true
    codeHost.capabilities = { ...codeHost.capabilities, reviewComments: false };
    const refused = await publishReviewToGithub({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId, reviewRunId: runId });
    expect(refused).toMatchObject({ ok: false, error: "unsupported" });

    codeHost.capabilities = { ...codeHost.capabilities, reviewComments: true };
    const published = await publishReviewToGithub({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId, reviewRunId: runId });
    expect(published).toEqual({ ok: true, reviewRunId: runId, enqueued: 1 });
    const postJob = enqueuedJobs.find((j): j is { readonly name: "review.post"; readonly payload: JobPayload<"review.post"> } => j.name === "review.post");
    expect(postJob).toBeDefined();
    if (postJob !== undefined) {
      const posted = await postReview({ db: test.db, ...ports }, postJob.payload);
      expect(posted.ok).toBe(true);
      expect(codeHost.createdReviews).toHaveLength(1);
      const afterPostRun = await test.db.reviewRun.findUniqueOrThrow({ where: { id: runId } });
      expect(afterPostRun.state).toBe("posted");
      // Explicit publish does NOT override codeTask.reviewPipelineState
      const afterPostTask = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
      expect(afterPostTask.reviewPipelineState).toBe("awaiting_human");
    }
  });

  it("F-184/c1: ensureBuiltInKindProfilesInTx handles pre-existing Refine/Review name collisions without P2002", async () => {
    const freshOrgRow = await test.db.organization.create({
      data: {
        id: randomUUID(),
        name: `Collision Org ${randomUUID().slice(0, 6)}`,
        slug: `collision-org-${randomUUID().slice(0, 6)}`,
        createdAt: new Date(NOW),
      },
      select: { id: true },
    });
    const freshOrgId = organizationIdSchema.parse(freshOrgRow.id);

    // 1. Legacy builtIn profile named "Refine" with builtInKind: null -> promoted in place.
    const legacyRefine = await test.db.agentProfile.create({
      data: {
        organizationId: freshOrgId,
        name: "Refine",
        adapter: "opencode",
        builtIn: true,
        builtInKind: null,
        role: "coding",
      },
      select: { id: true },
    });
    // 2. Custom non-builtIn profile named "Review" -> built-in review profile chooses a non-colliding name.
    const customReview = await test.db.agentProfile.create({
      data: {
        organizationId: freshOrgId,
        name: "Review",
        adapter: "opencode",
        builtIn: false,
        builtInKind: null,
        role: "review",
      },
      select: { id: true },
    });

    const ensured = await test.db.$transaction((tx) => ensureBuiltInKindProfilesInTx(tx, freshOrgId));
    expect(ensured.refine).toBe(legacyRefine.id);
    expect(ensured.review).not.toBe(customReview.id);

    const promotedRefine = await test.db.agentProfile.findUniqueOrThrow({
      where: { id: ensured.refine },
      select: { name: true, builtInKind: true, role: true },
    });
    expect(promotedRefine).toEqual({ name: "Refine", builtInKind: "refine", role: "refine" });

    const createdReview = await test.db.agentProfile.findUniqueOrThrow({
      where: { id: ensured.review },
      select: { name: true, builtInKind: true, role: true },
    });
    expect(createdReview).toEqual({ name: "Review (built-in)", builtInKind: "review", role: "review" });

    const untouchedCustom = await test.db.agentProfile.findUniqueOrThrow({
      where: { id: customReview.id },
      select: { name: true, builtIn: true, builtInKind: true },
    });
    expect(untouchedCustom).toEqual({ name: "Review", builtIn: false, builtInKind: null });
  });

  it("F-184/c1: ensureBuiltInKindProfilesInTx backfills unconfigured Refine and Review profiles from built-in Claude subscription profile", async () => {
    const subOrgRow = await test.db.organization.create({
      data: {
        id: randomUUID(),
        name: `Claude Only Org ${randomUUID().slice(0, 6)}`,
        slug: `claude-only-${randomUUID().slice(0, 6)}`,
        createdAt: new Date(NOW),
      },
      select: { id: true },
    });
    const subOrgId = organizationIdSchema.parse(subOrgRow.id);

    // Seed Refine/Review before any provider or subscription exists (leaving them with no model).
    const initial = await test.db.$transaction((tx) => ensureBuiltInKindProfilesInTx(tx, subOrgId));
    const beforeReview = await test.db.agentProfile.findUniqueOrThrow({
      where: { id: initial.review },
      select: { adapter: true, paidBy: true, modelCatalogId: true },
    });
    expect(beforeReview).toEqual({ adapter: "opencode", paidBy: "key", modelCatalogId: null });

    // Member connects a Claude subscription (no API key provider exists).
    await test.db.$transaction(async (tx) => {
      await ensureClaudeCodeSubscriptionProfile(tx, subOrgId);
      await ensureBuiltInKindProfilesInTx(tx, subOrgId);
    });

    const [afterReview, afterRefine] = await Promise.all([
      test.db.agentProfile.findUniqueOrThrow({
        where: { id: initial.review },
        select: { adapter: true, paidBy: true, modelCatalogId: true, role: true },
      }),
      test.db.agentProfile.findUniqueOrThrow({
        where: { id: initial.refine },
        select: { adapter: true, paidBy: true, modelCatalogId: true, role: true },
      }),
    ]);
    expect(afterReview.adapter).toBe("claude-code");
    expect(afterReview.paidBy).toBe("member_subscription");
    expect(afterReview.modelCatalogId).not.toBeNull();
    expect(afterReview.role).toBe("review");
    expect(afterRefine.adapter).toBe("claude-code");
    expect(afterRefine.paidBy).toBe("member_subscription");
    expect(afterRefine.modelCatalogId).not.toBeNull();
    expect(afterRefine.role).toBe("refine");
  });

  it("F-184/c4: replyToReview refuses during fixing/fixing_findings/fixing_ci and while reviewTask is queued or preparing", async () => {
    const { repoId } = await seedInstallationAndRepo(projectId);
    const originalPrompt = "Original review prompt";
    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Reply guards task",
        prompt: "Build safely",
        branchName: `ostra/reply-guards-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "fixing_findings",
        reviewPipelineState: "fixing",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/reply-guards",
        baseBranch: "main",
        state: "branch_pushed",
        headSha: gitShaSchema.parse("1".repeat(40)),
        ahead: true,
      },
    });
    await test.db.reviewRun.create({
      data: {
        organizationId,
        projectId,
        codeTaskId,
        round: 1,
        state: "ready",
        summary: "Ready run",
        blocking: 0,
        nits: 0,
        heads: [],
      },
      select: { id: true },
    });
    const reviewTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "review",
        reviewOfTaskId: codeTaskId,
        source: "prompt",
        title: "Review child",
        prompt: originalPrompt,
        branchName: "",
        state: "done",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });

    // 1. Refused when codeTask is fixing_findings / reviewPipelineState = "fixing"
    const fixingReply = await replyToReview({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      body: "Should be blocked while fixing",
    });
    expect(fixingReply).toMatchObject({ ok: false, error: "not-ready" });
    expect(await test.db.reviewMessage.count({ where: { codeTaskId } })).toBe(0);
    expect((await test.db.task.findUniqueOrThrow({ where: { id: reviewTask.id }, select: { prompt: true } })).prompt).toBe(originalPrompt);

    // 2. Refused when codeTask is queued with reviewPipelineState = "fixing" (fresh-box fix)
    await test.db.task.update({ where: { id: codeTaskId }, data: { state: "queued", subState: null, reviewPipelineState: "fixing" } });
    const freshFixingReply = await replyToReview({ db: test.db, ...ports }, adminScope, {
      taskId: codeTaskId,
      body: "Blocked on fresh fix box too",
    });
    expect(freshFixingReply).toMatchObject({ ok: false, error: "not-ready" });

    // 3. Refused when reviewTask is queued or preparing (does not clobber prompt or append message)
    await test.db.task.update({ where: { id: codeTaskId }, data: { state: "in_review", subState: "awaiting_human", reviewPipelineState: "awaiting_human" } });
    for (const startingState of ["queued", "preparing"] as const) {
      await test.db.task.update({ where: { id: reviewTask.id }, data: { state: startingState } });
      const startingReply = await replyToReview({ db: test.db, ...ports }, adminScope, {
        taskId: codeTaskId,
        body: `Blocked when ${startingState}`,
      });
      expect(startingReply).toMatchObject({ ok: false, error: "not-ready" });
      expect((await test.db.task.findUniqueOrThrow({ where: { id: reviewTask.id }, select: { prompt: true } })).prompt).toBe(originalPrompt);
    }
    expect(await test.db.reviewMessage.count({ where: { codeTaskId } })).toBe(0);
  });

  it("F-184/c4: reviewPipelineState resets cleanly out of fixing on recordWorkSaved (both ci_running pr_open and no_changes)", async () => {
    const { repoId } = await seedInstallationAndRepo(projectId);
    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Fixing settle task",
        prompt: "Fix things",
        branchName: `ostra/fix-settle-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "fixing_findings",
        reviewPipelineState: "fixing",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    const newSha = gitShaSchema.parse("2".repeat(40));
    const taskRepo = await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/fix-settle",
        baseBranch: "main",
        state: "pr_open",
        prNumber: 77,
        prUrl: "https://github.com/acme/web/pull/77",
        headSha: gitShaSchema.parse("1".repeat(40)),
        ahead: true,
      },
      select: { id: true },
    });
    await test.db.reviewRun.create({
      data: {
        organizationId,
        projectId,
        codeTaskId,
        round: 1,
        state: "ready",
        summary: "Run 1",
        blocking: 0,
        nits: 0,
        heads: [],
      },
    });
    const s1 = await test.db.session.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        origin: "new",
        state: "running",
        startedAt: new Date(NOW),
      },
      select: { id: true },
    });
    const s1Id = sessionIdSchema.parse(s1.id);

    // Case A: warm fixing_findings + pr_open saves with ciResults: true -> moves to ci_running and clears fixing -> awaiting_human
    const savedPr = await test.db.$transaction((tx) =>
      recordWorkSaved(
        { tx, ...ports, reviewLoop: { ciResults: true, reviewComments: false } },
        {
          organizationId,
          taskId: codeTaskId,
          sessionId: s1Id,
          eventSeq: 1,
          event: {
            kind: "session.saved",
            turnOrdinal: 1,
            archive: null,
            repos: [{ repoId, ahead: true, headSha: newSha, hiddenRefSha: null }],
          },
        },
      ),
    );
    expect(savedPr).toEqual({ ok: true, outcome: "in-review" });
    const afterCiStart = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterCiStart.state).toBe("in_review");
    expect(afterCiStart.subState).toBe("ci_running");
    expect(afterCiStart.reviewPipelineState).toBe("awaiting_human");

    // Case B: fresh-box fix (state = running, reviewPipelineState = fixing) ends with no_changes -> resets to awaiting_human
    await test.db.session.update({ where: { id: s1Id }, data: { state: "stopped", endedAt: new Date(NOW + 500) } });
    await test.db.taskRepo.update({ where: { id: taskRepo.id }, data: { state: "branch_pushed", prNumber: null, prUrl: null, ahead: false } });
    await test.db.task.update({ where: { id: codeTaskId }, data: { state: "running", subState: null, reviewPipelineState: "fixing" } });
    const s2 = await test.db.session.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        origin: "new",
        state: "running",
        startedAt: new Date(NOW + 1000),
      },
      select: { id: true },
    });
    const s2Id = sessionIdSchema.parse(s2.id);
    const savedEmpty = await test.db.$transaction((tx) =>
      recordWorkSaved(
        { tx, ...ports },
        {
          organizationId,
          taskId: codeTaskId,
          sessionId: s2Id,
          eventSeq: 2,
          event: {
            kind: "session.saved",
            turnOrdinal: 1,
            archive: null,
            repos: [],
          },
        },
      ),
    );
    expect(savedEmpty).toEqual({ ok: true, outcome: "needs-you" });
    const afterNoChanges = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(afterNoChanges.state).toBe("needs_you");
    expect(afterNoChanges.needsYouReason).toBe("no_changes");
    expect(afterNoChanges.reviewPipelineState).toBe("awaiting_human");
  });

  it("F-184/c5: submitReview revision after posted preserves historical posted run and creates a new ready round", async () => {
    const { repoId } = await seedInstallationAndRepo(projectId);
    const headSha = gitShaSchema.parse("9".repeat(40));
    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Revision after posted task",
        prompt: "Build feature",
        branchName: `ostra/rev-post-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "awaiting_human",
        reviewPipelineState: "awaiting_human",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    const taskRepo = await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/rev-post",
        baseBranch: "main",
        state: "pr_open",
        prNumber: 88,
        prUrl: "https://github.com/acme/web/pull/88",
        headSha,
        ahead: true,
      },
      select: { id: true },
    });
    const reviewTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "review",
        reviewOfTaskId: codeTaskId,
        source: "prompt",
        title: "Review child",
        prompt: "Revise",
        branchName: `ostra/rev-child-${randomUUID().slice(0, 6)}`,
        state: "running",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const reviewTaskId = taskIdSchema.parse(reviewTask.id);

    const run1 = await test.db.reviewRun.create({
      data: {
        organizationId,
        projectId,
        codeTaskId,
        reviewTaskId,
        round: 1,
        state: "posted",
        summary: "Initial posted summary",
        blocking: 1,
        nits: 0,
        postedAt: new Date(NOW),
        heads: [{ repoId, prNumber: 88, baseSha: "a".repeat(40), headSha }],
      },
      select: { id: true },
    });
    const run1Id = reviewRunIdSchema.parse(run1.id);
    await test.db.finding.create({
      data: {
        organizationId,
        projectId,
        reviewRunId: run1Id,
        taskRepoId: taskRepo.id,
        path: "src/index.ts",
        line: 12,
        side: "new",
        severity: "blocking",
        disposition: "dismissed",
        title: "Check null",
        body: "Handle null input.",
      },
    });

    // Submit conversational revision after run1 was already posted
    enqueuedJobs.length = 0;
    const revSubmitted = await test.db.$transaction((tx) =>
      submitReview(
        { tx, ...ports },
        {
          organizationId,
          reviewTaskId,
          review: {
            revision: true,
            summary: "Revised review summary",
            findings: [
              { repoId, path: "src/index.ts", line: 14, side: "new", severity: "blocking", title: "Check null", body: "Updated finding.", suggestion: null },
              { repoId, path: "src/new.ts", line: 4, side: "new", severity: "nit", title: "Small nit", body: "New note.", suggestion: null },
            ],
          },
        },
      ),
    );
    expect(revSubmitted.ok).toBe(true);
    if (!revSubmitted.ok) return;

    // Historical posted run1 stays untouched; new round 2 run is created as "ready" with preserved disposition
    const run1After = await test.db.reviewRun.findUniqueOrThrow({ where: { id: run1Id } });
    expect(run1After.state).toBe("posted");
    const run2Id = revSubmitted.reviewRunId;
    expect(run2Id).not.toBe(run1Id);
    const run2 = await test.db.reviewRun.findUniqueOrThrow({ where: { id: run2Id } });
    expect(run2.round).toBe(2);
    expect(run2.state).toBe("ready");

    const run2Findings = await test.db.finding.findMany({ where: { reviewRunId: run2Id }, orderBy: { path: "asc" } });
    expect(run2Findings).toHaveLength(2);
    expect(run2Findings[0]?.path).toBe("src/index.ts");
    expect(run2Findings[0]?.disposition).toBe("dismissed");
    expect(run2Findings[1]?.path).toBe("src/new.ts");
    expect(run2Findings[1]?.disposition).toBe("open");

    // Explicit publish + postReview on run2 succeeds cleanly without hitting "already-posted"
    codeHost.capabilities = { ...codeHost.capabilities, reviewComments: true };
    const pub2 = await publishReviewToGithub({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId, reviewRunId: run2Id });
    expect(pub2).toEqual({ ok: true, reviewRunId: run2Id, enqueued: 1 });
    const postJob2 = enqueuedJobs.find((j): j is { readonly name: "review.post"; readonly payload: JobPayload<"review.post"> } => j.name === "review.post");
    expect(postJob2).toBeDefined();
    if (postJob2 !== undefined) {
      const posted2 = await postReview({ db: test.db, ...ports }, postJob2.payload);
      expect(posted2).toMatchObject({ ok: true, done: true });
      const run2AfterPost = await test.db.reviewRun.findUniqueOrThrow({ where: { id: run2Id } });
      expect(run2AfterPost.state).toBe("posted");
    }
  });

  it("F-035, F-184: sendCiFixes dispatches a manual CI round with reviewPipelineState = fixing", async () => {
    const { repoId } = await seedInstallationAndRepo(projectId);
    const headSha = gitShaSchema.parse("8".repeat(40));
    const codeTask = await test.db.task.create({
      data: {
        organizationId,
        projectId,
        kind: "code",
        source: "prompt",
        title: "Fix failing CI manually",
        prompt: "Fix tests",
        branchName: `ostra/manual-ci-fix-${randomUUID().slice(0, 6)}`,
        state: "in_review",
        subState: "awaiting_human",
        reviewPipelineState: "awaiting_human",
        driverMemberId: memberId,
        creatorMemberId: memberId,
      },
      select: { id: true },
    });
    const codeTaskId = taskIdSchema.parse(codeTask.id);
    const taskRepo = await test.db.taskRepo.create({
      data: {
        organizationId,
        projectId,
        taskId: codeTaskId,
        repoId,
        branchName: "ostra/manual-ci-fix",
        baseBranch: "main",
        state: "pr_open",
        prNumber: 77,
        prUrl: "https://github.com/acme/web/pull/77",
        headSha,
        ahead: true,
      },
      select: { id: true },
    });

    // Without any failed CI run, sendCiFixes returns nothing-to-fix
    const none = await sendCiFixes({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    expect(none).toMatchObject({ ok: false, error: "nothing-to-fix" });

    // Record a failed GitHub CI run with a log blob entry so sendCiFixes opens a fresh session for log staging
    await test.db.ciRun.create({
      data: {
        organizationId,
        projectId,
        taskRepoId: taskRepo.id,
        headSha,
        state: "failed",
        checks: [{ name: "test", conclusion: "failure", externalId: "1" }],
        logBlobIds: [{ name: "test", blobId: randomUUID() }],
        firstSeenAt: new Date(NOW),
        completedAt: new Date(NOW + 1000),
      },
    });

    enqueuedJobs.length = 0;
    const sent = await sendCiFixes({ db: test.db, ...ports }, adminScope, { taskId: codeTaskId });
    expect(sent.ok).toBe(true);
    if (!sent.ok) return;
    expect(sent.round).toBe(1);
    const updated = await test.db.task.findUniqueOrThrow({ where: { id: codeTaskId } });
    expect(updated.state).toBe("queued");
    expect(updated.reviewPipelineState).toBe("fixing");
    const round = await test.db.taskRound.findFirstOrThrow({ where: { taskId: codeTaskId, kind: "ci", number: 1 } });
    expect(round.automatic).toBe(false);
    expect(round.turnId).toBe(sent.sessionId);
    expect(enqueuedJobs.some((job) => job.name === "task.dispatch")).toBe(true);
  });
});
