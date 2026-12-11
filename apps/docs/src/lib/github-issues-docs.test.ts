import { access, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { headingAnchors } from "../../markdown/heading-anchors";

const contentDir = path.join(import.meta.dirname, "..", "..", "content");

const readDoc = (relativePath: string): Promise<string> => readFile(path.join(contentDir, relativePath), "utf8");

const fileExists = (filePath: string): Promise<boolean> =>
  access(filePath).then(
    () => true,
    () => false,
  );

/** Strips fenced code blocks so link and prose checks ignore code samples. */
const stripCodeFences = (markdown: string): string => markdown.replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1[ \t]*$/gm, "");

/** Internal Markdown link targets (`#anchor` or `/docs/...`) outside code fences. */
const internalLinksOf = (markdown: string): readonly string[] => {
  const withoutFences = stripCodeFences(markdown);
  const links: string[] = [];
  for (const match of withoutFences.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (target !== undefined && (target.startsWith("#") || target.startsWith("/docs/"))) {
      links.push(target);
    }
  }
  return links;
};

const touchedPages = [
  "install/github-issues.mdx",
  "using-ostra/review-loops.mdx",
  "using-ostra/reopening.mdx",
  "install/setup.mdx",
  "install/trackers.mdx",
  "using-ostra/tasks.mdx",
  "using-ostra/automations.mdx",
] as const;

describe("GitHub Issues and /ostra docs", () => {
  it("F-162/c5: GitHub Issues and PR comments docs both teach /ostra and explain why @ostra notifies a GitHub user on public repos", async () => {
    const githubIssues = await readDoc("install/github-issues.mdx");
    const reviewLoops = await readDoc("using-ostra/review-loops.mdx");
    const reopening = await readDoc("using-ostra/reopening.mdx");

    for (const [name, doc] of [
      ["install/github-issues.mdx", githubIssues],
      ["using-ostra/review-loops.mdx", reviewLoops],
    ] as const) {
      expect(doc, `${name} teaches /ostra`).toContain("/ostra ");
      expect(doc, `${name} notes @ostra still works`).toContain("@ostra");
      expect(doc, `${name} explains the public-repo GitHub user ostra (Q393)`).toMatch(/public repositor/i);
      expect(doc, `${name} names the GitHub user ostra (Q393)`).toMatch(/GitHub user named `ostra`/);
      expect(doc, `${name} documents the eyes reaction`).toContain("👀");
    }

    expect(githubIssues).toContain("/ostra refine");
    expect(githubIssues).toContain("one reply per issue");
    expect(reviewLoops).not.toContain("## Mention @ostra");
    expect(reopening).toContain("/ostra <prompt>");
  });

  it("F-162/c5: GitHub Issues docs cover milestone 14 capabilities and every supported GitHub search qualifier", async () => {
    const doc = await readDoc("install/github-issues.mdx");

    // Statuses, fallback, and GHES
    expect(doc).toContain("Status source");
    expect(doc).toContain("GitHub statuses");
    expect(doc).toContain("Step labels");
    expect(doc).toContain("Automatic fallback");
    expect(doc).toContain("archived label");

    // Issue fields, priority, types, child type
    expect(doc).toContain("Priority field");
    expect(doc).toContain("Issue Fields: Read");
    expect(doc).toContain("Restricted field");
    expect(doc).toContain("Metadata: Read");
    expect(doc).toContain("Child type");

    // Board filter and Paste a GitHub search qualifiers
    expect(doc).toContain("Paste a GitHub search");
    expect(doc).toContain("256 characters");
    for (const qualifier of [
      "`label:`",
      "`-label:`",
      "`type:`",
      "`-type:`",
      "`milestone:`",
      "`no:milestone`",
      "`assignee:`",
      "`no:assignee`",
      "`field.<name>:`",
      "`author:`",
      "`is:issue`",
      "`is:open`",
      "`state:open`",
    ]) {
      expect(doc, `missing qualifier ${qualifier}`).toContain(qualifier);
    }

    // Assignees, mentions, Projects, link artifact and cross-repo links
    expect(doc).toContain("Assigned to me");
    expect(doc).toContain("Assign the ticket to whoever drives the task");
    expect(doc).toContain("Mentions by linked login");
    expect(doc).toContain("Projects to read");
    expect(doc).toContain("organization_projects: read");
    expect(doc).toContain("ETags");
    expect(doc).toContain("Status sync note");
    expect(doc).toContain("`link` artifact");
    expect(doc).toContain("relates to");
  });

  it("F-162/c5: every internal link and heading anchor on the touched docs pages resolves", async () => {
    const anchorCache = new Map<string, readonly string[]>();

    const anchorsOf = async (relativePath: string): Promise<readonly string[]> => {
      const cached = anchorCache.get(relativePath);
      if (cached !== undefined) {
        return cached;
      }
      const source = await readDoc(relativePath);
      const anchors = await headingAnchors(source);
      anchorCache.set(relativePath, anchors);
      return anchors;
    };

    const broken: string[] = [];
    for (const page of touchedPages) {
      const source = await readDoc(page);
      for (const link of internalLinksOf(source)) {
        if (link.startsWith("#")) {
          const anchor = link.slice(1);
          const anchors = await anchorsOf(page);
          if (!anchors.includes(anchor)) {
            broken.push(`${page} -> ${link}`);
          }
          continue;
        }
        const [rawPath = "", anchor] = link.slice("/docs/".length).split("#");
        const targetRel = `${rawPath.replace(/\/$/, "")}.mdx`;
        const targetFile = path.join(contentDir, targetRel);
        if (!(await fileExists(targetFile))) {
          broken.push(`${page} -> ${link} (missing ${targetRel})`);
          continue;
        }
        if (anchor !== undefined && anchor !== "") {
          const anchors = await anchorsOf(targetRel);
          if (!anchors.includes(anchor)) {
            broken.push(`${page} -> ${link} (missing #${anchor} in ${targetRel})`);
          }
        }
      }
    }

    expect(broken).toEqual([]);
  });

  it("keeps ostra's voice on the touched pages: no 'open source' and no exclamation marks in prose", async () => {
    for (const page of touchedPages) {
      const prose = stripCodeFences(await readDoc(page));
      expect(prose, `${page} must not say open source`).not.toMatch(/\bopen[\s-]source\b/i);
      // Exclude GitHub callout syntax (`> [!NOTE]`) if any appears.
      const withoutCallouts = prose
        .replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/g, "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "");
      expect(withoutCallouts, `${page} must not use exclamation marks`).not.toContain("!");
    }
  });
});
