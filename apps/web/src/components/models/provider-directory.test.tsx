import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import {
  PROVIDER_CATALOG,
  filterProviderCatalog,
  providerCatalogEntry,
  providerSlugForHost,
  suggestProviderName,
} from "./provider-catalog";
import { ProviderDirectory } from "./provider-directory";

const noop = () => undefined;

describe("Organization › Models provider directory", () => {
  it("lists all 14 curated AI providers with bundled local SVG marks and Claude Code Subscription featured first", () => {
    expect(PROVIDER_CATALOG).toHaveLength(14);
    expect(PROVIDER_CATALOG[0]?.slug).toBe("claude-subscription");
    expect(PROVIDER_CATALOG[0]?.featured).toBe(true);

    const html = renderToStaticMarkup(
      <ProviderDirectory
        connectedHosts={["api.openai.com", "generativelanguage.googleapis.com"]}
        claudeSubscriptionsCount={2}
        selectedSlug="openai"
        onPickProvider={noop}
        onConnectClaude={noop}
        initialExpanded
      />,
    );

    // Zero third-party image requests: every provider uses a bundled local inline SVG icon.
    expect(html).not.toContain("<img");
    for (const entry of PROVIDER_CATALOG) {
      expect(html).toContain(`data-provider-card="${entry.slug}"`);
      expect(html).toContain(`data-provider-icon="${entry.slug}"`);
    }
    expect(html).toContain('data-testid="provider-connected-badge-claude-subscription"');
    expect(html).toContain('data-testid="provider-connected-badge-openai"');
    expect(html).toContain('data-testid="provider-connected-badge-google-gemini"');
    expect(html).toContain('data-provider-card="openai"');
    expect(html).toContain('data-selected="true"');
  });

  it("maps known provider hosts including Azure wildcard suffixes and Ollama to bundled logos", () => {
    expect(providerSlugForHost("api.anthropic.com")).toBe("anthropic");
    expect(providerSlugForHost("api.openai.com")).toBe("openai");
    expect(providerSlugForHost("generativelanguage.googleapis.com")).toBe("google-gemini");
    expect(providerSlugForHost("openrouter.ai")).toBe("openrouter");
    expect(providerSlugForHost("api.x.ai")).toBe("xai");
    expect(providerSlugForHost("api.deepseek.com")).toBe("deepseek");
    expect(providerSlugForHost("api.mistral.ai")).toBe("mistral");
    expect(providerSlugForHost("api.groq.com")).toBe("groq");
    expect(providerSlugForHost("api.together.xyz")).toBe("together");
    expect(providerSlugForHost("api.fireworks.ai")).toBe("fireworks");
    expect(providerSlugForHost("my-team.openai.azure.com")).toBe("azure-openai");
    expect(providerSlugForHost("localhost:11434")).toBe("ollama");
    expect(providerSlugForHost("llm.internal.example")).toBeNull();
  });

  it("filters by category and search keywords and disambiguates suggested provider names", () => {
    const resolveText = (key: Parameters<typeof t>[0]) => t(key);

    const subs = filterProviderCatalog(PROVIDER_CATALOG, { query: "", category: "subscriptions", resolveText });
    expect(subs.map((entry) => entry.slug)).toEqual(["claude-subscription"]);

    const gemini = filterProviderCatalog(PROVIDER_CATALOG, { query: "gemini", category: "all", resolveText });
    expect(gemini.map((entry) => entry.slug)).toEqual(["google-gemini"]);

    const grok = filterProviderCatalog(PROVIDER_CATALOG, { query: "grok", category: "frontier", resolveText });
    expect(grok.map((entry) => entry.slug)).toEqual(["xai"]);

    expect(suggestProviderName("openai", [])).toBe("openai");
    expect(suggestProviderName("openai", ["OpenAI"])).toBe("openai-2");
    expect(suggestProviderName("openai", ["openai", "openai-2"])).toBe("openai-3");
    expect(providerCatalogEntry("google-gemini")?.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
  });
});
