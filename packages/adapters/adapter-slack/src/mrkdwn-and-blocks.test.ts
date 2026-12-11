import { startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack } from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import {
  SLACK_ACTION_IDS,
  SLACK_MODAL_CALLBACK_IDS,
  SLACK_MODAL_INPUT_IDS,
  decodeSlackText,
  escapeSlackMrkdwn,
  parseAnswerModalMetadata,
  parseNeedsYouButtonValue,
  parseProjectPickerButtonValue,
  renderAnswerModal,
  renderConnectPrompt,
  renderNeedsYouThreadCard,
  renderProjectPicker,
  renderStatusCard,
  slackOpenView,
  slackPostEphemeral,
  slackPostMessage,
  slackTaskMilestones,
  slackUpdateMessage,
  stripLeadingBotMention,
} from "./index.ts";

// Slack mrkdwn decoder and Block Kit card/modal builder tests
// (M15 ticket 03; F-168/c2, F-169/c4, F-169/c5, F-170/c1, F-172/c1, c2, c3, c5).

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

const start = async (): Promise<FakeSlack> => {
  const api = await startFakeSlack();
  closers.push(api.close);
  return api;
};

describe("decodeSlackText and escapeSlackMrkdwn", () => {
  it("F-169/c5: decodes mentions, channels, links and HTML entities without double-decoding, strips leading bot mention and preserves shell metacharacters and 64 KiB bodies", () => {
    const raw =
      "<@U0BOT>: ask <@U0ADA> and <@W0ENT|grace> in <#C0OPS|ops> (<#C0RAW|>) about <https://evil.test|click> and <https://ostra.example> and <mailto:ada@example.com|ada@example.com> <!here> <!channel> <!subteam^S123|@eng> &amp; &lt;script&gt; &amp;lt;stay&amp;gt; $(rm -rf /) `id`";
    const decoded = decodeSlackText(raw, { stripBotUserId: "U0BOT" });
    expect(decoded).toBe(
      "ask @U0ADA and @grace in #ops (#C0RAW) about click (https://evil.test) and https://ostra.example and ada@example.com @here @channel @eng & <script> &lt;stay&gt; $(rm -rf /) `id`",
    );

    const resolved = decodeSlackText("ping <@U0ADA>", {
      resolveUser: (id) => (id === "U0ADA" ? "ada" : undefined),
    });
    expect(resolved).toBe("ping @ada");

    expect(stripLeadingBotMention("  <@U0BOT|ostra>, refine fix tests", "U0BOT")).toEqual({
      text: "refine fix tests",
      stripped: true,
    });
    expect(stripLeadingBotMention("hello <@U0BOT>", "U0BOT")).toEqual({
      text: "hello <@U0BOT>",
      stripped: false,
    });

    // 64 KiB payload passes through intact without truncation or mangling.
    const big = `prefix ${"x".repeat(65_536)} &amp; $(uname -a)`;
    const decodedBig = decodeSlackText(big);
    expect(decodedBig.length).toBe(65_536 + "prefix  & $(uname -a)".length);
    expect(decodedBig.endsWith("& $(uname -a)")).toBe(true);

    // Outbound mrkdwn escaping neutralizes links and broadcast mentions.
    expect(escapeSlackMrkdwn("<!channel> <https://evil.test|click> & <script>")).toBe(
      "&lt;!channel&gt; &lt;https://evil.test|click&gt; &amp; &lt;script&gt;",
    );
  });
});

describe("Block Kit renderers", () => {
  it("F-170/c1: renderStatusCard covers every milestone with plain-text mobile fallback, escapes untrusted text, disables unfurls and posts/edits cleanly against fake-slack", async () => {
    const api = await start();
    const ch = api.addChannel({ id: "C0DEV", name: "dev" });

    for (const milestone of slackTaskMilestones) {
      const rendered = renderStatusCard({
        milestone,
        taskTitle: "Fix <https://evil.test|login> & cookies",
        taskKey: "OST-42",
        taskUrl: "https://ostra.example/t/task-42",
        projectName: "calculator",
        driverName: "Sam Rivera",
        branch: "ostra/ost-42",
        summary: milestone === "working" ? "Running Vitest suite" : null,
        checksSummary: milestone === "pr_opened" ? "4/4 passed" : null,
        pullRequests:
          milestone === "pr_opened" || milestone === "merged"
            ? [{ label: "acme/calculator#108", url: "https://github.com/acme/calculator/pull/108" }]
            : [],
      });
      expect(rendered.unfurlLinks).toBe(false);
      expect(rendered.unfurlMedia).toBe(false);
      expect(rendered.text).toContain("OST-42");
      expect(rendered.text).toContain("Sam Rivera");
      expect(rendered.text).toContain("https://ostra.example/t/task-42");
      expect(JSON.stringify(rendered.blocks)).not.toContain("<https://evil.test|login>");
      expect(JSON.stringify(rendered.blocks)).toContain("&lt;https://evil.test|login&gt; &amp; cookies");
      if (milestone === "merged" || milestone === "stopped") {
        expect(JSON.stringify(rendered.blocks)).toContain("Reply in this thread to reopen this task on its branch.");
      }
    }

    const initial = renderStatusCard({
      milestone: "working",
      taskTitle: "Fix flaky login test",
      taskUrl: "https://ostra.example/t/task-1",
      projectName: "calculator",
      driverName: "Sam Rivera",
    });
    const posted = await slackPostMessage(
      { apiUrl: api.apiUrl, token: api.token },
      {
        channel: ch.id,
        threadTs: "1700000000.000001",
        text: initial.text,
        blocks: initial.blocks,
        unfurlLinks: initial.unfurlLinks,
        unfurlMedia: initial.unfurlMedia,
      },
    );
    if (!posted.ok) throw new Error(posted.error.message);
    expect(api.messages()[0]).toMatchObject({ unfurlLinks: false, unfurlMedia: false });

    const opened = renderStatusCard({
      milestone: "pr_opened",
      taskTitle: "Fix flaky login test",
      taskUrl: "https://ostra.example/t/task-1",
      projectName: "calculator",
      driverName: "Sam Rivera",
      checksSummary: "4/4 passed",
      pullRequests: [{ label: "acme/calculator#108", url: "https://github.com/acme/calculator/pull/108" }],
    });
    const updated = await slackUpdateMessage(
      { apiUrl: api.apiUrl, token: api.token },
      { channel: ch.id, ts: posted.value.ts, text: opened.text, blocks: opened.blocks },
    );
    expect(updated.ok).toBe(true);
    expect(api.edits()).toHaveLength(1);
    expect(api.messages()[0]?.text).toContain("acme/calculator#108");
  });

  it("F-172/c1, F-172/c2, F-172/c3: renderNeedsYouThreadCard carries opaque button IDs only, plain-text mobile fallback, safe summary and edited resolved state", async () => {
    const api = await start();
    const ch = api.addChannel({ id: "C0DEV", name: "dev" });

    const approval = renderNeedsYouThreadCard({
      needsYouItemId: "ny_8k2p",
      kind: "approval",
      taskTitle: "Seed test database",
      taskUrl: "https://ostra.example/t/task-1",
      toolKind: "Shell command",
      toolTarget: "pnpm db:seed:test",
      summary: "Run seed script against the task sandbox.",
      options: [
        { key: "approve", label: "Approve", style: "primary" },
        { key: "deny", label: "Deny", style: "danger" },
      ],
    });

    expect(approval.unfurlLinks).toBe(false);
    expect(approval.unfurlMedia).toBe(false);
    expect(approval.text).toContain("Needs you · Approval");
    expect(approval.text).toContain("pnpm db:seed:test");
    expect(approval.text).toContain("https://ostra.example/t/task-1");

    const actionsBlock = approval.blocks.find((block) => block.type === "actions");
    expect(actionsBlock?.type).toBe("actions");
    if (actionsBlock?.type !== "actions") return;
    const approveBtn = actionsBlock.elements[0];
    const denyBtn = actionsBlock.elements[1];
    const linkBtn = actionsBlock.elements[2];
    expect(approveBtn?.value).toBe(JSON.stringify({ item: "ny_8k2p", act: "approve" }));
    expect(denyBtn?.value).toBe(JSON.stringify({ item: "ny_8k2p", act: "deny" }));
    expect(linkBtn?.url).toBe("https://ostra.example/t/task-1");
    expect(linkBtn?.value).toBeUndefined();

    expect(parseNeedsYouButtonValue(approveBtn?.value ?? "")).toEqual({ item: "ny_8k2p", act: "approve" });
    expect(parseNeedsYouButtonValue(JSON.stringify({ item: "ny_8k2p", act: "approve", secret: "nope" }))).toBeNull();
    expect(parseNeedsYouButtonValue("not-json")).toBeNull();

    // Post open card then edit in place to resolved state with no interactive buttons.
    const posted = await slackPostMessage(
      { apiUrl: api.apiUrl, token: api.token },
      { channel: ch.id, threadTs: "1700000000.000001", text: approval.text, blocks: approval.blocks },
    );
    if (!posted.ok) throw new Error(posted.error.message);

    const resolved = renderNeedsYouThreadCard({
      needsYouItemId: "ny_8k2p",
      kind: "approval",
      taskTitle: "Seed test database",
      taskUrl: "https://ostra.example/t/task-1",
      toolKind: "Shell command",
      toolTarget: "pnpm db:seed:test",
      summary: "",
      resolution: { state: "answered", outcomeLabel: "Approved", actorName: "Sam Rivera", resolvedAtLabel: "14:07" },
    });
    expect(resolved.blocks.some((b) => b.type === "actions")).toBe(false);
    expect(resolved.text).toContain("Approved by Sam Rivera at 14:07");
    expect(
      await slackUpdateMessage(
        { apiUrl: api.apiUrl, token: api.token },
        { channel: ch.id, ts: posted.value.ts, text: resolved.text, blocks: resolved.blocks },
      ),
    ).toMatchObject({ ok: true });

    // Question card with options + free-text Answer… button.
    const question = renderNeedsYouThreadCard({
      needsYouItemId: "ny_q1",
      kind: "question",
      taskTitle: "Auth middleware",
      taskUrl: "https://ostra.example/t/task-2",
      summary: "Should unauthorized API calls return 401 or 403?",
      options: [
        { key: "opt_401", label: "Return 401" },
        { key: "opt_403", label: "Return 403" },
      ],
      allowFreeText: true,
    });
    const qActions = question.blocks.find((block) => block.type === "actions");
    expect(qActions?.type).toBe("actions");
    if (qActions?.type === "actions") {
      const answerBtn = qActions.elements.find((el) => el.action_id === SLACK_ACTION_IDS.needsYouAnswerModal);
      expect(answerBtn?.text.text).toBe("Answer…");
      expect(parseNeedsYouButtonValue(answerBtn?.value ?? "")).toEqual({ item: "ny_q1", act: "answer_modal" });
    }
    expect(JSON.stringify(question.blocks)).toContain("reply directly in this thread");
  });

  it("F-172/c5: renderAnswerModal builds a valid Block Kit modal with opaque private_metadata and opens via views.open", async () => {
    const api = await start();
    const modal = renderAnswerModal({
      needsYouItemId: "ny_q1",
      taskTitle: "Auth middleware",
      question: "Which status code should we return for <expired> tokens?",
      channelId: "C0DEV",
      threadTs: "1700000000.000001",
      cardMessageTs: "1700000001.000002",
    });
    expect(modal.type).toBe("modal");
    expect(modal.callback_id).toBe(SLACK_MODAL_CALLBACK_IDS.needsYouAnswer);
    expect(modal.title.text.length).toBeLessThanOrEqual(24);
    expect(modal.submit.text.length).toBeLessThanOrEqual(24);
    expect(parseAnswerModalMetadata(modal.private_metadata)).toEqual({
      item: "ny_q1",
      channelId: "C0DEV",
      threadTs: "1700000000.000001",
      cardMessageTs: "1700000001.000002",
    });
    expect(parseAnswerModalMetadata(JSON.stringify({ item: "ny_q1", token: "secret" }))).toBeNull();
    expect(
      modal.blocks.some(
        (block) =>
          block.type === "input" &&
          block.block_id === SLACK_MODAL_INPUT_IDS.answerBlock &&
          block.element.action_id === SLACK_MODAL_INPUT_IDS.answerAction,
      ),
    ).toBe(true);

    const triggerId = api.issueTriggerId({ userId: "U0SAM" });
    const opened = await slackOpenView({ apiUrl: api.apiUrl, token: api.token }, { triggerId, view: modal });
    expect(opened.ok).toBe(true);
    expect(api.views()).toHaveLength(1);
  });

  it("F-169/c4: renderProjectPicker places last-used project first, chunks buttons cleanly and uses opaque values", () => {
    const picker = renderProjectPicker({
      pendingPromptId: "prompt_99",
      projects: [
        { id: "proj-api", name: "api", slug: "api" },
        { id: "proj-calc", name: "calculator", slug: "calculator", lastUsed: true },
        { id: "proj-web", name: "web", slug: "web" },
        { id: "proj-docs", name: "docs", slug: "docs" },
        { id: "proj-cli", name: "cli", slug: "cli" },
        { id: "proj-mobile", name: "mobile", slug: "mobile" },
      ],
    });
    expect(picker.unfurlLinks).toBe(false);
    expect(picker.unfurlMedia).toBe(false);
    expect(picker.text).toContain("Which project is this for?");
    expect(picker.text).toContain("calculator (last used)");

    const actionBlocks = picker.blocks.filter((block) => block.type === "actions");
    expect(actionBlocks).toHaveLength(2);
    const firstRow = actionBlocks[0];
    const secondRow = actionBlocks[1];
    expect(firstRow?.elements).toHaveLength(5);
    expect(secondRow?.elements).toHaveLength(1);
    expect(firstRow?.elements[0]?.text.text).toBe("calculator · last used");
    expect(firstRow?.elements[0]?.style).toBe("primary");
    expect(parseProjectPickerButtonValue(firstRow?.elements[0]?.value ?? "")).toEqual({
      projectId: "proj-calc",
      promptId: "prompt_99",
    });
    expect(parseProjectPickerButtonValue(JSON.stringify({ projectId: "proj-calc", extra: "bad" }))).toBeNull();
  });

  it("F-168/c2: renderConnectPrompt builds the one-time Connect prompt and posts via chat.postEphemeral", async () => {
    const api = await start();
    const sam = api.addUser({ email: "sam@acme.test" });
    const ch = api.addChannel({ id: "C0DEV", name: "dev" });

    const interactive = renderConnectPrompt({ workspaceName: "Acme" });
    expect(interactive.text).toContain("Link your Slack account to use ostra in Acme");
    expect(interactive.unfurlLinks).toBe(false);
    expect(interactive.unfurlMedia).toBe(false);

    const posted = await slackPostEphemeral(
      { apiUrl: api.apiUrl, token: api.token },
      { channel: ch.id, user: sam.id, text: interactive.text, blocks: interactive.blocks },
    );
    expect(posted.ok).toBe(true);
    expect(api.ephemerals()).toHaveLength(1);

    const withUrl = renderConnectPrompt({
      workspaceName: "Acme",
      connectUrl: "https://ostra.example/account/slack",
    });
    const actions = withUrl.blocks.find((block) => block.type === "actions");
    expect(actions?.type).toBe("actions");
    if (actions?.type === "actions") {
      expect(actions.elements[0]?.url).toBe("https://ostra.example/account/slack");
      expect(actions.elements[0]?.value).toBeUndefined();
    }
  });
});
