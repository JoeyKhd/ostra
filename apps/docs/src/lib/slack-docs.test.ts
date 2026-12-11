import { access, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { headingAnchors } from "../../markdown/heading-anchors";
import { parseConfigurationReference, settingsOf } from "./configuration-reference";

const contentDir = path.join(import.meta.dirname, "..", "..", "content");
const configurationPath = path.join(import.meta.dirname, "..", "..", "..", "..", "docs", "configuration.md");

const readDoc = (relativePath: string): Promise<string> => readFile(path.join(contentDir, relativePath), "utf8");

const fileExists = (filePath: string): Promise<boolean> =>
  access(filePath).then(
    () => true,
    () => false,
  );

const stripCodeFences = (markdown: string): string => markdown.replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1[ \t]*$/gm, "");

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
  "install/slack.mdx",
  "using-ostra/approvals.mdx",
  "using-ostra/members.mdx",
  "contributing/adapters.mdx",
] as const;

describe("Milestone 15 Slack documentation", () => {
  it("F-057, F-167..F-172: install/slack.mdx documents Socket Mode, HTTP mode, multi-workspace, verified links, channels, threads, cards, rotation, disconnect, and Slack Code exclusion", async () => {
    const doc = await readDoc("install/slack.mdx");

    // Transport, manifest, OAuth v2, multi-workspace
    expect(doc).toContain("Socket Mode");
    expect(doc).toContain("HTTP mode");
    expect(doc).toContain("OAuth v2");
    expect(doc).toContain("connections:write");
    expect(doc).toContain("X-Slack-Signature");
    expect(doc).toContain("Multiple workspaces");

    // Identity: verified link vs confirmed-email fallback, bots & outsiders
    expect(doc).toContain("verified Slack link");
    expect(doc).toContain("user_connection");
    expect(doc).toContain("Account › Slack");
    expect(doc).toContain("is_email_confirmed: true");
    expect(doc).toContain("Slack Connect outsiders");
    expect(doc).toContain("Unlink");

    // Channels, private-channel gate, commands, DM picker, steering, history drop, reopen, native Stop
    expect(doc).toContain("Project › Settings › Slack channels");
    expect(doc).toContain("restricted project");
    expect(doc).toContain("@ostra <prompt>");
    expect(doc).toContain("@ostra refine <prompt>");
    expect(doc).toContain("project picker");
    expect(doc).toContain("stop:");
    expect(doc).toContain("interrupt:");
    expect(doc).toContain("channels:history");
    expect(doc).toContain("groups:history");
    expect(doc).toContain("dropped in memory before storing any text");
    expect(doc).toContain("agent_session_stopped");

    // Milestone status cards, free-workspace fallback, Block Kit vs F-057 DMs, rotation, disconnect, Slack Code exclusion
    expect(doc).toContain("one status card");
    expect(doc).toContain("free-workspace fallback");
    expect(doc).toContain("feature_disabled");
    expect(doc).toContain("views.open");
    expect(doc).toContain("mrkdwn: false");
    expect(doc).toContain("Token rotation");
    expect(doc).toContain("Disconnect");
    expect(doc).toContain("Slack Code");
    expect(doc).toContain("agents.conversations.*");
  });

  it("F-057, F-167: configuration reference lists all three Slack settings with exact names and defaults", async () => {
    const reference = parseConfigurationReference(await readFile(configurationPath, "utf8"));
    const byName = new Map(settingsOf(reference).map((row) => [row.name, row] as const));

    expect(byName.get("OSTRA_SLACK_API_URL")).toMatchObject({
      readBy: "server",
      defaultValue: "`https://slack.com/api`",
    });
    expect(byName.get("OSTRA_SLACK_TOKEN_REFRESH_MINUTES")).toMatchObject({
      readBy: "server",
      defaultValue: "`10`",
    });
    expect(byName.get("OSTRA_SLACK_SOCKET_MAX_PER_REPLICA")).toMatchObject({
      readBy: "server",
      defaultValue: "`2`",
    });
  });

  it("F-057: email/notification docs cross-link Slack as a separate channel", async () => {
    const approvals = await readDoc("using-ostra/approvals.mdx");
    const members = await readDoc("using-ostra/members.mdx");

    expect(approvals).toContain("[Slack](/docs/install/slack)");
    expect(approvals).toContain("separate channel");
    expect(members).toContain("[Slack](/docs/install/slack)");
    expect(members).toContain("separate channel");
  });

  it("every internal link and heading anchor on the touched Slack docs pages resolves", async () => {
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
      const withoutCallouts = prose
        .replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/g, "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "");
      expect(withoutCallouts, `${page} must not use exclamation marks`).not.toContain("!");
    }
  });
});
