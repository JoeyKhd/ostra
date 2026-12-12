import { repoFullNameSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";
import {
  agentInstructions,
  COMMITS_FOR_AGENT,
  extractSkillSummary,
  renderMcpServersForAgent,
  renderSkillsForAgent,
  renderUnconnectedConnectorsForAgent,
} from "./agent-instructions.ts";

const one = [{ fullName: repoFullNameSchema.parse("ostra-test/test1"), checkoutDir: "test1", defaultBranch: "main" }];
const two = [...one, { fullName: repoFullNameSchema.parse("ostra-test/test2"), checkoutDir: "test2", defaultBranch: "develop" }];
const branch = "ostra/abc-fix";

describe("extractSkillSummary", () => {
  it("extracts single-line YAML frontmatter description (quoted and unquoted)", () => {
    expect(
      extractSkillSummary('---\nname: tdd\ndescription: "Test-driven development. Use when building features test-first."\n---\n# TDD\nBody.', "tdd"),
    ).toBe("Test-driven development. Use when building features test-first.");
    expect(
      extractSkillSummary("---\nname: ui-taste\ndescription: Build crisp web interfaces.\n---\n# UI Taste", "ui-taste"),
    ).toBe("Build crisp web interfaces.");
  });

  it("extracts multi-line YAML frontmatter block and folded descriptions", () => {
    expect(
      extractSkillSummary(
        "---\nname: neon-postgres\ndescription: >-\n  Guides for working with Postgres on Neon:\n  connections, pooling and migrations.\ntags:\n  - db\n---\n# Neon",
        "neon-postgres",
      ),
    ).toBe("Guides for working with Postgres on Neon: connections, pooling and migrations.");
  });

  it("falls back to first plain prose line outside code fences and comments", () => {
    expect(extractSkillSummary("# changelog\nOne line per change.", "changelog")).toBe("One line per change.");
    expect(
      extractSkillSummary(
        "# Release notes\n\n<!-- internal comment -->\n```bash\necho skip me\n```\n\nWrite concise notes from merged PRs.\n",
        "release-notes",
      ),
    ).toBe("Write concise notes from merged PRs.");
  });

  it("uses the heading only when it differs from the skill name", () => {
    expect(extractSkillSummary("# changelog\n", "changelog")).toBeNull();
    expect(extractSkillSummary("# Release Notes\n", "release-notes")).toBeNull();
    expect(extractSkillSummary("# Writing crisp release changelogs\n", "release-notes")).toBe("Writing crisp release changelogs");
  });

  it("strips backticks and truncates long descriptions to 180 characters", () => {
    const long = `---\ndescription: ${"`use-tool` ".repeat(30)}\n---\n`;
    const summary = extractSkillSummary(long);
    expect(summary).not.toBeNull();
    expect(summary?.includes("`")).toBe(false);
    expect(summary?.length).toBeLessThanOrEqual(180);
    expect(summary?.endsWith("…")).toBe(true);
  });
});

describe("agentInstructions", () => {
  it("F-078/c1: a code task's agent is told to write its commits in each repo's own style, from its history, and to add no author or trailer", () => {
    const commits = { commits: true } as const;
    expect(COMMITS_FOR_AGENT).toContain("in that repository's own style");
    expect(COMMITS_FOR_AGENT).toContain("`git log -n 20 --format=%s`");
    expect(COMMITS_FOR_AGENT).toContain("don't set an author or add trailers yourself");
    // With one repo and no words of the profile's, the note is the whole of it; the profile's follow.
    expect(agentInstructions(null, one, branch, null, commits)).toBe(COMMITS_FOR_AGENT);
    expect(agentInstructions("Be brief.", one, branch, null, commits)).toBe(`${COMMITS_FOR_AGENT}\n\nBe brief.`);
    // With several, after the repos' section, which still ends at the next heading.
    const several = agentInstructions("Be brief.", two, branch, null, commits) ?? "";
    expect(several.indexOf("- `test2/`: ostra-test/test2")).toBeLessThan(several.indexOf("## Commits"));
    expect(several.endsWith(`${COMMITS_FOR_AGENT}\n\nBe brief.`)).toBe(true);
    // Kept whole when the profile's text is cut to fit.
    const long = agentInstructions("x".repeat(70_000), one, branch, "## Memory\n\nnotes", commits) ?? "";
    expect(long.startsWith(COMMITS_FOR_AGENT)).toBe(true);
    expect(long.length).toBeLessThanOrEqual(65_536);
    // A task that commits nothing (a review or a refine task) isn't told.
    expect(agentInstructions(null, one, branch, null, { commits: false })).toBeNull();
    expect(agentInstructions("Be brief.", two, branch) ?? "").not.toContain("## Commits");
  });

  it("leaves the profile's instructions alone when the task has one repo (the agent starts inside it)", () => {
    expect(agentInstructions(null, one, branch)).toBeNull();
    expect(agentInstructions("Be brief.", one, branch)).toBe("Be brief.");
  });

  it("F-098/c1: names each repo's folder, base branch and the task's branch when the task has several", () => {
    const text = agentInstructions(null, two, branch);
    expect(text).toContain("- `test1/`: ostra-test/test1 (base: main)");
    expect(text).toContain("- `test2/`: ostra-test/test2 (base: develop)");
    expect(text).toContain("`ostra/abc-fix`");
  });

  it("puts the profile's own instructions after the folders", () => {
    const text = agentInstructions("Be brief.", two, branch);
    expect(text?.endsWith("\n\nBe brief.")).toBe(true);
    expect(text?.indexOf("test2/")).toBeLessThan(text?.indexOf("Be brief.") ?? -1);
  });

  it("stays inside the spec's limit, keeping the folders", () => {
    const text = agentInstructions("x".repeat(70_000), two, branch);
    expect(text?.length).toBeLessThanOrEqual(65_536);
    expect(text).toContain("- `test2/`: ostra-test/test2");
  });

  it("F-110/c1: a minor-2 runner's memory block comes last, kept whole when the profile's text is cut", () => {
    const block = "## Memory\n\nnotes";
    expect(agentInstructions("Be brief.", one, branch, block)).toBe("Be brief.\n\n## Memory\n\nnotes");
    expect(agentInstructions(null, one, branch, block)).toBe(block);
    const long = agentInstructions("x".repeat(70_000), two, branch, block);
    expect(long?.endsWith(block)).toBe(true);
    expect(long?.length).toBeLessThanOrEqual(65_536);
  });

  it("renders connected MCP servers and available skills guides, keeping both intact when profile text is truncated", () => {
    const mcpServers = [
      { name: "exa", transport: "http", readOnly: true, title: "Exa", summary: "Web search and fresh code context." },
      { name: "notion-acme", transport: "http", readOnly: true, title: "Notion", summary: "Search and read Notion pages." },
      { name: "release-names", transport: "http", readOnly: true, title: null, summary: null },
      { name: "local-tool", transport: "stdio", readOnly: false, title: null, summary: null },
    ] as const;
    const skills = [
      { name: "tdd", summary: "Write tests before implementation." },
      { name: "bare-skill", summary: null },
    ] as const;

    const text =
      agentInstructions("Follow repo conventions.", one, branch, null, {
        commits: true,
        mcpServers,
        skills,
        repoSkills: true,
        meetingTools: true,
      }) ?? "";

    expect(text).toContain("## Connected MCP servers");
    expect(text).toContain("- `exa` — Exa (read-only): Web search and fresh code context.");
    expect(text).toContain("- `notion-acme` — Notion (read-only): Search and read Notion pages.");
    expect(text).toContain("- `release-names` (HTTP, read-only)");
    expect(text).toContain("- `local-tool` (stdio, read/write)");
    expect(text).toContain("`meeting_notes_search`, `meeting_notes_read`");
    expect(text).toContain("ToolSearch");
    expect(text).toContain("## Available skills");
    expect(text).toContain("- `tdd`: Write tests before implementation.");
    expect(text).toContain("- `bare-skill`");
    expect(text).toContain("`.agents/skills/` or `.claude/skills/`");

    // Repo skills disabled omits the repository skills note.
    const noRepoSkills = renderSkillsForAgent(skills, { repoSkills: false }) ?? "";
    expect(noRepoSkills).toContain("- `tdd`: Write tests before implementation.");
    expect(noRepoSkills).not.toContain(".agents/skills/");

    // Empty inputs render nothing.
    expect(renderMcpServersForAgent([])).toBeNull();
    expect(renderSkillsForAgent([])).toBeNull();

    // Huge profile instructions are cut while keeping Commits, MCP servers, and Skills whole.
    const truncated =
      agentInstructions("x".repeat(70_000), one, branch, null, {
        commits: true,
        mcpServers,
        skills,
      }) ?? "";
    expect(truncated.length).toBeLessThanOrEqual(65_536);
    expect(truncated.startsWith(COMMITS_FOR_AGENT)).toBe(true);
    expect(truncated).toContain("## Connected MCP servers");
    expect(truncated).toContain("- `exa` — Exa (read-only): Web search and fresh code context.");
    expect(truncated).toContain("## Available skills");
    expect(truncated).toContain("- `tdd`: Write tests before implementation.");
  });

  it("renders unconnected integration warnings when a task links to unconnected gallery services", () => {
    expect(renderUnconnectedConnectorsForAgent([])).toBeNull();
    const text =
      agentInstructions("Be careful.", one, branch, null, {
        commits: true,
        unconnectedConnectors: [
          { slug: "figma", title: "Figma", summary: "Read Figma designs, components, variables and Dev Mode specs directly inside tasks." },
          { slug: "google-docs", title: "Google Docs", summary: "Search, read multi-tab Google Docs and comments, and pre-fetch linked Docs into tasks." },
        ],
      }) ?? "";
    expect(text).toContain("## Unconnected integrations referenced in this task");
    expect(text).toContain("- **Figma** (`figma`): Read Figma designs");
    expect(text).toContain("- **Google Docs** (`google-docs`): Search, read multi-tab Google Docs");
    expect(text).toContain("Do not guess, fabricate, or assume what is behind an inaccessible private link");
    expect(text).toContain("connect **Figma**, **Google Docs** in **Organization › Skills and MCP › Connectors**");
  });
});
