import type { ConnectorCategory, GalleryConnectorSlug } from "@ostra/domain";
import { z } from "zod";

import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

// Milestone 16 (F-173..F-179, ADR 0079): pure view models and helpers for the Connectors gallery,
// Connect sheets, and installed connector summaries. Zero side effects, zero secrets in memory.

export type ConnectorCatalog = RouterOutputs["library"]["connectors"]["catalog"];
export type CatalogEntry = ConnectorCatalog["connectors"][number];
export type ConnectorItem = RouterOutputs["library"]["connectors"]["list"][number];
export type ConnectorDetail = RouterOutputs["library"]["connectors"]["get"];
export type ConnectorProjectOption = { readonly id: string; readonly name: string; readonly access?: "open" | "restricted" };

/** Category filter pills in the approved target's order (`library-connectors-gallery.png`). */
export const GALLERY_FILTER_CATEGORIES = ["all", "docs", "search", "issues", "code", "observability", "cloud", "commerce"] as const;
export type GalleryFilterCategory = (typeof GALLERY_FILTER_CATEGORIES)[number];

/** Featured first-row connectors highlighted at the top of the gallery (F-173/c1). */
const FEATURED_SLUGS: ReadonlySet<GalleryConnectorSlug> = new Set(["notion", "google-docs", "google-drive"]);

export const isFeaturedConnector = (slug: GalleryConnectorSlug): boolean => FEATURED_SLUGS.has(slug);

/** Short pill label in the horizontal filter bar. */
export const filterCategoryLabel = (category: GalleryFilterCategory): string => {
  switch (category) {
    case "all":
      return t("library.connectors.cat.all");
    case "docs":
      return t("library.connectors.cat.docs");
    case "search":
      return t("library.connectors.cat.search");
    case "issues":
      return t("library.connectors.cat.issues");
    case "code":
      return t("library.connectors.cat.code");
    case "observability":
      return t("library.connectors.cat.observability");
    case "cloud":
      return t("library.connectors.cat.cloud");
    case "commerce":
      return t("library.connectors.cat.payments");
    default:
      return category satisfies never;
  }
};

/** Full category subtitle displayed under the connector name on each card. */
export const cardCategoryLabel = (category: ConnectorCategory): string => {
  switch (category) {
    case "docs":
      return t("library.connectors.cardCat.docs");
    case "search":
      return t("library.connectors.cardCat.search");
    case "issues":
      return t("library.connectors.cardCat.issues");
    case "code":
      return t("library.connectors.cardCat.code");
    case "observability":
      return t("library.connectors.cardCat.observability");
    case "cloud":
      return t("library.connectors.cardCat.cloud");
    case "commerce":
      return t("library.connectors.cardCat.commerce");
    default:
      return category satisfies never;
  }
};

/** Concise auth-mode badge on unconnected gallery cards (plain words, no OAuth jargon). */
export const connectorAuthSummary = (entry: Pick<CatalogEntry, "slug" | "authModes" | "regions" | "urlOptions" | "companionSlug">): string => {
  if (entry.slug === "google-drive") return t("library.connectors.auth.docsCompanion");
  if (entry.slug === "google-docs") return t("library.connectors.auth.serviceAccountOAuth");
  if (entry.slug === "github") return t("library.connectors.auth.oauthPat");
  if (entry.slug === "stripe") return t("library.connectors.auth.oauthAgentKey");
  if (entry.slug === "atlassian") return t("library.connectors.auth.oauthServiceAcct");
  if (entry.slug === "context7" || entry.slug === "exa" || entry.slug === "tavily") return t("library.connectors.auth.apiKeyOAuth");
  if (entry.slug === "supabase") return t("library.connectors.auth.oauthReadOnly");
  if (entry.regions !== undefined && entry.regions.length > 1 && !entry.authModes.includes("bearer_token")) {
    return t("library.connectors.auth.oauthRegions");
  }
  if (entry.authModes.includes("oauth") && entry.authModes.includes("bearer_token")) {
    return t("library.connectors.auth.oauthToken");
  }
  if (entry.authModes.includes("oauth")) return t("library.connectors.auth.oauth");
  return t("library.connectors.auth.token");
};

/** Filters the 24 curated connectors by category pill and case-insensitive search words. */
export const filterGalleryConnectors = <T extends Pick<CatalogEntry, "slug" | "title" | "summary" | "category">,>(
  connectors: readonly T[],
  filter: { readonly query: string; readonly category: GalleryFilterCategory },
): readonly T[] => {
  const words = filter.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return connectors.filter((entry) => {
    if (filter.category !== "all" && entry.category !== filter.category) return false;
    if (words.length === 0) return true;
    const haystack = `${entry.title} ${entry.slug} ${entry.summary} ${cardCategoryLabel(entry.category)}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
};

/** Default number of curated cards shown above the fold before "View all 24" (`library-connectors-gallery.png`). */
export const GALLERY_INITIAL_SHOWN = 12;

/** Whether a gallery connector requires a pre-registered OAuth client (no CIMD, no DCR). */
export const needsPreregisteredOAuth = (entry: Pick<CatalogEntry, "oauthHints">): boolean =>
  entry.oauthHints?.preregisteredOnly === true || (entry.oauthHints !== undefined && !entry.oauthHints.cimd && !entry.oauthHints.dcr);

/** Suggests a friendly initial connection name such as `Notion — Acme`. */
export const defaultConnectionLabel = (title: string, organization: string): string => {
  const org = organization.trim().split(/\s+/)[0] ?? "";
  return org === "" ? title : `${title} — ${org}`;
};

/** Client-side preview validation for a Google Cloud Service Account JSON key (never exposes private key). */
const serviceAccountPreviewSchema = z.looseObject({
  type: z.literal("service_account"),
  client_email: z.string().min(3),
  private_key: z.string().min(32),
  project_id: z.string().min(1).optional(),
});

export type ServiceAccountPreview =
  | { readonly ok: true; readonly clientEmail: string; readonly projectId: string | null }
  | { readonly ok: false; readonly reason: "invalid-json" | "missing-fields" | "missing-private-key" };

export const parseServiceAccountClientPreview = (rawJson: string): ServiceAccountPreview => {
  const trimmed = rawJson.trim();
  if (trimmed === "") return { ok: false, reason: "invalid-json" };
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: "invalid-json" };
  }
  const parsed = serviceAccountPreviewSchema.safeParse(parsedJson);
  if (!parsed.success) return { ok: false, reason: "missing-fields" };
  if (!parsed.data.client_email.includes("@")) return { ok: false, reason: "missing-fields" };
  if (!parsed.data.private_key.includes("PRIVATE KEY")) return { ok: false, reason: "missing-private-key" };
  return {
    ok: true,
    clientEmail: parsed.data.client_email,
    projectId: parsed.data.project_id ?? null,
  };
};

/** Splits installed connectors into curated gallery connections and custom MCP servers. */
export const partitionInstalledConnectors = (
  items: readonly ConnectorItem[],
): { readonly gallery: readonly ConnectorItem[]; readonly custom: readonly ConnectorItem[] } => ({
  gallery: items.filter((item) => item.gallerySlug !== null),
  custom: items.filter((item) => item.gallerySlug === null),
});

/** Concise subtitle for a connected instance in the right properties panel. */
export const connectedInstanceSubtitle = (item: Pick<ConnectorItem, "projectScope" | "projects" | "healthState" | "authMode" | "writeEnabled" | "pendingToolDiff">): string => {
  const scopeText =
    item.projectScope === "all"
      ? t("library.connectors.scopeAllShort")
      : plural(item.projects.length, "library.connectors.scopeCountOne", "library.connectors.scopeCountMany");
  if (item.healthState === "needs_reauth") {
    return `${scopeText} · ${t("library.connectors.tokenExpired")}`;
  }
  if (item.healthState === "tools_changed") {
    const changes =
      (item.pendingToolDiff?.added.length ?? 0) +
      (item.pendingToolDiff?.removed.length ?? 0) +
      (item.pendingToolDiff?.changed.length ?? 0);
    return `${scopeText} · ${plural(Math.max(1, changes), "library.connectors.toolChangesOne", "library.connectors.toolChangesMany")}`;
  }
  if (item.authMode === "google_service_account") {
    return `${scopeText} · ${t("library.connectors.serviceAccountShort")}`;
  }
  return item.writeEnabled ? `${scopeText} · ${t("library.connectors.readWriteShort")}` : `${scopeText} · ${t("library.connectors.readOnlyShort")}`;
};

/** Whether any connected instance for a gallery slug needs reconnection (amber dot on card). */
export const slugHealthTone = (slug: string, installed: readonly ConnectorItem[]): "amber" | "teal" | "green" => {
  const matches = installed.filter((item) => item.gallerySlug === slug);
  if (matches.some((item) => item.healthState === "needs_reauth")) return "amber";
  if (matches.some((item) => item.healthState === "tools_changed")) return "teal";
  return "green";
};

/** Hostname/path display for custom MCP servers in the right panel (never reveals credentials). */
export const customServerHostLine = (remoteUrl: string | null): string => {
  if (remoteUrl === null || remoteUrl === "") return t("library.row.remote");
  try {
    const parsed = new URL(remoteUrl.replace(/\{[^}]*\}/g, "x"));
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return remoteUrl;
  }
};
