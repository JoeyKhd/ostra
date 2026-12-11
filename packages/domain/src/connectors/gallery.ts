import { agentItemNameSchema } from "@ostra/protocol";
import { z } from "zod";

// Milestone 16 (F-173, F-176, F-177, ADR 0079, research/mcp-connectors-gallery.md §5):
// Curated catalog of the 26 verified hosted `streamable-http` remote MCP connectors, ordered with
// Notion and Google Docs (+ Google Drive) first, including Exa and Tavily web & code search. PayPal
// stays excluded until its documented `/http` path and live `/mcp` path agree (`gallery §5`, `§7`).
// Every logo is referenced strictly by its local `iconKey` matching a bundled SVG in `apps/web` —
// zero third-party image URLs anywhere in the catalog (ADR 0021, Q408).

/** Categories shown in the Connectors gallery filter. */
export const CONNECTOR_CATEGORIES = ["docs", "search", "issues", "code", "observability", "cloud", "commerce"] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

/** Authentication modes supported across the curated gallery. */
export const CONNECTOR_AUTH_MODES = [
  "oauth",
  "bearer_token",
  "google_service_account",
  "notion_rest_token",
  "oauth_client_credentials",
] as const;
export type ConnectorAuthMode = (typeof CONNECTOR_AUTH_MODES)[number];

/** Built-in adapter-backed Streamable HTTP MCP endpoints served by core. */
export type BuiltinConnectorMcpKind = "google-docs" | "notion-rest";

/** A regional endpoint choice (e.g. US vs EU) for a gallery connector. */
export type ConnectorRegionOption = {
  readonly id: string;
  readonly label: string;
  readonly url: string;
};

/** A named URL variant or preset (e.g. Linear `/readonly`, Google `/mcp/v1self`, Atlassian `?tools=all`). */
export type ConnectorUrlOption = {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly readOnly?: boolean;
};

/** An optional path or query parameter an admin can fill when connecting (e.g. Sentry org/project, Supabase `project_ref`). */
export type ConnectorUrlParam = {
  readonly key: string;
  readonly label: string;
  readonly placement: "path" | "query";
  readonly placeholder?: string;
  readonly defaultValue?: string;
  readonly optional: boolean;
};

/** Verified OAuth discovery and registration hints from `gallery §5`. */
export type ConnectorOAuthHints = {
  readonly cimd: boolean;
  readonly dcr: boolean;
  readonly preregisteredOnly?: boolean;
  readonly defaultScopes?: readonly string[];
  readonly writeScopes?: readonly string[];
  readonly extraAuthParams?: Readonly<Record<string, string>>;
  readonly resourceUri?: string;
};

/** Every curated connector's slug, in display order: Notion and Google Docs (+ Google Drive) first. */
export const GALLERY_CONNECTOR_SLUGS = [
  "notion",
  "google-docs",
  "google-drive",
  "linear",
  "atlassian",
  "asana",
  "monday",
  "github",
  "figma",
  "sentry",
  "posthog",
  "honeycomb",
  "pagerduty",
  "vercel",
  "cloudflare",
  "supabase",
  "neon",
  "stripe",
  "square",
  "intercom",
  "hubspot",
  "box",
  "webflow",
  "context7",
  "exa",
  "tavily",
] as const;

export type GalleryConnectorSlug = (typeof GALLERY_CONNECTOR_SLUGS)[number];

/** One entry in ostra's curated Connectors gallery. Zero third-party icon URLs (ADR 0021). */
export type GalleryConnector = {
  readonly slug: GalleryConnectorSlug;
  readonly title: string;
  readonly category: ConnectorCategory;
  readonly summary: string;
  /** Local bundled SVG mark identifier (never a URL or `data:` URI; ADR 0021). */
  readonly iconKey: GalleryConnectorSlug;
  readonly transport: "streamable-http";
  readonly defaultUrl: string;
  readonly regions?: readonly ConnectorRegionOption[];
  readonly urlOptions?: readonly ConnectorUrlOption[];
  readonly urlParams?: readonly ConnectorUrlParam[];
  readonly authModes: readonly ConnectorAuthMode[];
  /** Custom HTTP header name and prefix for static API-key / bearer auth (defaults to `Authorization: Bearer `). */
  readonly bearerHeader?: { readonly name: string; readonly prefix: string };
  readonly oauthHints?: ConnectorOAuthHints;
  /** Whether a new connection starts read-only (`writeEnabled: false`, Q404). */
  readonly defaultReadOnly: boolean;
  /** Whether links to this service are recognized for `.ostra/docs/` pre-fetch (F-178). */
  readonly supportsLinkedDocs: boolean;
  /** Core built-in MCP surface backing this connector when selected. */
  readonly builtinMcpKind?: BuiltinConnectorMcpKind;
  /** Recommended companion connector in the gallery (e.g. Google Drive beside Google Docs). */
  readonly companionSlug?: GalleryConnectorSlug;
  /** Plain-English setup guidance surfaced in the Connect sheet. */
  readonly setupNotes: readonly string[];
};

const GOOGLE_DOCS_READ_SCOPES = [
  "https://www.googleapis.com/auth/documents.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
] as const;

const GOOGLE_DOCS_WRITE_SCOPES = [
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive",
] as const;

const GOOGLE_DRIVE_READ_SCOPES = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/drive.file",
] as const;

const GOOGLE_DRIVE_WRITE_SCOPES = ["https://www.googleapis.com/auth/drive"] as const;

const GOOGLE_OFFLINE_PARAMS = {
  access_type: "offline",
  prompt: "consent",
} as const;

/**
 * The 24 verified hosted `streamable-http` remote MCP connectors (`research/mcp-connectors-gallery.md` §5),
 * with Notion and Google Docs (+ Google Drive) at the front. PayPal is excluded until its documented
 * `/http` path and live `/mcp` path agree (`gallery §5`, `§7`).
 */
export const CONNECTOR_GALLERY = [
  {
    slug: "notion",
    title: "Notion",
    category: "docs",
    summary: "Search and read Notion pages, databases and comments, and pre-fetch linked pages into tasks.",
    iconKey: "notion",
    transport: "streamable-http",
    defaultUrl: "https://mcp.notion.com/mcp",
    authModes: ["oauth", "bearer_token", "notion_rest_token"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: true,
    supportsLinkedDocs: true,
    builtinMcpKind: "notion-rest",
    setupNotes: [
      "Authorize with a dedicated Notion service account rather than a personal seat so access stays shared and scoped.",
      "Business and Enterprise workspace owners can paste a static MCP token for zero-OAuth setup.",
      "Optional internal REST tokens (ntn_...) run through ostra's built-in Notion REST MCP surface (Notion-Version 2026-03-11).",
    ],
  },
  {
    slug: "google-docs",
    title: "Google Docs",
    category: "docs",
    summary: "Search, read multi-tab Google Docs and comments, and pre-fetch linked Docs into tasks.",
    iconKey: "google-docs",
    transport: "streamable-http",
    defaultUrl: "https://docsmcp.googleapis.com/mcp/v1self",
    urlOptions: [
      { id: "self", label: "Headless (/mcp/v1self)", url: "https://docsmcp.googleapis.com/mcp/v1self" },
      { id: "standard", label: "Standard (/mcp/v1)", url: "https://docsmcp.googleapis.com/mcp/v1" },
    ],
    authModes: ["google_service_account", "oauth"],
    oauthHints: {
      cimd: false,
      dcr: false,
      preregisteredOnly: true,
      defaultScopes: GOOGLE_DOCS_READ_SCOPES,
      writeScopes: GOOGLE_DOCS_WRITE_SCOPES,
      extraAuthParams: GOOGLE_OFFLINE_PARAMS,
    },
    defaultReadOnly: true,
    supportsLinkedDocs: true,
    builtinMcpKind: "google-docs",
    companionSlug: "google-drive",
    setupNotes: [
      "Recommended: upload a GCP Service Account JSON key and share specific Docs, folders or Shared Drives directly with its email — no Domain-Wide Delegation required.",
      "For Google Workspace 3LO OAuth, create a Web OAuth client with Audience set to Internal (no Google verification and no 7-day refresh expiry).",
      "When connecting Google's hosted docsmcp.googleapis.com directly, enable \"Use this client for an AI-powered agent\" in Google Auth Platform and prefer /mcp/v1self for headless tasks.",
    ],
  },
  {
    slug: "google-drive",
    title: "Google Drive",
    category: "docs",
    summary: "Search files and Shared Drives and read Drive file content through Google's hosted MCP server.",
    iconKey: "google-drive",
    transport: "streamable-http",
    defaultUrl: "https://drivemcp.googleapis.com/mcp/v1self",
    urlOptions: [
      { id: "self", label: "Headless (/mcp/v1self)", url: "https://drivemcp.googleapis.com/mcp/v1self" },
      { id: "standard", label: "Standard (/mcp/v1)", url: "https://drivemcp.googleapis.com/mcp/v1" },
    ],
    authModes: ["oauth"],
    oauthHints: {
      cimd: false,
      dcr: false,
      preregisteredOnly: true,
      defaultScopes: GOOGLE_DRIVE_READ_SCOPES,
      writeScopes: GOOGLE_DRIVE_WRITE_SCOPES,
      extraAuthParams: GOOGLE_OFFLINE_PARAMS,
    },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    companionSlug: "google-docs",
    setupNotes: [
      "Reuses the same GCP project and Web OAuth client as Google Docs once drivemcp.googleapis.com and drive.googleapis.com are enabled.",
      "Select \"Use this client for an AI-powered agent\" in Google Auth Platform > Clients and prefer /mcp/v1self for unattended tasks.",
    ],
  },
  {
    slug: "linear",
    title: "Linear",
    category: "issues",
    summary: "Search and inspect Linear issues, projects, cycles and documents from agent tasks.",
    iconKey: "linear",
    transport: "streamable-http",
    defaultUrl: "https://mcp.linear.app/mcp",
    urlOptions: [
      { id: "default", label: "Read and write (/mcp)", url: "https://mcp.linear.app/mcp", readOnly: false },
      { id: "readonly", label: "Read-only (/mcp/readonly)", url: "https://mcp.linear.app/mcp/readonly", readOnly: true },
    ],
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Use /mcp/readonly to expose read tools only, or connect with a restricted Linear API key for zero-OAuth setup.",
      "Use a dedicated Linear service user or app actor when sharing across the team.",
    ],
  },
  {
    slug: "atlassian",
    title: "Atlassian Rovo",
    category: "issues",
    summary: "Read and update Jira issues and Confluence pages through Atlassian's remote MCP server.",
    iconKey: "atlassian",
    transport: "streamable-http",
    defaultUrl: "https://mcp.atlassian.com/v2/mcp",
    urlOptions: [
      { id: "default", label: "Standard (/v2/mcp)", url: "https://mcp.atlassian.com/v2/mcp" },
      { id: "flat", label: "Flat tool list (?tools=all)", url: "https://mcp.atlassian.com/v2/mcp?tools=all" },
    ],
    authModes: ["oauth", "oauth_client_credentials", "bearer_token"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Supports interactive OAuth 2.1 as well as non-interactive Atlassian service accounts via OAuth client_credentials or a Bearer API token.",
    ],
  },
  {
    slug: "asana",
    title: "Asana",
    category: "issues",
    summary: "Read and manage Asana tasks, projects, portfolios and comments.",
    iconKey: "asana",
    transport: "streamable-http",
    defaultUrl: "https://mcp.asana.com/v2/mcp",
    authModes: ["oauth"],
    oauthHints: {
      cimd: false,
      dcr: false,
      preregisteredOnly: true,
      defaultScopes: ["default"],
      resourceUri: "https://mcp.asana.com/v2",
    },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Asana does not offer dynamic client registration; register an Asana OAuth app with ostra's callback URL and enter its client ID and secret.",
    ],
  },
  {
    slug: "monday",
    title: "monday.com",
    category: "issues",
    summary: "Inspect and update monday.com boards, items and updates.",
    iconKey: "monday",
    transport: "streamable-http",
    defaultUrl: "https://mcp.monday.com/mcp",
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Dynamic OAuth registration requires a monday.com account admin to approve the redirect URI; an own monday OAuth app or Bearer API token works immediately.",
    ],
  },
  {
    slug: "github",
    title: "GitHub",
    category: "code",
    summary: "Query repositories, issues, pull requests, releases and Actions through GitHub's remote MCP server.",
    iconKey: "github",
    transport: "streamable-http",
    defaultUrl: "https://api.githubcopilot.com/mcp/",
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: false, dcr: false, preregisteredOnly: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Authenticate immediately with a fine-grained GitHub PAT as a Bearer token, or enter a GitHub App's OAuth client ID and secret.",
    ],
  },
  {
    slug: "figma",
    title: "Figma",
    category: "code",
    summary: "Read Figma designs, components, variables and Dev Mode specs directly inside tasks.",
    iconKey: "figma",
    transport: "streamable-http",
    defaultUrl: "https://mcp.figma.com/mcp",
    authModes: ["oauth"],
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Supports Dynamic Client Registration; if Figma rejects an unlisted redirect URI, switch to your own Figma OAuth client ID and secret.",
    ],
  },
  {
    slug: "sentry",
    title: "Sentry",
    category: "observability",
    summary: "Inspect Sentry issues, stack traces, releases and error trends — optionally pinned to one org and project.",
    iconKey: "sentry",
    transport: "streamable-http",
    defaultUrl: "https://mcp.sentry.dev/mcp",
    urlParams: [
      { key: "organizationSlug", label: "Organization slug", placement: "path", placeholder: "acme", optional: true },
      { key: "projectSlug", label: "Project slug", placement: "path", placeholder: "web", optional: true },
    ],
    authModes: ["oauth"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Optional organization and project path slugs pin a connection to one Sentry project per client.",
    ],
  },
  {
    slug: "posthog",
    title: "PostHog",
    category: "observability",
    summary: "Query PostHog analytics, feature flags, experiments and session insights.",
    iconKey: "posthog",
    transport: "streamable-http",
    defaultUrl: "https://mcp.posthog.com/mcp",
    authModes: ["oauth"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "PostHog's OAuth server automatically routes US and EU regions based on the authorized account.",
    ],
  },
  {
    slug: "honeycomb",
    title: "Honeycomb",
    category: "observability",
    summary: "Run observability queries, inspect traces and check SLOs in Honeycomb.",
    iconKey: "honeycomb",
    transport: "streamable-http",
    defaultUrl: "https://mcp.honeycomb.io/mcp",
    regions: [
      { id: "us", label: "United States", url: "https://mcp.honeycomb.io/mcp" },
      { id: "eu", label: "Europe (EU1)", url: "https://mcp.eu1.honeycomb.io/mcp" },
    ],
    authModes: ["oauth"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Pick the US or EU1 endpoint matching your Honeycomb environment.",
    ],
  },
  {
    slug: "pagerduty",
    title: "PagerDuty",
    category: "observability",
    summary: "Inspect PagerDuty incidents, services, on-call schedules and escalation policies.",
    iconKey: "pagerduty",
    transport: "streamable-http",
    defaultUrl: "https://mcp.pagerduty.com/mcp",
    regions: [
      { id: "us", label: "United States", url: "https://mcp.pagerduty.com/mcp" },
      { id: "eu", label: "Europe", url: "https://mcp.eu.pagerduty.com/mcp" },
    ],
    urlOptions: [
      { id: "default", label: "All tools", url: "https://mcp.pagerduty.com/mcp", readOnly: false },
      { id: "readonly", label: "Read-only tools (?tool_groups=read-only-tools)", url: "https://mcp.pagerduty.com/mcp?tool_groups=read-only-tools", readOnly: true },
    ],
    urlParams: [
      { key: "tool_groups", label: "Tool groups", placement: "query", placeholder: "read-only-tools", optional: true },
    ],
    authModes: ["oauth"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Supports US and EU regional endpoints and ?tool_groups=read-only-tools for read-only incident lookup.",
    ],
  },
  {
    slug: "vercel",
    title: "Vercel",
    category: "cloud",
    summary: "Inspect Vercel deployments, build logs, projects and domains.",
    iconKey: "vercel",
    transport: "streamable-http",
    defaultUrl: "https://mcp.vercel.com",
    authModes: ["oauth"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Advertises CIMD and DCR; if Vercel rejects an unallowlisted OAuth client, enter your own Vercel OAuth client ID and secret.",
    ],
  },
  {
    slug: "cloudflare",
    title: "Cloudflare",
    category: "cloud",
    summary: "Manage Cloudflare Workers, KV, R2, D1, DNS and logs through Cloudflare's unified MCP server.",
    iconKey: "cloudflare",
    transport: "streamable-http",
    defaultUrl: "https://mcp.cloudflare.com/mcp",
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Supports MCP 2026-07-28 and stateless requests; a scoped Cloudflare account or user API token works on private networks with zero OAuth.",
    ],
  },
  {
    slug: "supabase",
    title: "Supabase",
    category: "cloud",
    summary: "Inspect schemas, logs, migrations and docs for a Supabase organization or pinned project.",
    iconKey: "supabase",
    transport: "streamable-http",
    defaultUrl: "https://mcp.supabase.com/mcp",
    urlOptions: [
      { id: "default", label: "Standard", url: "https://mcp.supabase.com/mcp", readOnly: false },
      { id: "readonly", label: "Read-only (?read_only=true)", url: "https://mcp.supabase.com/mcp?read_only=true", readOnly: true },
    ],
    urlParams: [
      { key: "project_ref", label: "Project ref", placement: "query", placeholder: "abcdefghijklmnopqrst", optional: true },
      { key: "read_only", label: "Read-only", placement: "query", placeholder: "true", optional: true },
      { key: "features", label: "Feature groups", placement: "query", placeholder: "database,docs", optional: true },
    ],
    authModes: ["oauth"],
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Use project_ref to pin a connection to one client's Supabase project and read_only=true for read-only database access.",
    ],
  },
  {
    slug: "neon",
    title: "Neon",
    category: "cloud",
    summary: "Inspect Neon Postgres branches, schemas and queries with optional read-only and role locks.",
    iconKey: "neon",
    transport: "streamable-http",
    defaultUrl: "https://mcp.neon.tech/mcp",
    urlOptions: [
      { id: "default", label: "Standard", url: "https://mcp.neon.tech/mcp", readOnly: false },
      { id: "readonly", label: "Read-only (?readonly=true)", url: "https://mcp.neon.tech/mcp?readonly=true", readOnly: true },
    ],
    urlParams: [
      { key: "readonly", label: "Read-only", placement: "query", placeholder: "true", optional: true },
      { key: "roleName", label: "Postgres role", placement: "query", placeholder: "readonly_role", optional: true },
      { key: "category", label: "Tool category", placement: "query", placeholder: "read", optional: true },
      { key: "secrets", label: "Secrets exposure", placement: "query", placeholder: "none", optional: true },
    ],
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Works via OAuth or a Neon API key; set readonly=true and secrets=none to harden shared agent connections.",
    ],
  },
  {
    slug: "stripe",
    title: "Stripe",
    category: "commerce",
    summary: "Inspect Stripe customers, products, subscriptions, invoices and documentation.",
    iconKey: "stripe",
    transport: "streamable-http",
    defaultUrl: "https://mcp.stripe.com",
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Supports OAuth (DCR with path-inserted RFC 8414 discovery) or a scoped Stripe Agent API key as a Bearer token.",
    ],
  },
  {
    slug: "square",
    title: "Square",
    category: "commerce",
    summary: "Access Square catalog, orders, locations and developer APIs.",
    iconKey: "square",
    transport: "streamable-http",
    defaultUrl: "https://mcp.squareup.com/mcp",
    authModes: ["oauth"],
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Advertises Dynamic Client Registration; if Square enforces a client allowlist for your callback, enter your own Square OAuth client ID and secret.",
    ],
  },
  {
    slug: "intercom",
    title: "Intercom",
    category: "commerce",
    summary: "Search Intercom conversations, contacts and help-center articles.",
    iconKey: "intercom",
    transport: "streamable-http",
    defaultUrl: "https://mcp.intercom.com/mcp",
    regions: [
      { id: "us", label: "United States", url: "https://mcp.intercom.com/mcp" },
      { id: "eu", label: "Europe", url: "https://mcp.eu.intercom.com/mcp" },
    ],
    authModes: ["oauth", "bearer_token"],
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Works via OAuth or an Intercom API Bearer token; choose US or EU to match your workspace region.",
    ],
  },
  {
    slug: "hubspot",
    title: "HubSpot",
    category: "commerce",
    summary: "Read CRM records, engagements and pipelines via your HubSpot MCP connector.",
    iconKey: "hubspot",
    transport: "streamable-http",
    defaultUrl: "https://mcp.hubspot.com",
    authModes: ["oauth"],
    oauthHints: { cimd: false, dcr: false, preregisteredOnly: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Create an MCP connector in your HubSpot account with ostra's callback URI and enter its OAuth client ID and secret.",
    ],
  },
  {
    slug: "box",
    title: "Box",
    category: "docs",
    summary: "Search and inspect files and folders hosted in Box.",
    iconKey: "box",
    transport: "streamable-http",
    defaultUrl: "https://mcp.box.com",
    authModes: ["oauth"],
    oauthHints: { cimd: false, dcr: false, preregisteredOnly: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Enable MCP in the Box Admin Console, create OAuth Integration Credentials with ostra's callback URI, and enter them here.",
    ],
  },
  {
    slug: "webflow",
    title: "Webflow",
    category: "code",
    summary: "Inspect and update Webflow sites, CMS collections and pages.",
    iconKey: "webflow",
    transport: "streamable-http",
    defaultUrl: "https://mcp.webflow.com/mcp",
    regions: [
      { id: "us", label: "United States", url: "https://mcp.webflow.com/mcp" },
      { id: "eu", label: "Europe", url: "https://mcp.eu.webflow.com/mcp" },
    ],
    authModes: ["oauth"],
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: false,
    supportsLinkedDocs: false,
    setupNotes: [
      "Works via Dynamic Client Registration on the US or EU regional endpoint.",
    ],
  },
  {
    slug: "context7",
    title: "Context7",
    category: "docs",
    summary: "Look up up-to-date, version-specific documentation and code examples for libraries.",
    iconKey: "context7",
    transport: "streamable-http",
    defaultUrl: "https://mcp.context7.com/mcp",
    authModes: ["bearer_token", "oauth"],
    oauthHints: { cimd: true, dcr: true },
    defaultReadOnly: true,
    supportsLinkedDocs: false,
    setupNotes: [
      "Read-only documentation lookup; works immediately with a Context7 API key or via OAuth.",
    ],
  },
  {
    slug: "exa",
    title: "Exa",
    category: "search",
    summary: "Search the live web, documentation and GitHub/StackOverflow code context for coding agents.",
    iconKey: "exa",
    transport: "streamable-http",
    defaultUrl: "https://mcp.exa.ai/mcp?tools=web_search_exa,get_code_context_exa,crawling_exa",
    urlOptions: [
      {
        id: "code",
        label: "Web + code context (recommended)",
        url: "https://mcp.exa.ai/mcp?tools=web_search_exa,get_code_context_exa,crawling_exa",
        readOnly: true,
      },
      {
        id: "web",
        label: "Web search and page fetch",
        url: "https://mcp.exa.ai/mcp",
        readOnly: true,
      },
      {
        id: "advanced",
        label: "Advanced search + code context",
        url: "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,get_code_context_exa",
        readOnly: true,
      },
    ],
    authModes: ["bearer_token", "oauth"],
    bearerHeader: { name: "x-api-key", prefix: "" },
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: true,
    supportsLinkedDocs: false,
    setupNotes: [
      "Paste an Exa API key from dashboard.exa.ai/api-keys (sent via x-api-key from the runner sidecar proxy, never exposed inside task boxes) or connect via OAuth.",
      "Read-only by default so coding, plan, refine and review tasks can query live docs and get_code_context_exa.",
    ],
  },
  {
    slug: "tavily",
    title: "Tavily",
    category: "search",
    summary: "Agent-native real-time web search, URL content extraction, site mapping and multi-source research.",
    iconKey: "tavily",
    transport: "streamable-http",
    defaultUrl: "https://mcp.tavily.com/mcp",
    authModes: ["bearer_token", "oauth"],
    bearerHeader: { name: "Authorization", prefix: "Bearer " },
    oauthHints: { cimd: false, dcr: true },
    defaultReadOnly: true,
    supportsLinkedDocs: false,
    setupNotes: [
      "Paste a tvly-... API key from app.tavily.com (kept in core's secret store and injected outside the task box by the sidecar proxy) or sign in via OAuth.",
      "Read-only by default so agents can run tavily_search, tavily_extract, tavily_map, tavily_crawl and tavily_research in plan, refine, review and coding tasks.",
    ],
  },
] as const satisfies readonly GalleryConnector[];

export const galleryConnectorSlugSchema = z.enum(GALLERY_CONNECTOR_SLUGS);

const galleryBySlug: ReadonlyMap<string, GalleryConnector> = new Map(
  CONNECTOR_GALLERY.map((connector) => [connector.slug, connector]),
);

/** Whether `slug` names one of the 24 curated connectors in `CONNECTOR_GALLERY`. */
export const isGalleryConnectorSlug = (slug: string): slug is GalleryConnectorSlug => galleryBySlug.has(slug);

/** Look up a curated gallery entry by its slug, or `null` when unknown (e.g. a custom server). */
export const galleryConnectorBySlug = (slug: string): GalleryConnector | null => galleryBySlug.get(slug) ?? null;

/** Options accepted when resolving a curated connector's endpoint URL. */
export type ResolveGalleryUrlOptions = {
  readonly regionId?: string;
  readonly urlOptionId?: string;
  readonly params?: Readonly<Record<string, string>>;
};

/**
 * Resolves a gallery connector's effective `streamable-http` URL given optional region, preset
 * option, and path/query parameters (e.g. EU endpoints, Linear `/readonly`, Sentry
 * `/{organizationSlug}/{projectSlug}`, Supabase `?project_ref=...&read_only=true`, Neon `?readonly=true`).
 */
export const resolveGalleryConnectorUrl = (connector: GalleryConnector, options: ResolveGalleryUrlOptions = {}): string => {
  let baseUrl = connector.defaultUrl;
  if (options.regionId !== undefined && connector.regions !== undefined) {
    const region = connector.regions.find((entry) => entry.id === options.regionId);
    if (region !== undefined) {
      baseUrl = region.url;
    }
  }
  if (options.urlOptionId !== undefined && connector.urlOptions !== undefined) {
    const option = connector.urlOptions.find((entry) => entry.id === options.urlOptionId);
    if (option !== undefined) {
      // Preserve regional host when an option adds query parameters (e.g. PagerDuty EU + read-only).
      if (options.regionId !== undefined && connector.regions !== undefined) {
        const optionParsed = new URL(option.url);
        const regionalParsed = new URL(baseUrl);
        regionalParsed.pathname = optionParsed.pathname;
        for (const [key, value] of optionParsed.searchParams.entries()) {
          regionalParsed.searchParams.set(key, value);
        }
        baseUrl = regionalParsed.toString();
      } else {
        baseUrl = option.url;
      }
    }
  }
  const params = options.params;
  if (params === undefined || connector.urlParams === undefined || connector.urlParams.length === 0) {
    return baseUrl;
  }
  const parsed = new URL(baseUrl);
  const pathSegments: string[] = [];
  for (const spec of connector.urlParams) {
    const raw = params[spec.key];
    const value = raw?.trim() ?? "";
    if (value === "") {
      continue;
    }
    switch (spec.placement) {
      case "path":
        pathSegments.push(encodeURIComponent(value));
        break;
      case "query":
        parsed.searchParams.set(spec.key, value);
        break;
      default:
        spec.placement satisfies never;
    }
  }
  if (pathSegments.length > 0) {
    const trimmedPath = parsed.pathname.replace(/\/+$/, "");
    parsed.pathname = `${trimmedPath}/${pathSegments.join("/")}`;
  }
  return parsed.toString();
};

/**
 * Produces a valid, unique `LibraryItem` name (`agentItemNameSchema`, max 64 chars) for a new
 * connection of a gallery connector, supporting several named connections per org (F-173/c4, e.g.
 * `notion-acme` and `notion-globex`, or `notion-2` if `notion` is already taken).
 */
export const suggestConnectorItemName = (
  slug: GalleryConnectorSlug,
  existingNames: readonly string[],
  label?: string,
): string => {
  const taken = new Set(existingNames.map((name) => name.toLowerCase()));
  const suffix = (label ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const baseRaw = suffix === "" || suffix === slug ? slug : suffix.startsWith(`${slug}-`) ? suffix : `${slug}-${suffix}`;
  const base = baseRaw.slice(0, 64).replace(/-+$/, "") || slug;
  if (!taken.has(base.toLowerCase())) {
    return agentItemNameSchema.parse(base);
  }
  for (let n = 2; ; n += 1) {
    const tail = `-${String(n)}`;
    const candidate = `${base.slice(0, 64 - tail.length).replace(/-+$/, "") || slug}${tail}`;
    if (!taken.has(candidate.toLowerCase())) {
      return agentItemNameSchema.parse(candidate);
    }
  }
};
