import { approvalIdSchema, memberIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AppRouter } from "@ostra/api";

import { outcomeWords } from "@/components/needs-you/needs-you-words";
import { TRPCProvider } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { approvalReceipt } from "./task-answers";
import type { ApprovalView } from "./task-answers";
import { headingOf } from "./task-heading";
import { Properties } from "./task-properties";
import { TaskSlackOrigin, slackThreadHint, slackThreadLabel } from "./task-slack-origin";

// Milestone 15, ticket 10 (task-from-slack.md): F-169/c6 (Slack thread origin link and Properties
// panel row) and F-172/c4 ("Answered ... in Slack" cue on resolved needs-you items).

type Task = RouterOutputs["tasks"]["get"];

const now = Date.UTC(2026, 11, 11, 14, 10, 0);

const channelThread: NonNullable<Task["slackThread"]> = {
  workspaceName: "Acme's Slack",
  channelName: "backend",
  originKind: "channel",
  threadUrl: "https://slack.com/archives/C01BACK/p1765461840000100",
};

const dmThread: NonNullable<Task["slackThread"]> = {
  workspaceName: "Acme's Slack",
  channelName: null,
  originKind: "dm",
  threadUrl: "https://slack.com/archives/D01DM/p1765462920000100",
};

const baseTask = (slackThread: Task["slackThread"]): Task => ({
  id: taskIdSchema.parse("01900000-0000-7000-8000-0000000000f1"),
  projectId: projectIdSchema.parse("01900000-0000-7000-8000-0000000000f2"),
  key: "CALC-201",
  title: "Fix the flaky login test",
  kind: "code",
  source: "prompt",
  slackThread,
  meetingNoteId: null,
  meetingNotes: [],
  state: "running",
  subState: null,
  reviewOf: null,
  aiReview: null,
  reviewPipeline: null,
  prBar: null,
  prefs: { prSummaryOpen: false, taskDetailsOpen: false },
  review: null,
  roundCounts: { ci: { used: 0, limit: 3 }, review: { used: 0, limit: 3 }, automaticTurns: { used: 0, limit: 10 }, lastPersonActionAt: null },
  reason: null,
  group: "running",
  waiting: null,
  queue: null,
  branchName: "ostra/calc-201",
  headSeq: 0,
  createdAt: now - 5 * 60_000,
  updatedAt: now,
  driver: { memberId: memberIdSchema.parse("01900000-0000-7000-8000-0000000000f3"), name: "Sam Rivera" },
  creator: { memberId: memberIdSchema.parse("01900000-0000-7000-8000-0000000000f3"), name: "Sam Rivera" },
  runner: null,
  repos: [],
  session: null,
  agent: null,
  effort: { level: "default", levels: [] },
  messageFiles: { model: null, agentTakesImages: false, oldRunner: null },
  needsYou: [],
  ticket: null,
  contextFiles: [],
  linkedDocs: [],
  sync: [],
  sessions: [],
  box: null,
  limit: null,
  paidBy: { kind: "key", providerName: null },
  startedAt: now - 5 * 60_000,
  approvals: [],
  questions: [],
  plan: null,
  taskRules: [],
  usage: null,
  spend: { unit: "usd", spent: 0, cap: 25_000_000, reached: false, paidBySubscription: false },
  capabilities: {
    send: true,
    interrupt: false,
    answerApprovals: true,
    takeOver: false,
    setEffort: false,
    steersMidTurn: true,
    questionFreeText: true,
    stop: true,
    reopen: false,
    reopenInBox: false,
    reopenBlocked: null,
    reopenWithoutText: false,
    retrySync: false,
    answerQuestions: true,
    answerPlan: true,
    requestReview: false,
    askForReview: false,
  },
});

const renderProperties = (task: Task): string => {
  const queryClient = new QueryClient();
  const client = createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url: "http://localhost/api/trpc" })] });
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={client} queryClient={queryClient}>
        <Properties
          task={task}
          meId={task.driver?.memberId ?? null}
          checks={null}
          tokens={{ inputTokens: 0, outputTokens: 0, estimated: false }}
          reasoningTokens={0}
          context={null}
          now={now}
          onTakeOver={() => undefined}
          takingOver={false}
          ticket={null}
          effort={null}
          noKey={false}
          projectName="calculator"
          turns={{ count: 0, anyEnded: false, saved: { kind: "none" }, savedChecks: null }}
          details={{ open: false, onOpen: () => undefined }}
          eventLogHref="/tasks/t1?tab=events"
        />
      </TRPCProvider>
    </QueryClientProvider>,
  );
};

describe("Task Slack origin and thread link (F-169/c6)", () => {
  it("F-169/c6: renders channel and DM origin dividers with external Slack thread links and eyebrow heading", () => {
    const channelHtml = renderToStaticMarkup(<TaskSlackOrigin slackThread={channelThread} starterName="Sam Rivera" />);
    expect(channelHtml).toContain("Sam Rivera started this from");
    expect(channelHtml).toContain("#backend in Acme&#x27;s Slack");
    expect(channelHtml).toContain(`href="${channelThread.threadUrl}"`);
    expect(channelHtml).toContain('data-origin-kind="channel"');

    const dmHtml = renderToStaticMarkup(<TaskSlackOrigin slackThread={dmThread} starterName="Sam Rivera" />);
    expect(dmHtml).toContain("Sam Rivera started this in a");
    expect(dmHtml).toContain("Slack DM");
    expect(dmHtml).toContain(`href="${dmThread.threadUrl}"`);
    expect(dmHtml).toContain('data-origin-kind="dm"');

    expect(headingOf(baseTask(channelThread))).toEqual({
      key: "#backend",
      source: "from Acme's Slack",
      title: "Fix the flaky login test",
      crumb: "Fix the flaky login test",
    });
    expect(headingOf(baseTask(dmThread))).toEqual({
      key: "Slack DM",
      source: "from Acme's Slack",
      title: "Fix the flaky login test",
      crumb: "Fix the flaky login test",
    });
  });

  it("F-169/c6: surfaces Slack thread link and reply hint in the task Properties panel", () => {
    const channelProps = renderProperties(baseTask(channelThread));
    expect(channelProps).toContain('data-testid="task-slack-thread-row"');
    expect(channelProps).toContain(`href="${channelThread.threadUrl}"`);
    expect(channelProps).toContain("#backend in Acme&#x27;s Slack");
    expect(channelProps).toContain("Replying in #backend&#x27;s thread sends a message here, or reopens the task once it&#x27;s done.");

    const dmProps = renderProperties(baseTask(dmThread));
    expect(dmProps).toContain("Direct message in Acme&#x27;s Slack");
    expect(dmProps).toContain("Replying in the Slack DM thread sends a message here, or reopens the task once it&#x27;s done.");
    expect(slackThreadHint(dmThread)).toBe("Replying in the Slack DM thread sends a message here, or reopens the task once it's done.");
    expect(slackThreadLabel(dmThread)).toBe("Direct message in Acme's Slack");

    const plainProps = renderProperties(baseTask(null));
    expect(plainProps).not.toContain('data-testid="task-slack-thread-row"');
  });
});

describe("Needs-you answered in Slack cues (F-172/c4)", () => {
  const sampleApproval = (answeredVia: "slack" | "panel"): ApprovalView => ({
    approvalId: approvalIdSchema.parse("01900000-0000-7000-8000-0000000000f4"),
    itemId: null,
    state: "answered",
    closedReason: null,
    rule: null,
    subject: null,
    options: [],
    forThisTask: null,
    byTaskRule: null,
    decision: "allow_once",
    answeredBy: { memberId: memberIdSchema.parse("01900000-0000-7000-8000-0000000000f3"), name: "Sam Rivera" },
    answeredVia,
    denyReason: null,
    answerableAnyway: false,
    createdAt: now - 60_000,
    resolvedAt: now - 30_000,
  });

  it("F-172/c4: shows 'in Slack' on approvals and needs-you outcomes resolved from Slack, not panel answers", () => {
    expect(approvalReceipt(sampleApproval("slack"))).toBe("Approved once by Sam Rivera in Slack");
    expect(approvalReceipt(sampleApproval("panel"))).toBe("Approved once by Sam Rivera");
    expect(outcomeWords({ kind: "answered", by: { kind: "member", name: "Sam Rivera" }, via: "slack" })).toContain("in Slack");
    expect(outcomeWords({ kind: "approved-once", by: { kind: "member", name: "Sam Rivera" }, via: "slack" })).toContain("in Slack");
    expect(outcomeWords({ kind: "answered", by: { kind: "member", name: "Sam Rivera" }, via: "panel" })).not.toContain("in Slack");
  });
});
