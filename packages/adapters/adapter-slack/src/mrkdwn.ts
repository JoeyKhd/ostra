// Slack mrkdwn decoding and escaping (F-169/c5, ADR 0078 §3, research §10).
// Slack delivers user messages encoded in its angle-bracket mrkdwn dialect (`<@U…>`, `<#C…|name>`,
// `<url|label>`, `<!here>`, `&amp;`, `&lt;`, `&gt;`). ostra decodes that markup once into plain
// text before passing it as untrusted data, and escapes untrusted strings before placing them into
// outbound Block Kit mrkdwn sections.

export type DecodeSlackTextOptions = {
  /** When set, removes a leading `<@botUserId>` (with optional `|label` and `:`/`,` separator). */
  readonly stripBotUserId?: string;
  /** Optional lookup turning a Slack user ID (`U…`/`W…`) into a display name (without leading `@`). */
  readonly resolveUser?: (userId: string) => string | undefined;
};

const decodeHtmlEntities = (text: string): string =>
  text.replace(/&(amp|lt|gt);/g, (match, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      default:
        return match;
    }
  });

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Strips a leading `<@botUserId>` mention (plus optional `|label`, `:`/`,`, and whitespace) from
 * raw Slack message text.
 */
export const stripLeadingBotMention = (
  raw: string,
  botUserId: string,
): { readonly text: string; readonly stripped: boolean } => {
  if (botUserId.trim() === "") {
    return { text: raw, stripped: false };
  }
  const pattern = new RegExp(`^\\s*<@${escapeRegExp(botUserId)}(?:\\|[^>]*)?>\\s*[:,]?\\s*`);
  const match = pattern.exec(raw);
  if (match === null) {
    return { text: raw, stripped: false };
  }
  return { text: raw.slice(match[0].length), stripped: true };
};

const decodeAngleToken = (inner: string, resolveUser?: (userId: string) => string | undefined): string => {
  const pipeIndex = inner.indexOf("|");
  const target = pipeIndex === -1 ? inner : inner.slice(0, pipeIndex);
  const rawLabel = pipeIndex === -1 ? null : inner.slice(pipeIndex + 1);
  const label = rawLabel === null ? null : decodeHtmlEntities(rawLabel);

  // User mention: `<@U123>` or `<@U123|sam>` or Enterprise `<@W123>`.
  if (target.startsWith("@")) {
    const userId = target.slice(1);
    if (label !== null && label !== "") {
      return label.startsWith("@") ? label : `@${label}`;
    }
    const resolved = resolveUser?.(userId);
    if (resolved !== undefined && resolved !== "") {
      return resolved.startsWith("@") ? resolved : `@${resolved}`;
    }
    return `@${userId}`;
  }

  // Channel mention: `<#C123|backend>` or `<#C123|>`.
  if (target.startsWith("#")) {
    const channelId = target.slice(1);
    if (label !== null && label !== "") {
      return label.startsWith("#") ? label : `#${label}`;
    }
    return `#${channelId}`;
  }

  // Special tokens: `<!here>`, `<!channel>`, `<!everyone>`, `<!subteam^S123|@eng>`, `<!date^...|fallback>`.
  if (target.startsWith("!")) {
    const directive = target.slice(1);
    if (directive === "here" || directive === "channel" || directive === "everyone") {
      return `@${directive}`;
    }
    if (directive.startsWith("subteam^")) {
      if (label !== null && label !== "") {
        return label.startsWith("@") ? label : `@${label}`;
      }
      return "@subteam";
    }
    if (label !== null && label !== "") {
      return label;
    }
    return `@${directive}`;
  }

  // Mailto links: `<mailto:ada@example.com|ada@example.com>` or `<mailto:ada@example.com>`.
  if (target.startsWith("mailto:")) {
    const address = decodeHtmlEntities(target.slice("mailto:".length));
    if (label === null || label === "" || label === address) {
      return address;
    }
    return `${label} (${address})`;
  }

  // Regular URL links: `<https://example.com|label>` or `<https://example.com>`.
  const decodedTarget = decodeHtmlEntities(target);
  if (label === null || label === "" || label === decodedTarget) {
    return decodedTarget;
  }
  return `${label} (${decodedTarget})`;
};

/**
 * Decodes Slack's mrkdwn wire format (`<@U…>`, `<#C…|name>`, `<url|label>`, `<url>`, `<!here>`,
 * `&amp;`, `&lt;`, `&gt;`) to plain text without double-decoding entities. Shell metacharacters,
 * code blocks and arbitrary payloads pass through literally as untrusted data.
 */
export const decodeSlackText = (raw: string, options: DecodeSlackTextOptions = {}): string => {
  const input =
    options.stripBotUserId === undefined ? raw : stripLeadingBotMention(raw, options.stripBotUserId).text;
  let result = "";
  let cursor = 0;
  const tokenPattern = /<([^<>]+)>/g;
  for (let match = tokenPattern.exec(input); match !== null; match = tokenPattern.exec(input)) {
    const start = match.index;
    const inner = match[1];
    if (inner === undefined) continue;
    result += decodeHtmlEntities(input.slice(cursor, start));
    result += decodeAngleToken(inner, options.resolveUser);
    cursor = start + match[0].length;
  }
  result += decodeHtmlEntities(input.slice(cursor));
  return result;
};

/**
 * Escapes untrusted plain text (`&`, `<`, `>`) before interpolating it into a Slack Block Kit
 * `mrkdwn` text object so user content cannot inject links or broadcast mentions.
 */
export const escapeSlackMrkdwn = (text: string): string =>
  text.replace(/[&<>]/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      default:
        return char;
    }
  });
