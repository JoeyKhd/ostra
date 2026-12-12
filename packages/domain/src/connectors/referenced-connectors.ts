import { galleryConnectorBySlug } from "./gallery.ts";
import type { GalleryConnector, GalleryConnectorSlug } from "./gallery.ts";

// Pure, browser-safe detection of external workspace/resource URLs matching ostra's curated
// Connectors gallery (Figma, Google Docs, Google Drive, Notion, Sentry, Linear, Atlassian, etc.).
// Never logs URLs or content and never imports Node or database runtime modules.

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;

const FIGMA_RESOURCE_SEGMENTS: ReadonlySet<string> = new Set([
  "design",
  "file",
  "proto",
  "board",
  "slides",
  "deck",
  "make",
]);

const NOTION_MARKETING_SEGMENTS: ReadonlySet<string> = new Set([
  "login",
  "signup",
  "pricing",
  "product",
  "help",
  "blog",
  "templates",
  "about",
  "desktop",
  "mobile",
  "integrations",
  "enterprise",
  "customers",
  "security",
  "privacy",
  "terms",
]);

const LINEAR_RESOURCE_SEGMENTS: ReadonlySet<string> = new Set([
  "issue",
  "project",
  "document",
  "pulse",
  "view",
  "initiative",
]);

const PAGERDUTY_RESOURCE_SEGMENTS: ReadonlySet<string> = new Set([
  "incidents",
  "services",
  "alerts",
  "schedules",
  "escalation_policies",
]);

const VERCEL_PUBLIC_SEGMENTS: ReadonlySet<string> = new Set([
  "docs",
  "blog",
  "templates",
  "pricing",
  "changelog",
  "guides",
  "customers",
  "security",
  "legal",
  "about",
  "careers",
  "contact",
  "login",
  "signup",
  "new",
  "integrations",
  "marketplace",
]);

const BOX_RESOURCE_SEGMENTS: ReadonlySet<string> = new Set(["file", "folder", "s", "notes"]);

const GOOGLE_DOC_PATH = /^(?:\/a\/[^/]+)?\/document\/(?:u\/\d+\/|a\/[^/]+\/)?d\/(?!e\/)[a-zA-Z0-9-_]+/;
const GOOGLE_SHEETS_OR_SLIDES_PATH = /^(?:\/a\/[^/]+)?\/(?:spreadsheets|presentation)\/(?:u\/\d+\/|a\/[^/]+\/)?d\/(?!e\/)[a-zA-Z0-9-_]+/;
const GOOGLE_DRIVE_FILE_OR_FOLDER_PATH = /^(?:\/a\/[^/]+)?\/(?:(?:u\/\d+\/)?file\/d\/[a-zA-Z0-9-_]+|drive\/(?:u\/\d+\/)?folders\/[a-zA-Z0-9-_]+)/;
const GOOGLE_DRIVE_OPEN_PATH = /^(?:\/a\/[^/]+)?\/(?:u\/\d+\/)?open\/?$/;

const cleanExtractedUrl = (raw: string): string => {
  // Slack mrkdwn links (`<https://example.com/path|Label>`): stop before `|`.
  const pipeIndex = raw.indexOf("|");
  let value = pipeIndex === -1 ? raw : raw.slice(0, pipeIndex);
  while (value.length > 0) {
    const last = value.at(-1);
    if (last === undefined) break;
    if (last === ")" && (value.match(/\(/g)?.length ?? 0) < (value.match(/\)/g)?.length ?? 0)) {
      value = value.slice(0, -1);
      continue;
    }
    if (last === "]" || last === ">" || last === "." || last === "," || last === ";" || last === ":" || last === "!" || last === "?") {
      value = value.slice(0, -1);
      continue;
    }
    break;
  }
  return value;
};

const normalizedUrlKey = (parsed: URL): string => `${parsed.origin.toLowerCase()}${parsed.pathname.replace(/\/+$/, "").toLowerCase()}`;

const isNotionSiteHost = (host: string): boolean => {
  if (host === "notion.site") return true;
  if (!host.endsWith(".notion.site")) return false;
  const prefix = host.slice(0, -".notion.site".length);
  return prefix.length > 0 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(prefix);
};

/** Maps a parsed `http(s)` URL to a curated gallery connector slug, or `null` when unmatched. */
export const matchGalleryConnectorUrl = (parsed: URL): GalleryConnectorSlug | null => {
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;
  const lowerPath = pathname.toLowerCase();
  const segments = pathname.split("/").filter((part) => part !== "");
  const first = segments[0]?.toLowerCase() ?? "";
  const second = segments[1]?.toLowerCase() ?? "";

  if (host === "figma.com" || host === "www.figma.com") {
    return FIGMA_RESOURCE_SEGMENTS.has(first) ? "figma" : null;
  }
  if (host === "docs.google.com") {
    if (GOOGLE_DOC_PATH.test(pathname)) return "google-docs";
    if (GOOGLE_SHEETS_OR_SLIDES_PATH.test(pathname)) return "google-drive";
    return null;
  }
  if (host === "drive.google.com") {
    if (GOOGLE_DRIVE_FILE_OR_FOLDER_PATH.test(pathname)) return "google-drive";
    if (GOOGLE_DRIVE_OPEN_PATH.test(pathname) && (parsed.searchParams.get("id")?.trim() ?? "") !== "") return "google-drive";
    return null;
  }
  if (host === "notion.so" || host === "www.notion.so" || isNotionSiteHost(host)) {
    return segments.length >= 1 && !NOTION_MARKETING_SEGMENTS.has(first) ? "notion" : null;
  }
  if (host === "app.notion.com") {
    return first === "p" && segments.length >= 2 ? "notion" : null;
  }
  if (host === "linear.app") {
    return segments.length >= 3 && LINEAR_RESOURCE_SEGMENTS.has(second) ? "linear" : null;
  }
  if (host.endsWith(".atlassian.net")) {
    return lowerPath.startsWith("/browse/") || lowerPath.startsWith("/jira/") || lowerPath.startsWith("/wiki/") ? "atlassian" : null;
  }
  if (host === "app.asana.com") {
    return segments.length >= 2 ? "asana" : null;
  }
  if (host.endsWith(".monday.com") && host !== "www.monday.com") {
    return lowerPath.startsWith("/boards/") || lowerPath.startsWith("/docs/") || lowerPath.startsWith("/pulses/") ? "monday" : null;
  }
  if ((host === "sentry.io" || host.endsWith(".sentry.io")) && host !== "docs.sentry.io") {
    return lowerPath.includes("/issues/") ||
      lowerPath.includes("/performance/") ||
      lowerPath.includes("/discover/") ||
      lowerPath.includes("/alerts/") ||
      lowerPath.includes("/traces/") ||
      lowerPath.includes("/replays/")
      ? "sentry"
      : null;
  }
  if (host === "app.posthog.com" || host === "us.posthog.com" || host === "eu.posthog.com") {
    return "posthog";
  }
  if (host === "ui.honeycomb.io" || host === "ui.eu1.honeycomb.io") {
    return "honeycomb";
  }
  if (
    host.endsWith(".pagerduty.com") &&
    host !== "www.pagerduty.com" &&
    host !== "developer.pagerduty.com" &&
    host !== "support.pagerduty.com"
  ) {
    return PAGERDUTY_RESOURCE_SEGMENTS.has(first) ? "pagerduty" : null;
  }
  if (host === "vercel.com") {
    return segments.length >= 2 && !VERCEL_PUBLIC_SEGMENTS.has(first) ? "vercel" : null;
  }
  if (host === "dash.cloudflare.com") {
    return "cloudflare";
  }
  if (host === "app.supabase.com" || (host === "supabase.com" && lowerPath.startsWith("/dashboard/"))) {
    return "supabase";
  }
  if (host === "console.neon.tech") {
    return "neon";
  }
  if (host === "dashboard.stripe.com") {
    return "stripe";
  }
  if (
    host === "app.squareup.com" ||
    (host === "squareup.com" && lowerPath.startsWith("/dashboard")) ||
    (host === "developer.squareup.com" && lowerPath.startsWith("/apps"))
  ) {
    return "square";
  }
  if (host === "app.intercom.com" || host === "app.eu.intercom.com") {
    return "intercom";
  }
  if (host === "app.hubspot.com" || host === "app-eu1.hubspot.com") {
    return "hubspot";
  }
  if (host === "app.box.com" || host.endsWith(".app.box.com")) {
    return BOX_RESOURCE_SEGMENTS.has(first) ? "box" : null;
  }
  if (host.endsWith(".design.webflow.com") || (host === "webflow.com" && (lowerPath.startsWith("/design/") || lowerPath.startsWith("/dashboard/")))) {
    return "webflow";
  }
  return null;
};

/**
 * Scans trusted task text (ticket prompt, user messages, Slack prompts) and returns the deduplicated
 * curated gallery connectors whose workspace/resource URLs are referenced, in first-seen order.
 */
export const detectReferencedGalleryConnectors = (
  texts: readonly string[],
  options: { readonly ignoreUrls?: readonly string[] } = {},
): readonly GalleryConnector[] => {
  const ignored = new Set<string>();
  for (const raw of options.ignoreUrls ?? []) {
    const cleaned = cleanExtractedUrl(raw.trim());
    if (URL.canParse(cleaned)) {
      ignored.add(normalizedUrlKey(new URL(cleaned)));
    }
  }
  const seen = new Set<GalleryConnectorSlug>();
  const connectors: GalleryConnector[] = [];
  for (const text of texts) {
    if (text.trim() === "") continue;
    for (const match of text.matchAll(URL_IN_TEXT)) {
      const cleaned = cleanExtractedUrl(match[0]);
      if (!URL.canParse(cleaned)) continue;
      const parsed = new URL(cleaned);
      if (ignored.has(normalizedUrlKey(parsed))) continue;
      const slug = matchGalleryConnectorUrl(parsed);
      if (slug === null || seen.has(slug)) continue;
      const connector = galleryConnectorBySlug(slug);
      if (connector === null) continue;
      seen.add(slug);
      connectors.push(connector);
    }
  }
  return connectors;
};
