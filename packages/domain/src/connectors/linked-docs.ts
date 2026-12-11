import { createHash } from "node:crypto";

import {
  DOCS_FILES_FOLDER,
  FILE_TEXT_SUFFIX,
  fileBoxPathOf,
  fileBoxPathSchema,
  safeFileNameSchema,
  truncateBytes,
  utf8ByteLength,
} from "@ostra/protocol";
import type { FileBoxPath, SafeFileName } from "@ostra/protocol";

import { isOutsideAuthor } from "../tickets/authors.ts";

// Milestone 16 (F-178, ADR 0079, research/documents-notion-and-google-docs.md §3, §7, §8):
// Pure linked-document URL extraction, author-trust filtering (ADR 0057 / ADR 0076), deterministic
// `.ostra/docs/<slug>.md` slugging, and bounded pre-fetch cap planning for Notion and Google Docs.
// Never logs URLs, titles, or document bodies.

/** Default maximum number of linked docs pre-fetched per ticket or prompt (`OSTRA_LINKED_DOCS_MAX`, Q403). */
export const DEFAULT_LINKED_DOCS_MAX = 3;

/** Default maximum Markdown size in KiB per pre-fetched linked doc (`OSTRA_LINKED_DOCS_MAX_KIB`, Q403). */
export const DEFAULT_LINKED_DOCS_MAX_KIB = 256;

/** Default maximum Markdown size in bytes per pre-fetched linked doc. */
export const DEFAULT_LINKED_DOCS_MAX_BYTES = DEFAULT_LINKED_DOCS_MAX_KIB * 1024;

/** Supported linked-doc providers. */
export type LinkedDocProvider = "notion" | "google-docs";

/** Whether a recognized URL carries a fetchable document/page ID or only a hint for live MCP search. */
export type LinkedDocResolution = "fetchable" | "hint-only";

/** Where the linked document URL was found. */
export type LinkedDocOriginKind =
  | "ticket_description"
  | "ticket_comment"
  | "ticket_link"
  | "issue_command"
  | "slack_prompt"
  | "panel_message";

/** A recognized Notion page/database link. */
export type NotionLinkedDocRef = {
  readonly provider: "notion";
  readonly resolution: LinkedDocResolution;
  /** Canonical lowercase dashed UUID (`8-4-4-4-12`), or `null` for `hint-only` custom slugs / Unique IDs. */
  readonly pageId: string | null;
  /** Raw 32-hex ID without dashes when `pageId !== null`. */
  readonly rawId: string | null;
  /** True when the ID came from `?p=<32-hex>` side-peek precedence rather than the outer path. */
  readonly fromPeekParam: boolean;
  /** Optional database view ID from `?v=<32-hex>`. */
  readonly viewId: string | null;
  /** Optional block anchor ID from `#<32-hex>`. */
  readonly blockId: string | null;
  /** Search hint for `hint-only` URLs (custom `notion.site/<slug>` or `TASK-123` unique ID). */
  readonly hint: string | null;
  /** Human-readable title hint extracted from the URL slug, if any. */
  readonly titleHint: string | null;
  readonly url: string;
  /** Stable deduplication key across occurrences. */
  readonly canonicalKey: string;
  /** SHA-256 hex digest of the normalized URL (stored in `TaskTicketRead` / `MessageFile.docUrlHash`). */
  readonly urlHash: string;
  readonly origin: LinkedDocOriginKind;
};

/** A recognized Google Docs or Drive document link. */
export type GoogleDocsLinkedDocRef = {
  readonly provider: "google-docs";
  readonly resolution: "fetchable";
  /** Google Docs `documentId` (same as Drive `fileId`). */
  readonly documentId: string;
  /** Optional tab ID from `?tab=<tabId>` (e.g. `t.0`, `t.abc123`). */
  readonly tabId: string | null;
  /** Optional `#heading=h.<id>` or `#bookmark=id.<id>` anchor. */
  readonly anchor: string | null;
  /** True for `drive.google.com` links whose Drive MIME type must be verified as `application/vnd.google-apps.document`. */
  readonly needsMimeCheck: boolean;
  readonly titleHint: string | null;
  readonly url: string;
  /** Stable deduplication key across occurrences. */
  readonly canonicalKey: string;
  /** SHA-256 hex digest of the normalized URL (stored in `TaskTicketRead` / `MessageFile.docUrlHash`). */
  readonly urlHash: string;
  readonly origin: LinkedDocOriginKind;
};

/** Any recognized Notion or Google Docs link. */
export type LinkedDocRef = NotionLinkedDocRef | GoogleDocsLinkedDocRef;

/** Author metadata checked against ADR 0057 / ADR 0076 before extracting linked docs. */
export type LinkedDocAuthor = {
  readonly id: string | null;
  /** From the tracker adapter (`TicketAuthor.outside`: true on public repos for outside authors). */
  readonly outside?: boolean | null;
  /** Optional raw GitHub `author_association` (e.g. `"NONE"`, `"OWNER"`, `"MEMBER"`, `"COLLABORATOR"`). */
  readonly authorAssociation?: string | null;
  /** True when the source repository is public (checked alongside `authorAssociation`). */
  readonly publicRepo?: boolean;
};

/** One text or link input to scan for Notion and Google Docs URLs. */
export type LinkedDocSource =
  | { readonly kind: "ticket_description"; readonly text: string; readonly author?: LinkedDocAuthor | null }
  | { readonly kind: "ticket_comment"; readonly text: string; readonly author: LinkedDocAuthor | null; readonly isOstra?: boolean }
  | { readonly kind: "ticket_link"; readonly url: string; readonly title?: string; readonly author?: LinkedDocAuthor | null }
  | { readonly kind: "issue_command"; readonly text: string; readonly author: LinkedDocAuthor | null }
  | { readonly kind: "slack_prompt"; readonly text: string }
  | { readonly kind: "panel_message"; readonly text: string };

/** Output of extracting linked docs across sources with author-trust filtering applied. */
export type LinkedDocsExtractionResult = {
  /** Deduplicated linked docs from trusted sources, in first-seen order. */
  readonly docs: readonly LinkedDocRef[];
  /** Number of untrusted sources (e.g. `NONE` outside comments on public repos) skipped entirely. */
  readonly skippedUntrustedSources: number;
};

/** Limits applied when planning linked-doc pre-fetches. */
export type LinkedDocLimits = {
  readonly maxDocs: number;
  readonly maxBytes: number;
};

/** Plan deciding which extracted linked docs to pre-fetch vs keep as hints or skip as over-cap. */
export type LinkedDocPrefetchPlan = {
  readonly toFetch: readonly (NotionLinkedDocRef | GoogleDocsLinkedDocRef)[];
  readonly hints: readonly NotionLinkedDocRef[];
  readonly overCap: readonly (NotionLinkedDocRef | GoogleDocsLinkedDocRef)[];
};

const HEX_32 = /^[0-9a-fA-F]{32}$/;
const UUID_DASHED = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const TRAILING_HEX_32 = /(?:^|-)([0-9a-fA-F]{32})$/;
const TRAILING_UUID = /(?:^|-)([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
const NOTION_NON_PAGE_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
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
const GOOGLE_DOCS_PATH = /^(?:\/a\/[^/]+)?\/document\/(?:u\/\d+\/|a\/[^/]+\/)?d\/([a-zA-Z0-9-_]+)(?:\/|$)/;
const GOOGLE_DOCS_PUBLISHED_PATH = /^(?:\/a\/[^/]+)?\/document\/(?:u\/\d+\/|a\/[^/]+\/)?d\/e\//;
const GOOGLE_DRIVE_FILE_PATH = /^(?:\/a\/[^/]+)?\/(?:u\/\d+\/)?file\/d\/([a-zA-Z0-9-_]+)(?:\/|$)/;
const GOOGLE_DRIVE_OPEN_PATH = /^(?:\/a\/[^/]+)?\/(?:u\/\d+\/)?open\/?$/;
const GOOGLE_ID = /^[a-zA-Z0-9-_]{8,256}$/;
const GOOGLE_TAB_ID = /^[a-zA-Z0-9._-]{1,64}$/;
const GOOGLE_ANCHOR = /^(?:heading=h\.[a-zA-Z0-9._-]+|bookmark=id\.[a-zA-Z0-9._-]+)$/;
const WINDOWS_RESERVED_SLUG = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;

/** Returns the trimmed string, or `null` when missing or whitespace-only. */
const nonEmpty = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

/** SHA-256 hex digest of a URL (matching `TaskTicketRead` / `MessageFile.docUrlHash`). */
export const linkedDocUrlHash = (url: string): string => createHash("sha256").update(url, "utf8").digest("hex");

/** Formats a 32-hex string into Notion's canonical `8-4-4-4-12` lowercase UUID. */
const formatNotionUuid = (hex32: string): string => {
  const lower = hex32.toLowerCase();
  return `${lower.slice(0, 8)}-${lower.slice(8, 12)}-${lower.slice(12, 16)}-${lower.slice(16, 20)}-${lower.slice(20, 32)}`;
};

/** Extracts a Notion 32-hex ID from a bare token (32-hex or dashed UUID), or `null`. */
const parseExactNotionId = (value: string | null): { readonly uuid: string; readonly rawId: string } | null => {
  if (value === null) return null;
  const trimmed = value.trim();
  if (HEX_32.test(trimmed)) {
    const rawId = trimmed.toLowerCase();
    return { uuid: formatNotionUuid(rawId), rawId };
  }
  if (UUID_DASHED.test(trimmed)) {
    const rawId = trimmed.replace(/-/g, "").toLowerCase();
    return { uuid: formatNotionUuid(rawId), rawId };
  }
  return null;
};

/** Extracts a trailing Notion 32-hex or dashed UUID from a path segment, plus the leading slug as a title hint. */
const parseNotionSegmentId = (
  segment: string,
): { readonly uuid: string; readonly rawId: string; readonly titleHint: string | null } | null => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  const uuidMatch = TRAILING_UUID.exec(decoded);
  if (uuidMatch?.[1] !== undefined) {
    const rawId = uuidMatch[1].replace(/-/g, "").toLowerCase();
    const prefix = decoded.slice(0, uuidMatch.index).replace(/-+$/, "");
    return { uuid: formatNotionUuid(rawId), rawId, titleHint: prefix === "" ? null : prefix.replace(/-/g, " ") };
  }
  const hexMatch = TRAILING_HEX_32.exec(decoded);
  if (hexMatch?.[1] !== undefined) {
    const rawId = hexMatch[1].toLowerCase();
    const prefix = decoded.slice(0, hexMatch.index).replace(/-+$/, "");
    return { uuid: formatNotionUuid(rawId), rawId, titleHint: prefix === "" ? null : prefix.replace(/-/g, " ") };
  }
  return null;
};

const isNotionSiteHost = (host: string): boolean => {
  if (host === "notion.site") return true;
  if (!host.endsWith(".notion.site")) return false;
  const prefix = host.slice(0, -".notion.site".length);
  return prefix.length > 0 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(prefix);
};

const parseNotionUrl = (parsed: URL, origin: LinkedDocOriginKind, explicitTitle?: string): NotionLinkedDocRef | null => {
  const host = parsed.hostname.toLowerCase();
  const isNotionSo = host === "notion.so" || host === "www.notion.so";
  const isNotionSite = isNotionSiteHost(host);
  const isAppNotion = host === "app.notion.com";
  if (!isNotionSo && !isNotionSite && !isAppNotion) {
    return null;
  }
  const segments = parsed.pathname.split("/").filter((part) => part !== "");
  if (isAppNotion && (segments[0] !== "p" || segments.length < 2)) {
    return null;
  }
  const peekId = parseExactNotionId(parsed.searchParams.get("p"));
  const viewId = parseExactNotionId(parsed.searchParams.get("v"))?.uuid ?? null;
  const rawHash = parsed.hash.replace(/^#/, "");
  const blockId = parseExactNotionId(rawHash)?.uuid ?? null;

  const lastSegment = segments.at(-1) ?? "";
  const pathParsed = lastSegment === "" ? null : parseNotionSegmentId(lastSegment);

  // Side-peek `?p=<32-hex>` takes precedence over an outer database/view path ID (docs §3, §9).
  if (peekId !== null) {
    const normalizedUrl = `https://www.notion.so/${peekId.rawId}`;
    return {
      provider: "notion",
      resolution: "fetchable",
      pageId: peekId.uuid,
      rawId: peekId.rawId,
      fromPeekParam: true,
      viewId,
      blockId,
      hint: null,
      titleHint: nonEmpty(explicitTitle) ?? pathParsed?.titleHint ?? null,
      url: parsed.toString(),
      canonicalKey: `notion:${peekId.uuid}`,
      urlHash: linkedDocUrlHash(normalizedUrl),
      origin,
    };
  }

  if (pathParsed !== null) {
    const normalizedUrl = `https://www.notion.so/${pathParsed.rawId}`;
    return {
      provider: "notion",
      resolution: "fetchable",
      pageId: pathParsed.uuid,
      rawId: pathParsed.rawId,
      fromPeekParam: false,
      viewId,
      blockId,
      hint: null,
      titleHint: nonEmpty(explicitTitle) ?? pathParsed.titleHint,
      url: parsed.toString(),
      canonicalKey: `notion:${pathParsed.uuid}`,
      urlHash: linkedDocUrlHash(normalizedUrl),
      origin,
    };
  }

  // No 32-hex ID: ignore bare roots and marketing/auth routes; treat custom slugs & `TASK-123` as `hint-only`.
  if (segments.length === 0) {
    return null;
  }
  const firstSegment = (segments[0] ?? "").toLowerCase();
  if (isNotionSo && NOTION_NON_PAGE_FIRST_SEGMENTS.has(firstSegment)) {
    return null;
  }
  let hint: string;
  try {
    hint = decodeURIComponent(lastSegment);
  } catch {
    hint = lastSegment;
  }
  const normalizedHintUrl = `https://${host}/${segments.join("/")}`;
  return {
    provider: "notion",
    resolution: "hint-only",
    pageId: null,
    rawId: null,
    fromPeekParam: false,
    viewId,
    blockId,
    hint,
    titleHint: nonEmpty(explicitTitle) ?? hint.replace(/-/g, " "),
    url: parsed.toString(),
    canonicalKey: `notion-hint:${normalizedHintUrl.toLowerCase()}`,
    urlHash: linkedDocUrlHash(normalizedHintUrl),
    origin,
  };
};

const parseGoogleDocsUrl = (
  parsed: URL,
  origin: LinkedDocOriginKind,
  explicitTitle?: string,
): GoogleDocsLinkedDocRef | null => {
  const host = parsed.hostname.toLowerCase();
  if (host === "docs.google.com") {
    if (GOOGLE_DOCS_PUBLISHED_PATH.test(parsed.pathname)) {
      return null;
    }
    const match = GOOGLE_DOCS_PATH.exec(parsed.pathname);
    const documentId = match?.[1];
    if (documentId === undefined || !GOOGLE_ID.test(documentId)) {
      return null;
    }
    const rawTab = parsed.searchParams.get("tab")?.trim() ?? "";
    const tabId = rawTab !== "" && GOOGLE_TAB_ID.test(rawTab) ? rawTab : null;
    const rawHash = parsed.hash.replace(/^#/, "");
    const anchor = GOOGLE_ANCHOR.test(rawHash) ? rawHash : null;
    const normalizedUrl = `https://docs.google.com/document/d/${documentId}${tabId === null ? "" : `?tab=${encodeURIComponent(tabId)}`}`;
    return {
      provider: "google-docs",
      resolution: "fetchable",
      documentId,
      tabId,
      anchor,
      needsMimeCheck: false,
      titleHint: nonEmpty(explicitTitle),
      url: parsed.toString(),
      canonicalKey: `google-docs:${documentId}`,
      urlHash: linkedDocUrlHash(normalizedUrl),
      origin,
    };
  }

  if (host === "drive.google.com") {
    let fileId: string | null = null;
    const fileMatch = GOOGLE_DRIVE_FILE_PATH.exec(parsed.pathname);
    if (fileMatch?.[1] !== undefined) {
      fileId = fileMatch[1];
    } else if (GOOGLE_DRIVE_OPEN_PATH.test(parsed.pathname)) {
      fileId = parsed.searchParams.get("id")?.trim() ?? null;
    }
    if (fileId === null || !GOOGLE_ID.test(fileId)) {
      return null;
    }
    const normalizedUrl = `https://docs.google.com/document/d/${fileId}`;
    return {
      provider: "google-docs",
      resolution: "fetchable",
      documentId: fileId,
      tabId: null,
      anchor: null,
      needsMimeCheck: true,
      titleHint: nonEmpty(explicitTitle),
      url: parsed.toString(),
      canonicalKey: `google-docs:${fileId}`,
      urlHash: linkedDocUrlHash(normalizedUrl),
      origin,
    };
  }

  return null;
};

/**
 * Parses a single URL into a recognized Notion or Google Docs `LinkedDocRef`, or returns `null` if
 * the URL is not a supported Notion or Google Docs/Drive link.
 */
export const parseLinkedDocUrl = (
  rawUrl: string,
  origin: LinkedDocOriginKind = "panel_message",
  explicitTitle?: string,
): LinkedDocRef | null => {
  const trimmed = rawUrl.trim();
  if (!URL.canParse(trimmed)) {
    return null;
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  return parseNotionUrl(parsed, origin, explicitTitle) ?? parseGoogleDocsUrl(parsed, origin, explicitTitle);
};

/** Strips trailing sentence punctuation and Slack `<url|label>` suffixes from a raw URL match. */
const cleanExtractedUrl = (raw: string): string => {
  // Slack mrkdwn links: `<https://example.com/path|Label>` -> stop before `|`.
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

/**
 * Extracts all recognized Notion and Google Docs/Drive links from plain text or Markdown
 * (including Slack `<url|label>` links), deduplicated by canonical identity in first-seen order.
 */
export const extractLinkedDocUrls = (
  text: string,
  origin: LinkedDocOriginKind = "panel_message",
): readonly LinkedDocRef[] => {
  const result: LinkedDocRef[] = [];
  const byKey = new Map<string, number>();
  for (const match of text.matchAll(URL_IN_TEXT)) {
    const cleaned = cleanExtractedUrl(match[0]);
    const ref = parseLinkedDocUrl(cleaned, origin);
    if (ref === null) continue;
    const existingIndex = byKey.get(ref.canonicalKey);
    if (existingIndex === undefined) {
      byKey.set(ref.canonicalKey, result.length);
      result.push(ref);
      continue;
    }
    // Upgrade a Google Doc ref if a later mention adds `?tab=` or a direct `docs.google.com` link over a Drive link.
    const existing = result[existingIndex];
    if (existing?.provider === "google-docs" && ref.provider === "google-docs") {
      if ((existing.tabId === null && ref.tabId !== null) || (existing.needsMimeCheck && !ref.needsMimeCheck)) {
        result[existingIndex] = {
          ...existing,
          tabId: existing.tabId ?? ref.tabId,
          anchor: existing.anchor ?? ref.anchor,
          needsMimeCheck: existing.needsMimeCheck && ref.needsMimeCheck,
        };
      }
    }
  }
  return result;
};

/**
 * Whether an author is trusted to trigger linked-doc pre-fetch (ADR 0057, ADR 0076, F-178/c2):
 * - A linked ostra member (`linkedMembers.has(author.id)`) is always trusted;
 * - An outside author on a public repository (`author.outside === true`, or `publicRepo === true`
 *   with `authorAssociation === "NONE"`) is **never** trusted to trigger pre-fetch;
 * - Private trackers / authors without an outside flag remain trusted.
 */
export const isLinkedDocAuthorTrusted = (
  author: LinkedDocAuthor | null | undefined,
  linkedMembers: ReadonlySet<string> = new Set(),
): boolean => {
  if (author === null || author === undefined) {
    return true;
  }
  if (author.id !== null && linkedMembers.has(author.id)) {
    return true;
  }
  if (isOutsideAuthor({ id: author.id, outside: author.outside ?? null }, null)) {
    return false;
  }
  if (author.publicRepo === true && author.authorAssociation?.toUpperCase() === "NONE") {
    return false;
  }
  return true;
};

/**
 * Extracts and deduplicates Notion and Google Docs links across ticket descriptions, comments,
 * attachments, issue commands, Slack prompts, and panel messages, skipping ostra's own comments
 * and untrusted outside authors on public repositories (`F-178/c1`, `F-178/c2`).
 */
export const extractLinkedDocsFromSources = (
  sources: readonly LinkedDocSource[],
  options: { readonly linkedMembers?: ReadonlySet<string> } = {},
): LinkedDocsExtractionResult => {
  const linkedMembers = options.linkedMembers ?? new Set<string>();
  const docs: LinkedDocRef[] = [];
  const byKey = new Map<string, number>();
  let skippedUntrustedSources = 0;

  const pushRef = (ref: LinkedDocRef): void => {
    const existingIndex = byKey.get(ref.canonicalKey);
    if (existingIndex === undefined) {
      byKey.set(ref.canonicalKey, docs.length);
      docs.push(ref);
      return;
    }
    const existing = docs[existingIndex];
    if (existing?.provider === "google-docs" && ref.provider === "google-docs") {
      if ((existing.tabId === null && ref.tabId !== null) || (existing.needsMimeCheck && !ref.needsMimeCheck)) {
        docs[existingIndex] = {
          ...existing,
          tabId: existing.tabId ?? ref.tabId,
          anchor: existing.anchor ?? ref.anchor,
          needsMimeCheck: existing.needsMimeCheck && ref.needsMimeCheck,
        };
      }
    }
  };

  for (const source of sources) {
    switch (source.kind) {
      case "ticket_description": {
        if (!isLinkedDocAuthorTrusted(source.author, linkedMembers)) {
          skippedUntrustedSources += 1;
          continue;
        }
        for (const ref of extractLinkedDocUrls(source.text, source.kind)) {
          pushRef(ref);
        }
        break;
      }
      case "ticket_comment": {
        if (source.isOstra === true) {
          continue;
        }
        if (!isLinkedDocAuthorTrusted(source.author, linkedMembers)) {
          skippedUntrustedSources += 1;
          continue;
        }
        for (const ref of extractLinkedDocUrls(source.text, source.kind)) {
          pushRef(ref);
        }
        break;
      }
      case "ticket_link": {
        if (!isLinkedDocAuthorTrusted(source.author, linkedMembers)) {
          skippedUntrustedSources += 1;
          continue;
        }
        const ref = parseLinkedDocUrl(source.url, source.kind, source.title);
        if (ref !== null) {
          pushRef(ref);
        }
        break;
      }
      case "issue_command": {
        if (!isLinkedDocAuthorTrusted(source.author, linkedMembers)) {
          skippedUntrustedSources += 1;
          continue;
        }
        for (const ref of extractLinkedDocUrls(source.text, source.kind)) {
          pushRef(ref);
        }
        break;
      }
      case "slack_prompt":
      case "panel_message": {
        for (const ref of extractLinkedDocUrls(source.text, source.kind)) {
          pushRef(ref);
        }
        break;
      }
      default:
        source satisfies never;
    }
  }

  return { docs, skippedUntrustedSources };
};

const SLUG_MAX_CHARS = 80;

/**
 * Builds a deterministic, filesystem-safe lowercase slug for `.ostra/docs/<slug>.md`:
 * strips accents and unsafe characters, avoids Windows reserved device names, caps length, and
 * falls back to `<provider>-<short-id>` when no title is available.
 */
export const linkedDocSlug = (input: {
  readonly provider: LinkedDocProvider;
  readonly title?: string | null;
  readonly docId: string;
}): string => {
  const shortId = input.docId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 8) || "doc";
  const rawTitle = (input.title ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  let slug = rawTitle === "" ? `${input.provider}-${shortId}` : rawTitle;
  if (WINDOWS_RESERVED_SLUG.test(slug)) {
    slug = `${input.provider}-${slug}`;
  }
  slug = slug.slice(0, SLUG_MAX_CHARS).replace(/-+$/, "");
  if (slug === "" || WINDOWS_RESERVED_SLUG.test(slug)) {
    slug = `${input.provider}-${shortId}`;
  }
  return slug;
};

/**
 * Produces a unique safe `.ostra/docs/<slug>.md` filename and box path (`docs/<slug>.md`,
 * validated by `safeFileNameSchema` and `fileBoxPathSchema`) with case-insensitive deduplication
 * against `taken` filenames/paths.
 */
export const linkedDocBoxPath = (
  input: { readonly provider: LinkedDocProvider; readonly title?: string | null; readonly docId: string },
  taken: readonly string[] = [],
): { readonly slug: string; readonly fileName: SafeFileName; readonly boxPath: FileBoxPath } => {
  const used = new Set(
    taken.map((entry) => {
      const base = entry.split("/").at(-1) ?? entry;
      return base.toLowerCase();
    }),
  );
  const baseSlug = linkedDocSlug(input);
  let slug = baseSlug;
  let candidateName = `${slug}${FILE_TEXT_SUFFIX}`;
  for (let n = 2; used.has(candidateName.toLowerCase()); n += 1) {
    const suffix = `-${String(n)}`;
    slug = `${baseSlug.slice(0, SLUG_MAX_CHARS - suffix.length).replace(/-+$/, "") || input.provider}${suffix}`;
    candidateName = `${slug}${FILE_TEXT_SUFFIX}`;
  }
  const fileName = safeFileNameSchema.parse(candidateName);
  const boxPath = fileBoxPathSchema.parse(fileBoxPathOf({ folder: DOCS_FILES_FOLDER, name: fileName }));
  return { slug, fileName, boxPath };
};

/**
 * Plans which extracted linked docs to pre-fetch within `limits.maxDocs` (`OSTRA_LINKED_DOCS_MAX`),
 * separating `hint-only` URLs (kept as hints for live MCP search) and over-cap fetchable links.
 */
export const planLinkedDocPrefetch = (
  docs: readonly LinkedDocRef[],
  limits: LinkedDocLimits = { maxDocs: DEFAULT_LINKED_DOCS_MAX, maxBytes: DEFAULT_LINKED_DOCS_MAX_BYTES },
): LinkedDocPrefetchPlan => {
  const maxDocs = Math.max(0, limits.maxDocs);
  const toFetch: (NotionLinkedDocRef | GoogleDocsLinkedDocRef)[] = [];
  const hints: NotionLinkedDocRef[] = [];
  const overCap: (NotionLinkedDocRef | GoogleDocsLinkedDocRef)[] = [];

  for (const doc of docs) {
    if (doc.resolution === "hint-only") {
      hints.push(doc);
      continue;
    }
    if (toFetch.length < maxDocs) {
      toFetch.push(doc);
    } else {
      overCap.push(doc);
    }
  }
  return { toFetch, hints, overCap };
};

/**
 * Bounds a pre-fetched linked document's Markdown to `maxBytes` (`OSTRA_LINKED_DOCS_MAX_KIB * 1024`),
 * never splitting multi-byte UTF-8 code points, and reports whether truncation occurred.
 */
export const capLinkedDocMarkdown = (
  markdown: string,
  maxBytes: number = DEFAULT_LINKED_DOCS_MAX_BYTES,
): { readonly content: string; readonly bytes: number; readonly truncated: boolean } => {
  const safeMax = Math.max(0, maxBytes);
  const originalBytes = utf8ByteLength(markdown);
  if (originalBytes <= safeMax) {
    return { content: markdown, bytes: originalBytes, truncated: false };
  }
  const content = truncateBytes(markdown, safeMax);
  return { content, bytes: utf8ByteLength(content), truncated: true };
};
