import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppRouter } from "@ostra/api";
import { prBarOf } from "@ostra/domain";
import type { PrBarFacts, PrBarPrFacts, PrBarReviewer } from "@ostra/domain";
import { memberIdSchema, taskIdSchema } from "@ostra/protocol";

import { t } from "@/lib/messages";
import { TRPCProvider } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";
import { composerWordsOf } from "@/task/thread/composer-words";
import { AiReviewHistoryLine, PrApprovedLine } from "@/task/thread/pr-card";

import { AskMenu, PrBar } from "./pr-bar";
import type { PrBarProps } from "./pr-bar";
import { moreItemsOf, phoneStatusOf, placeholderOf, refusalWords, statusOf } from "./pr-bar-words";
import type { PrBarView } from "./pr-bar-words";

// F-155 and F-156 (2026-12-10, `brand/app-targets/task-review-simpler/`): the pull request bar over
// the message box, its summary, its one button and ⋮, the merged and closed line, the phone's row,
// and Ask for a review's menu. The bar is drawn from the domain's own `prBarOf` over a PR's facts,
// as `tasks.get` gives it, and through the task page's own components. F-100/c7's Review with AI
// and Review again, which moved under ⋮ and onto the AI reviewer's row, are here too.

const phone = vi.hoisted(() => ({ on: false }));
vi.mock("@/components/tasks/take-it-local", async (load) => ({ ...(await load<Record<string, unknown>>()), usePhone: () => phone.on }));
afterEach(() => { phone.on = false; });

type AiReview = NonNullable<RouterOutputs["tasks"]["get"]["aiReview"]>;

const taskId = taskIdSchema.parse("01900000-0000-7000-8000-0000000000f1");
const sam = memberIdSchema.parse("01900000-0000-7000-8000-0000000000f2");
const priya = memberIdSchema.parse("01900000-0000-7000-8000-0000000000f3");
const alex = memberIdSchema.parse("01900000-0000-7000-8000-0000000000f4");
const now = new Date(2026, 11, 10, 17, 5).getTime();
const prUrl = "https://github.com/acme/calculator-web/pull/483";

const person = (memberId: PrBarReviewer["memberId"], name: string | null, state: PrBarReviewer["state"] = "waiting", login: string | null = null): PrBarReviewer => ({
  kind: "person",
  memberId,
  name,
  login: login ?? name?.toLowerCase().replace(" ", "-") ?? null,
  teamSlug: null,
  state,
});

const prFacts = (over: Partial<PrBarPrFacts> = {}): PrBarPrFacts => ({
  repoName: "calculator-web",
  number: 483,
  url: prUrl,
  state: "open",
  closedAt: null,
  checks: { state: "passed", failed: 0, firstFailed: null },
  reviewers: [],
  summary: null,
  ...over,
});

/** Sam drives the task and views it; nothing about AI review unless asked. */
const facts = (over: Partial<PrBarFacts> = {}): PrBarFacts => ({
  viewer: sam,
  taskState: "in_review",
  drivers: new Set([sam]),
  aiReviewOn: false,
  aiReview: { state: "none", blocking: 0 },
  canAsk: true,
  prs: [prFacts()],
  ...over,
});

/** The bar as `tasks.get` gives it: the domain's state, each PR's task repo, and whether Ask is offered. */
const barOf = (input: PrBarFacts): PrBarView => {
  const bar = prBarOf(input);
  if (bar === null) throw new Error("no bar");
  return { ...bar, taskRepoIds: input.prs.map((_, index) => `01900000-0000-7000-8000-00000000010${String(index)}`), canAsk: input.canAsk };
};

/** Priya approved and Alex hasn't reviewed: the targets' main screen (`pr-bar-waiting`). */
const waitingForAlex = (): PrBarView =>
  barOf(facts({ prs: [prFacts({ reviewers: [person(alex, "Alex Kim"), person(priya, "Priya Shah", "approved")], summary: { decision: "review_required", merge: "blocked", requiredApprovals: 2, unresolvedThreads: 0 } })] }));

const reviewOf = (over: Partial<AiReview> = {}): AiReview => ({
  taskId: taskIdSchema.parse("01900000-0000-7000-8000-0000000000f9"),
  state: "done",
  run: { round: 1, state: "posted", blocking: 0, nits: 1 },
  waits: null,
  prs: [483],
  askedBy: null,
  pushesSince: 0,
  profile: { name: "Review", model: "Claude Sonnet 5.5" },
  ...over,
});

const providers = (node: ReactNode, seed?: (queryClient: QueryClient) => void): string => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
  const trpcClient = createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url: "http://127.0.0.1:9/api/trpc" })] });
  seed?.(queryClient);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>{node}</TRPCProvider>
    </QueryClientProvider>,
  );
};

const propsOf = (bar: PrBarView, over: Partial<PrBarProps> = {}): PrBarProps => ({
  taskId,
  bar,
  title: "Add a history panel",
  meId: sam,
  context: { agent: "OpenCode", tries: { used: 0, limit: 2 } },
  ai: null,
  size: { added: 214, removed: 18 },
  summaryOpen: false,
  onSummaryOpen: () => undefined,
  aiAsk: null,
  driver: { memberId: sam, name: "Sam Rivera" },
  now,
  ...over,
});

const draw = (bar: PrBarView, over: Partial<PrBarProps> = {}): string => providers(<PrBar {...propsOf(bar, over)} />);

const decode = (text: string): string => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
/** Markup's words as a reader takes them: each tag a gap, the gaps one space. */
const wordsOf = (html: string): string => decode(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** The element whose opening tag holds `mark`, whole. */
const elementAt = (html: string, mark: string): string => {
  const at = html.indexOf(mark);
  if (at === -1) throw new Error(`missing: ${mark}`);
  const open = html.lastIndexOf("<", at);
  const tags = /<(\/?)([a-z0-9]+)\b[^>]*?(\/?)>/g;
  tags.lastIndex = open;
  let depth = 0;
  for (let match = tags.exec(html); match !== null; match = tags.exec(html)) {
    if (match[3] === "/" || ["path", "circle", "line", "input", "rect", "polyline"].includes(match[2] ?? "")) continue;
    depth += match[1] === "/" ? -1 : 1;
    if (depth === 0) return html.slice(open, tags.lastIndex);
  }
  throw new Error(`unclosed: ${mark}`);
};
const textAt = (html: string, mark: string): string => wordsOf(elementAt(html, mark));

describe("the pull request bar (F-155)", () => {
  it("F-155/c2: the bar shows the GitHub mark, `Pull request #483`, its size and one headline with its mark, and the summary's head says the same words", () => {
    const html = draw(waitingForAlex());
    const bar = elementAt(html, 'data-part="pr-bar"');
    expect(bar).toContain('viewBox="0 0 16 16"');
    expect(textAt(bar, 'data-action="pr-summary"')).toBe("Pull request PR #483 +214 −18 Waiting for Alex Kim to review on GitHub");
    expect(bar).toContain(`title="${t("task.prBar.size", { added: 214, removed: 18 })}"`);
    expect(textAt(bar, 'data-part="pr-headline"')).toBe("Waiting for Alex Kim to review on GitHub");
    expect(bar).toContain('data-mark="wait"');
    // Open, the summary's head is the same headline.
    const open = draw(waitingForAlex(), { summaryOpen: true });
    expect(textAt(open, 'data-part="pr-summary-head"')).toBe("Waiting for Alex Kim to review on GitHub");
    // With several, the bar names them and says the step of the PR furthest behind.
    const two = barOf(facts({ prs: [prFacts({ reviewers: [person(priya, "Priya Shah", "approved")] }), prFacts({ repoName: "calculator-api", number: 91, url: "https://github.com/acme/calculator-api/pull/91", checks: { state: "running", failed: 0, firstFailed: null } })] }));
    const several = draw(two);
    expect(textAt(several, 'data-action="pr-summary"')).toContain("2 pull requests");
    expect(textAt(several, 'data-part="pr-headline"')).toBe("Checks running on GitHub");
  });

  it("F-155/c3: one primary button whose label follows the state and names GitHub; everything else is under ⋮", () => {
    const button = (bar: PrBarView): string => {
      const html = draw(bar);
      const mark = ["ask-for-review", "pr-review", "pr-merge", "pr-see-why", "pr-open"].map((action) => `data-action="${action}"`).find((one) => html.includes(one));
      return mark === undefined ? "" : textAt(html, mark);
    };
    expect(button(barOf(facts()))).toBe("Ask for a review");
    expect(button(barOf(facts({ viewer: alex, prs: [prFacts({ reviewers: [person(alex, "Alex Kim")] })] })))).toBe("Review on GitHub");
    expect(button(barOf(facts({ prs: [prFacts({ reviewers: [person(priya, "Priya Shah", "approved")], summary: { decision: "approved", merge: "clean", requiredApprovals: 1, unresolvedThreads: 0 } })] })))).toBe("Merge on GitHub");
    expect(button(barOf(facts({ prs: [prFacts({ reviewers: [person(priya, "Priya Shah", "approved")], summary: { decision: "approved", merge: "conflicts", requiredApprovals: 1, unresolvedThreads: 0 } })] })))).toBe("See why on GitHub");
    expect(button(waitingForAlex())).toBe("Open on GitHub");
    // The one that goes to GitHub opens the PR there.
    expect(elementAt(draw(waitingForAlex()), 'data-action="pr-open"')).toContain(`href="${prUrl}"`);
    // ⋮: Read the changes in ostra, Open on GitHub unless the button opens it, and Copy link.
    expect(moreItemsOf(waitingForAlex(), null, { canAskAi: false, primaryOpens: true, hasLink: true })).toEqual(["read-changes", "copy-link"]);
    expect(moreItemsOf(barOf(facts()), null, { canAskAi: false, primaryOpens: false, hasLink: true })).toEqual(["read-changes", "open", "copy-link"]);
  });

  it("F-155/c4: the summary: a sentence, the Checks, Approvals and Comments meters, the reviewers with their states, and the rule", () => {
    const bar = barOf(facts({ prs: [prFacts({ reviewers: [person(alex, "Alex Kim"), person(priya, "Priya Shah", "approved")], summary: { decision: "review_required", merge: "blocked", requiredApprovals: 2, unresolvedThreads: 2 } })] }));
    const html = draw(bar, { summaryOpen: true });
    expect(textAt(html, 'data-part="pr-summary-sentence"')).toBe("Priya Shah approved. Once Alex Kim approves, it's ready to merge.");
    expect(textAt(html, 'data-meter="checks"')).toBe("Checks Passed");
    expect(elementAt(html, 'data-meter="checks"')).toContain(`href="/tasks/${taskId}?tab=checks"`);
    expect(textAt(html, 'data-meter="approvals"')).toBe("Approvals 1 of 2");
    expect(textAt(html, 'data-meter="comments"')).toBe("Comments 2 unresolved");
    expect(textAt(html, 'data-reviewer="Alex Kim"')).toBe("AK Alex Kim Waiting");
    expect(textAt(html, 'data-reviewer="Priya Shah"')).toBe("PS Priya Shah Approved");
    expect(textAt(html, 'data-part="pr-rule"')).toBe("OpenCode never merges. You or a teammate merge on GitHub.");
    // Comments only while some are unresolved; no AI reviewer row with automatic review off and none run.
    const quiet = draw(waitingForAlex(), { summaryOpen: true });
    expect(quiet).not.toContain('data-meter="comments"');
    expect(quiet).not.toContain('data-reviewer="ai"');
    // A team is one row; a person no member links is named by their login.
    const team: PrBarReviewer = { kind: "team", memberId: null, name: null, login: null, teamSlug: "frontend", state: "waiting" };
    const others = draw(barOf(facts({ prs: [prFacts({ reviewers: [team, person(null, null, "waiting", "dana-wu")] })] })), { summaryOpen: true });
    expect(textAt(others, 'data-reviewer="Frontend team"')).toBe("Frontend team @acme/frontend Waiting");
    // CODEOWNERS names a team with its organization: it isn't named twice.
    const owners = draw(barOf(facts({ prs: [prFacts({ reviewers: [{ ...team, teamSlug: "acme/frontend" }] })] })), { summaryOpen: true });
    expect(textAt(owners, 'data-reviewer="Frontend team"')).toBe("Frontend team @acme/frontend Waiting");
    expect(textAt(others, 'data-reviewer="dana-wu"')).toBe("D dana-wu not linked to a member Waiting");
    // The viewer asked to review reads it as theirs.
    const mine = draw(barOf(facts({ viewer: alex, prs: [prFacts({ reviewers: [person(alex, "Alex Kim")] })] })), { summaryOpen: true, meId: alex });
    expect(textAt(mine, 'data-reviewer="Alex Kim"')).toBe("AK Alex Kim Waiting for you");
    // The AI reviewer's row when automatic review is on or a review ran: its result, plainer.
    const withAi = draw(barOf(facts({ aiReviewOn: true, aiReview: { state: "done", blocking: 0 }, prs: [prFacts({ reviewers: [person(alex, "Alex Kim")] })] })), { summaryOpen: true, ai: reviewOf() });
    expect(textAt(withAi, 'data-reviewer="ai"')).toContain("AI review");
    expect(textAt(withAi, 'data-reviewer="ai"')).toContain("Nothing to fix · 1 suggestion");
  });

  it("F-155/c5: the summary starts closed as the member left it, and open, the bar's head names the PR's title instead of the headline", () => {
    const closed = draw(waitingForAlex());
    expect(closed).toContain('data-open="false"');
    expect(closed).not.toContain('data-part="pr-summary"');
    expect(elementAt(closed, 'data-action="pr-summary"')).toContain('aria-expanded="false"');
    const open = draw(waitingForAlex(), { summaryOpen: true });
    expect(open).toContain('data-open="true"');
    expect(textAt(open, 'data-action="pr-summary"')).toBe("Pull request PR #483 +214 −18 · Add a history panel");
    expect(elementAt(open, 'data-action="pr-summary"')).toContain('aria-expanded="true"');
  });

  it("F-155/c6: when the only approval is the driver's own, the headline says it needs someone else's and the driver's row says they drove the task", () => {
    const html = draw(barOf(facts({ prs: [prFacts({ reviewers: [person(sam, "Sam Rivera", "approved")] })] })), { summaryOpen: true });
    expect(textAt(html, 'data-part="pr-summary-head"')).toBe("Needs an approval from someone else");
    expect(textAt(html, 'data-reviewer="Sam Rivera"')).toBe("SR Sam Rivera drove the task Approved");
    expect(textAt(html, 'data-meter="approvals"')).toBe("Approvals 0 of 1");
  });

  it("F-155/c7: a merged or closed pull request is one line that stays, with when, no summary and a plain Open on GitHub", () => {
    const at = new Date(2026, 11, 10, 16, 40).getTime();
    const merged = draw(barOf(facts({ taskState: "merged", prs: [prFacts({ state: "merged", closedAt: at, reviewers: [person(priya, "Priya Shah", "approved")] })] })));
    expect(textAt(merged, 'data-part="pr-headline"')).toBe("Merged on GitHub · 16:40");
    expect(merged).toContain('data-mark="merged"');
    expect(merged).not.toContain('data-action="pr-summary"');
    expect(merged).not.toContain('data-action="pr-more"');
    expect(textAt(merged, 'data-action="pr-open"')).toBe("Open on GitHub");
    const closed = draw(barOf(facts({ taskState: "stopped", prs: [prFacts({ state: "closed", closedAt: new Date(2026, 11, 8, 9, 0).getTime() })] })));
    expect(textAt(closed, 'data-part="pr-headline"')).toBe("Closed on GitHub without merging · Tue 8 Dec");
  });

  it("F-155/c8: the header's status follows the bar and names GitHub, the message box says where a change goes, and the thread's history lines read as the targets", () => {
    expect(statusOf(waitingForAlex(), "in_review")).toBe("In review · waiting for Alex Kim on GitHub");
    expect(phoneStatusOf("In review · waiting for Alex Kim on GitHub")).toBe("Waiting for Alex Kim on GitHub");
    expect(statusOf(barOf(facts({ prs: [prFacts({ checks: { state: "running", failed: 0, firstFailed: null } })] })), "in_review")).toBe("In review · checks running on GitHub");
    expect(statusOf(barOf(facts({ taskState: "merged", prs: [prFacts({ state: "merged", closedAt: now })] })), "merged")).toBe("Merged on GitHub");
    // A task at work keeps its own words.
    expect(statusOf(waitingForAlex(), "running")).toBeNull();
    expect(placeholderOf(waitingForAlex())).toBe("Ask for a change. It goes to PR #483.");
    expect(placeholderOf(null)).toBeNull();
    const words = composerWordsOf({ kind: "send", hint: null }, { agent: "OpenCode", running: false, interrupt: false, steers: true, waits: null, refine: false, review: false, prPlaceholder: placeholderOf(waitingForAlex()) });
    expect(words.placeholder).toBe("Ask for a change. It goes to PR #483.");
    expect(wordsOf(renderToStaticMarkup(<PrApprovedLine name="Priya Shah" />))).toBe("Priya Shah approved on GitHub");
    const ai = renderToStaticMarkup(<AiReviewHistoryLine blocking={0} nits={1} agent="OpenCode" reviewHref="/tasks/review-483" />);
    expect(wordsOf(ai)).toBe("AI review: nothing to fix, 1 suggestion · Open the review");
    expect(ai).toContain('href="/tasks/review-483"');
  });

  it("F-155/c9: a narrower message box drops the size below 700px and shortens `Pull request` to `PR` below 620px, the full headline in its title; on a phone the bar is a 48px row", () => {
    const html = draw(waitingForAlex());
    expect(elementAt(html, 'data-part="pr-size"')).toContain("@max-[700px]:hidden");
    expect(html).toMatch(/<span class="@max-\[620px\]:hidden">Pull request<\/span><span class="hidden @max-\[620px\]:inline">PR<\/span>/);
    expect(html).toContain('title="Waiting for Alex Kim to review on GitHub"');
    phone.on = true;
    const row = elementAt(draw(waitingForAlex()), 'data-part="pr-bar-row"');
    expect(row).toMatch(/class="(?:[^"]* )?h-12[ "]/);
    expect(wordsOf(row)).toBe("PR #483 Waiting for Alex Kim on GitHub");
    expect(row).toContain(`aria-label="${t("task.prBar.phoneRow", { n: 483, headline: "Waiting for Alex Kim to review on GitHub" })}"`);
  });

  it("F-155/c10: the bar is a region named for its pull request; Tab reaches the toggle, the button, then ⋮, each with the panel's ring", () => {
    const html = draw(waitingForAlex());
    expect(html).toMatch(/<section role="region" aria-label="Pull request #483"/);
    const order = ['data-action="pr-summary"', 'data-action="pr-open"', 'data-action="pr-more"'].map((mark) => html.indexOf(mark));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const mark of ['data-action="pr-summary"', 'data-action="pr-more"']) expect(elementAt(html, mark)).toContain("focus-visible:outline-teal");
  });
});

describe("Review with AI on the pull request bar (F-100/c7)", () => {
  it("F-100/c7: Review with AI is under ⋮ while automatic review is off and none ran, and Review again is on the AI reviewer's row and under ⋮ after a round, each saying what it starts", () => {
    const off = barOf(facts());
    expect(moreItemsOf(off, null, { canAskAi: true, primaryOpens: false, hasLink: true })).toEqual(["review-with-ai", "read-changes", "open", "copy-link"]);
    // Only a member the server lets ask.
    expect(moreItemsOf(off, null, { canAskAi: false, primaryOpens: false, hasLink: true })).not.toContain("review-with-ai");
    // Automatic review on: the AI reviewer has its row, so ⋮ doesn't offer it again.
    expect(moreItemsOf(barOf(facts({ aiReviewOn: true })), null, { canAskAi: true, primaryOpens: false, hasLink: true })).not.toContain("review-with-ai");
    const ran = barOf(facts({ aiReview: { state: "done", blocking: 0 }, prs: [prFacts({ reviewers: [person(alex, "Alex Kim")] })] }));
    expect(moreItemsOf(ran, reviewOf(), { canAskAi: true, primaryOpens: true, hasLink: true })).toEqual(["read-changes", "review-again-with-ai", "copy-link"]);
    const needsYouBar = barOf(facts({ aiReviewOn: true, aiReview: { state: "awaiting_human", blocking: 1 } }));
    expect(needsYouBar.step).toBe("ai-review-needs-you");
    expect(statusOf(needsYouBar, "in_review")).toBe("Needs your review · AI review ready");
    const aiReady = reviewOf({ state: "done", run: { round: 1, state: "ready", blocking: 1, nits: 0 } });
    const htmlReady = draw(needsYouBar, { summaryOpen: true, ai: aiReady });
    expect(textAt(htmlReady, 'data-part="pr-summary-head"')).toBe("AI review ready · needs your review");
    expect(textAt(htmlReady, 'data-reviewer="ai"')).toBe("AI review 1 to fix · Ready");
    expect(elementAt(htmlReady, 'data-reviewer="ai"')).toContain(`href="/tasks/${aiReady.taskId ?? ""}"`);
    const html = draw(ran, { summaryOpen: true, ai: reviewOf(), aiAsk: { run: () => undefined, pending: false, error: null } });
    const again = elementAt(html, 'data-action="review-again"');
    expect(wordsOf(again)).toBe("Review again");
    expect(again).toContain('title="Starts a read-only review of PR #483 on the Code review profile, Claude Sonnet 5.5. It posts its findings on GitHub, and the blocking ones go to OpenCode."');
    // A refused press says why, under the bar.
    const refused = draw(ran, { ai: reviewOf(), aiAsk: { run: () => undefined, pending: false, error: "CI is still running on the PR's head." } });
    expect(textAt(refused, 'data-part="ai-review-refused"')).toBe("CI is still running on the PR's head.");
    // The row's state is F-100/c6's: a posted round is the result while its review task runs again.
    const talking = draw(ran, { summaryOpen: true, ai: reviewOf({ state: "running" }) });
    expect(elementAt(talking, 'data-reviewer="ai"')).toContain('data-state="done"');
  });

  it("F-100/c6: the code task's bar says its AI review's state, waiting for a runner, running or the round's result, with a link to it", () => {
    const waits = barOf(facts({ aiReviewOn: true, aiReview: { state: "waiting", blocking: 0 } }));
    const waiting = draw(waits, { summaryOpen: true, ai: reviewOf({ state: "queued", run: null }) });
    expect(textAt(waiting, 'data-part="pr-summary-head"')).toBe("AI review waiting to start");
    expect(textAt(waiting, 'data-reviewer="ai"')).toBe("AI review Waiting to start");
    expect(elementAt(waiting, 'data-reviewer="ai"')).toContain('href="/tasks/01900000-0000-7000-8000-0000000000f9"');
    const running = draw(barOf(facts({ aiReviewOn: true, aiReview: { state: "running", blocking: 0 } })), { summaryOpen: true, ai: reviewOf({ state: "running", run: { round: 1, state: "running", blocking: 0, nits: 0 } }) });
    expect(textAt(running, 'data-part="pr-summary-head"')).toBe("AI review running");
    expect(textAt(running, 'data-reviewer="ai"')).toBe("AI review Running");
    const result = draw(barOf(facts({ aiReview: { state: "done", blocking: 0 }, prs: [prFacts({ reviewers: [person(alex, "Alex Kim")] })] })), { summaryOpen: true, ai: reviewOf() });
    expect(textAt(result, 'data-reviewer="ai"')).toBe("AI review Nothing to fix · 1 suggestion");
    expect(elementAt(result, 'data-reviewer="ai"')).toContain('data-action="open-ai-review"');
  });
});

describe("Ask for a review (F-156)", () => {
  const choices = [
    { memberId: priya, name: "Priya Shah", login: "priya-shah", asked: false },
    { memberId: alex, name: "Alex Kim", login: "alex-kim", asked: true },
  ];
  const menu = (meId: string, driver: PrBarProps["driver"]): string =>
    providers(<AskMenu props={propsOf(barOf(facts()), { meId, driver })} taskRepoId="01900000-0000-7000-8000-000000000100" onAsked={() => undefined} onRefused={() => undefined} />, (queryClient) => {
      const trpc = createTRPCOptionsProxy<AppRouter>({ client: createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url: "http://127.0.0.1:9/api/trpc" })] }), queryClient });
      queryClient.setQueryData(trpc.tasks.reviewerChoices.queryKey({ taskId, taskRepoId: "01900000-0000-7000-8000-000000000100" }), choices);
    });

  it("F-156/c1: one menu, `Ask for a review on GitHub`, lists the members by name and GitHub login, searchable, and tells the driver why they aren't listed", () => {
    const html = menu(sam, { memberId: sam, name: "Sam Rivera" });
    expect(textAt(html, 'data-part="ask-menu"')).toContain("Ask for a review on GitHub");
    expect(textAt(html, 'data-member="Priya Shah"')).toBe("PS Priya Shah priya-shah");
    expect(html).toContain(`placeholder="${t("task.prBar.ask.find")}"`);
    expect(html).not.toContain('data-member="Sam Rivera"');
    expect(textAt(html, 'data-part="ask-menu"')).toContain("You're not listed: the approval has to come from someone else.");
    // Another member asking reads the driver's name.
    expect(textAt(menu(priya, { memberId: sam, name: "Sam Rivera" }), 'data-part="ask-menu"')).toContain("Sam Rivera isn't listed: the approval has to come from someone else.");
  });

  it("F-156/c2: a member already asked shows as asked, and can't be asked twice", () => {
    const row = elementAt(menu(sam, { memberId: sam, name: "Sam Rivera" }), 'data-member="Alex Kim"');
    expect(wordsOf(row)).toBe("AK Alex Kim asked");
    expect(row).toMatch(/disabled=""/);
  });

  it("F-156/c3: GitHub's refusal is said in ostra's words, naming the member and the repo", () => {
    expect(refusalWords({ error: "refused", refusal: "not-collaborator" }, "Dana Wu", "acme/calculator-web")).toBe("GitHub didn't accept Dana Wu as a reviewer: they can't see acme/calculator-web.");
    expect(refusalWords({ error: "host-failed", refusal: null }, "Dana Wu", "acme/calculator-web")).toBe("GitHub didn't answer. Try again in a moment.");
  });

  it("F-156/c5: without the code host's requestReviewers, the bar has no Ask for a review", () => {
    const html = draw(barOf(facts({ canAsk: false })));
    expect(html).not.toContain('data-action="ask-for-review"');
    expect(textAt(html, 'data-action="pr-open"')).toBe("Open on GitHub");
  });
});
