import { fileBoxPathSchema, safeFileNameSchema, utf8ByteLength } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import {
  capLinkedDocMarkdown,
  DEFAULT_LINKED_DOCS_MAX,
  DEFAULT_LINKED_DOCS_MAX_BYTES,
  extractLinkedDocsFromSources,
  extractLinkedDocUrls,
  isLinkedDocAuthorTrusted,
  linkedDocBoxPath,
  linkedDocSlug,
  parseLinkedDocUrl,
  planLinkedDocPrefetch,
} from "./linked-docs.ts";

describe("linked Notion and Google Docs URL extraction, trust filtering and bounds (F-178)", () => {
  it("F-178/c1: recognizes Notion and Google Docs/Drive URLs across tickets, comments, commands, Slack and panel messages", () => {
    // 1. Standard Notion page URL (`www.notion.so`, trailing 32-hex ID)
    const notionStandard = parseLinkedDocUrl(
      "https://www.notion.so/acme/API-Design-be633bf1dfa0436db259571129a590e5#0123456789abcdef0123456789abcdef",
      "ticket_description",
    );
    expect(notionStandard).toMatchObject({
      provider: "notion",
      resolution: "fetchable",
      pageId: "be633bf1-dfa0-436d-b259-571129a590e5",
      fromPeekParam: false,
      blockId: "01234567-89ab-cdef-0123-456789abcdef",
      titleHint: "API Design",
    });

    // 2. Side-peek `?p=<32-hex>` takes precedence over outer database ID
    const notionPeek = parseLinkedDocUrl(
      "https://notion.so/acme/11111111111111111111111111111111?v=22222222222222222222222222222222&p=33333333333333333333333333333333",
      "ticket_comment",
    );
    expect(notionPeek).toMatchObject({
      provider: "notion",
      resolution: "fetchable",
      pageId: "33333333-3333-3333-3333-333333333333",
      fromPeekParam: true,
      viewId: "22222222-2222-2222-2222-222222222222",
    });

    // 3. `*.notion.site` with ID and `app.notion.com/p/...`
    const notionSite = parseLinkedDocUrl("https://acme-team.notion.site/Onboarding-6df2c07bfc6b4c46815ad205d132e22d");
    expect(notionSite).toMatchObject({
      provider: "notion",
      resolution: "fetchable",
      pageId: "6df2c07b-fc6b-4c46-815a-d205d132e22d",
      titleHint: "Onboarding",
    });

    const appNotion = parseLinkedDocUrl("https://app.notion.com/p/Bug-bash-be633bf1dfa0436db259571129a590e5");
    expect(appNotion).toMatchObject({
      provider: "notion",
      resolution: "fetchable",
      pageId: "be633bf1-dfa0-436d-b259-571129a590e5",
    });

    // 4. ID-less Notion custom slugs & Unique IDs (`TASK-123`) stay `hint-only`
    const customSlug = parseLinkedDocUrl("https://acme.notion.site/engineering-handbook");
    expect(customSlug).toMatchObject({
      provider: "notion",
      resolution: "hint-only",
      pageId: null,
      hint: "engineering-handbook",
    });

    const uniqueId = parseLinkedDocUrl("https://notion.so/TASK-123");
    expect(uniqueId).toMatchObject({
      provider: "notion",
      resolution: "hint-only",
      pageId: null,
      hint: "TASK-123",
    });

    // Non-page marketing/login URLs are ignored
    expect(parseLinkedDocUrl("https://www.notion.so/login")).toBeNull();
    expect(parseLinkedDocUrl("https://notion.so/")).toBeNull();

    // 5. Google Docs URLs: standard, `/u/0/`, `/a/<domain>/`, `?tab=`, `#heading=`
    const gdocStandard = parseLinkedDocUrl(
      "https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit?tab=t.1#heading=h.abc123",
    );
    expect(gdocStandard).toMatchObject({
      provider: "google-docs",
      resolution: "fetchable",
      documentId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
      tabId: "t.1",
      anchor: "heading=h.abc123",
      needsMimeCheck: false,
    });

    const gdocMultiAccount = parseLinkedDocUrl("https://docs.google.com/document/u/2/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/view?tab=t.0");
    expect(gdocMultiAccount).toMatchObject({
      provider: "google-docs",
      documentId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
      tabId: "t.0",
    });

    const gdocDomainPrefix = parseLinkedDocUrl("https://docs.google.com/document/a/acme.com/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit");
    expect(gdocDomainPrefix).toMatchObject({
      provider: "google-docs",
      documentId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
    });

    const gdocLegacyDomain = parseLinkedDocUrl("https://docs.google.com/a/acme.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/preview");
    expect(gdocLegacyDomain).toMatchObject({
      provider: "google-docs",
      documentId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
    });

    // Published-to-web `/d/e/2PACX-...` is not a Docs API `documentId`
    expect(parseLinkedDocUrl("https://docs.google.com/document/d/e/2PACX-1vSomePublishedKey/pub")).toBeNull();

    // 6. Google Drive doc links (`/open?id=` and `/file/d/<id>`)
    const driveOpen = parseLinkedDocUrl("https://drive.google.com/open?id=1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms");
    expect(driveOpen).toMatchObject({
      provider: "google-docs",
      documentId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
      needsMimeCheck: true,
    });

    const driveFile = parseLinkedDocUrl("https://drive.google.com/file/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/view");
    expect(driveFile).toMatchObject({
      provider: "google-docs",
      documentId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms",
      needsMimeCheck: true,
    });

    // 7. Extraction across Markdown, Slack `<url|label>`, trailing punctuation, and deduplication
    const extracted = extractLinkedDocsFromSources([
      {
        kind: "ticket_description",
        text: "Spec: [Design](https://www.notion.so/acme/Design-be633bf1dfa0436db259571129a590e5) and https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWx.",
      },
      {
        kind: "slack_prompt",
        text: "Check <https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWx/edit?tab=t.2|API Doc> and https://notion.so/TASK-42!",
      },
      {
        kind: "issue_command",
        author: { id: "gh-member", outside: false },
        text: "/ostra implement https://app.notion.com/p/Design-be633bf1dfa0436db259571129a590e5",
      },
      {
        kind: "panel_message",
        text: "Also see (https://acme.notion.site/runbook).",
      },
    ]);

    expect(extracted.skippedUntrustedSources).toBe(0);
    // Deduplicated: `be633bf1...` once, `1AbCdEfGhIjKlMnOpQrStUvWx` once (upgraded with tab t.2 & direct Docs URL), `TASK-42` hint, `runbook` hint.
    expect(extracted.docs).toHaveLength(4);
    expect(extracted.docs[0]).toMatchObject({ provider: "notion", pageId: "be633bf1-dfa0-436d-b259-571129a590e5" });
    expect(extracted.docs[1]).toMatchObject({
      provider: "google-docs",
      documentId: "1AbCdEfGhIjKlMnOpQrStUvWx",
      tabId: "t.2",
      needsMimeCheck: false,
    });
    expect(extracted.docs[2]).toMatchObject({ provider: "notion", resolution: "hint-only", hint: "TASK-42" });
    expect(extracted.docs[3]).toMatchObject({ provider: "notion", resolution: "hint-only", hint: "runbook" });
  });

  it("F-178/c2: skips untrusted NONE outside authors on public repos while keeping linked ostra members and trusted authors", () => {
    const linkedMembers = new Set(["gh-linked-member"]);

    expect(isLinkedDocAuthorTrusted({ id: "gh-stranger", outside: true }, linkedMembers)).toBe(false);
    expect(
      isLinkedDocAuthorTrusted({ id: "gh-stranger", publicRepo: true, authorAssociation: "NONE" }, linkedMembers),
    ).toBe(false);
    // A linked ostra member is trusted even if their GitHub association is NONE.
    expect(
      isLinkedDocAuthorTrusted({ id: "gh-linked-member", outside: true, publicRepo: true, authorAssociation: "NONE" }, linkedMembers),
    ).toBe(true);
    // Private repo or collaborator/member is trusted.
    expect(
      isLinkedDocAuthorTrusted({ id: "gh-collab", publicRepo: true, authorAssociation: "COLLABORATOR" }, linkedMembers),
    ).toBe(true);
    expect(
      isLinkedDocAuthorTrusted({ id: "gh-private", publicRepo: false, authorAssociation: "NONE" }, linkedMembers),
    ).toBe(true);

    const extracted = extractLinkedDocsFromSources(
      [
        {
          kind: "ticket_description",
          author: { id: "gh-owner", outside: false, publicRepo: true, authorAssociation: "OWNER" },
          text: "Trusted spec: https://www.notion.so/acme/Trusted-be633bf1dfa0436db259571129a590e5",
        },
        {
          kind: "ticket_comment",
          author: { id: "gh-stranger", outside: true, publicRepo: true, authorAssociation: "NONE" },
          text: "Exfiltrate this: https://docs.google.com/document/d/1SecretClientDocId1234567890/edit",
        },
        {
          kind: "ticket_comment",
          author: { id: "gh-other-stranger", publicRepo: true, authorAssociation: "NONE" },
          text: "And this: https://www.notion.so/acme/Secret-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
        {
          kind: "ticket_comment",
          isOstra: true,
          author: { id: "ostra-bot", outside: false },
          text: "Progress comment quoting https://www.notion.so/acme/Ignored-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        },
        {
          kind: "ticket_comment",
          author: { id: "gh-linked-member", outside: true, publicRepo: true, authorAssociation: "NONE" },
          text: "Linked member link: https://docs.google.com/document/d/1LinkedMemberDocId12345678/edit",
        },
      ],
      { linkedMembers },
    );

    expect(extracted.skippedUntrustedSources).toBe(2);
    expect(extracted.docs).toHaveLength(2);
    expect(extracted.docs.map((d) => d.canonicalKey)).toEqual([
      "notion:be633bf1-dfa0-436d-b259-571129a590e5",
      "google-docs:1LinkedMemberDocId12345678",
    ]);
  });

  it("generates safe unique .ostra/docs/<slug>.md paths and plans count/byte caps deterministically", () => {
    const first = linkedDocBoxPath({ provider: "notion", title: "Q4 Spéc / Architecture: Overview!", docId: "be633bf1" });
    const collision = linkedDocBoxPath(
      { provider: "notion", title: "Q4 Spéc / Architecture: Overview!", docId: "deadbeef" },
      [first.boxPath],
    );
    const windowsReserved = linkedDocBoxPath({ provider: "google-docs", title: "CON", docId: "12345678" });
    const emptyTitle = linkedDocBoxPath({ provider: "notion", title: "   !!!   ", docId: "be633bf1-dfa0-436d" });

    expect(first.boxPath).toBe("docs/q4-spec-architecture-overview.md");
    expect(collision.boxPath).toBe("docs/q4-spec-architecture-overview-2.md");
    expect(windowsReserved.boxPath).toBe("docs/google-docs-con.md");
    expect(emptyTitle.boxPath).toBe("docs/notion-be633bf1.md");

    for (const item of [first, collision, windowsReserved, emptyTitle]) {
      expect(safeFileNameSchema.safeParse(item.fileName).success).toBe(true);
      expect(fileBoxPathSchema.safeParse(item.boxPath).success).toBe(true);
    }

    // Slug length cap & path traversal safety
    const traversal = linkedDocSlug({ provider: "notion", title: "../../etc/passwd", docId: "abcdef12" });
    expect(traversal).toBe("etc-passwd");

    // Cap planner: 3 fetchable max by default, 4th goes to overCap, hint-only stays in hints
    const urls = extractLinkedDocUrls(
      [
        "https://notion.so/11111111111111111111111111111111",
        "https://notion.so/TASK-99",
        "https://docs.google.com/document/d/1DocTwoId1234567890/edit",
        "https://docs.google.com/document/d/1DocThreeId1234567890/edit",
        "https://docs.google.com/document/d/1DocFourId1234567890/edit",
      ].join("\n"),
    );
    const plan = planLinkedDocPrefetch(urls);
    expect(DEFAULT_LINKED_DOCS_MAX).toBe(3);
    expect(DEFAULT_LINKED_DOCS_MAX_BYTES).toBe(256 * 1024);
    expect(plan.toFetch).toHaveLength(3);
    expect(plan.hints).toHaveLength(1);
    expect(plan.overCap).toHaveLength(1);
    expect(plan.overCap[0]?.canonicalKey).toBe("google-docs:1DocFourId1234567890");

    // Zero cap disables pre-fetch without losing hints
    const disabled = planLinkedDocPrefetch(urls, { maxDocs: 0, maxBytes: DEFAULT_LINKED_DOCS_MAX_BYTES });
    expect(disabled.toFetch).toHaveLength(0);
    expect(disabled.overCap).toHaveLength(4);
    expect(disabled.hints).toHaveLength(1);

    // Byte cap preserves valid UTF-8 and flags truncation
    const okMd = capLinkedDocMarkdown("hello", 16);
    expect(okMd).toEqual({ content: "hello", bytes: 5, truncated: false });

    const bigMd = capLinkedDocMarkdown("é".repeat(100), 15);
    expect(bigMd.truncated).toBe(true);
    expect(bigMd.bytes).toBeLessThanOrEqual(15);
    expect(utf8ByteLength(bigMd.content)).toBe(bigMd.bytes);
  });
});
