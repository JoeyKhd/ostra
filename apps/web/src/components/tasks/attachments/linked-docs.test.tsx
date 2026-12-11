import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { TaskLinkedDocView, TicketContextView, TicketRoundView } from "@ostra/api";
import { libraryItemIdSchema, messageFileIdSchema } from "@ostra/protocol";

import { t } from "@/lib/messages";

import {
  activeConnectorModeText,
  extractDocTab,
  linkedDocSkipReasonText,
  LinkedDocumentsSection,
  TaskConnectorsGroup,
} from "./linked-docs-section";
import type { ActiveTaskConnector } from "./linked-docs-section";
import { TicketContextMessage } from "./ticket-context-message";

// Milestone 16, ticket 12 (F-178/c4; app-targets/m16-connectors-and-docs/what-the-agent-got-linked-docs.md):
// "What the agent got" Linked documents section and task Properties `Connectors active` group.

const unescapeHtml = (html: string): string => html.replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replaceAll("&quot;", '"');
const at = Date.UTC(2026, 11, 11, 14, 16);

const notionDoc: TaskLinkedDocView = {
  fileId: messageFileIdSchema.parse("0196f1a0-0000-7000-8000-000000000401"),
  title: "Checkout rounding specification",
  connectorId: libraryItemIdSchema.parse("0196f1a0-0000-7000-8000-000000000501"),
  connectorName: "Notion — Acme",
  gallerySlug: "notion",
  path: ".ostra/docs/checkout-rounding-spec.md",
  truncated: false,
  skippedReason: null,
  state: "ready",
  size: 42 * 1024,
  download: "/api/tasks/t1/files/0196f1a0-0000-7000-8000-000000000401",
};

const googleDoc: TaskLinkedDocView = {
  fileId: messageFileIdSchema.parse("0196f1a0-0000-7000-8000-000000000402"),
  title: "Q1 Billing & Tax PRD — Tab: API design",
  connectorId: libraryItemIdSchema.parse("0196f1a0-0000-7000-8000-000000000502"),
  connectorName: "Google Docs — Acme",
  gallerySlug: "google-docs",
  path: ".ostra/docs/q1-billing-and-tax-prd.md",
  truncated: true,
  skippedReason: null,
  state: "ready",
  size: 256 * 1024,
  download: "/api/tasks/t1/files/0196f1a0-0000-7000-8000-000000000402",
};

const skippedDoc: TaskLinkedDocView = {
  fileId: messageFileIdSchema.parse("0196f1a0-0000-7000-8000-000000000403"),
  title: "Globex pricing matrix",
  connectorId: null,
  connectorName: null,
  gallerySlug: null,
  path: null,
  truncated: false,
  skippedReason: "no_access",
  state: "skipped",
  size: 0,
  download: null,
};

const sampleRound: TicketRoundView = {
  round: 1,
  reason: "start",
  seq: 2,
  at,
  description: "Implement currency-specific rounding following the Notion spec and Q1 Billing & Tax PRD.",
  descriptionFiles: [],
  comments: [],
  commentsLeftOut: 0,
  links: [],
  attachments: [],
  failure: null,
  filesNotFetched: false,
  unreadable: false,
  nothingNew: false,
  messageSeq: 3,
  imagesNotSent: null,
  imagesAsFilesFor: null,
};

const sampleContext: TicketContextView = {
  state: "read",
  ticketKey: "CALC-204",
  connection: null,
  limits: { maxFiles: 20, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 50 * 1024 * 1024 },
  prompt: "Work on CALC-204.",
  model: { name: "Claude Sonnet 5.5", imageInput: "yes" },
  isDriver: true,
  canSendUpdates: true,
  canRetry: false,
  rounds: [sampleRound],
  linkedDocs: [notionDoc, googleDoc, skippedDoc],
  meetingNotes: [],
};

describe("Task What the agent got & Properties: Linked documents (F-178/c4)", () => {
  it("F-178/c4: renders linked Notion and Google Docs with local mini-logos, .ostra/docs/ paths, tab label, 256 KiB truncation, quiet skip row and untrusted note", () => {
    expect(extractDocTab("Q1 Billing & Tax PRD — Tab: API design")).toEqual({
      cleanTitle: "Q1 Billing & Tax PRD",
      tab: "API design",
    });
    expect(linkedDocSkipReasonText("no_access")).toBe(t("task.linkedDocs.skipNoAccess"));
    expect(linkedDocSkipReasonText("over_cap")).toBe(t("task.linkedDocs.skipOverCap"));

    const html = renderToStaticMarkup(
      <TicketContextMessage
        view={sampleContext}
        tracker="Linear"
        agent="OpenCode"
        now={at + 60_000}
        retry={null}
        fileOf={() => undefined}
        onOpenImage={null}
        title="Add multi-currency rounding rules to checkout"
        defaultOpen
      />,
    );
    const text = unescapeHtml(html);

    expect(html).toContain('data-testid="linked-docs-section"');
    expect(text).toContain(t("task.linkedDocs.heading"));
    expect(text).toContain("2 saved in .ostra/docs/");
    expect(text).toContain("1 skipped");
    expect(html).toContain('data-connector-icon="notion"');
    expect(html).toContain('data-connector-icon="google-docs"');
    expect(html).not.toContain("<img");
    expect(text).toContain("Checkout rounding specification");
    expect(text).toContain(".ostra/docs/checkout-rounding-spec.md");
    expect(text).toContain("Notion — Acme");
    expect(text).toContain("Q1 Billing & Tax PRD");
    expect(text).toContain("Tab: API design");
    expect(text).toContain(t("task.linkedDocs.truncatedBadge"));
    expect(text).toContain(".ostra/docs/q1-billing-and-tax-prd.md");
    expect(text).toContain("Google Docs — Acme");
    expect(html).toContain('data-linked-doc-state="skipped"');
    expect(text).toContain("Globex pricing matrix");
    expect(text).toContain(t("task.linkedDocs.skipNoAccess"));
    expect(text).toContain(t("task.linkedDocs.untrustedNote"));

    const emptyHtml = renderToStaticMarkup(<LinkedDocumentsSection docs={[]} />);
    expect(emptyHtml).toBe("");
  });

  it("F-178/c4: Properties panel renders Connectors active with local mini-logos, mode labels and Linked docs summary", () => {
    const connectors: readonly ActiveTaskConnector[] = [
      { itemId: "c1", name: "Notion — Acme", gallerySlug: "notion", writeEnabled: false, builtin: false },
      { itemId: "c2", name: "Google Docs — Acme", gallerySlug: "google-docs", writeEnabled: false, builtin: true },
    ];
    expect(activeConnectorModeText(connectors[0] ?? { writeEnabled: false, builtin: false })).toBe(t("task.linkedDocs.modeReadOnlyProxied"));
    expect(activeConnectorModeText(connectors[1] ?? { writeEnabled: false, builtin: true })).toBe(t("task.linkedDocs.modeReadOnlyBuiltin"));

    const html = renderToStaticMarkup(
      <TaskConnectorsGroup connectors={connectors} linkedDocs={[notionDoc, googleDoc, skippedDoc]} />,
    );
    const text = unescapeHtml(html);

    expect(html).toContain('data-testid="task-connectors-active"');
    expect(text).toContain(t("task.linkedDocs.connectorsActive"));
    expect(html).toContain('data-active-connector="Notion — Acme"');
    expect(html).toContain('data-active-connector="Google Docs — Acme"');
    expect(html).toContain('data-connector-icon="notion"');
    expect(html).toContain('data-connector-icon="google-docs"');
    expect(text).toContain("Read-only · proxied");
    expect(text).toContain("Read-only · built-in MCP");
    expect(text).toContain("2 saved · 1 skipped");
  });
});
