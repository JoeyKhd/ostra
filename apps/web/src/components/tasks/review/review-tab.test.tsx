import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AppRouter } from "@ostra/api";
import {
  agentProfileIdSchema,
  approvalIdSchema,
  approvalRuleIdSchema,
  findingIdSchema,
  gitShaSchema,
  memberIdSchema,
  modelIdSchema,
  needsYouItemIdSchema,
  optionIdSchema,
  questionIdSchema,
  repoIdSchema,
  reviewMessageIdSchema,
  reviewRunIdSchema,
  taskIdSchema,
  taskRepoIdSchema,
} from "@ostra/protocol";

import { TRPCProvider } from "@/lib/trpc";

import { ReviewProperties } from "./review-properties";
import { ReviewTab } from "./review-tab";
import { ReviewThread } from "./review-thread";
import type { ReviewPipeline } from "./review-words";

const taskId = taskIdSchema.parse("01900000-0000-7000-8000-0000000000c1");
const reviewTaskId = taskIdSchema.parse("01900000-0000-7000-8000-0000000000c9");
const taskRepoId = taskRepoIdSchema.parse("01900000-0000-7000-8000-000000000101");
const repoId = repoIdSchema.parse("01900000-0000-7000-8000-000000000201");
const runId = reviewRunIdSchema.parse("01900000-0000-7000-8000-000000000301");
const findingId = findingIdSchema.parse("01900000-0000-7000-8000-000000000401");
const msg1Id = reviewMessageIdSchema.parse("01900000-0000-7000-8000-000000000501");
const msg2Id = reviewMessageIdSchema.parse("01900000-0000-7000-8000-000000000502");
const samId = memberIdSchema.parse("01900000-0000-7000-8000-000000000601");
const profileId = agentProfileIdSchema.parse("01900000-0000-7000-8000-000000000701");
const modelId = modelIdSchema.parse("01900000-0000-7000-8000-000000000702");
const headSha = gitShaSchema.parse("3f9c21a0".repeat(5));
const baseSha = gitShaSchema.parse("1a2b3c4d".repeat(5));
const now = new Date(2026, 11, 11, 14, 30).getTime();

const makePipeline = (over: Partial<ReviewPipeline> = {}): ReviewPipeline => ({
  taskId,
  title: "Add review pipeline tab",
  state: "in_review",
  subState: "awaiting_human",
  pipelineState: "awaiting_human",
  completedAt: null,
  completedBy: null,
  reviewTaskId,
  reviewTaskState: "done",
  reviewTaskInterventions: { approvals: [], questions: [], heldTurns: [] },
  reviewProfile: {
    id: profileId,
    name: "Review",
    role: "review",
    adapter: "opencode",
    agentName: "OpenCode",
    model: { id: modelId, name: "Claude Sonnet 4.5", imageInput: "yes" },
    builtInKind: "review",
    mcpServers: [],
  },
  aiReviewOn: true,
  canRunAiReview: { allowed: true, refusal: null },
  canPublishToGithub: true,
  headsStale: false,
  runs: [
    {
      reviewRunId: runId,
      round: 1,
      state: "ready",
      summary: "Found one missing null guard in the review controller.",
      blocking: 1,
      nits: 0,
      createdAt: now - 120_000,
      postedAt: now - 60_000,
      askedBy: { memberId: samId, name: "Sam Rivera" },
      heads: [{ repoId, prNumber: 483, baseSha, headSha }],
    },
  ],
  selectedRound: 1,
  messages: [
    {
      messageId: msg1Id,
      codeTaskId: taskId,
      reviewRunId: runId,
      authorKind: "review_ai",
      findingId: null,
      member: null,
      body: "Round 1 completed with 1 blocking finding.",
      meta: null,
      createdAt: now - 60_000,
    },
    {
      messageId: msg2Id,
      codeTaskId: taskId,
      reviewRunId: null,
      authorKind: "member",
      findingId,
      member: { memberId: samId, name: "Sam Rivera", initials: "SR" },
      body: "Can this happen on an empty branch?",
      meta: null,
      createdAt: now - 30_000,
    },
  ],
  prs: [
    {
      taskRepoId,
      repoId,
      repo: "acme/calculator-web",
      prNumber: 483,
      prUrl: "https://github.com/acme/calculator-web/pull/483",
      prTitle: "Add review pipeline",
      branch: "ostra/calc-192",
      base: "main",
      headSha,
      state: "pr_open",
      ci: null,
      diffState: "ready",
      hostUrl: "https://github.com/acme/calculator-web",
      fileTree: [
        { path: "src/pay.ts", status: "modified", additions: 4, deletions: 1, openFindings: 1 },
      ],
      files: [
        {
          path: "src/pay.ts",
          previousPath: null,
          status: "modified",
          additions: 4,
          deletions: 1,
          kind: "text",
          oldNoNewlineAtEnd: false,
          newNoNewlineAtEnd: false,
          hunks: [
            {
              header: "@@ -10,3 +10,6 @@",
              oldStart: 10,
              oldLines: 3,
              newStart: 10,
              newLines: 6,
              lines: [
                { kind: "context", oldLine: 10, newLine: 10, text: "export const total = (x: number) => {" },
                { kind: "add", oldLine: null, newLine: 11, text: "  if (!Number.isFinite(x)) return 0;" },
                { kind: "add", oldLine: null, newLine: 12, text: "  return Math.round(x * 100) / 100;" },
                { kind: "context", oldLine: 11, newLine: 13, text: "};" },
              ],
            },
          ],
        },
      ],
      findings: [
        {
          findingId,
          reviewRunId: runId,
          round: 1,
          path: "src/pay.ts",
          line: 12,
          side: "new",
          severity: "blocking",
          title: "Missing negative check",
          body: "Reject negative totals before rounding.",
          suggestion: "if (x < 0) throw new RangeError('negative');",
          postedAs: "line_comment",
          state: "open",
          disposition: "fix",
          addressedInRound: null,
          resolvedInRound: null,
          attachments: [],
        },
      ],
      draftComments: [],
      reviewers: [],
    },
  ],
  ticket: null,
  rounds: {
    subState: "awaiting_human",
    ci: { used: 0, limit: 2 },
    review: { used: 1, limit: 2 },
    automaticTurns: { used: 1, limit: 4 },
  },
  counts: {
    openBlocking: 1,
    openNits: 0,
    selectedToFix: 1,
    dismissed: 0,
    resolved: 0,
  },
  runnerChecks: {
    total: 0,
    passed: 0,
    failed: 0,
    running: 0,
  },
  ...over,
});

const renderPipeline = (pipeline: ReviewPipeline, round: number | null = 1): string => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
  const trpcClient = createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url: "http://127.0.0.1:9/api/trpc" })] });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  queryClient.setQueryData(trpc.review.pipeline.queryKey({ taskId, round: 1 }), pipeline);
  queryClient.setQueryData(trpc.review.pipeline.queryKey({ taskId }), pipeline);
  queryClient.setQueryData(trpc.diff.comments.list.queryKey({ taskId }), {
    comments: [],
    draftCount: 0,
    maxPerSend: 50,
    maxChars: 4000,
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <ReviewTab
          taskId={taskId}
          projectName="calculator"
          taskKey="CALC-192"
          prId={null}
          round={round}
          meId={samId}
          onSelectPr={() => undefined}
          onSelectRound={() => undefined}
        />
        <ReviewProperties
          taskId={taskId}
          selectedPrId={null}
          selectedRound={round}
          meId={samId}
          driverName="Sam Rivera"
          isDriver
          canAskGithub
        />
      </TRPCProvider>
    </QueryClientProvider>,
  );
};

describe("dedicated Review tab and ReviewThread (F-184/c6)", () => {
  it("F-184/c6: awaiting_human renders Buoy Amber indicator, findings with disposition toggles, ReviewThread, single primary CTA, and zero Changes action bars", () => {
    const html = renderPipeline(makePipeline());
    expect(html).toContain('data-testid="review-tab"');
    expect(html).toContain('data-testid="review-needs-you-dot"');
    expect(html).toContain("Needs your review");
    expect(html).toContain("Missing negative check");
    expect(html).toContain('data-testid="finding-queued"');
    expect(html).toContain('data-action="header-send-fixes"');
    expect(html).toContain('data-action="complete-review"');
    expect(html).toContain('data-testid="review-thread"');
    expect(html).toContain('data-action="ask-review-ai"');
    expect(html).toContain('data-action="send-fixes"');
    expect(html).toContain("Can this happen on an empty branch?");
    // Isolation from Changes tab action bars
    expect(html).not.toContain('data-action="update-branch"');
    expect(html).not.toContain("Update branch");
    // Built-in "Review" maps to "Code review" via profileDisplayName
    expect(html).toContain("Code review · Claude Sonnet 4.5");
    // Properties panel keeps GitHub downstream and optional
    expect(html).toContain('data-testid="review-properties"');
    expect(html).toContain("Optional · on GitHub");
  });

  it("F-184/c6: defaults to the latest round when runs are in ascending order and selectedRound is null", () => {
    const run2Id = reviewRunIdSchema.parse("01900000-0000-7000-8000-000000000302");
    const run3Id = reviewRunIdSchema.parse("01900000-0000-7000-8000-000000000303");
    const html = renderPipeline(
      makePipeline({
        selectedRound: null,
        runs: [
          {
            reviewRunId: runId,
            round: 1,
            state: "ready",
            summary: "Round 1 summary",
            blocking: 1,
            nits: 0,
            createdAt: now - 180_000,
            postedAt: now - 170_000,
            askedBy: null,
            heads: [{ repoId, prNumber: 483, baseSha, headSha }],
          },
          {
            reviewRunId: run2Id,
            round: 2,
            state: "ready",
            summary: "Round 2 summary",
            blocking: 0,
            nits: 1,
            createdAt: now - 120_000,
            postedAt: now - 110_000,
            askedBy: null,
            heads: [{ repoId, prNumber: 483, baseSha, headSha }],
          },
          {
            reviewRunId: run3Id,
            round: 3,
            state: "ready",
            summary: "Round 3 latest summary",
            blocking: 0,
            nits: 0,
            createdAt: now - 60_000,
            postedAt: now - 50_000,
            askedBy: null,
            heads: [{ repoId, prNumber: 483, baseSha, headSha }],
          },
        ],
      }),
      null,
    );
    expect(html).toContain("Round 3 latest summary");
    expect(html).toContain('<option value="3" selected="">');
  });

  it("F-184/c6: ai_reviewing, fixing, completed, headsStale, and reviewTaskInterventions render cleanly", () => {
    const reviewingHtml = renderPipeline(
      makePipeline({
        pipelineState: "ai_reviewing",
        reviewTaskState: "running",
        headsStale: true,
        reviewTaskInterventions: {
          approvals: [
            {
              approvalId: approvalIdSchema.parse("01900000-0000-7000-8000-000000000801"),
              itemId: needsYouItemIdSchema.parse("01900000-0000-7000-8000-000000000821"),
              state: "open",
              closedReason: null,
              answerableAnyway: false,
              rule: {
                source: "profile",
                ruleId: approvalRuleIdSchema.parse("01900000-0000-7000-8000-000000000811"),
                name: "Read repo",
              },
              subject: { kind: "command", value: "git diff origin/main" },
              options: [
                {
                  optionId: optionIdSchema.parse("01900000-0000-7000-8000-000000000812"),
                  label: "Approve once",
                  kind: "allow-once",
                  decision: "allow_once",
                },
              ],
              forThisTask: null,
              byTaskRule: null,
              decision: null,
              answeredBy: null,
              answeredVia: null,
              denyReason: null,
              createdAt: now - 10_000,
              resolvedAt: null,
            },
          ],
          questions: [
            {
              itemId: needsYouItemIdSchema.parse("01900000-0000-7000-8000-000000000822"),
              questionId: questionIdSchema.parse("01900000-0000-7000-8000-000000000802"),
              askedAt: now - 5_000,
              message: "Should negative totals return 0 or throw?",
              fields: [
                {
                  type: "select",
                  id: "behavior",
                  label: "Negative totals",
                  options: ["Throw", "Return 0"],
                },
              ],
            },
          ],
          heldTurns: [{ id: "held-1", origin: "automatic_round", heldAt: now }],
        },
      }),
    );
    expect(reviewingHtml).toContain("AI reviewing");
    expect(reviewingHtml).toContain('data-testid="review-heads-stale"');
    expect(reviewingHtml).not.toContain('data-testid="review-heads-stale"><span class="inline-flex items-center gap-2 text-ui text-text"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-triangle-alert size-4 text-amber-text"');
    expect(reviewingHtml).toContain('data-testid="review-interventions"');
    expect(reviewingHtml).toContain('data-testid="approval"');
    expect(reviewingHtml).toContain('data-testid="question"');
    expect(reviewingHtml).toContain('data-testid="review-held-turn"');

    const fixingHtml = renderPipeline(makePipeline({ pipelineState: "fixing" }));
    expect(fixingHtml).toContain("Sending fixes");

    const completedHtml = renderPipeline(
      makePipeline({
        pipelineState: "completed",
        completedAt: now,
        completedBy: { memberId: samId, name: "Sam Rivera" },
      }),
    );
    expect(completedHtml).toContain("Review complete");
    expect(completedHtml).toContain('data-testid="review-completed-banner"');
    expect(completedHtml).toContain('data-action="reopen-review"');
  });

  it("F-184/c6: ReviewThread surfaces Discussing finding chip and draft diff comments checkbox", () => {
    const html = renderToStaticMarkup(
      <ReviewThread
        messages={[]}
        findingsById={new Map()}
        pipelineState="awaiting_human"
        reviewTaskState="done"
        reviewProfile={{
          id: profileId,
          name: "Review",
          role: "review",
          adapter: "opencode",
          agentName: "OpenCode",
          model: null,
          builtInKind: "review",
          mcpServers: [],
        }}
        selectedToFixCount={2}
        draftCommentsCount={3}
        activeFinding={{ findingId, title: "Missing negative check" }}
        onClearFinding={() => undefined}
        onSendMessage={() => undefined}
        sendingMessage={false}
        sendMessageError={null}
        onSendFixes={() => undefined}
        sendingFixes={false}
        sendFixesError={null}
        meId={samId}
        hasRuns
      />,
    );
    expect(html).toContain("Code review");
    expect(html).toContain('data-testid="discussing-finding-chip"');
    expect(html).toContain("Discussing: Missing negative check");
    expect(html).toContain("Include 3 draft diff comments");
    expect(html).toContain("Send 2 fixes + instructions");

    const singularHtml = renderToStaticMarkup(
      <ReviewThread
        messages={[]}
        findingsById={new Map()}
        pipelineState="awaiting_human"
        reviewTaskState="done"
        reviewProfile={null}
        selectedToFixCount={1}
        draftCommentsCount={0}
        activeFinding={null}
        onClearFinding={() => undefined}
        onSendMessage={() => undefined}
        sendingMessage={false}
        sendMessageError={null}
        onSendFixes={() => undefined}
        sendingFixes={false}
        sendFixesError={null}
        meId={samId}
        hasRuns
      />,
    );
    expect(singularHtml).toContain("Send 1 fix + instructions");
  });

  it("F-184/c6: review-refusal renders plain English copy instead of raw refusal enum slugs", () => {
    const html = renderPipeline(
      makePipeline({
        pipelineState: "none",
        runs: [],
        selectedRound: null,
        canRunAiReview: { allowed: false, refusal: "no-model" },
      }),
      null,
    );
    expect(html).toContain('data-testid="review-refusal"');
    expect(html).toContain("The Code review profile has no model yet. Pick one under Agent profiles.");
    expect(html).not.toContain(">no-model<");

    const ciHtml = renderPipeline(
      makePipeline({
        pipelineState: "none",
        runs: [],
        selectedRound: null,
        canRunAiReview: { allowed: false, refusal: "ci-running" },
      }),
      null,
    );
    expect(ciHtml).toContain("Checks are still running on the pull request&#x27;s head.");
    expect(ciHtml).not.toContain(">ci-running<");
  });

  it("F-035, F-054: shows inline runner checks, GitHub CI status, and Fix failing CI action in the review header", () => {
    const base = makePipeline();
    const [firstPr] = base.prs;
    if (firstPr === undefined) throw new Error("expected fixture PR");
    const html = renderPipeline(
      makePipeline({
        runnerChecks: { total: 3, passed: 3, failed: 0, running: 0 },
        prs: [
          {
            ...firstPr,
            ci: { state: "failed", checks: [{ name: "test", conclusion: "failure" }], completedAt: now },
          },
        ],
      }),
    );
    expect(html).toContain('data-testid="review-runner-checks-status"');
    expect(html).toContain("Runner checks 3/3");
    expect(html).toContain('data-testid="review-github-ci-status"');
    expect(html).toContain("GitHub CI failed");
    expect(html).toContain('data-action="fix-failing-ci"');
    expect(html).toContain("Fix failing CI");
  });
});
