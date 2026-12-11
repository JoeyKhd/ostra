import type { MessageKey } from "@/lib/messages";
import type { RouterInputs } from "@/lib/trpc";

type ApiFormat = RouterInputs["providers"]["create"]["apiFormat"];

export type ProviderCatalogCategory = "subscriptions" | "frontier" | "open-weight" | "cloud-local";
export type ProviderFilterCategory = "all" | ProviderCatalogCategory;

export const PROVIDER_FILTER_CATEGORIES: readonly ProviderFilterCategory[] = [
  "all",
  "subscriptions",
  "frontier",
  "open-weight",
  "cloud-local",
];

export const PROVIDER_DIRECTORY_INITIAL_SHOWN = 9;

export const PROVIDER_CATALOG_SLUGS = [
  "claude-subscription",
  "anthropic",
  "openai",
  "google-gemini",
  "openrouter",
  "xai",
  "deepseek",
  "mistral",
  "groq",
  "together",
  "fireworks",
  "azure-openai",
  "ollama",
  "custom",
] as const;

export type ProviderCatalogSlug = (typeof PROVIDER_CATALOG_SLUGS)[number];

export type ProviderCatalogEntry = {
  readonly slug: ProviderCatalogSlug;
  readonly kind: "claude-subscription" | "api-key";
  readonly featured: boolean;
  readonly category: ProviderCatalogCategory;
  readonly titleKey: MessageKey;
  readonly summaryKey: MessageKey;
  readonly authBadgeKey: MessageKey;
  readonly defaultName: string;
  readonly baseUrl: string;
  readonly urlPlaceholder: string;
  readonly tokenPlaceholder: string;
  readonly apiFormat: ApiFormat | null;
  /** Exact or suffix hostnames matched against connected providers. */
  readonly hosts: readonly string[];
  /** Keywords used by the directory search box. */
  readonly keywords: readonly string[];
};

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    slug: "claude-subscription",
    kind: "claude-subscription",
    featured: true,
    category: "subscriptions",
    titleKey: "models.directory.items.claudeSubscription.title",
    summaryKey: "models.directory.items.claudeSubscription.summary",
    authBadgeKey: "models.directory.auth.oauthSetupToken",
    defaultName: "claude",
    baseUrl: "https://api.anthropic.com",
    urlPlaceholder: "https://api.anthropic.com",
    tokenPlaceholder: "sk-ant-oat01-…",
    apiFormat: "anthropic-messages",
    hosts: [],
    keywords: ["claude", "anthropic", "subscription", "oauth", "max", "pro", "team", "setup-token"],
  },
  {
    slug: "anthropic",
    kind: "api-key",
    featured: false,
    category: "frontier",
    titleKey: "models.directory.items.anthropic.title",
    summaryKey: "models.directory.items.anthropic.summary",
    authBadgeKey: "models.directory.auth.anthropicKey",
    defaultName: "anthropic",
    baseUrl: "https://api.anthropic.com",
    urlPlaceholder: "https://api.anthropic.com",
    tokenPlaceholder: "sk-ant-api03-…",
    apiFormat: "anthropic-messages",
    hosts: ["api.anthropic.com"],
    keywords: ["anthropic", "claude", "opus", "sonnet", "haiku", "messages"],
  },
  {
    slug: "openai",
    kind: "api-key",
    featured: false,
    category: "frontier",
    titleKey: "models.directory.items.openai.title",
    summaryKey: "models.directory.items.openai.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "openai",
    baseUrl: "https://api.openai.com/v1",
    urlPlaceholder: "https://api.openai.com/v1",
    tokenPlaceholder: "sk-proj-…",
    apiFormat: "openai-compatible",
    hosts: ["api.openai.com"],
    keywords: ["openai", "gpt", "codex", "o3", "o4", "chatgpt"],
  },
  {
    slug: "google-gemini",
    kind: "api-key",
    featured: false,
    category: "frontier",
    titleKey: "models.directory.items.googleGemini.title",
    summaryKey: "models.directory.items.googleGemini.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    urlPlaceholder: "https://generativelanguage.googleapis.com/v1beta/openai",
    tokenPlaceholder: "AIzaSy…",
    apiFormat: "openai-compatible",
    hosts: ["generativelanguage.googleapis.com"],
    keywords: ["google", "gemini", "ai studio", "flash", "pro"],
  },
  {
    slug: "openrouter",
    kind: "api-key",
    featured: false,
    category: "frontier",
    titleKey: "models.directory.items.openrouter.title",
    summaryKey: "models.directory.items.openrouter.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    urlPlaceholder: "https://openrouter.ai/api/v1",
    tokenPlaceholder: "sk-or-v1-…",
    apiFormat: "openai-compatible",
    hosts: ["openrouter.ai"],
    keywords: ["openrouter", "router", "multi-model", "aggregator"],
  },
  {
    slug: "xai",
    kind: "api-key",
    featured: false,
    category: "frontier",
    titleKey: "models.directory.items.xai.title",
    summaryKey: "models.directory.items.xai.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "xai",
    baseUrl: "https://api.x.ai/v1",
    urlPlaceholder: "https://api.x.ai/v1",
    tokenPlaceholder: "xai-…",
    apiFormat: "openai-compatible",
    hosts: ["api.x.ai"],
    keywords: ["xai", "grok", "x.ai"],
  },
  {
    slug: "deepseek",
    kind: "api-key",
    featured: false,
    category: "open-weight",
    titleKey: "models.directory.items.deepseek.title",
    summaryKey: "models.directory.items.deepseek.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "deepseek",
    baseUrl: "https://api.deepseek.com/v1",
    urlPlaceholder: "https://api.deepseek.com/v1",
    tokenPlaceholder: "sk-…",
    apiFormat: "openai-compatible",
    hosts: ["api.deepseek.com"],
    keywords: ["deepseek", "r1", "v3", "reasoning", "open-weight"],
  },
  {
    slug: "mistral",
    kind: "api-key",
    featured: false,
    category: "open-weight",
    titleKey: "models.directory.items.mistral.title",
    summaryKey: "models.directory.items.mistral.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "mistral",
    baseUrl: "https://api.mistral.ai/v1",
    urlPlaceholder: "https://api.mistral.ai/v1",
    tokenPlaceholder: "…",
    apiFormat: "openai-compatible",
    hosts: ["api.mistral.ai"],
    keywords: ["mistral", "codestral", "devstral", "eu"],
  },
  {
    slug: "groq",
    kind: "api-key",
    featured: false,
    category: "open-weight",
    titleKey: "models.directory.items.groq.title",
    summaryKey: "models.directory.items.groq.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    urlPlaceholder: "https://api.groq.com/openai/v1",
    tokenPlaceholder: "gsk_…",
    apiFormat: "openai-compatible",
    hosts: ["api.groq.com"],
    keywords: ["groq", "lpu", "fast", "llama", "qwen", "kimi"],
  },
  {
    slug: "together",
    kind: "api-key",
    featured: false,
    category: "open-weight",
    titleKey: "models.directory.items.together.title",
    summaryKey: "models.directory.items.together.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "together",
    baseUrl: "https://api.together.xyz/v1",
    urlPlaceholder: "https://api.together.xyz/v1",
    tokenPlaceholder: "…",
    apiFormat: "openai-compatible",
    hosts: ["api.together.xyz"],
    keywords: ["together", "together.ai", "qwen", "llama", "open-weight"],
  },
  {
    slug: "fireworks",
    kind: "api-key",
    featured: false,
    category: "open-weight",
    titleKey: "models.directory.items.fireworks.title",
    summaryKey: "models.directory.items.fireworks.summary",
    authBadgeKey: "models.directory.auth.apiKey",
    defaultName: "fireworks",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    urlPlaceholder: "https://api.fireworks.ai/inference/v1",
    tokenPlaceholder: "fw_…",
    apiFormat: "openai-compatible",
    hosts: ["api.fireworks.ai"],
    keywords: ["fireworks", "serverless", "open-weight"],
  },
  {
    slug: "azure-openai",
    kind: "api-key",
    featured: false,
    category: "cloud-local",
    titleKey: "models.directory.items.azureOpenai.title",
    summaryKey: "models.directory.items.azureOpenai.summary",
    authBadgeKey: "models.directory.auth.endpointKey",
    defaultName: "azure-openai",
    baseUrl: "",
    urlPlaceholder: "https://your-resource.openai.azure.com/openai/v1",
    tokenPlaceholder: "…",
    apiFormat: "openai-compatible",
    hosts: [".openai.azure.com", ".services.ai.azure.com"],
    keywords: ["azure", "microsoft", "foundry", "bedrock", "litellm", "gateway", "cloudflare"],
  },
  {
    slug: "ollama",
    kind: "api-key",
    featured: false,
    category: "cloud-local",
    titleKey: "models.directory.items.ollama.title",
    summaryKey: "models.directory.items.ollama.summary",
    authBadgeKey: "models.directory.auth.local",
    defaultName: "ollama",
    baseUrl: "http://localhost:11434/v1",
    urlPlaceholder: "http://localhost:11434/v1",
    tokenPlaceholder: "ollama",
    apiFormat: "openai-compatible",
    hosts: ["localhost:11434", "127.0.0.1:11434", "host.docker.internal:11434"],
    keywords: ["ollama", "local", "vllm", "lmstudio", "self-hosted"],
  },
  {
    slug: "custom",
    kind: "api-key",
    featured: false,
    category: "cloud-local",
    titleKey: "models.directory.items.custom.title",
    summaryKey: "models.directory.items.custom.summary",
    authBadgeKey: "models.directory.auth.custom",
    defaultName: "",
    baseUrl: "",
    urlPlaceholder: "https://api.example.com/v1",
    tokenPlaceholder: "…",
    apiFormat: null,
    hosts: [],
    keywords: ["custom", "proxy", "litellm", "openai-compatible", "anthropic"],
  },
];

export const providerCatalogEntry = (slug: ProviderCatalogSlug): ProviderCatalogEntry | undefined =>
  PROVIDER_CATALOG.find((entry) => entry.slug === slug);

/** Maps a provider host (e.g. `api.openai.com`, `foo.openai.azure.com`) to its bundled catalog slug. */
export const providerSlugForHost = (host: string): ProviderCatalogSlug | null => {
  const normalized = host.trim().toLowerCase();
  if (normalized === "") return null;
  for (const entry of PROVIDER_CATALOG) {
    for (const pattern of entry.hosts) {
      if (pattern.startsWith(".")) {
        if (normalized.endsWith(pattern)) return entry.slug;
      } else if (normalized === pattern) {
        return entry.slug;
      }
    }
  }
  return null;
};

/** Returns a unique suggested provider name (`openai`, `openai-2`, ...). */
export const suggestProviderName = (base: string, existingNames: readonly string[]): string => {
  const clean = base.trim();
  if (clean === "") return "";
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  if (!taken.has(clean.toLowerCase())) return clean;
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${clean}-${String(suffix)}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return clean;
};

export const filterProviderCatalog = (
  entries: readonly ProviderCatalogEntry[],
  input: { readonly query: string; readonly category: ProviderFilterCategory; readonly resolveText: (key: MessageKey) => string },
): readonly ProviderCatalogEntry[] => {
  const needle = input.query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (input.category !== "all" && entry.category !== input.category) return false;
    if (needle === "") return true;
    const haystack = [
      input.resolveText(entry.titleKey),
      input.resolveText(entry.summaryKey),
      entry.defaultName,
      entry.baseUrl,
      ...entry.keywords,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
};
