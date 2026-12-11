import { agentItemNameSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import {
  CONNECTOR_GALLERY,
  GALLERY_CONNECTOR_SLUGS,
  galleryConnectorBySlug,
  isGalleryConnectorSlug,
  resolveGalleryConnectorUrl,
  suggestConnectorItemName,
} from "./gallery.ts";

describe("curated 26-connector gallery catalog (F-173, ADR 0079)", () => {
  it("F-173/c1: exposes exactly 26 verified streamable-http connectors with Notion and Google Docs first, Exa and Tavily search connectors, zero remote image URLs, and PayPal excluded", () => {
    expect(CONNECTOR_GALLERY).toHaveLength(26);
    expect(GALLERY_CONNECTOR_SLUGS).toHaveLength(26);
    expect(new Set(CONNECTOR_GALLERY.map((c) => c.slug)).size).toBe(26);

    // Ordering: Notion, Google Docs, Google Drive at the front.
    expect(CONNECTOR_GALLERY[0].slug).toBe("notion");
    expect(CONNECTOR_GALLERY[1].slug).toBe("google-docs");
    expect(CONNECTOR_GALLERY[2].slug).toBe("google-drive");

    // PayPal stays excluded per research/mcp-connectors-gallery.md §5 & §7.
    expect(isGalleryConnectorSlug("paypal")).toBe(false);
    expect(galleryConnectorBySlug("paypal")).toBeNull();
    expect(CONNECTOR_GALLERY.some((c) => c.slug.includes("paypal") || c.title.toLowerCase().includes("paypal"))).toBe(false);

    for (const connector of CONNECTOR_GALLERY) {
      expect(connector.transport).toBe("streamable-http");
      expect(connector.summary.trim().length).toBeGreaterThan(10);
      expect(connector.authModes.length).toBeGreaterThan(0);
      expect(connector.setupNotes.length).toBeGreaterThan(0);
      expect(URL.canParse(connector.defaultUrl)).toBe(true);
      expect(new URL(connector.defaultUrl).protocol).toBe("https:");

      // Zero third-party icon URLs or data URIs anywhere (ADR 0021, Q408).
      expect(connector.iconKey).toBe(connector.slug);
      expect(connector.iconKey).toMatch(/^[a-z0-9-]+$/);
      expect(connector.iconKey).not.toMatch(/https?:|data:|\//i);
      expect(JSON.stringify(connector)).not.toMatch(/\.(?:png|svg|jpe?g|webp|ico)/i);
    }

    // Verified official endpoints & metadata spot checks from gallery §5.
    expect(galleryConnectorBySlug("notion")?.defaultUrl).toBe("https://mcp.notion.com/mcp");
    expect(galleryConnectorBySlug("notion")?.authModes).toEqual(["oauth", "bearer_token", "notion_rest_token"]);
    expect(galleryConnectorBySlug("google-docs")?.defaultUrl).toBe("https://docsmcp.googleapis.com/mcp/v1self");
    expect(galleryConnectorBySlug("google-docs")?.authModes).toEqual(["google_service_account", "oauth"]);
    expect(galleryConnectorBySlug("google-docs")?.companionSlug).toBe("google-drive");
    expect(galleryConnectorBySlug("google-drive")?.defaultUrl).toBe("https://drivemcp.googleapis.com/mcp/v1self");
    expect(galleryConnectorBySlug("atlassian")?.authModes).toContain("oauth_client_credentials");
    expect(galleryConnectorBySlug("github")?.defaultUrl).toBe("https://api.githubcopilot.com/mcp/");
    expect(galleryConnectorBySlug("exa")?.category).toBe("search");
    expect(galleryConnectorBySlug("exa")?.defaultUrl).toContain("get_code_context_exa");
    expect(galleryConnectorBySlug("exa")?.bearerHeader).toEqual({ name: "x-api-key", prefix: "" });
    expect(galleryConnectorBySlug("exa")?.defaultReadOnly).toBe(true);
    expect(galleryConnectorBySlug("tavily")?.category).toBe("search");
    expect(galleryConnectorBySlug("tavily")?.defaultUrl).toBe("https://mcp.tavily.com/mcp");
    expect(galleryConnectorBySlug("tavily")?.bearerHeader).toEqual({ name: "Authorization", prefix: "Bearer " });
    expect(galleryConnectorBySlug("tavily")?.defaultReadOnly).toBe(true);
  });

  it("F-173/c3: resolves regional endpoints, read-only URL presets and path/query parameters cleanly", () => {
    const linear = galleryConnectorBySlug("linear");
    const honeycomb = galleryConnectorBySlug("honeycomb");
    const pagerduty = galleryConnectorBySlug("pagerduty");
    const sentry = galleryConnectorBySlug("sentry");
    const supabase = galleryConnectorBySlug("supabase");
    const neon = galleryConnectorBySlug("neon");
    const atlassian = galleryConnectorBySlug("atlassian");
    const intercom = galleryConnectorBySlug("intercom");
    const webflow = galleryConnectorBySlug("webflow");

    expect(linear).not.toBeNull();
    expect(honeycomb).not.toBeNull();
    expect(pagerduty).not.toBeNull();
    expect(sentry).not.toBeNull();
    expect(supabase).not.toBeNull();
    expect(neon).not.toBeNull();
    expect(atlassian).not.toBeNull();
    expect(intercom).not.toBeNull();
    expect(webflow).not.toBeNull();

    if (!linear || !honeycomb || !pagerduty || !sentry || !supabase || !neon || !atlassian || !intercom || !webflow) {
      return;
    }

    expect(resolveGalleryConnectorUrl(linear, { urlOptionId: "readonly" })).toBe("https://mcp.linear.app/mcp/readonly");
    expect(resolveGalleryConnectorUrl(honeycomb, { regionId: "eu" })).toBe("https://mcp.eu1.honeycomb.io/mcp");
    expect(resolveGalleryConnectorUrl(intercom, { regionId: "eu" })).toBe("https://mcp.eu.intercom.com/mcp");
    expect(resolveGalleryConnectorUrl(webflow, { regionId: "eu" })).toBe("https://mcp.eu.webflow.com/mcp");
    expect(resolveGalleryConnectorUrl(pagerduty, { regionId: "eu", urlOptionId: "readonly" })).toBe(
      "https://mcp.eu.pagerduty.com/mcp?tool_groups=read-only-tools",
    );
    expect(resolveGalleryConnectorUrl(atlassian, { urlOptionId: "flat" })).toBe("https://mcp.atlassian.com/v2/mcp?tools=all");
    expect(
      resolveGalleryConnectorUrl(sentry, { params: { organizationSlug: "acme", projectSlug: "web-app" } }),
    ).toBe("https://mcp.sentry.dev/mcp/acme/web-app");
    expect(
      resolveGalleryConnectorUrl(supabase, { params: { project_ref: "proj123", read_only: "true", features: "database,docs" } }),
    ).toBe("https://mcp.supabase.com/mcp?project_ref=proj123&read_only=true&features=database%2Cdocs");
    expect(
      resolveGalleryConnectorUrl(neon, { params: { readonly: "true", secrets: "none", roleName: "ro_agent" } }),
    ).toBe("https://mcp.neon.tech/mcp?readonly=true&roleName=ro_agent&secrets=none");
  });

  it("F-173/c4: supports several uniquely named connections of the same gallery connector per org", () => {
    const acme = suggestConnectorItemName("notion", [], "Acme");
    const globex = suggestConnectorItemName("notion", [acme], "Globex");
    const duplicate = suggestConnectorItemName("notion", [acme, globex], "Acme");
    const plainFirst = suggestConnectorItemName("google-docs", []);
    const plainSecond = suggestConnectorItemName("google-docs", [plainFirst]);

    expect(acme).toBe("notion-acme");
    expect(globex).toBe("notion-globex");
    expect(duplicate).toBe("notion-acme-2");
    expect(plainFirst).toBe("google-docs");
    expect(plainSecond).toBe("google-docs-2");

    for (const name of [acme, globex, duplicate, plainFirst, plainSecond]) {
      expect(agentItemNameSchema.safeParse(name).success).toBe(true);
    }

    // Long accented labels still stay within agentItemNameSchema's 64-char limit.
    const longName = suggestConnectorItemName("notion", [], "Spécial Client Organization With A Very Long Name That Exceeds Sixty Four Characters");
    expect(longName.length).toBeLessThanOrEqual(64);
    expect(agentItemNameSchema.safeParse(longName).success).toBe(true);
  });

  it("F-176/c4: marks Notion and Google Docs defaultReadOnly = true (Q404) while leaving other write connectors to ADR 0069 defaults", () => {
    expect(galleryConnectorBySlug("notion")?.defaultReadOnly).toBe(true);
    expect(galleryConnectorBySlug("google-docs")?.defaultReadOnly).toBe(true);
    expect(galleryConnectorBySlug("context7")?.defaultReadOnly).toBe(true);
    expect(galleryConnectorBySlug("exa")?.defaultReadOnly).toBe(true);
    expect(galleryConnectorBySlug("tavily")?.defaultReadOnly).toBe(true);
    expect(galleryConnectorBySlug("linear")?.defaultReadOnly).toBe(false);
    expect(galleryConnectorBySlug("github")?.defaultReadOnly).toBe(false);
  });
});
