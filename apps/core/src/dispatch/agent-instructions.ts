import { renderReposForAgent } from "@ostra/domain";
import type { AgentRepo } from "@ostra/domain";

/** `taskSpecSchema`'s limit on `agent.instructions`. */
const INSTRUCTIONS_MAX = 65_536;

/** Maximum rendered length of an extracted one-line skill summary in the launch instructions. */
const SKILL_SUMMARY_MAX = 180;

/** Summary of a connected MCP server surfaced in the agent's launch instructions (never URLs or secrets). */
export type AgentMcpServerGuide = {
  readonly name: string;
  readonly transport: "http" | "stdio";
  readonly readOnly: boolean;
  readonly title: string | null;
  readonly summary: string | null;
};

/** Summary of a gallery integration referenced in a task that is not connected to this agent yet. */
export type AgentUnconnectedConnectorGuide = {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
};

/** Summary of an attached profile or library skill surfaced in the agent's launch instructions. */
export type AgentSkillGuide = {
  readonly name: string;
  readonly summary: string | null;
};

export type AgentInstructionsOptions = {
  readonly commits?: boolean;
  readonly mcpServers?: readonly AgentMcpServerGuide[];
  readonly unconnectedConnectors?: readonly AgentUnconnectedConnectorGuide[];
  readonly skills?: readonly AgentSkillGuide[];
  readonly repoSkills?: boolean;
  readonly meetingTools?: boolean;
};

/**
 * What a code task's agent is told about its commits (F-078, ADR 0040): they follow each repo's own
 * style, which the agent reads from the repo's history and its contributing rules. ostra sets the
 * author (the App's bot) and adds the members' `Co-authored-by` trailers, so the agent adds neither.
 */
export const COMMITS_FOR_AGENT = [
  "## Commits",
  "",
  "Commit your work as you go, and before you finish, in each repository you change. Write every commit message in that repository's own style: first read its recent history (`git log -n 20 --format=%s`) and follow what it does, such as a prefix like `feat:` or an emoji, a ticket key, the tense and the length of the subject line, and any commit rules its contributing guide or `AGENTS.md` sets.",
  "",
  "ostra sets each commit's author and adds the `Co-authored-by` trailers of the members who asked for the work: don't set an author or add trailers yourself.",
].join("\n");

const stripControlChars = (value: string): string => {
  let out = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code >= 0x20 && code !== 0x7f ? ch : " ";
  }
  return out;
};

const stripOuterQuotes = (value: string): string => {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1).trim();
    }
  }
  return value;
};

const sanitizeSummary = (raw: string): string | null => {
  const collapsed = stripOuterQuotes(stripControlChars(raw).replaceAll("`", "").replace(/\s+/g, " ").trim());
  if (collapsed === "") {
    return null;
  }
  if (collapsed.length <= SKILL_SUMMARY_MAX) {
    return collapsed;
  }
  const cut = collapsed.slice(0, SKILL_SUMMARY_MAX - 1).trimEnd();
  return `${cut}…`;
};

const extractFrontmatterDescription = (frontmatter: string): string | null => {
  const lines = frontmatter.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const match = /^description\s*:\s*(.*)$/.exec(line);
    if (match === null) {
      continue;
    }
    const rest = (match[1] ?? "").trim();
    const isBlockScalar = rest === "" || /^[>|][+-]?$/.test(rest);
    if (!isBlockScalar) {
      return sanitizeSummary(rest);
    }
    const collected: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j] ?? "";
      if (next.trim() === "") {
        continue;
      }
      if (!/^[ \t]+\S/.test(next)) {
        break;
      }
      collected.push(next.trim());
    }
    return sanitizeSummary(collected.join(" "));
  }
  return null;
};

/**
 * Extracts a concise single-line summary from a skill's `SKILL.md`: YAML frontmatter `description`
 * first, then the first plain prose line outside code fences/comments, and finally the first
 * markdown heading when it adds information beyond `skillName`.
 */
export const extractSkillSummary = (markdown: string, skillName?: string): string | null => {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  let body = normalized;
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (fmMatch !== null) {
    const fromFm = extractFrontmatterDescription(fmMatch[1] ?? "");
    if (fromFm !== null) {
      return fromFm;
    }
    body = normalized.slice(fmMatch[0].length);
  }

  let inFence = false;
  let inComment = false;
  let firstHeading: string | null = null;
  for (const rawLine of body.split("\n")) {
    const trimmed = rawLine.trim();
    if (inFence) {
      if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
        inFence = false;
      }
      continue;
    }
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      inFence = true;
      continue;
    }
    if (inComment) {
      const endIndex = trimmed.indexOf("-->");
      if (endIndex !== -1) {
        inComment = false;
      }
      continue;
    }
    if (trimmed.startsWith("<!--")) {
      if (!trimmed.includes("-->")) {
        inComment = true;
      }
      continue;
    }
    const withoutInlineComments = trimmed.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (withoutInlineComments === "" || /^(?:-{3,}|\*{3,}|_{3,})$/.test(withoutInlineComments)) {
      continue;
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(withoutInlineComments);
    if (heading !== null) {
      firstHeading ??= heading[1] ?? null;
      continue;
    }
    const summary = sanitizeSummary(withoutInlineComments);
    if (summary !== null) {
      return summary;
    }
  }

  if (firstHeading !== null) {
    const sanitizedHeading = sanitizeSummary(firstHeading);
    if (sanitizedHeading !== null) {
      if (skillName === undefined) {
        return sanitizedHeading;
      }
      const lowerHeading = sanitizedHeading.toLowerCase();
      const lowerName = skillName.toLowerCase();
      if (lowerHeading !== lowerName && lowerHeading !== lowerName.replaceAll("-", " ")) {
        return sanitizedHeading;
      }
    }
  }
  return null;
};

/**
 * Renders the `## Connected MCP servers` section for launch instructions so agents know which
 * external/gallery MCP servers (and optional project meeting-notes tools) are attached and how to
 * discover and invoke them.
 */
export const renderMcpServersForAgent = (
  servers: readonly AgentMcpServerGuide[],
  options: { readonly meetingTools?: boolean } = {},
): string | null => {
  const hasMeetingTools = options.meetingTools === true;
  if (servers.length === 0 && !hasMeetingTools) {
    return null;
  }
  const lines: string[] = [
    "## Connected MCP servers",
    "",
    "This task has MCP tools connected. Prefer them for live web/code search, documentation, specs, tickets, design files, or observability instead of guessing from training data or running ad-hoc `curl`/web fetches:",
    "",
  ];
  for (const server of servers) {
    const access = server.readOnly ? "read-only" : "read/write";
    const summary = server.summary !== null ? `: ${server.summary}` : "";
    if (server.title !== null) {
      lines.push(`- \`${server.name}\` — ${server.title} (${access})${summary}`);
    } else {
      const transport = server.transport === "http" ? "HTTP" : "stdio";
      lines.push(`- \`${server.name}\` (${transport}, ${access})${summary}`);
    }
  }
  if (hasMeetingTools) {
    lines.push("- `ostra` (`meeting_notes_search`, `meeting_notes_read`, read-only): Search and read this project's synced meeting notes and action items.");
  }
  lines.push(
    "",
    "MCP tools are registered under each server's name (such as `<server>_<tool>` or `mcp__<server>__<tool>`). If your environment defers MCP tools behind a tool-search tool (`ToolSearch`), search by the server name above to load and call them. Read/write servers may ask a member for approval unless covered by a rule. If a prompt or file links to another external tool (such as Figma, Notion, Google Docs, Sentry, Linear, or Confluence) that is not connected above and cannot be read directly, do not guess its contents — ask the member to connect it in Organization › Skills and MCP › Connectors (or share the content).",
  );
  return lines.join("\n");
};

/**
 * Renders the `## Unconnected integrations referenced in this task` section so agents never guess
 * behind inaccessible private links (e.g. Figma, Google Docs, Notion, Sentry) and instead pause
 * and ask a member to connect the integration first.
 */
export const renderUnconnectedConnectorsForAgent = (
  connectors: readonly AgentUnconnectedConnectorGuide[],
): string | null => {
  if (connectors.length === 0) {
    return null;
  }
  const names = connectors.map((connector) => `**${connector.title}**`).join(", ");
  return [
    "## Unconnected integrations referenced in this task",
    "",
    "This task references links from integrations that are not connected to this agent right now:",
    "",
    ...connectors.map((connector) => `- **${connector.title}** (\`${connector.slug}\`): ${connector.summary}`),
    "",
    `Do not guess, fabricate, or assume what is behind an inaccessible private link. If you need its contents to complete the task accurately, pause and ask the member (using your question tool, or in your reply) to connect ${names} in **Organization › Skills and MCP › Connectors** (or share the relevant text or screenshot) before continuing.`,
  ].join("\n");
};

/**
 * Renders the `## Available skills` section for launch instructions so agents know which skills
 * are attached, what each one is for, and how to load its `SKILL.md` instructions.
 */
export const renderSkillsForAgent = (
  skills: readonly AgentSkillGuide[],
  options: { readonly repoSkills?: boolean } = {},
): string | null => {
  if (skills.length === 0) {
    return null;
  }
  const lines: string[] = [
    "## Available skills",
    "",
    "Before starting work that matches one of these skills, load and follow its `SKILL.md` instructions (with the `skill` tool by ID, or by reading its `SKILL.md` file in your skills directory):",
    "",
  ];
  for (const skill of skills) {
    lines.push(skill.summary !== null ? `- \`${skill.name}\`: ${skill.summary}` : `- \`${skill.name}\``);
  }
  if (options.repoSkills !== false) {
    lines.push("", "Also check any repository skills under `.agents/skills/` or `.claude/skills/` in the checkout when relevant.");
  }
  return lines.join("\n");
};

/**
 * The instructions the task spec hands the agent (F-025, F-065, F-078, F-098, F-110).
 *
 * The workspace holds one folder per repo. With one repo the runner starts the agent inside it, and
 * nothing is added for the repos. With several, the agent starts at the workspace root, so the
 * instructions name each repo's folder, its base branch and the task's branch (the domain's
 * `renderReposForAgent`): a file written at the root is outside every repo, and its work is lost.
 * A code task's (`commits`) say how to write its commits, in each repo's style (F-078). The
 * profile's own instructions follow, then the connected MCP servers and available skills guides.
 * For a runner below minor 3, which has no `memory` section, the memory block comes last (ticket 15).
 * The profile's own text is what's cut when the whole doesn't fit.
 */
export const agentInstructions = (
  profileInstructions: string | null,
  repos: readonly AgentRepo[],
  branchName: string,
  memoryBlock: string | null = null,
  options: AgentInstructionsOptions = {},
): string | null => {
  const headParts = [renderReposForAgent(repos, branchName), options.commits === true ? COMMITS_FOR_AGENT : null].flatMap((note) =>
    note === null ? [] : [note],
  );
  const tailParts = [
    renderMcpServersForAgent(options.mcpServers ?? [], { meetingTools: options.meetingTools === true }),
    renderUnconnectedConnectorsForAgent(options.unconnectedConnectors ?? []),
    renderSkillsForAgent(options.skills ?? [], { repoSkills: options.repoSkills !== false }),
    memoryBlock,
  ].flatMap((note) => (note === null || note === "" ? [] : [note]));
  if (headParts.length === 0 && tailParts.length === 0) {
    return profileInstructions;
  }
  const own = profileInstructions?.trim() ?? "";
  const head = headParts.join("\n\n");
  const tail = tailParts.join("\n\n");
  const separators = (head !== "" ? 2 : 0) + (tail !== "" ? 2 : 0);
  const room = Math.max(0, INSTRUCTIONS_MAX - head.length - tail.length - separators);
  const parts = [head, own.slice(0, room), tail].filter((part) => part !== "");
  return parts.join("\n\n").slice(0, INSTRUCTIONS_MAX);
};
