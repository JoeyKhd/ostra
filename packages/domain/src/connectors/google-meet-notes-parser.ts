import type { OutboundDeps } from "../library/outbound.ts";
import { getGoogleDocument, renderGoogleDocToMarkdown } from "./google-docs-client.ts";
import type {
  GoogleApiResult,
  GoogleDocTab,
  GoogleDocument,
  GoogleParagraph,
  GoogleStructuralElement,
} from "./google-docs-client.ts";
import { extractGoogleDocIdFromInput } from "./google-meet-client.ts";
import type {
  GoogleMeetParticipant,
  GoogleMeetRateBudget,
  GoogleMeetTranscriptEntry,
} from "./google-meet-client.ts";

// Milestone 17 (F-181, ADR 0080, ticket 04): Gemini "Take notes for me" two-tab Google Docs parser
// (`Quick notes` + `Full notes` + recursive `childTabs`), `@Person` smart-chip & `RichLink`
// extraction, deterministic `Outside attendees` attendance trust detection, transcript formatting,
// and the `readMeetingDocument` bridge over Milestone 16's `documents.get?includeTabsContent=true`.

export const MEETING_DECISION_STATUSES = [
  "aligned",
  "needs_further_discussion",
  "disagreed",
  "shelved",
  "unspecified",
] as const;

export type ParsedMeetingDecisionStatus = (typeof MEETING_DECISION_STATUSES)[number];

export type ParsedPersonMention = {
  readonly name: string | null;
  readonly email: string | null;
  readonly personId: string | null;
};

export type ParsedRichLink = {
  readonly title: string | null;
  readonly uri: string;
  readonly mimeType: string | null;
  readonly richLinkId: string | null;
  /** Extracted Google Doc ID when `uri` points to a Google Doc, else `null`. */
  readonly linkedDocId: string | null;
};

export type ParsedMeetingDecision = {
  readonly text: string;
  readonly status: ParsedMeetingDecisionStatus;
  readonly rawText: string;
};

export type ParsedMeetingActionItem = {
  readonly text: string;
  readonly assigneeName: string | null;
  readonly assigneeEmail: string | null;
  readonly mentions: readonly ParsedPersonMention[];
  readonly sourceTabTitle: string;
};

export type ParsedMeetingDocTab = {
  readonly tabId: string;
  readonly title: string;
  readonly nestingLevel: number;
  readonly markdown: string;
  readonly summary: string | null;
  readonly decisions: readonly ParsedMeetingDecision[];
  readonly nextSteps: readonly ParsedMeetingActionItem[];
  readonly details: string | null;
  readonly personMentions: readonly ParsedPersonMention[];
  readonly richLinks: readonly ParsedRichLink[];
  readonly childTabs: readonly ParsedMeetingDocTab[];
};

export type ParsedGeminiMeetingDoc = {
  readonly documentId: string;
  readonly title: string;
  readonly revisionId: string | null;
  readonly hasTwoGeminiTabs: boolean;
  readonly quickNotesMarkdown: string | null;
  readonly fullNotesMarkdown: string | null;
  readonly fullDocumentMarkdown: string;
  readonly summary: string | null;
  readonly decisions: readonly ParsedMeetingDecision[];
  readonly nextSteps: readonly ParsedMeetingActionItem[];
  readonly details: string | null;
  readonly personMentions: readonly ParsedPersonMention[];
  readonly richLinks: readonly ParsedRichLink[];
  readonly tabs: readonly ParsedMeetingDocTab[];
};

type SectionKind = "none" | "summary" | "decisions" | "next_steps" | "details" | "other";

const HEADING_STYLE_TYPES = new Set([
  "TITLE",
  "SUBTITLE",
  "HEADING_1",
  "HEADING_2",
  "HEADING_3",
  "HEADING_4",
  "HEADING_5",
  "HEADING_6",
]);

const normalizeHeadingLabel = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^#+\s*/, "")
    .replace(/[:\s]+$/, "")
    .replace(/\s+/g, " ");

const classifySectionHeading = (rawText: string): SectionKind => {
  const label = normalizeHeadingLabel(rawText);
  if (label === "summary" || label === "meeting summary") {
    return "summary";
  }
  if (label === "decisions" || label === "key decisions") {
    return "decisions";
  }
  if (
    label === "next steps" ||
    label === "suggested next steps" ||
    label === "action items" ||
    label === "follow-ups" ||
    label === "follow ups"
  ) {
    return "next_steps";
  }
  if (label === "details" || label === "meeting details" || label === "notes") {
    return "details";
  }
  return "other";
};

const DECISION_STATUS_PATTERNS: readonly {
  readonly status: Exclude<ParsedMeetingDecisionStatus, "unspecified">;
  readonly regex: RegExp;
}[] = [
  { status: "aligned", regex: /^(?:\[\s*aligned\s*\]|\(\s*aligned\s*\)|aligned\s*:)\s*/i },
  {
    status: "needs_further_discussion",
    regex:
      /^(?:\[\s*needs?\s+further\s+discussions?\s*\]|\(\s*needs?\s+further\s+discussions?\s*\)|needs?\s+further\s+discussions?\s*:)\s*/i,
  },
  { status: "disagreed", regex: /^(?:\[\s*disagreed\s*\]|\(\s*disagreed\s*\)|disagreed\s*:)\s*/i },
  { status: "shelved", regex: /^(?:\[\s*shelved\s*\]|\(\s*shelved\s*\)|shelved\s*:)\s*/i },
];

const parseDecisionLine = (rawText: string): ParsedMeetingDecision => {
  const trimmed = rawText.trim();
  for (const { status, regex } of DECISION_STATUS_PATTERNS) {
    const match = regex.exec(trimmed);
    if (match !== null) {
      const remainder = trimmed.slice(match[0].length).trim();
      return {
        text: remainder !== "" ? remainder : trimmed,
        status,
        rawText: trimmed,
      };
    }
  }
  return {
    text: trimmed,
    status: "unspecified",
    rawText: trimmed,
  };
};

type ExtractedParagraph = {
  readonly plainText: string;
  readonly isHeading: boolean;
  readonly isBullet: boolean;
  readonly persons: readonly ParsedPersonMention[];
  readonly richLinks: readonly ParsedRichLink[];
};

const extractParagraph = (paragraph: GoogleParagraph, excludeSuggestions: boolean): ExtractedParagraph => {
  const textParts: string[] = [];
  const persons: ParsedPersonMention[] = [];
  const richLinks: ParsedRichLink[] = [];

  for (const element of paragraph.elements ?? []) {
    if (element.textRun?.content !== undefined) {
      if (excludeSuggestions && (element.textRun.suggestedInsertionIds?.length ?? 0) > 0) {
        continue;
      }
      const cleaned = element.textRun.content.replace(/\r?\n$/, "");
      if (cleaned !== "") {
        textParts.push(cleaned);
      }
      continue;
    }

    if (element.person !== undefined) {
      if (excludeSuggestions && (element.person.suggestedInsertionIds?.length ?? 0) > 0) {
        continue;
      }
      const rawName = element.person.personProperties?.name?.trim() ?? "";
      const rawEmail = element.person.personProperties?.email?.trim() ?? "";
      const name = rawName !== "" ? rawName : null;
      const email = rawEmail !== "" ? rawEmail : null;
      const rawPersonId = element.person.personId?.trim() ?? "";
      const personId = rawPersonId !== "" ? rawPersonId : null;
      if (name !== null || email !== null) {
        persons.push({ name, email, personId });
        textParts.push(name ?? email ?? "");
      }
      continue;
    }

    if (element.richLink !== undefined) {
      if (excludeSuggestions && (element.richLink.suggestedInsertionIds?.length ?? 0) > 0) {
        continue;
      }
      const rawUri = element.richLink.richLinkProperties?.uri?.trim() ?? "";
      const rawTitle = element.richLink.richLinkProperties?.title?.trim() ?? "";
      const title = rawTitle !== "" ? rawTitle : null;
      const rawMimeType = element.richLink.richLinkProperties?.mimeType?.trim() ?? "";
      const rawRichLinkId = element.richLink.richLinkId?.trim() ?? "";
      const mimeType = rawMimeType !== "" ? rawMimeType : null;
      const richLinkId = rawRichLinkId !== "" ? rawRichLinkId : null;
      if (rawUri !== "") {
        richLinks.push({
          title,
          uri: rawUri,
          mimeType,
          richLinkId,
          linkedDocId: extractGoogleDocIdFromInput(rawUri),
        });
      }
      if (title !== null && rawUri !== "") {
        textParts.push(`[${title}](${rawUri})`);
      } else if (rawUri !== "") {
        textParts.push(rawUri);
      } else if (title !== null) {
        textParts.push(title);
      }
    }
  }

  const styleType = paragraph.paragraphStyle?.namedStyleType ?? "NORMAL_TEXT";
  return {
    plainText: textParts.join("").trim(),
    isHeading: HEADING_STYLE_TYPES.has(styleType),
    isBullet: paragraph.bullet !== undefined,
    persons,
    richLinks,
  };
};

const collectStructuralParagraphs = (
  elements: readonly GoogleStructuralElement[],
  excludeSuggestions: boolean,
  out: ExtractedParagraph[],
): void => {
  for (const element of elements) {
    if (element.paragraph !== undefined) {
      const extracted = extractParagraph(element.paragraph, excludeSuggestions);
      if (extracted.plainText !== "" || extracted.persons.length > 0 || extracted.richLinks.length > 0) {
        out.push(extracted);
      }
    }
    if (element.table !== undefined) {
      for (const row of element.table.tableRows ?? []) {
        for (const cell of row.tableCells ?? []) {
          if (cell.content !== undefined) {
            collectStructuralParagraphs(cell.content, excludeSuggestions, out);
          }
        }
      }
    }
  }
};

const dedupePersonMentions = (items: readonly ParsedPersonMention[]): readonly ParsedPersonMention[] => {
  const seen = new Set<string>();
  const out: ParsedPersonMention[] = [];
  for (const item of items) {
    const key =
      item.email !== null
        ? `email:${item.email.toLowerCase()}`
        : `name:${(item.name ?? "").toLowerCase()}:${item.personId ?? ""}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out;
};

const dedupeRichLinks = (items: readonly ParsedRichLink[]): readonly ParsedRichLink[] => {
  const seen = new Set<string>();
  const out: ParsedRichLink[] = [];
  for (const item of items) {
    if (seen.has(item.uri)) {
      continue;
    }
    seen.add(item.uri);
    out.push(item);
  }
  return out;
};

const parseTabTree = (
  tab: GoogleDocTab,
  renderedMarkdownByTabId: ReadonlyMap<string, string>,
  fallbackId: string,
  depth: number,
  excludeSuggestions: boolean,
): ParsedMeetingDocTab => {
  const tabId = tab.tabProperties?.tabId ?? fallbackId;
  const title = tab.tabProperties?.title ?? tabId;
  const nestingLevel = tab.tabProperties?.nestingLevel ?? depth;
  const bodyElements = tab.documentTab?.body?.content ?? [];

  const paragraphs: ExtractedParagraph[] = [];
  collectStructuralParagraphs(bodyElements, excludeSuggestions, paragraphs);

  const summaryLines: string[] = [];
  const decisions: ParsedMeetingDecision[] = [];
  const nextSteps: ParsedMeetingActionItem[] = [];
  const detailsLines: string[] = [];
  const allPersons: ParsedPersonMention[] = [];
  const allRichLinks: ParsedRichLink[] = [];

  let currentSection: SectionKind = "none";

  for (const para of paragraphs) {
    allPersons.push(...para.persons);
    allRichLinks.push(...para.richLinks);

    if (para.isHeading && !para.isBullet) {
      currentSection = classifySectionHeading(para.plainText);
      continue;
    }

    if (para.plainText === "") {
      continue;
    }

    switch (currentSection) {
      case "summary":
        summaryLines.push(para.plainText);
        break;
      case "decisions":
        decisions.push(parseDecisionLine(para.plainText));
        break;
      case "next_steps": {
        const primaryMention = para.persons[0];
        nextSteps.push({
          text: para.plainText,
          assigneeName: primaryMention?.name ?? null,
          assigneeEmail: primaryMention?.email ?? null,
          mentions: para.persons,
          sourceTabTitle: title,
        });
        break;
      }
      case "details":
        detailsLines.push(para.plainText);
        break;
      case "none":
      case "other":
        break;
      default: {
        currentSection satisfies never;
      }
    }
  }

  const childTabs = (tab.childTabs ?? []).map((child, idx) =>
    parseTabTree(child, renderedMarkdownByTabId, `${tabId}.${String(idx)}`, depth + 1, excludeSuggestions),
  );

  return {
    tabId,
    title,
    nestingLevel,
    markdown: renderedMarkdownByTabId.get(tabId) ?? "",
    summary: summaryLines.length > 0 ? summaryLines.join("\n\n") : null,
    decisions,
    nextSteps,
    details: detailsLines.length > 0 ? detailsLines.join("\n\n") : null,
    personMentions: dedupePersonMentions(allPersons),
    richLinks: dedupeRichLinks(allRichLinks),
    childTabs,
  };
};

const flattenParsedTabs = (tabs: readonly ParsedMeetingDocTab[]): readonly ParsedMeetingDocTab[] => {
  const out: ParsedMeetingDocTab[] = [];
  for (const tab of tabs) {
    out.push(tab);
    out.push(...flattenParsedTabs(tab.childTabs));
  }
  return out;
};

const isTabTitled = (tab: ParsedMeetingDocTab, targetLower: string): boolean =>
  tab.title.trim().toLowerCase() === targetLower;

/**
 * Parses a Google Docs REST v1 AST fetched with `includeTabsContent=true` into structured Gemini
 * meeting notes (`Quick notes` + `Full notes` + recursive `childTabs`, `Summary`, `Decisions` with
 * statuses, `Next steps` with `PersonProperties.name`/`email`, `Details`, and `RichLink`s).
 * Gracefully preserves full Markdown for renamed or non-English tabs and single-tab Docs.
 */
export const parseGeminiMeetingNotesDoc = (
  doc: GoogleDocument,
  options: { readonly excludeSuggestions?: boolean } = {},
): ParsedGeminiMeetingDoc => {
  const excludeSuggestions = options.excludeSuggestions ?? true;
  const rendered = renderGoogleDocToMarkdown(doc, { excludeSuggestions });
  const renderedByTabId = new Map<string, string>();
  const walkRendered = (tabs: typeof rendered.tabs): void => {
    for (const tab of tabs) {
      renderedByTabId.set(tab.tabId, tab.markdown);
      walkRendered(tab.childTabs);
    }
  };
  walkRendered(rendered.tabs);

  const syntheticTabs: readonly GoogleDocTab[] =
    doc.tabs !== undefined && doc.tabs.length > 0
      ? doc.tabs
      : [
          {
            tabProperties: { tabId: "t.0", title: doc.title, index: 0, nestingLevel: 0 },
            documentTab: { body: doc.body },
          },
        ];

  const parsedTabs = syntheticTabs.map((tab, idx) =>
    parseTabTree(tab, renderedByTabId, `t.${String(idx)}`, 0, excludeSuggestions),
  );
  const allTabs = flattenParsedTabs(parsedTabs);

  const quickNotesTab = allTabs.find((tab) => isTabTitled(tab, "quick notes")) ?? null;
  const fullNotesTab = allTabs.find((tab) => isTabTitled(tab, "full notes")) ?? null;

  const summary =
    fullNotesTab?.summary ??
    quickNotesTab?.summary ??
    allTabs.find((tab) => tab.summary !== null)?.summary ??
    null;

  const decisions: readonly ParsedMeetingDecision[] =
    fullNotesTab !== null && fullNotesTab.decisions.length > 0
      ? fullNotesTab.decisions
      : quickNotesTab !== null && quickNotesTab.decisions.length > 0
        ? quickNotesTab.decisions
        : allTabs.flatMap((tab) => tab.decisions);

  const nextSteps: readonly ParsedMeetingActionItem[] =
    fullNotesTab !== null && fullNotesTab.nextSteps.length > 0
      ? fullNotesTab.nextSteps
      : quickNotesTab !== null && quickNotesTab.nextSteps.length > 0
        ? quickNotesTab.nextSteps
        : allTabs.flatMap((tab) => tab.nextSteps);

  const details =
    fullNotesTab?.details ??
    quickNotesTab?.details ??
    allTabs.find((tab) => tab.details !== null)?.details ??
    null;

  const personMentions = dedupePersonMentions(allTabs.flatMap((tab) => tab.personMentions));
  const richLinks = dedupeRichLinks(allTabs.flatMap((tab) => tab.richLinks));

  return {
    documentId: doc.documentId,
    title: doc.title,
    revisionId: doc.revisionId ?? null,
    hasTwoGeminiTabs: quickNotesTab !== null && fullNotesTab !== null,
    quickNotesMarkdown: quickNotesTab?.markdown ?? null,
    fullNotesMarkdown: fullNotesTab?.markdown ?? null,
    fullDocumentMarkdown: rendered.markdown,
    summary,
    decisions,
    nextSteps,
    details,
    personMentions,
    richLinks,
    tabs: parsedTabs,
  };
};

// --- Multi-tab Docs reader bridge ---

export type ReadMeetingDocumentResult = {
  readonly document: GoogleDocument;
  readonly parsed: ParsedGeminiMeetingDoc;
};

/**
 * Reads a Google Doc via Milestone 16's `documents.get?includeTabsContent=true` reader and parses
 * Gemini's two-tab structure (`Quick notes` + `Full notes`, `PersonProperties.email`, `RichLink`).
 */
export const readMeetingDocument = async (
  deps: OutboundDeps,
  accessToken: string,
  input: {
    readonly documentId: string;
    readonly apiBaseUrlOverride?: string | null;
    readonly deadlineMs?: number;
    readonly rateBudget?: GoogleMeetRateBudget;
    readonly rateBudgetKey?: string;
    readonly excludeSuggestions?: boolean;
  },
): Promise<GoogleApiResult<ReadMeetingDocumentResult>> => {
  const budgetKey = input.rateBudgetKey ?? "default";
  if (input.rateBudget !== undefined) {
    const decision = input.rateBudget.consume(budgetKey, 1);
    if (!decision.allowed) {
      return {
        ok: false,
        error: {
          kind: "rate-limited",
          status: 429,
          retryAfterSeconds: decision.retryAfterSeconds,
        },
      };
    }
  }

  const docRes = await getGoogleDocument(deps, accessToken, {
    documentId: input.documentId,
    ...(input.apiBaseUrlOverride === undefined ? {} : { apiBaseUrlOverride: input.apiBaseUrlOverride }),
    ...(input.deadlineMs === undefined ? {} : { deadlineMs: input.deadlineMs }),
  });
  if (!docRes.ok) {
    if (docRes.error.kind === "rate-limited" && input.rateBudget !== undefined) {
      input.rateBudget.recordRateLimited(budgetKey, docRes.error.retryAfterSeconds);
    }
    return docRes;
  }

  return {
    ok: true,
    data: {
      document: docRes.data,
      parsed: parseGeminiMeetingNotesDoc(docRes.data, {
        ...(input.excludeSuggestions === undefined ? {} : { excludeSuggestions: input.excludeSuggestions }),
      }),
    },
  };
};

// --- Deterministic `Outside attendees` attendance trust detection (F-181/c3, ADR 0080 Q412) ---

export const MEETING_ATTENDANCE_TRUST_VALUES = ["internal_only", "outside_attendees", "unknown"] as const;
export type MeetingAttendanceTrust = (typeof MEETING_ATTENDANCE_TRUST_VALUES)[number];

export type AttendanceTrustReason =
  | "anonymous_participant"
  | "phone_participant"
  | "unknown_participant"
  | "external_email_domain"
  | "no_participants";

export type MeetingAttendanceClassification = {
  readonly trust: MeetingAttendanceTrust;
  readonly reasons: readonly AttendanceTrustReason[];
  readonly internalCount: number;
  readonly anonymousCount: number;
  readonly phoneCount: number;
  readonly externalEmailCount: number;
};

const extractEmailDomain = (rawEmail: string): string | null => {
  const trimmed = rawEmail.trim().toLowerCase();
  const atIndex = trimmed.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return null;
  }
  const domain = trimmed.slice(atIndex + 1).trim();
  return domain.includes(".") && !/\s/.test(domain) ? domain : null;
};

const normalizeDomain = (raw: string): string | null => {
  const cleaned = raw.trim().toLowerCase().replace(/^@+/, "");
  return cleaned.includes(".") && !/\s/.test(cleaned) ? cleaned : null;
};

/**
 * Deterministically classifies meeting attendance trust from Meet `participants` (`signedinUser`,
 * `anonymousUser`, `phoneUser`) and optional email addresses against the organization's verified
 * Workspace domain(s). Never logs or returns raw emails or names.
 */
export const classifyMeetAttendanceTrust = (
  participants: readonly GoogleMeetParticipant[],
  options: {
    readonly workspaceDomains?: readonly string[];
    readonly participantEmails?: readonly string[];
    readonly docPersonEmails?: readonly string[];
  } = {},
): MeetingAttendanceClassification => {
  const allowedDomains = new Set<string>();
  for (const domain of options.workspaceDomains ?? []) {
    const normalized = normalizeDomain(domain);
    if (normalized !== null) {
      allowedDomains.add(normalized);
    }
  }

  let internalCount = 0;
  let anonymousCount = 0;
  let phoneCount = 0;
  let unknownKindCount = 0;
  const candidateEmails: string[] = [
    ...(options.participantEmails ?? []),
    ...(options.docPersonEmails ?? []),
  ];

  for (const participant of participants) {
    switch (participant.identity.kind) {
      case "signedinUser": {
        internalCount += 1;
        if (participant.identity.displayName.includes("@")) {
          candidateEmails.push(participant.identity.displayName);
        }
        break;
      }
      case "anonymousUser":
        anonymousCount += 1;
        break;
      case "phoneUser":
        phoneCount += 1;
        break;
      case "unknown":
        unknownKindCount += 1;
        break;
      default: {
        participant.identity satisfies never;
      }
    }
  }

  let externalEmailCount = 0;
  if (allowedDomains.size > 0) {
    const seenExternal = new Set<string>();
    for (const email of candidateEmails) {
      const domain = extractEmailDomain(email);
      if (domain !== null && !allowedDomains.has(domain)) {
        const lowerEmail = email.trim().toLowerCase();
        if (!seenExternal.has(lowerEmail)) {
          seenExternal.add(lowerEmail);
          externalEmailCount += 1;
        }
      }
    }
  }

  const reasons: AttendanceTrustReason[] = [];
  if (anonymousCount > 0) {
    reasons.push("anonymous_participant");
  }
  if (phoneCount > 0) {
    reasons.push("phone_participant");
  }
  if (unknownKindCount > 0) {
    reasons.push("unknown_participant");
  }
  if (externalEmailCount > 0) {
    reasons.push("external_email_domain");
  }

  if (reasons.length > 0) {
    return {
      trust: "outside_attendees",
      reasons,
      internalCount,
      anonymousCount,
      phoneCount,
      externalEmailCount,
    };
  }

  if (participants.length === 0) {
    return {
      trust: "unknown",
      reasons: ["no_participants"],
      internalCount: 0,
      anonymousCount: 0,
      phoneCount: 0,
      externalEmailCount: 0,
    };
  }

  return {
    trust: "internal_only",
    reasons: [],
    internalCount,
    anonymousCount: 0,
    phoneCount: 0,
    externalEmailCount: 0,
  };
};

// --- Transcript fallback Markdown formatter ---

const participantLabel = (participant: GoogleMeetParticipant): string => {
  const display = participant.identity.displayName.trim();
  if (display !== "") {
    return display;
  }
  switch (participant.identity.kind) {
    case "signedinUser":
      return participant.identity.user ?? participant.name;
    case "anonymousUser":
      return "Anonymous guest";
    case "phoneUser":
      return "Phone caller";
    case "unknown":
      return "Unknown speaker";
    default: {
      participant.identity satisfies never;
      return "Unknown speaker";
    }
  }
};

const formatUtcClock = (isoTimestamp: string): string => {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) {
    return isoTimestamp;
  }
  return new Date(ms).toISOString().slice(11, 19);
};

/**
 * Formats speaker-attributed Meet `transcripts.entries` joined with `participants` into
 * deterministic timestamped Markdown for transcript fallback and pre-30-day snapshots.
 */
export const formatTranscriptEntriesMarkdown = (
  entries: readonly GoogleMeetTranscriptEntry[],
  participants: readonly GoogleMeetParticipant[] = [],
): string => {
  if (entries.length === 0) {
    return "";
  }
  const speakerByResourceName = new Map<string, string>();
  for (const participant of participants) {
    speakerByResourceName.set(participant.name, participantLabel(participant));
  }
  const lines = entries.map((entry) => {
    const speaker = speakerByResourceName.get(entry.participant) ?? entry.participant;
    const clock = formatUtcClock(entry.startTime);
    const cleanedText = entry.text.replace(/\s+/g, " ").trim();
    return `- [${clock}] **${speaker}**: ${cleanedText}`;
  });
  return `${lines.join("\n")}\n`;
};
