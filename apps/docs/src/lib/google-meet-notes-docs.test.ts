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
  "install/google-meet-notes.mdx",
  "using-ostra/ticket-files.mdx",
  "using-ostra/task-kinds.mdx",
  "using-ostra/memory.mdx",
] as const;

describe("Milestone 17 Google Meet meeting notes documentation", () => {
  it("F-180..F-183: install/google-meet-notes.mdx covers Internal OAuth & zero CASA/DWD, APIs & scopes, Workspace editions, zero-Pub/Sub polling, project isolation, 30-day snapshotting, agent tools, Outside attendees guard, Draft tickets and Propose memory", async () => {
    const doc = await readDoc("install/google-meet-notes.mdx");

    // Workspace OAuth client, zero CASA, no DWD
    expect(doc).toContain("Internal");
    expect(doc).toContain("CASA");
    expect(doc).toContain("Domain-Wide Delegation");
    expect(doc).toContain("access_type=offline");
    expect(doc).toContain("prompt=consent");

    // Exact APIs and scopes (including drive.meet.readonly vs drive.readonly)
    expect(doc).toContain("meet.googleapis.com");
    expect(doc).toContain("docs.googleapis.com");
    expect(doc).toContain("drive.googleapis.com");
    expect(doc).toContain("calendar-json.googleapis.com");
    expect(doc).toContain("meetings.space.readonly");
    expect(doc).toContain("documents.readonly");
    expect(doc).toContain("drive.readonly");
    expect(doc).toContain("drive.meet.readonly");
    expect(doc).toContain("calendar.events.readonly");

    // Workspace editions
    expect(doc).toContain("Business Standard");
    expect(doc).toContain("Enterprise Plus");
    expect(doc).toContain("Enterprise Starter");
    expect(doc).toContain("Business Starter");

    // Zero-Pub/Sub pg-boss polling
    expect(doc).toContain("pg-boss");
    expect(doc).toContain("Pub/Sub");
    expect(doc).toContain("behind NAT");
    expect(doc).toContain("7-day");
    expect(doc).toContain("OSTRA_MEETINGS_POLL_MINUTES");

    // Project isolation, shortcuts from "Google Meet", recurring codes, paste Doc URL, recent picker
    expect(doc).toContain("Selected projects");
    expect(doc).toContain("Google Meet");
    expect(doc).toContain("shortcut");
    expect(doc).toContain("abc-defg-hij");
    expect(doc).toContain("Zoom");
    expect(doc).toContain("Teams");
    expect(doc).toContain("conferenceRecords.list");

    // 30-day Meet API expiry & pre-expiry snapshotting
    expect(doc).toContain("30 days");
    expect(doc).toContain("expireTime");
    expect(doc).toContain("snapshot");

    // Agents, MCP tools, Outside attendees guard, Draft tickets across trackers, Propose memory
    expect(doc).toContain(".ostra/meetings/<slug>.md");
    expect(doc).toContain("meeting_notes_search");
    expect(doc).toContain("meeting_notes_read");
    expect(doc).toContain("Outside attendees");
    expect(doc).toContain("Draft tickets");
    expect(doc).toContain("Linear");
    expect(doc).toContain("Jira");
    expect(doc).toContain("GitHub Issues");
    expect(doc).toContain("Propose memory");
    expect(doc).toContain("never auto-saved");
  });

  it("F-058, F-180: configuration reference lists OSTRA_MEETINGS_POLL_MINUTES with default 5 and range 1..60", async () => {
    const reference = parseConfigurationReference(await readFile(configurationPath, "utf8"));
    const byName = new Map(settingsOf(reference).map((row) => [row.name, row] as const));

    const entry = byName.get("OSTRA_MEETINGS_POLL_MINUTES");
    expect(entry).toMatchObject({
      readBy: "server",
      defaultValue: "`5`",
    });
    expect(entry?.description).toContain("1");
    expect(entry?.description).toContain("60");
  });

  it("install/meta.json lists google-meet-notes and related guides cross-link it", async () => {
    const meta = await readDoc("install/meta.json");
    expect(meta).toContain('"google-meet-notes"');

    const ticketFiles = await readDoc("using-ostra/ticket-files.mdx");
    const taskKinds = await readDoc("using-ostra/task-kinds.mdx");
    const memory = await readDoc("using-ostra/memory.mdx");

    expect(ticketFiles).toContain("[Google Meet notes](/docs/install/google-meet-notes)");
    expect(taskKinds).toContain("[Google Meet notes](/docs/install/google-meet-notes)");
    expect(memory).toContain("[Google Meet notes](/docs/install/google-meet-notes)");
  });

  it("every internal link and heading anchor on the touched Google Meet docs pages resolves", async () => {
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
