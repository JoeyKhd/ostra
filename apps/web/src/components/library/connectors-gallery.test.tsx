import { CONNECTOR_GALLERY, GALLERY_CONNECTOR_SLUGS } from "@ostra/domain";
import { libraryItemIdSchema, memberIdSchema, projectIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import { ConnectGenericForm, ConnectGoogleDocsForm, ConnectNotionForm } from "./connect-connector-sheet";
import { CONNECTOR_ICON_KEYS, ConnectorIcon, ConnectorMark, CustomMonogramTile, monogramFor } from "./connector-icons";
import { ConnectorsGalleryView, ConnectorsPropertiesPanel } from "./connectors-gallery";
import {
  connectorAuthSummary,
  filterGalleryConnectors,
  isFeaturedConnector,
  parseServiceAccountClientPreview,
} from "./connectors-model";
import type { CatalogEntry, ConnectorItem, ConnectorProjectOption } from "./connectors-model";
import { libraryTabs, tabOf } from "./library-model";

// Milestone 16, ticket 11 (F-173/c1, c2, c5; F-174/c3; F-175/c5; F-176/c1, c2; F-177/c1, c4):
// Bundled local SVG logos (zero third-party image requests, ADR 0021), Connectors gallery tab first,
// custom MCP local monograms, org-admin vs member suggestion view, and Notion / Google Docs /
// generic OAuth Connect sheets.

const noop = () => undefined;

const makeCatalog = (counts: Readonly<Record<string, number>> = {}): readonly CatalogEntry[] =>
  CONNECTOR_GALLERY.map((entry) => ({
    ...entry,
    connectedCount: counts[entry.slug] ?? 0,
  }));

const projectA: ConnectorProjectOption = { id: projectIdSchema.parse("0196f1a0-0000-7000-8000-000000000001"), name: "calculator" };
const projectB: ConnectorProjectOption = { id: projectIdSchema.parse("0196f1a0-0000-7000-8000-000000000002"), name: "billing-platform" };

const makeInstalled = (overrides: Partial<ConnectorItem> = {}): ConnectorItem => ({
  itemId: libraryItemIdSchema.parse("0196f1a0-0000-7000-8000-000000000101"),
  name: "Notion — Acme",
  gallerySlug: "notion",
  iconKey: "notion",
  sourceKind: "gallery",
  remoteUrl: "https://mcp.notion.com/mcp",
  authMode: "oauth",
  healthState: "active",
  projectScope: "selected",
  projects: [{ projectId: projectIdSchema.parse(projectA.id), name: projectA.name }],
  everyProfile: false,
  profiles: [],
  readOnly: true,
  writeEnabled: false,
  externalIdentity: {
    workspaceId: "ws_1",
    workspaceName: "Acme Engineering Workspace",
    botId: "bot_1",
    botName: "ostra-bot",
    accountLabel: "ostra-bot@acme.dev",
    serviceAccountEmail: null,
    projectId: null,
  },
  oauth: null,
  toolNames: ["notion-search", "notion-fetch"],
  toolListHash: "8a4f0000c21e",
  pendingToolDiff: null,
  pendingToolListHash: null,
  lastHealthCheckAt: Date.UTC(2026, 11, 11, 13, 0),
  lastErrorCode: null,
  installedBy: { memberId: memberIdSchema.parse("0196f1a0-0000-7000-8000-000000000090"), name: "Alex Kim" },
  installedAt: Date.UTC(2026, 11, 11, 10, 0),
  ...overrides,
});

const SAMPLE_SA_JSON = JSON.stringify({
  type: "service_account",
  project_id: "acme-prod",
  private_key_id: "key-1",
  private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQCtest\n-----END PRIVATE KEY-----\n",
  client_email: "ostra-docs@acme-prod.iam.gserviceaccount.com",
  client_id: "1234567890",
  token_uri: "https://oauth2.googleapis.com/token",
});

const unescapeHtml = (html: string): string => html.replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replaceAll("&quot;", '"');

describe("Connectors gallery & local SVG marks (F-173)", () => {
  it("F-173/c1: Connectors tab is first by default with all 26 curated connectors, Notion and Google Docs featured first, and category/search filtering", () => {
    expect(libraryTabs[0]).toBe("connectors");
    expect(tabOf(null)).toBe("connectors");
    expect(CONNECTOR_GALLERY).toHaveLength(26);
    expect(CONNECTOR_GALLERY[0].slug).toBe("notion");
    expect(CONNECTOR_GALLERY[1].slug).toBe("google-docs");
    expect(CONNECTOR_GALLERY[2].slug).toBe("google-drive");
    expect(isFeaturedConnector("notion")).toBe(true);
    expect(isFeaturedConnector("google-docs")).toBe(true);
    expect(isFeaturedConnector("google-drive")).toBe(true);
    expect(isFeaturedConnector("sentry")).toBe(false);

    const catalog = makeCatalog({ notion: 2, "google-docs": 1 });
    expect(filterGalleryConnectors(catalog, { query: "", category: "docs" }).map((c) => c.slug)).toEqual([
      "notion",
      "google-docs",
      "google-drive",
      "box",
      "context7",
    ]);
    expect(filterGalleryConnectors(catalog, { query: "", category: "search" }).map((c) => c.slug)).toEqual(["exa", "tavily"]);
    expect(filterGalleryConnectors(catalog, { query: "postgres", category: "all" }).map((c) => c.slug)).toEqual(["neon"]);
    expect(filterGalleryConnectors(catalog, { query: "sentry", category: "observability" }).map((c) => c.slug)).toEqual(["sentry"]);

    const html = renderToStaticMarkup(
      <ConnectorsGalleryView
        connectors={catalog}
        installed={[makeInstalled()]}
        admin
        initialExpanded
        onConnect={noop}
        onSuggest={noop}
      />,
    );
    expect(html).toContain('data-connector-card="notion"');
    expect(html).toContain('data-connector-card="google-docs"');
    expect(html).toContain('data-connector-card="google-drive"');
    expect(html).toContain('data-connector-card="context7"');
    expect(html).toContain('data-connector-card="exa"');
    expect(html).toContain('data-connector-card="tavily"');
    expect(html).toContain(t("library.connectors.connectedCount", { n: 2 }));
    expect(html).toContain(t("library.connectors.addAnother"));
    expect(html).toContain(t("library.connectors.connect"));
    expect(connectorAuthSummary(CONNECTOR_GALLERY[0])).toBe(t("library.connectors.auth.oauthToken"));
  });

  it("F-173/c2: all 26 curated connectors render bundled local inline SVGs and custom servers render local monograms with zero remote image URLs", () => {
    expect(CONNECTOR_ICON_KEYS).toEqual(GALLERY_CONNECTOR_SLUGS);
    expect(CONNECTOR_ICON_KEYS).toHaveLength(26);

    for (const slug of GALLERY_CONNECTOR_SLUGS) {
      const iconHtml = renderToStaticMarkup(<ConnectorIcon slug={slug} />);
      expect(iconHtml).toContain(`data-connector-icon="${slug}"`);
      expect(iconHtml).toContain("<svg");
      expect(iconHtml).not.toContain("<img");
      expect(iconHtml).not.toMatch(/https?:\/\//i);
    }

    expect(monogramFor("incidents")).toBe("IN");
    expect(monogramFor("crm-internal")).toBe("CR");
    expect(monogramFor("billing-rpc")).toBe("BI");

    const customHtml = renderToStaticMarkup(
      <>
        <CustomMonogramTile name="incidents" />
        <ConnectorMark gallerySlug={null} name="crm-internal" />
        <ConnectorsPropertiesPanel
          items={[
            makeInstalled({ name: "Notion — Acme" }),
            makeInstalled({
              itemId: libraryItemIdSchema.parse("0196f1a0-0000-7000-8000-000000000102"),
              name: "incidents",
              gallerySlug: null,
              iconKey: null,
              sourceKind: "registry",
              remoteUrl: "https://mcp.globex.dev/incidents",
              authMode: "custom",
            }),
          ]}
        />
      </>,
    );
    expect(customHtml).toContain('data-monogram-tile="incidents"');
    expect(customHtml).toContain(">IN<");
    expect(customHtml).toContain(">CR<");
    expect(customHtml).toContain(t("library.connectors.monogramNote"));
    expect(customHtml).not.toContain("<img");

    const galleryHtml = renderToStaticMarkup(
      <ConnectorsGalleryView
        connectors={makeCatalog()}
        installed={[]}
        admin
        initialExpanded
        onConnect={noop}
        onSuggest={noop}
      />,
    );
    expect(galleryHtml).not.toContain("<img");
    expect(galleryHtml).not.toMatch(/src="https?:\/\//i);
    expect(galleryHtml).not.toMatch(/url\(["']?https?:\/\//i);
  });

  it("F-173/c5: non-admin members see read-only gallery with Suggest a connector and zero Connect actions", () => {
    const html = renderToStaticMarkup(
      <ConnectorsGalleryView
        connectors={makeCatalog()}
        installed={[makeInstalled()]}
        admin={false}
        onConnect={noop}
        onSuggest={noop}
      />,
    );
    expect(html).toContain('data-testid="connectors-member-bar"');
    expect(html).toContain(t("library.connectors.suggestButton"));
    expect(html).not.toContain('data-action="connect-notion"');
    expect(html).toContain('data-action="suggest-notion"');
  });
});

describe("Connect sheets: Notion, Google Docs and generic OAuth (F-174, F-175, F-176, F-177)", () => {
  it("F-176/c1, F-175/c5: Notion Connect sheet supports custom workspace names, dedicated service-account OAuth guidance, project scoping and read-only default", () => {
    const html = renderToStaticMarkup(
      <ConnectNotionForm
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        cimdAvailable
        projects={[projectA, projectB]}
        initialScope="selected"
        initialProjectIds={[projectA.id]}
        pending={false}
        error={null}
        onCancel={noop}
        onSubmitOAuth={noop}
        onSubmitMcpToken={noop}
        onSubmitRestToken={noop}
      />,
    );
    const text = unescapeHtml(html);
    expect(text).toContain(t("library.connect.title", { name: "Notion" }));
    expect(text).toContain("Notion — Acme");
    expect(text).toContain(t("library.connect.supportsMultipleWorkspaces"));
    expect(text).toContain(t("library.connect.notionServiceAccountTitle"));
    expect(text).toContain(t("library.connect.notionServiceAccountBody"));
    expect(text).toContain(t("library.connect.allProjects"));
    expect(text).toContain(t("library.connect.selectedProjects"));
    expect(text).toContain("calculator");
    expect(text).toContain("billing-platform");
    expect(text).toContain(t("library.connect.readOnlyTitle"));
    expect(html).toContain('data-state="checked"');
    expect(text).toContain(t("library.connect.notionFooterSecret"));
  });

  it("F-176/c2: Notion Connect sheet provides Business/Enterprise static MCP token and internal REST token (ntn_...) tabs with masked inputs", () => {
    const mcpHtml = renderToStaticMarkup(
      <ConnectNotionForm
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        cimdAvailable={false}
        projects={[projectA]}
        initialTab="mcp_token"
        pending={false}
        error={null}
        onCancel={noop}
        onSubmitOAuth={noop}
        onSubmitMcpToken={noop}
        onSubmitRestToken={noop}
      />,
    );
    expect(mcpHtml).toContain('data-testid="notion-mcp-token-input"');
    expect(mcpHtml).toContain('type="password"');
    expect(mcpHtml).toContain(t("library.connect.notionMcpTokenHint"));
    expect(mcpHtml).toContain("https://mcp.notion.com/mcp");

    const restHtml = renderToStaticMarkup(
      <ConnectNotionForm
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        cimdAvailable={false}
        projects={[projectA]}
        initialTab="rest_token"
        pending={false}
        error={null}
        onCancel={noop}
        onSubmitOAuth={noop}
        onSubmitMcpToken={noop}
        onSubmitRestToken={noop}
      />,
    );
    expect(restHtml).toContain('data-testid="notion-rest-token-input"');
    expect(restHtml).toContain('type="password"');
    expect(restHtml).toContain("2026-03-11");
  });

  it("F-177/c1, F-177/c4: Google Docs Connect sheet defaults to direct-shared Service Account JSON (no DWD, read-only default) and includes Workspace Internal OAuth tab", () => {
    expect(parseServiceAccountClientPreview(SAMPLE_SA_JSON)).toEqual({
      ok: true,
      clientEmail: "ostra-docs@acme-prod.iam.gserviceaccount.com",
      projectId: "acme-prod",
    });
    expect(parseServiceAccountClientPreview("not-json")).toEqual({ ok: false, reason: "invalid-json" });

    const saHtml = renderToStaticMarkup(
      <ConnectGoogleDocsForm
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        projects={[projectA]}
        initialTab="service_account"
        initialServiceAccountJson={SAMPLE_SA_JSON}
        initialFileName="acme-ostra-docs-sa.json"
        pending={false}
        error={null}
        onCancel={noop}
        onSubmitServiceAccount={noop}
        onSubmitOAuth={noop}
      />,
    );
    expect(saHtml).toContain(t("library.connect.googleTabSa"));
    expect(saHtml).toContain(t("library.connect.recommended"));
    expect(saHtml).toContain("acme-ostra-docs-sa.json");
    expect(saHtml).toContain("ostra-docs@acme-prod.iam.gserviceaccount.com");
    expect(saHtml).toContain(t("library.connect.googleSaCopyEmail"));
    expect(saHtml).toContain("No Domain-Wide Delegation");
    expect(saHtml).toContain(t("library.connect.readOnlyTitle"));
    // Never renders the private key material into the DOM
    expect(saHtml).not.toContain("BEGIN PRIVATE KEY");

    const oauthHtml = renderToStaticMarkup(
      <ConnectGoogleDocsForm
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        projects={[projectA]}
        initialTab="workspace_oauth"
        pending={false}
        error={null}
        onCancel={noop}
        onSubmitServiceAccount={noop}
        onSubmitOAuth={noop}
      />,
    );
    expect(oauthHtml).toContain("https://ostra.acme.dev/api/oauth/mcp/callback");
    expect(oauthHtml).toContain('data-testid="google-oauth-client-id"');
    expect(oauthHtml).toContain('data-testid="google-oauth-client-secret"');
    expect(oauthHtml).toContain('type="password"');
    expect(oauthHtml).toContain("Audience = Internal");
    expect(oauthHtml).toContain("7 days");
  });

  it("F-174/c3: generic Connect sheet shows URL/region presets, automatic OAuth, and inline DCR-refusal fallback to own OAuth client or API token", () => {
    const neon = makeCatalog().find((entry) => entry.slug === "neon");
    const intercom = makeCatalog().find((entry) => entry.slug === "intercom");
    expect(neon).toBeDefined();
    expect(intercom).toBeDefined();
    if (neon === undefined || intercom === undefined) return;

    const fallbackHtml = renderToStaticMarkup(
      <ConnectGenericForm
        entry={neon}
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        projects={[projectA]}
        manualFallback={{
          reason: "dcr-refused",
          callbackUrl: "https://ostra.acme.dev/api/oauth/mcp/callback",
          issuer: "https://mcp.neon.tech",
        }}
        pending={false}
        error={null}
        onCancel={noop}
        onStartAutoOAuth={noop}
        onStartManualOAuth={noop}
        onConnectBearer={noop}
      />,
    );
    const fallbackText = unescapeHtml(fallbackHtml);
    expect(fallbackHtml).toContain('data-testid="connect-url-preset"');
    expect(fallbackHtml).toContain("mcp.neon.tech/mcp?readonly=true");
    expect(fallbackHtml).toContain('data-testid="dcr-refused-notice"');
    expect(fallbackText).toContain(t("library.connect.dcrRefusedTitle"));
    expect(fallbackText).toContain(t("library.connect.fallbackTabClient"));
    expect(fallbackText).toContain(t("library.connect.fallbackTabToken"));
    expect(fallbackHtml).toContain("https://ostra.acme.dev/api/oauth/mcp/callback");
    expect(fallbackHtml).toContain('data-testid="generic-client-id"');
    expect(fallbackHtml).toContain('data-testid="generic-client-secret"');
    expect(fallbackHtml).toContain('type="password"');
    expect(fallbackText).toContain(t("library.connect.readOnlyPresetActive"));

    const regionHtml = renderToStaticMarkup(
      <ConnectGenericForm
        entry={intercom}
        organization="Acme Corp"
        callbackUrl="https://ostra.acme.dev/api/oauth/mcp/callback"
        projects={[projectA]}
        manualFallback={null}
        pending={false}
        error={null}
        onCancel={noop}
        onStartAutoOAuth={noop}
        onStartManualOAuth={noop}
        onConnectBearer={noop}
      />,
    );
    expect(regionHtml).toContain('data-testid="connect-region-picker"');
    expect(regionHtml).toContain("mcp.intercom.com/mcp");
    expect(regionHtml).toContain("mcp.eu.intercom.com/mcp");
    expect(regionHtml).toContain(t("library.connect.signInWithOAuth", { name: "Intercom" }));
  });
});
