import { z } from "zod";

import { escapeSlackMrkdwn } from "./mrkdwn.ts";

// Pure Block Kit builders for ostra's Slack surfaces (F-168/c2, F-169/c4, F-170/c1, F-172/c1..c5;
// ADR 0078, spec section 5.3, target `context/brand/app-targets/m15-slack/slack-thread-cards.md`).
// Every message renderer returns a concise plain-text `text` fallback for mobile notifications (§9),
// escapes untrusted strings placed in mrkdwn blocks, carries opaque IDs only in button `value`s
// (never secrets or bearer tokens), and disables link and media unfurling.

export type SlackPlainTextObject = {
  readonly type: "plain_text";
  readonly text: string;
  readonly emoji?: boolean;
};

export type SlackMrkdwnTextObject = {
  readonly type: "mrkdwn";
  readonly text: string;
  readonly verbatim?: boolean;
};

export type SlackTextObject = SlackPlainTextObject | SlackMrkdwnTextObject;

export type SlackButtonElement = {
  readonly type: "button";
  readonly text: SlackPlainTextObject;
  readonly action_id: string;
  readonly value?: string;
  readonly url?: string;
  readonly style?: "primary" | "danger";
};

export type SlackPlainTextInputElement = {
  readonly type: "plain_text_input";
  readonly action_id: string;
  readonly multiline?: boolean;
  readonly placeholder?: SlackPlainTextObject;
  readonly initial_value?: string;
};

export type SlackSectionBlock = {
  readonly type: "section";
  readonly block_id?: string;
  readonly text: SlackTextObject;
  readonly accessory?: SlackButtonElement;
};

export type SlackContextBlock = {
  readonly type: "context";
  readonly block_id?: string;
  readonly elements: readonly SlackTextObject[];
};

export type SlackActionsBlock = {
  readonly type: "actions";
  readonly block_id?: string;
  readonly elements: readonly SlackButtonElement[];
};

export type SlackDividerBlock = {
  readonly type: "divider";
};

export type SlackInputBlock = {
  readonly type: "input";
  readonly block_id: string;
  readonly label: SlackPlainTextObject;
  readonly element: SlackPlainTextInputElement;
  readonly optional?: boolean;
};

export type SlackBlock =
  | SlackSectionBlock
  | SlackContextBlock
  | SlackActionsBlock
  | SlackDividerBlock
  | SlackInputBlock;

export type SlackRenderedMessage = {
  /** Concise plain-text fallback for Slack mobile notifications (§9). */
  readonly text: string;
  readonly blocks: readonly SlackBlock[];
  readonly unfurlLinks: false;
  readonly unfurlMedia: false;
};

export type SlackModalView = {
  readonly type: "modal";
  readonly callback_id: string;
  readonly private_metadata: string;
  readonly title: SlackPlainTextObject;
  readonly submit: SlackPlainTextObject;
  readonly close: SlackPlainTextObject;
  readonly blocks: readonly SlackBlock[];
};

export const SLACK_ACTION_IDS = {
  needsYouRespondPrefix: "ostra:needs_you:respond:",
  needsYouAnswerModal: "ostra:needs_you:answer_modal",
  needsYouOpenPanel: "ostra:needs_you:open_panel",
  projectPickerSelectPrefix: "ostra:project_picker:select:",
  connectStart: "ostra:connect:start",
  statusOpenPanel: "ostra:status:open_panel",
} as const;

export const SLACK_MODAL_CALLBACK_IDS = {
  needsYouAnswer: "ostra:needs_you:answer_modal",
} as const;

export const SLACK_MODAL_INPUT_IDS = {
  answerBlock: "ostra_answer_block",
  answerAction: "ostra_answer_input",
} as const;

const needsYouButtonValueSchema = z.strictObject({
  item: z.string().min(1),
  act: z.string().min(1),
});

export type NeedsYouButtonValue = z.infer<typeof needsYouButtonValueSchema>;

const projectPickerButtonValueSchema = z.strictObject({
  projectId: z.string().min(1),
  promptId: z.string().min(1).optional(),
});

export type ProjectPickerButtonValue = z.infer<typeof projectPickerButtonValueSchema>;

const answerModalMetadataSchema = z.strictObject({
  item: z.string().min(1),
  channelId: z.string().min(1).optional(),
  threadTs: z.string().min(1).optional(),
  cardMessageTs: z.string().min(1).optional(),
});

export type AnswerModalMetadata = z.infer<typeof answerModalMetadataSchema>;

/** Parses an opaque needs-you button value (`{"item":"...","act":"..."}`). */
export const parseNeedsYouButtonValue = (raw: string): NeedsYouButtonValue | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = needsYouButtonValueSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

/** Parses an opaque DM project picker button value. */
export const parseProjectPickerButtonValue = (raw: string): ProjectPickerButtonValue | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = projectPickerButtonValueSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

/** Parses opaque metadata carried by the free-text Answer modal. */
export const parseAnswerModalMetadata = (raw: string): AnswerModalMetadata | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = answerModalMetadataSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
};

const plainText = (text: string, maxLength = 75): SlackPlainTextObject => ({
  type: "plain_text",
  text: truncate(text, maxLength),
  emoji: false,
});

const mrkdwnText = (text: string, maxLength = 3000): SlackMrkdwnTextObject => ({
  type: "mrkdwn",
  text: truncate(text, maxLength),
  verbatim: true,
});

const truncate = (text: string, maxLength: number): string => {
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return text.slice(0, maxLength);
  return `${text.slice(0, maxLength - 1)}…`;
};

const safeLink = (url: string, label: string): string => `<${url}|${escapeSlackMrkdwn(label)}>`;

// ---------------------------------------------------------------------------
// 1. Milestone status card (F-170/c1)
// ---------------------------------------------------------------------------

export const slackTaskMilestones = [
  "queued",
  "working",
  "needs_you",
  "checks",
  "pr_opened",
  "merged",
  "stopped",
  "failed",
] as const;

export type SlackTaskMilestone = (typeof slackTaskMilestones)[number];

export type StatusCardPullRequest = {
  readonly label: string;
  readonly url: string;
};

export type StatusCardInput = {
  readonly milestone: SlackTaskMilestone;
  readonly taskTitle: string;
  readonly taskKey?: string | null;
  readonly taskUrl: string;
  readonly projectName: string;
  readonly driverName: string;
  readonly branch?: string | null;
  /** Concise latest turn outcome or status note. Untrusted plain text. */
  readonly summary?: string | null;
  /** Concise CI checks summary, e.g. `"4/4 passed"`. */
  readonly checksSummary?: string | null;
  readonly pullRequests?: readonly StatusCardPullRequest[];
};

const milestoneLabel = (milestone: SlackTaskMilestone): string => {
  switch (milestone) {
    case "queued":
      return "Queued";
    case "working":
      return "Working";
    case "needs_you":
      return "Needs you";
    case "checks":
      return "Checks";
    case "pr_opened":
      return "PR opened";
    case "merged":
      return "Merged";
    case "stopped":
      return "Stopped";
    case "failed":
      return "Failed";
    default:
      return milestone satisfies never;
  }
};

/**
 * Renders the single milestone-edited status card for a task's Slack thread (F-170/c1).
 */
export const renderStatusCard = (input: StatusCardInput): SlackRenderedMessage => {
  const badge = milestoneLabel(input.milestone);
  const titleWithKey =
    input.taskKey !== undefined && input.taskKey !== null && input.taskKey.trim() !== ""
      ? `${input.taskKey.trim()} · ${input.taskTitle}`
      : input.taskTitle;

  const metaParts: string[] = [
    `Project: ${escapeSlackMrkdwn(input.projectName)}`,
    `Driver: ${escapeSlackMrkdwn(input.driverName)}`,
  ];
  if (input.branch !== undefined && input.branch !== null && input.branch.trim() !== "") {
    metaParts.push(`Branch: \`${escapeSlackMrkdwn(input.branch.trim())}\``);
  }

  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: mrkdwnText(`*${escapeSlackMrkdwn(titleWithKey)}*\n*${badge}*  ·  ${safeLink(input.taskUrl, "Open in ostra ↗")}`),
    },
    {
      type: "context",
      elements: [mrkdwnText(metaParts.join("  ·  "))],
    },
  ];

  const detailLines: string[] = [];
  if (input.summary !== undefined && input.summary !== null && input.summary.trim() !== "") {
    detailLines.push(escapeSlackMrkdwn(input.summary.trim()));
  } else if (input.milestone === "needs_you") {
    detailLines.push("Waiting for your answer in the card below.");
  }
  if (input.checksSummary !== undefined && input.checksSummary !== null && input.checksSummary.trim() !== "") {
    detailLines.push(`Checks: ${escapeSlackMrkdwn(input.checksSummary.trim())}`);
  }
  const prs = input.pullRequests ?? [];
  if (prs.length > 0) {
    const renderedPrs = prs.map((pr) => safeLink(pr.url, `${pr.label} ↗`)).join("  ·  ");
    detailLines.push(`Pull request: ${renderedPrs}`);
  }
  if (detailLines.length > 0) {
    blocks.push({
      type: "section",
      text: mrkdwnText(detailLines.join("\n")),
    });
  }

  if (input.milestone === "merged" || input.milestone === "stopped") {
    blocks.push({
      type: "context",
      elements: [mrkdwnText("Reply in this thread to reopen this task on its branch.")],
    });
  }

  // Concise plain-text mobile notification fallback (never Slack mrkdwn).
  const fallbackParts: string[] = [`[${badge}] ${titleWithKey}`, `Driver: ${input.driverName}`];
  if (input.summary !== undefined && input.summary !== null && input.summary.trim() !== "") {
    fallbackParts.push(truncate(input.summary.trim(), 160));
  }
  if (input.checksSummary !== undefined && input.checksSummary !== null && input.checksSummary.trim() !== "") {
    fallbackParts.push(`Checks: ${input.checksSummary.trim()}`);
  }
  for (const pr of prs) {
    fallbackParts.push(`${pr.label}: ${pr.url}`);
  }
  fallbackParts.push(input.taskUrl);

  return {
    text: truncate(fallbackParts.join(" · "), 500),
    blocks,
    unfurlLinks: false,
    unfurlMedia: false,
  };
};

// ---------------------------------------------------------------------------
// 2. Needs-you thread card (F-172/c1, c2, c3, c4)
// ---------------------------------------------------------------------------

export const slackNeedsYouKinds = ["approval", "question", "plan", "draft", "pr_ready"] as const;
export type SlackNeedsYouKind = (typeof slackNeedsYouKinds)[number];

export type NeedsYouCardOption = {
  /** Opaque action key embedded in button value (e.g. `"approve"`, `"deny"`, `"opt_0"`). */
  readonly key: string;
  readonly label: string;
  readonly style?: "primary" | "danger";
};

export type NeedsYouCardResolution = {
  readonly state: "answered" | "dismissed";
  /** Display name of the member who answered or dismissed. */
  readonly actorName: string;
  /** Short verb/outcome label, e.g. `"Approved"`, `"Denied"`, `"Answered"`, `"Dismissed"`. */
  readonly outcomeLabel?: string;
  /** Optional formatted time label, e.g. `"14:07"`. */
  readonly resolvedAtLabel?: string;
};

export type NeedsYouThreadCardInput = {
  /** Opaque needs-you item ID (never a secret or bearer token). */
  readonly needsYouItemId: string;
  readonly kind: SlackNeedsYouKind;
  readonly taskTitle: string;
  readonly taskUrl: string;
  /**
   * Safe summary for the task's own thread (tool kind + target for approvals, question text for
   * questions, concise summary for plans/drafts/PRs). Never pass secret values here.
   */
  readonly summary: string;
  /** Optional tool kind label for approvals (e.g. `"Shell command"`, `"File write"`). */
  readonly toolKind?: string | null;
  /** Optional target for approvals (e.g. `"pnpm db:seed:test"`). Never secret values. */
  readonly toolTarget?: string | null;
  readonly options?: readonly NeedsYouCardOption[];
  /** Adds an `"Answer…"` button that opens the free-text modal via `views.open`. */
  readonly allowFreeText?: boolean;
  /** When present, renders the edited resolved state and removes interactive buttons. */
  readonly resolution?: NeedsYouCardResolution | null;
};

const needsYouHeading = (kind: SlackNeedsYouKind): string => {
  switch (kind) {
    case "approval":
      return "Needs you · Approval";
    case "question":
      return "Needs you · Question";
    case "plan":
      return "Needs you · Plan";
    case "draft":
      return "Needs you · Draft";
    case "pr_ready":
      return "Needs you · PR ready";
    default:
      return kind satisfies never;
  }
};

const panelButtonLabel = (kind: SlackNeedsYouKind): string => {
  switch (kind) {
    case "approval":
    case "pr_ready":
      return "Open full diff in ostra ↗";
    case "plan":
      return "Open plan in ostra ↗";
    case "draft":
      return "Open draft in ostra ↗";
    case "question":
      return "Open in ostra ↗";
    default:
      return kind satisfies never;
  }
};

const chunkButtons = (buttons: readonly SlackButtonElement[], size = 5): readonly (readonly SlackButtonElement[])[] => {
  const rows: (readonly SlackButtonElement[])[] = [];
  for (let i = 0; i < buttons.length; i += size) {
    rows.push(buttons.slice(i, i + size));
  }
  return rows;
};

/**
 * Renders a needs-you Block Kit card for a task's Slack thread (open or edited-in-place resolved
 * state). Buttons carry opaque JSON IDs only (`{"item":"...","act":"..."}`), never secrets.
 */
export const renderNeedsYouThreadCard = (input: NeedsYouThreadCardInput): SlackRenderedMessage => {
  const heading = needsYouHeading(input.kind);
  const bodyLines: string[] = [`*${heading}*  ·  ${escapeSlackMrkdwn(input.taskTitle)}`];

  if (input.toolKind !== undefined && input.toolKind !== null && input.toolKind.trim() !== "") {
    const targetPart =
      input.toolTarget !== undefined && input.toolTarget !== null && input.toolTarget.trim() !== ""
        ? `: \`${escapeSlackMrkdwn(input.toolTarget.trim())}\``
        : "";
    bodyLines.push(`${escapeSlackMrkdwn(input.toolKind.trim())}${targetPart}`);
  }
  if (input.summary.trim() !== "") {
    bodyLines.push(escapeSlackMrkdwn(input.summary.trim()));
  }

  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: mrkdwnText(bodyLines.join("\n")),
    },
  ];

  const resolution = input.resolution ?? null;
  if (resolution !== null) {
    const defaultVerb = resolution.state === "dismissed" ? "Dismissed" : "Answered";
    const trimmedOutcome = resolution.outcomeLabel?.trim() ?? "";
    const verb = trimmedOutcome === "" ? defaultVerb : trimmedOutcome;
    const timeSuffix =
      resolution.resolvedAtLabel !== undefined && resolution.resolvedAtLabel.trim() !== ""
        ? ` at ${resolution.resolvedAtLabel.trim()}`
        : "";
    const resolvedLine = `${verb} by ${resolution.actorName}${timeSuffix}`;
    blocks.push({
      type: "context",
      elements: [mrkdwnText(`✓ ${escapeSlackMrkdwn(resolvedLine)}  ·  ${safeLink(input.taskUrl, "Open in ostra ↗")}`)],
    });
    return {
      text: truncate(`${heading} (${input.taskTitle}): ${resolvedLine} · ${input.taskUrl}`, 500),
      blocks,
      unfurlLinks: false,
      unfurlMedia: false,
    };
  }

  const buttons: SlackButtonElement[] = [];
  const options = input.options ?? [];
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === undefined) continue;
    const value: NeedsYouButtonValue = { item: input.needsYouItemId, act: option.key };
    buttons.push({
      type: "button",
      text: plainText(option.label, 75),
      action_id: `${SLACK_ACTION_IDS.needsYouRespondPrefix}${String(index)}`,
      value: JSON.stringify(value),
      ...(option.style === undefined ? {} : { style: option.style }),
    });
  }

  if (input.allowFreeText === true) {
    const value: NeedsYouButtonValue = { item: input.needsYouItemId, act: "answer_modal" };
    buttons.push({
      type: "button",
      text: plainText("Answer…", 75),
      action_id: SLACK_ACTION_IDS.needsYouAnswerModal,
      value: JSON.stringify(value),
    });
  }

  buttons.push({
    type: "button",
    text: plainText(panelButtonLabel(input.kind), 75),
    action_id: SLACK_ACTION_IDS.needsYouOpenPanel,
    url: input.taskUrl,
  });

  for (const row of chunkButtons(buttons, 5)) {
    blocks.push({
      type: "actions",
      elements: row,
    });
  }

  if (input.allowFreeText === true) {
    blocks.push({
      type: "context",
      elements: [mrkdwnText("Click Answer… or reply directly in this thread.")],
    });
  }

  const summaryBits: string[] = [];
  if (input.toolKind !== undefined && input.toolKind !== null && input.toolKind.trim() !== "") {
    summaryBits.push(
      input.toolTarget !== undefined && input.toolTarget !== null && input.toolTarget.trim() !== ""
        ? `${input.toolKind.trim()}: ${input.toolTarget.trim()}`
        : input.toolKind.trim(),
    );
  }
  if (input.summary.trim() !== "") {
    summaryBits.push(input.summary.trim());
  }

  return {
    text: truncate(`${heading}: ${input.taskTitle} — ${summaryBits.join(" · ")} · ${input.taskUrl}`, 500),
    blocks,
    unfurlLinks: false,
    unfurlMedia: false,
  };
};

// ---------------------------------------------------------------------------
// 3. Free-text Answer modal (`views.open`, F-172/c5)
// ---------------------------------------------------------------------------

export type AnswerModalInput = {
  readonly needsYouItemId: string;
  readonly question: string;
  readonly taskTitle?: string | null;
  readonly channelId?: string;
  readonly threadTs?: string;
  readonly cardMessageTs?: string;
  readonly placeholder?: string;
};

/**
 * Renders the Block Kit modal opened via `views.open` when a member clicks "Answer…" (F-172/c5).
 * `private_metadata` carries opaque IDs only, never secrets.
 */
export const renderAnswerModal = (input: AnswerModalInput): SlackModalView => {
  const metadata: AnswerModalMetadata = {
    item: input.needsYouItemId,
    ...(input.channelId === undefined ? {} : { channelId: input.channelId }),
    ...(input.threadTs === undefined ? {} : { threadTs: input.threadTs }),
    ...(input.cardMessageTs === undefined ? {} : { cardMessageTs: input.cardMessageTs }),
  };

  const blocks: SlackBlock[] = [];
  if (input.taskTitle !== undefined && input.taskTitle !== null && input.taskTitle.trim() !== "") {
    blocks.push({
      type: "context",
      elements: [mrkdwnText(`Task: *${escapeSlackMrkdwn(input.taskTitle.trim())}*`)],
    });
  }
  blocks.push(
    {
      type: "section",
      text: mrkdwnText(escapeSlackMrkdwn(input.question)),
    },
    {
      type: "input",
      block_id: SLACK_MODAL_INPUT_IDS.answerBlock,
      label: plainText("Your answer", 2000),
      element: {
        type: "plain_text_input",
        action_id: SLACK_MODAL_INPUT_IDS.answerAction,
        multiline: true,
        placeholder: plainText(input.placeholder ?? "Write your answer for the agent…", 150),
      },
    },
  );

  return {
    type: "modal",
    callback_id: SLACK_MODAL_CALLBACK_IDS.needsYouAnswer,
    private_metadata: JSON.stringify(metadata),
    title: plainText("Answer in ostra", 24),
    submit: plainText("Send answer", 24),
    close: plainText("Cancel", 24),
    blocks,
  };
};

// ---------------------------------------------------------------------------
// 4. DM project picker (F-169/c4, Q400)
// ---------------------------------------------------------------------------

export type ProjectPickerOption = {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly lastUsed?: boolean;
};

export type ProjectPickerInput = {
  readonly projects: readonly ProjectPickerOption[];
  /** Optional opaque ID referencing the pending DM prompt stored in core. Never a secret. */
  readonly pendingPromptId?: string;
};

/**
 * Renders the Block Kit project picker shown on DM when a linked member can open several projects
 * (F-169/c4, Q400). Places `lastUsed` projects first.
 */
export const renderProjectPicker = (input: ProjectPickerInput): SlackRenderedMessage => {
  const ordered = [...input.projects].sort((a, b) => Number(b.lastUsed === true) - Number(a.lastUsed === true));
  const capped = ordered.slice(0, 25);

  const buttons: SlackButtonElement[] = capped.map((project, index) => {
    const label = project.lastUsed === true ? `${project.name} · last used` : project.name;
    const value: ProjectPickerButtonValue = {
      projectId: project.id,
      ...(input.pendingPromptId === undefined ? {} : { promptId: input.pendingPromptId }),
    };
    return {
      type: "button",
      text: plainText(label, 75),
      action_id: `${SLACK_ACTION_IDS.projectPickerSelectPrefix}${String(index)}`,
      value: JSON.stringify(value),
      ...(project.lastUsed === true ? { style: "primary" as const } : {}),
    };
  });

  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: mrkdwnText("*Which project is this for?*"),
    },
    ...chunkButtons(buttons, 5).map(
      (row): SlackActionsBlock => ({
        type: "actions",
        elements: row,
      }),
    ),
    {
      type: "context",
      elements: [mrkdwnText("Tip: prefix a DM with `[project-slug]` or `in <project>:` to start right away.")],
    },
  ];

  const fallbackProjects = capped.map((project) => (project.lastUsed === true ? `${project.name} (last used)` : project.name)).join(", ");
  return {
    text: truncate(`Which project is this for? ${fallbackProjects}`, 500),
    blocks,
    unfurlLinks: false,
    unfurlMedia: false,
  };
};

// ---------------------------------------------------------------------------
// 5. One-time Connect prompt (F-168/c2, c5)
// ---------------------------------------------------------------------------

export type ConnectPromptInput = {
  readonly workspaceName?: string | null;
  /** Optional Account › Slack panel URL for manual linking when standardized auth isn't used. */
  readonly connectUrl?: string | null;
};

/**
 * Renders the one-time Connect prompt shown to an unlinked workspace member (F-168/c2, c5).
 */
export const renderConnectPrompt = (input: ConnectPromptInput = {}): SlackRenderedMessage => {
  const workspaceSuffix =
    input.workspaceName !== undefined && input.workspaceName !== null && input.workspaceName.trim() !== ""
      ? ` in ${input.workspaceName.trim()}`
      : "";
  const url = input.connectUrl !== undefined && input.connectUrl !== null && input.connectUrl.trim() !== "" ? input.connectUrl.trim() : null;

  const button: SlackButtonElement =
    url !== null
      ? {
          type: "button",
          text: plainText("Connect ostra account", 75),
          action_id: SLACK_ACTION_IDS.connectStart,
          url,
          style: "primary",
        }
      : {
          type: "button",
          text: plainText("Connect ostra account", 75),
          action_id: SLACK_ACTION_IDS.connectStart,
          value: JSON.stringify({ act: "connect" }),
          style: "primary",
        };

  const blocks: SlackBlock[] = [
    {
      type: "section",
      text: mrkdwnText(
        `*Link your Slack account to use ostra*\nConnect your Slack user${escapeSlackMrkdwn(workspaceSuffix)} to your ostra account once to start tasks, steer threads, and answer prompts here.`,
      ),
    },
    {
      type: "actions",
      elements: [button],
    },
  ];

  const fallback =
    url !== null
      ? `Link your Slack account to use ostra${workspaceSuffix}: ${url}`
      : `Link your Slack account to use ostra${workspaceSuffix}. Open Connect ostra account in Slack.`;

  return {
    text: truncate(fallback, 500),
    blocks,
    unfurlLinks: false,
    unfurlMedia: false,
  };
};
