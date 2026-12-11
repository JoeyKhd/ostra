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
  "agents-and-models/connectors.mdx",
  "agents-and-models/library.mdx",
  "install/notion.mdx",
  "install/google-docs.mdx",
  "using-ostra/ticket-files.mdx",
  "security/proxies.mdx",
] as const;

describe("Milestone 16 Connectors, MCP OAuth, Notion and Google Docs documentation", () => {
  it("F-173..F-175, F-179: agents-and-models/connectors.mdx documents team sharing, OAuth topologies, CIMD, proxy refresh, needs-reauth and rug-pull hashing", async () => {
    const doc = await readDoc("agents-and-models/connectors.mdx");

    expect(doc).toContain("All projects");
    expect(doc).toContain("Selected projects");
    expect(doc).toContain("dedicated service or bot account");
    expect(doc).toContain("/api/oauth/mcp-client.json");
    expect(doc).toContain("/api/oauth/mcp/callback");
    expect(doc).toContain("http://localhost:3000");
    expect(doc).toContain("RFC 9728");
    expect(doc).toContain("RFC 8414");
    expect(doc).toContain("RFC 8707");
    expect(doc).toContain("RFC 9207");
    expect(doc).toContain("RFC 7009");
    expect(doc).toContain("S256");
    expect(doc).toContain("mcp-proxy.ts");
    expect(doc).toContain("oauth: false");
    expect(doc).toContain("Mcp-Method");
    expect(doc).toContain("Mcp-Name");
    expect(doc).toContain("Mcp-Param-*");
    expect(doc).toContain("needs-reauth");
    expect(doc).toContain("invalid_grant");
    expect(doc).toContain("insufficient_scope");
    expect(doc).toContain("toolListHash");
    expect(doc).toContain("tools_changed");
    expect(doc).toContain("any");
    expect(doc).toContain("listed");
  });

  it("F-176, F-178: install/notion.mdx documents OAuth, static MCP token, REST ntn_ fallback, read-only default, Notion URLs and Enterprise allowlists", async () => {
    const doc = await readDoc("install/notion.mdx");

    expect(doc).toContain("https://mcp.notion.com/mcp");
    expect(doc).toContain("dedicated Notion service-account member");
    expect(doc).toContain("1-step rotating refresh tokens");
    expect(doc).toContain("Add by redirect URL");
    expect(doc).toContain("/api/oauth/mcp/callback");
    expect(doc).toContain("Business / Enterprise static MCP token");
    expect(doc).toContain("ntn_...");
    expect(doc).toContain("Notion-Version: 2026-03-11");
    expect(doc).toContain('markdown_version: "v2"');
    expect(doc).toContain("writeEnabled: false");
    expect(doc).toContain("notion.so");
    expect(doc).toContain(".notion.site");
    expect(doc).toContain("app.notion.com/p/");
    expect(doc).toContain("?p=");
    expect(doc).toContain(".ostra/docs/");
    expect(doc).toContain("OSTRA_LINKED_DOCS_MAX");
    expect(doc).toContain("OSTRA_LINKED_DOCS_MAX_KIB");
    expect(doc).toContain("OSTRA_NOTION_API_URL");
  });

  it("F-177, F-178: install/google-docs.mdx documents Service Account JSON, 3LO Internal OAuth, multi-tab ?tab=, hosted MCP endpoints and limits", async () => {
    const doc = await readDoc("install/google-docs.mdx");

    expect(doc).toContain("docs.googleapis.com");
    expect(doc).toContain("drive.googleapis.com");
    expect(doc).toContain("Domain-Wide Delegation");
    expect(doc).toContain("supportsAllDrives=true");
    expect(doc).toContain("includeItemsFromAllDrives=true");
    expect(doc).toContain("Internal");
    expect(doc).toContain("access_type=offline");
    expect(doc).toContain("prompt=consent");
    expect(doc).toContain("7 days");
    expect(doc).toContain("https://www.googleapis.com/auth/documents.readonly");
    expect(doc).toContain("https://www.googleapis.com/auth/drive.readonly");
    expect(doc).toContain("https://www.googleapis.com/auth/documents");
    expect(doc).toContain("https://www.googleapis.com/auth/drive.file");
    expect(doc).toContain("https://www.googleapis.com/auth/drive");
    expect(doc).toContain("includeTabsContent=true");
    expect(doc).toContain("PREVIEW_WITHOUT_SUGGESTIONS");
    expect(doc).toContain("?tab=t.<id>");
    expect(doc).toContain("https://docsmcp.googleapis.com/mcp/v1self");
    expect(doc).toContain("https://drivemcp.googleapis.com/mcp/v1self");
    expect(doc).toContain("Use this client for an AI-powered agent");
    expect(doc).toContain("OSTRA_LINKED_DOCS_MAX");
    expect(doc).toContain("OSTRA_LINKED_DOCS_MAX_KIB");
    expect(doc).toContain("OSTRA_GOOGLE_API_URL");
  });

  it("F-176..F-178: docs/configuration.md lists all four milestone 16 settings with exact names and defaults", async () => {
    const reference = parseConfigurationReference(await readFile(configurationPath, "utf8"));
    const byName = new Map(settingsOf(reference).map((row) => [row.name, row] as const));

    expect(byName.get("OSTRA_LINKED_DOCS_MAX")).toMatchObject({
      readBy: "server",
      defaultValue: "`3`",
    });
    expect(byName.get("OSTRA_LINKED_DOCS_MAX_KIB")).toMatchObject({
      readBy: "server",
      defaultValue: "`256`",
    });
    expect(byName.get("OSTRA_NOTION_API_URL")).toMatchObject({
      readBy: "server",
    });
    expect(byName.get("OSTRA_GOOGLE_API_URL")).toMatchObject({
      readBy: "server",
    });
  });

  it("every internal link and heading anchor on the touched milestone 16 docs pages resolves", async () => {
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
