import { agentProfileIdSchema, libraryItemIdSchema, memberIdSchema, projectIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import {
  attentionCountOf,
  ConnectorDetailsDisclosure,
  ConnectorHeader,
  ConnectorPermissionsSection,
  ConnectorPropertiesPanel,
  ConnectorScopingSection,
  connectorTabOf,
  connectorTabsOf,
  NeedsReconnectBanner,
  ToolsChangedPanel,
} from "./connector-detail";
import type { ConnectorDetail, ConnectorItem, ConnectorProjectOption } from "./connectors-model";

// Milestone 16, ticket 12 (F-173/c4, F-175/c1, c5, F-176/c4, F-177/c4, F-179/c1, c3):
// Connector detail page: multiple named connections, ADR 0065 project scoping, read-only default
// vs write opt-in, folded OAuth Details without secret values, Needs reconnect banner with step-up
// scope union, and Tools changed diff review under `listed` vs `any`.

const noop = () => undefined;
const unescapeHtml = (html: string): string => html.replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replaceAll("&quot;", '"');

const projCalc: ConnectorProjectOption = { id: projectIdSchema.parse("0196f1a0-0000-7000-8000-000000000001"), name: "calculator" };
const projWeb: ConnectorProjectOption = { id: projectIdSchema.parse("0196f1a0-0000-7000-8000-000000000002"), name: "web-storefront" };
const projGlobex: ConnectorProjectOption = { id: projectIdSchema.parse("0196f1a0-0000-7000-8000-000000000003"), name: "billing-platform" };
const projNorth: ConnectorProjectOption = { id: projectIdSchema.parse("0196f1a0-0000-7000-8000-000000000004"), name: "northwind-portal" };

const makeConnector = (overrides: Partial<ConnectorDetail> = {}): ConnectorDetail => ({
  itemId: libraryItemIdSchema.parse("0196f1a0-0000-7000-8000-000000000201"),
  name: "Notion — Acme",
  gallerySlug: "notion",
  iconKey: "notion",
  sourceKind: "gallery",
  remoteUrl: "https://mcp.notion.com/mcp",
  authMode: "oauth",
  healthState: "active",
  projectScope: "selected",
  projects: [
    { projectId: projectIdSchema.parse(projCalc.id), name: projCalc.name },
    { projectId: projectIdSchema.parse(projWeb.id), name: projWeb.name },
  ],
  everyProfile: false,
  profiles: [
    { profileId: agentProfileIdSchema.parse("0196f1a0-0000-7000-8000-000000000301"), name: "Careful", attachedAt: Date.UTC(2026, 11, 11, 10, 0) },
  ],
  readOnly: true,
  writeEnabled: false,
  externalIdentity: {
    workspaceId: "ws_acme",
    workspaceName: "Acme Engineering Workspace",
    botId: "bot_acme",
    botName: "ostra-bot",
    accountLabel: "ostra-bot@acme.dev",
    serviceAccountEmail: null,
    projectId: null,
  },
  oauth: {
    issuer: "https://mcp.notion.com",
    resource: "https://mcp.notion.com/mcp",
    registrationMode: "cimd",
    scopesGranted: ["read:content", "read:users"],
    scopesNeeded: [],
    expiresAt: Date.UTC(2026, 11, 12, 12, 0),
    lastRefreshedAt: Date.UTC(2026, 11, 11, 13, 0),
    authorizedBy: { memberId: memberIdSchema.parse("0196f1a0-0000-7000-8000-000000000090"), name: "Alex Kim" },
    authorizedAt: Date.UTC(2026, 11, 11, 10, 0),
  },
  toolNames: ["notion-search", "notion-fetch", "notion-get-comments", "notion-get-self"],
  toolListHash: "8a4f1234567890abcdef1234567890abcdef1234567890abcdef12345678c21e",
  pendingToolDiff: null,
  pendingToolListHash: null,
  lastHealthCheckAt: Date.UTC(2026, 11, 11, 13, 45),
  lastErrorCode: null,
  installedBy: { memberId: memberIdSchema.parse("0196f1a0-0000-7000-8000-000000000090"), name: "Alex Kim" },
  installedAt: Date.UTC(2026, 11, 11, 10, 0),
  canManage: true,
  ...overrides,
});

const makeSibling = (): ConnectorItem => ({
  itemId: libraryItemIdSchema.parse("0196f1a0-0000-7000-8000-000000000202"),
  name: "Notion — Globex",
  gallerySlug: "notion",
  iconKey: "notion",
  sourceKind: "gallery",
  remoteUrl: "https://mcp.notion.com/mcp",
  authMode: "oauth",
  healthState: "active",
  projectScope: "selected",
  projects: [{ projectId: projectIdSchema.parse(projGlobex.id), name: projGlobex.name }],
  everyProfile: false,
  profiles: [],
  readOnly: true,
  writeEnabled: false,
  externalIdentity: {
    workspaceId: "ws_globex",
    workspaceName: "Globex Workspace",
    botId: "bot_globex",
    botName: "ostra-globex",
    accountLabel: "ostra@globex.dev",
    serviceAccountEmail: null,
    projectId: null,
  },
  oauth: null,
  toolNames: ["notion-search"],
  toolListHash: "8a4f1234567890abcdef1234567890abcdef1234567890abcdef12345678c21e",
  pendingToolDiff: null,
  pendingToolListHash: null,
  lastHealthCheckAt: Date.UTC(2026, 11, 11, 13, 45),
  lastErrorCode: null,
  installedBy: { memberId: memberIdSchema.parse("0196f1a0-0000-7000-8000-000000000090"), name: "Alex Kim" },
  installedAt: Date.UTC(2026, 11, 11, 10, 0),
});

describe("Connector detail & ADR 0065 project scoping (F-173, F-175, F-176, F-177)", () => {
  it("F-173/c4, F-175/c1: separates multiple named connections and renders All/Selected project scoping with box-release notice and member read-only view", () => {
    const connector = makeConnector();
    const sibling = makeSibling();
    const projects = [projCalc, projWeb, projGlobex, projNorth];

    const scopingHtml = renderToStaticMarkup(
      <ConnectorScopingSection
        connector={connector}
        projects={projects}
        siblingConnections={[sibling]}
        saving={false}
        error={null}
        onSave={noop}
      />,
    );
    const scopingText = unescapeHtml(scopingHtml);
    expect(scopingText).toContain(t("library.connectorDetail.projectAccessHeading"));
    expect(scopingText).toContain(t("library.connectorDetail.projectAccessSub"));
    expect(scopingText).toContain(t("library.connectorDetail.scopedCount", { n: 2, total: 4 }));
    expect(scopingText).toContain("calculator");
    expect(scopingText).toContain("web-storefront");
    expect(scopingText).toContain("billing-platform");
    expect(scopingText).toContain(t("library.connectorDetail.usesOther", { name: "Notion — Globex" }));
    expect(scopingText).toContain(t("library.connectorDetail.noVendorAccess", { vendor: "Notion" }));
    expect(scopingText).toContain(t("library.connectorDetail.boxReleaseNote"));
    expect(scopingHtml).toContain('data-action="save-project-access"');

    const propsHtml = renderToStaticMarkup(
      <ConnectorPropertiesPanel
        connector={connector}
        siblingConnections={[sibling]}
        sourceRule="any"
        everyProfilePending={false}
        onToggleEveryProfile={noop}
      />,
    );
    expect(propsHtml).toContain(t("library.connectorDetail.otherConnections", { vendor: "Notion" }));
    expect(propsHtml).toContain('data-sibling-connection="Notion — Globex"');
    expect(propsHtml).toContain("billing-platform only");

    const memberHtml = renderToStaticMarkup(
      <ConnectorScopingSection
        connector={makeConnector({ canManage: false })}
        projects={projects}
        siblingConnections={[]}
        saving={false}
        error={null}
        onSave={noop}
      />,
    );
    expect(memberHtml).toContain('data-testid="scoping-readonly-note"');
    expect(memberHtml).not.toContain('data-action="save-project-access"');
  });

  it("F-175/c5: shows workspace identity, authorizing admin and date, and technical OAuth details with In secret store and zero token values", () => {
    const connector = makeConnector();
    const html = renderToStaticMarkup(
      <>
        <ConnectorHeader connector={connector} />
        <ConnectorDetailsDisclosure connector={connector} defaultOpen />
      </>,
    );
    const text = unescapeHtml(html);
    expect(html).toContain('data-connector-icon="notion"');
    expect(html).not.toContain("<img");
    expect(text).toContain("Notion — Acme");
    expect(text).toContain(t("library.connectorDetail.statusConnected"));
    expect(text).toContain("Acme Engineering Workspace");
    expect(text).toContain("ostra-bot@acme.dev");
    expect(text).toContain("Alex Kim");
    expect(text).toContain("https://mcp.notion.com");
    expect(text).toContain("CIMD (public HTTPS)");
    expect(text).toContain("read:content read:users");
    expect(text).toContain(t("library.connectorDetail.inSecretStore"));
    expect(text).toContain("sha256 8a4f…c21e");
  });

  it("F-176/c4, F-177/c4: renders read-only default switch and explicit write opt-in notice for Notion and Google Docs", () => {
    const notionHtml = renderToStaticMarkup(
      <ConnectorPermissionsSection
        connector={makeConnector({ gallerySlug: "notion", writeEnabled: false })}
        pending={false}
        error={null}
        onToggleWrite={noop}
      />,
    );
    const notionText = unescapeHtml(notionHtml);
    expect(notionText).toContain(t("library.connectorDetail.allowEditsNotion"));
    expect(notionText).toContain("Off (read-only)");
    expect(notionText).toContain("plan mode always stays read-only");
    expect(notionHtml).toContain('data-state="unchecked"');

    const docsHtml = renderToStaticMarkup(
      <ConnectorPermissionsSection
        connector={makeConnector({
          name: "Google Docs — Acme",
          gallerySlug: "google-docs",
          iconKey: "google-docs",
          writeEnabled: true,
          readOnly: false,
        })}
        pending={false}
        error={null}
        onToggleWrite={noop}
      />,
    );
    const docsText = unescapeHtml(docsHtml);
    expect(docsText).toContain(t("library.connectorDetail.allowEditsGoogleDocs"));
    expect(docsText).toContain("On (read & write)");
    expect(docsText).toContain("plan mode always stays read-only");
    expect(docsHtml).toContain('data-state="checked"');
  });
});

describe("Connector attention states: Needs reconnect and Tools changed (F-179)", () => {
  it("F-179/c1: opens on Attention tab with amber Needs reconnect banner, invalid_grant explanation, step-up scope union and non-blocking note", () => {
    const broken = makeConnector({
      healthState: "needs_reauth",
      lastErrorCode: "invalid_grant",
      oauth: {
        issuer: "https://mcp.notion.com",
        resource: "https://mcp.notion.com/mcp",
        registrationMode: "cimd",
        scopesGranted: ["read:content", "read:users"],
        scopesNeeded: ["read:comments"],
        expiresAt: null,
        lastRefreshedAt: null,
        authorizedBy: { memberId: memberIdSchema.parse("0196f1a0-0000-7000-8000-000000000090"), name: "Alex Kim" },
        authorizedAt: Date.UTC(2026, 11, 10, 10, 0),
      },
    });
    expect(attentionCountOf(broken)).toBe(1);
    expect(connectorTabsOf(broken)[0]).toBe("attention");
    expect(connectorTabOf(broken, null)).toBe("attention");

    const html = renderToStaticMarkup(
      <>
        <ConnectorHeader connector={broken} />
        <NeedsReconnectBanner connector={broken} reconnecting={false} rechecking={false} onReconnect={noop} onRecheck={noop} />
      </>,
    );
    const text = unescapeHtml(html);
    expect(html).toContain('data-health="needs_reauth"');
    expect(html).toContain('data-testid="needs-reconnect-banner"');
    expect(text).toContain(t("library.connectorHealth.needsYouBadge"));
    expect(text).toContain("invalid_grant");
    expect(text).toContain("read:content");
    expect(text).toContain("read:users");
    expect(html).toContain('data-step-up-scope="read:comments"');
    expect(text).toContain("+ read:comments");
    expect(html).toContain('data-action="reconnect-connector"');
    expect(text).toContain(t("library.connectorHealth.nonBlockingNote", { vendor: "Notion" }));
  });

  it("F-179/c3: renders Tools changed diff with added/changed/removed tools, hash transition, Accept/Dismiss, and Only your list pause vs Any source warn", () => {
    const changed = makeConnector({
      healthState: "tools_changed",
      pendingToolDiff: {
        added: ["notion-create-comment"],
        changed: ["notion-fetch"],
        removed: ["notion-legacy-search"],
      },
      pendingToolListHash: "3d911234567890abcdef1234567890abcdef1234567890abcdef12345678b04a",
    });

    const listedHtml = renderToStaticMarkup(
      <ToolsChangedPanel
        connector={changed}
        organization="Acme Corp"
        sourceRule="listed"
        accepting={false}
        dismissing={false}
        onAccept={noop}
        onDismiss={noop}
      />,
    );
    const listedText = unescapeHtml(listedHtml);
    expect(listedHtml).toContain('data-testid="tools-changed-listed-pause"');
    expect(listedText).toContain("Paused on new tasks");
    expect(listedText).toContain("Only your list");
    expect(listedText).toContain("sha256 8a4f…c21e → sha256 3d91…b04a");
    expect(listedHtml).toContain('data-tool-diff="added"');
    expect(listedHtml).toContain('data-tool-name="notion-create-comment"');
    expect(listedHtml).toContain('data-tool-diff="changed"');
    expect(listedHtml).toContain('data-tool-name="notion-fetch"');
    expect(listedHtml).toContain('data-tool-diff="removed"');
    expect(listedHtml).toContain('data-tool-name="notion-legacy-search"');
    expect(listedHtml).toContain('data-action="accept-tool-changes"');
    expect(listedHtml).toContain('data-action="dismiss-tool-changes"');

    const anyHtml = renderToStaticMarkup(
      <ToolsChangedPanel
        connector={changed}
        organization="Acme Corp"
        sourceRule="any"
        accepting={false}
        dismissing={false}
        onAccept={noop}
        onDismiss={noop}
      />,
    );
    expect(anyHtml).toContain('data-testid="tools-changed-any-warn"');
    expect(anyHtml).not.toContain('data-testid="tools-changed-listed-pause"');
  });
});
