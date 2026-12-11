import { z } from "zod";

// Milestone 17 (F-181, ADR 0080, ticket 05): pure, strictly typed parser for Google Meet Gemini
// "Take notes for me" two-tab Google Docs (`documents.get?includeTabsContent=true`) and speaker-
// attributed Meet REST v2 `transcripts.entries` fallback. Tolerates unknown vendor fields at the
// boundary (`z.looseObject`) and gracefully preserves full Markdown when tabs or headings are
// renamed or in another language. Never logs titles, note text, transcripts or emails.

/** Decision status tags emitted by Gemini "Take notes for me" (`§1`). */
export const meetingDecisionStatuses = [
  "aligned",
  "needs_further_discussion",
  "disagreed",
  "shelved",
  "unknown",
] as const;
export type MeetingDecisionStatus = (typeof meetingDecisionStatuses)[number];

/** One extracted decision from a meeting note (`MeetingNote.decisions` JSON shape). */
export type MeetingDecision = {
  readonly text: string;
  readonly status: MeetingDecisionStatus;
};

/** One extracted action item / next step (`MeetingNote.actionItems` JSON shape). */
export type MeetingActionItem = {
  readonly text: string;
  readonly assigneeName: string | null;
  readonly assigneeEmail: string | null;
};

/** One `RichLink` smart chip extracted from any tab or child tab (e.g. linked transcript Doc). */
export type MeetingRichLink = {
  readonly title: string;
  readonly uri: string;
  readonly mimeType: string | null;
  readonly tabTitle: string;
};

/** One rendered tab (and recursive `childTabs`) from a multi-tab Google Doc. */
export type ParsedMeetingTab = {
  readonly tabId: string;
  readonly title: string;
  readonly nestingLevel: number;
  readonly markdown: string;
  readonly childTabs: readonly ParsedMeetingTab[];
};

/** Structured result of parsing a Gemini "Take notes for me" or pasted Google Doc. */
export type ParsedMeetingNote = {
  readonly documentId: string;
  readonly title: string;
  readonly revisionId: string | null;
  readonly quickNotesMarkdown: string | null;
  readonly fullNotesMarkdown: string | null;
  readonly tabs: readonly ParsedMeetingTab[];
  readonly summary: string | null;
  readonly decisions: readonly MeetingDecision[];
  readonly actionItems: readonly MeetingActionItem[];
  readonly details: string | null;
  readonly richLinks: readonly MeetingRichLink[];
  /** Combined plain/Markdown text across title and all tabs, for deterministic ticket-key matching. */
  readonly searchableText: string;
};

// ---------- Tolerant boundary Zod schemas for Google Docs v1 AST ----------

const meetingTextStyleSchema = z.looseObject({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  link: z.looseObject({ url: z.string().optional() }).optional(),
});

const meetingTextRunSchema = z.looseObject({
  content: z.string().optional(),
  textStyle: meetingTextStyleSchema.optional(),
  suggestedInsertionIds: z.array(z.string()).optional(),
});

const meetingPersonElementSchema = z.looseObject({
  personId: z.string().optional(),
  personProperties: z
    .looseObject({
      name: z.string().optional(),
      email: z.string().optional(),
    })
    .optional(),
});

const meetingRichLinkElementSchema = z.looseObject({
  richLinkId: z.string().optional(),
  richLinkProperties: z
    .looseObject({
      title: z.string().optional(),
      uri: z.string().optional(),
      mimeType: z.string().optional(),
    })
    .optional(),
});

const meetingParagraphElementSchema = z.looseObject({
  startIndex: z.number().optional(),
  endIndex: z.number().optional(),
  textRun: meetingTextRunSchema.optional(),
  person: meetingPersonElementSchema.optional(),
  richLink: meetingRichLinkElementSchema.optional(),
});

const meetingParagraphSchema = z.looseObject({
  elements: z.array(meetingParagraphElementSchema).optional(),
  paragraphStyle: z.looseObject({ namedStyleType: z.string().optional() }).optional(),
  bullet: z.looseObject({ listId: z.string().optional(), nestingLevel: z.number().optional() }).optional(),
});

type MeetingStructuralElement = {
  readonly startIndex?: number | undefined;
  readonly endIndex?: number | undefined;
  readonly paragraph?: z.infer<typeof meetingParagraphSchema> | undefined;
  readonly table?:
    | {
        readonly rows?: number | undefined;
        readonly columns?: number | undefined;
        readonly tableRows?:
          | readonly {
              readonly tableCells?: readonly { readonly content?: readonly MeetingStructuralElement[] | undefined }[] | undefined;
            }[]
          | undefined;
      }
    | undefined;
};

const meetingStructuralElementSchema: z.ZodType<MeetingStructuralElement> = z.lazy(() =>
  z.looseObject({
    startIndex: z.number().optional(),
    endIndex: z.number().optional(),
    paragraph: meetingParagraphSchema.optional(),
    table: z
      .looseObject({
        rows: z.number().optional(),
        columns: z.number().optional(),
        tableRows: z
          .array(
            z.looseObject({
              tableCells: z
                .array(
                  z.looseObject({
                    content: z.array(meetingStructuralElementSchema).optional(),
                  }),
                )
                .optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  }),
);

const meetingBodySchema = z.looseObject({
  content: z.array(meetingStructuralElementSchema).optional(),
});

export type GeminiGoogleDocTab = {
  readonly tabProperties?:
    | {
        readonly tabId?: string | undefined;
        readonly title?: string | undefined;
        readonly index?: number | undefined;
        readonly nestingLevel?: number | undefined;
      }
    | undefined;
  readonly documentTab?: { readonly body?: z.infer<typeof meetingBodySchema> | undefined } | undefined;
  readonly childTabs?: readonly GeminiGoogleDocTab[] | undefined;
};

const geminiGoogleDocTabSchema: z.ZodType<GeminiGoogleDocTab> = z.lazy(() =>
  z.looseObject({
    tabProperties: z
      .looseObject({
        tabId: z.string().optional(),
        title: z.string().optional(),
        index: z.number().optional(),
        nestingLevel: z.number().optional(),
      })
      .optional(),
    documentTab: z
      .looseObject({
        body: meetingBodySchema.optional(),
      })
      .optional(),
    childTabs: z.array(geminiGoogleDocTabSchema).optional(),
  }),
);

/** Tolerant Google Docs REST v1 schema preserving tabs, recursive `childTabs`, `person` and `richLink`. */
export const geminiGoogleDocumentSchema = z.looseObject({
  documentId: z.string().min(1),
  title: z.string(),
  revisionId: z.string().optional(),
  tabs: z.array(geminiGoogleDocTabSchema).optional(),
  body: meetingBodySchema.optional(),
});
export type GeminiGoogleDocument = z.infer<typeof geminiGoogleDocumentSchema>;

// ---------- Tolerant boundary Zod schemas for Meet REST v2 transcripts & participants ----------

/** Tolerant schema for one Meet REST v2 `TranscriptEntry` (`§2`). */
export const meetTranscriptEntrySchema = z.looseObject({
  name: z.string().optional(),
  participant: z.string().min(1),
  text: z.string(),
  languageCode: z.string().optional(),
  startTime: z.string().min(1),
  endTime: z.string().optional(),
});
export type MeetTranscriptEntry = z.infer<typeof meetTranscriptEntrySchema>;

/** Tolerant schema for one Meet REST v2 `Participant` (`§2`). */
export const meetParticipantSchema = z.looseObject({
  name: z.string().optional(),
  signedinUser: z
    .looseObject({
      user: z.string().optional(),
      displayName: z.string().optional(),
    })
    .optional(),
  anonymousUser: z
    .looseObject({
      displayName: z.string().optional(),
    })
    .optional(),
  phoneUser: z
    .looseObject({
      displayName: z.string().optional(),
    })
    .optional(),
  earliestStartTime: z.string().optional(),
  latestEndTime: z.string().optional(),
});
export type MeetParticipant = z.infer<typeof meetParticipantSchema>;

/** Formatted output of `formatTranscriptEntries`. */
export type FormattedTranscript = {
  readonly markdown: string;
  readonly entryCount: number;
  readonly speakers: readonly string[];
};

// ---------- Gemini Docs AST walking & extraction ----------

const HEADING_PREFIX_BY_STYLE: Readonly<Record<string, string>> = {
  TITLE: "# ",
  HEADING_1: "# ",
  HEADING_2: "## ",
  HEADING_3: "### ",
  HEADING_4: "#### ",
  HEADING_5: "##### ",
  HEADING_6: "###### ",
};

type ExtractedPersonChip = {
  readonly name: string | null;
  readonly email: string | null;
};

type ExtractedParagraph = {
  readonly markdown: string;
  readonly plainText: string;
  readonly isHeading: boolean;
  readonly headingStyle: string | null;
  readonly isBullet: boolean;
  readonly nestingLevel: number;
  readonly persons: readonly ExtractedPersonChip[];
  readonly richLinks: readonly Omit<MeetingRichLink, "tabTitle">[];
};

type SectionKey = "summary" | "decisions" | "next_steps" | "details" | "other";

const normalizeHeadingLabel = (text: string): string =>
  text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const classifySectionHeading = (headingText: string): SectionKey => {
  const normalized = normalizeHeadingLabel(headingText);
  if (normalized === "summary" || normalized === "meeting summary" || normalized === "overview") {
    return "summary";
  }
  if (normalized === "decisions" || normalized === "key decisions") {
    return "decisions";
  }
  if (
    normalized === "next steps" ||
    normalized === "suggested next steps" ||
    normalized === "action items" ||
    normalized === "follow ups" ||
    normalized === "follow up items"
  ) {
    return "next_steps";
  }
  if (normalized === "details" || normalized === "discussion details" || normalized === "notes" || normalized === "detailed notes") {
    return "details";
  }
  return "other";
};

const isQuickNotesTabTitle = (title: string): boolean => {
  const normalized = normalizeHeadingLabel(title);
  return normalized === "quick notes" || normalized === "notes" || normalized === "summary";
};

const isFullNotesTabTitle = (title: string): boolean => {
  const normalized = normalizeHeadingLabel(title);
  return normalized === "full notes" || normalized === "detailed notes" || normalized === "meeting notes";
};

const trimOrNull = (value: string | undefined | null): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

const formatInlineRun = (rawText: string, style: z.infer<typeof meetingTextStyleSchema> | undefined): string => {
  const cleaned = rawText.replace(/\r?\n$/, "");
  if (cleaned === "") {
    return "";
  }
  let formatted = cleaned;
  const linkUrl = trimOrNull(style?.link?.url);
  if (linkUrl !== null) {
    formatted = `[${formatted}](${linkUrl})`;
  }
  if (style?.strikethrough === true) {
    formatted = `~~${formatted}~~`;
  }
  if (style?.italic === true) {
    formatted = `*${formatted}*`;
  }
  if (style?.bold === true) {
    formatted = `**${formatted}**`;
  }
  return formatted;
};

const formatPersonChipMarkdown = (chip: ExtractedPersonChip): string => {
  if (chip.name !== null && chip.email !== null) {
    return `@${chip.name} <${chip.email}>`;
  }
  if (chip.name !== null) {
    return `@${chip.name}`;
  }
  if (chip.email !== null) {
    return `@${chip.email}`;
  }
  return "";
};

const formatPersonChipPlain = (chip: ExtractedPersonChip): string => chip.name ?? chip.email ?? "";

const extractParagraph = (
  paragraph: z.infer<typeof meetingParagraphSchema>,
  excludeSuggestions: boolean,
): ExtractedParagraph => {
  const mdParts: string[] = [];
  const plainParts: string[] = [];
  const persons: ExtractedPersonChip[] = [];
  const richLinks: Omit<MeetingRichLink, "tabTitle">[] = [];

  for (const element of paragraph.elements ?? []) {
    if (element.person !== undefined) {
      const name = trimOrNull(element.person.personProperties?.name);
      const email = trimOrNull(element.person.personProperties?.email)?.toLowerCase() ?? null;
      if (name !== null || email !== null) {
        const chip: ExtractedPersonChip = { name, email };
        persons.push(chip);
        mdParts.push(formatPersonChipMarkdown(chip));
        plainParts.push(formatPersonChipPlain(chip));
      }
      continue;
    }

    if (element.richLink !== undefined) {
      const props = element.richLink.richLinkProperties;
      const uri = trimOrNull(props?.uri);
      const title = trimOrNull(props?.title) ?? uri;
      const mimeType = trimOrNull(props?.mimeType);
      if (uri !== null && title !== null) {
        richLinks.push({ title, uri, mimeType });
        mdParts.push(`[${title}](${uri})`);
        plainParts.push(`${title} (${uri})`);
      }
      continue;
    }

    const run = element.textRun;
    if (run?.content === undefined) {
      continue;
    }
    if (excludeSuggestions && (run.suggestedInsertionIds?.length ?? 0) > 0) {
      continue;
    }
    const piece = formatInlineRun(run.content, run.textStyle);
    if (piece !== "") {
      mdParts.push(piece);
    }
    const plain = run.content.replace(/\r?\n$/, "");
    if (plain !== "") {
      plainParts.push(plain);
    }
  }

  const styleType = paragraph.paragraphStyle?.namedStyleType ?? "NORMAL_TEXT";
  const headingPrefix = HEADING_PREFIX_BY_STYLE[styleType];
  const isBullet = paragraph.bullet !== undefined;
  const isHeading = !isBullet && headingPrefix !== undefined;

  return {
    markdown: mdParts.join("").trim(),
    plainText: plainParts.join("").trim(),
    isHeading,
    headingStyle: isHeading ? styleType : null,
    isBullet,
    nestingLevel: Math.max(0, Math.floor(paragraph.bullet?.nestingLevel ?? 0)),
    persons,
    richLinks,
  };
};

const renderTableMarkdown = (
  table: NonNullable<MeetingStructuralElement["table"]>,
  excludeSuggestions: boolean,
  richLinksOut: Omit<MeetingRichLink, "tabTitle">[],
): string => {
  const rows: string[][] = [];
  for (const row of table.tableRows ?? []) {
    const cells: string[] = [];
    for (const cell of row.tableCells ?? []) {
      const cellParts: string[] = [];
      for (const item of cell.content ?? []) {
        if (item.paragraph !== undefined) {
          const extracted = extractParagraph(item.paragraph, excludeSuggestions);
          richLinksOut.push(...extracted.richLinks);
          if (extracted.markdown !== "") {
            cellParts.push(extracted.markdown);
          }
        }
      }
      const normalized = cellParts.join(" ").replaceAll("|", "\\|").replace(/\s+/g, " ").trim();
      cells.push(normalized);
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) {
    return "";
  }
  const colCount = Math.max(...rows.map((row) => row.length));
  const padRow = (row: readonly string[]): string =>
    `| ${Array.from({ length: colCount }, (_, index) => row[index] ?? "").join(" | ")} |`;
  const header = padRow(rows[0] ?? []);
  const divider = `| ${Array.from({ length: colCount }, () => "---").join(" | ")} |`;
  const bodyRows = rows.slice(1).map((row) => padRow(row));
  return [header, divider, ...bodyRows].join("\n");
};

const DECISION_STATUS_PATTERNS: readonly (readonly [RegExp, MeetingDecisionStatus])[] = [
  [/^\s*[([]?\s*aligned\s*[\])]?\s*[:\-–—]?\s*/i, "aligned"],
  [/^\s*[([]?\s*needs\s+further\s+discussions?\s*[\])]?\s*[:\-–—]?\s*/i, "needs_further_discussion"],
  [/^\s*[([]?\s*disagreed\s*[\])]?\s*[:\-–—]?\s*/i, "disagreed"],
  [/^\s*[([]?\s*shelved\s*[\])]?\s*[:\-–—]?\s*/i, "shelved"],
];

const DECISION_SUFFIX_PATTERNS: readonly (readonly [RegExp, MeetingDecisionStatus])[] = [
  [/\s*(?:[([]\s*aligned\s*[\])]|[-–—]\s*aligned)\s*$/i, "aligned"],
  [/\s*(?:[([]\s*needs\s+further\s+discussions?\s*[\])]|[-–—]\s*needs\s+further\s+discussions?)\s*$/i, "needs_further_discussion"],
  [/\s*(?:[([]\s*disagreed\s*[\])]|[-–—]\s*disagreed)\s*$/i, "disagreed"],
  [/\s*(?:[([]\s*shelved\s*[\])]|[-–—]\s*shelved)\s*$/i, "shelved"],
];

/** Parses a Gemini `Decisions` line into `{ text, status }`, recognizing all four Gemini status markers. */
export const parseDecisionLine = (rawLine: string): MeetingDecision => {
  const trimmed = rawLine.trim();
  for (const [pattern, status] of DECISION_STATUS_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match !== null) {
      const remainder = trimmed.slice(match[0].length).trim();
      return { text: remainder === "" ? trimmed : remainder, status };
    }
  }
  for (const [pattern, status] of DECISION_SUFFIX_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match !== null) {
      const remainder = trimmed.slice(0, match.index).trim();
      return { text: remainder === "" ? trimmed : remainder, status };
    }
  }
  return { text: trimmed, status: "unknown" };
};

type ExtractedTabResult = {
  readonly tab: ParsedMeetingTab;
  readonly summaryParts: readonly string[];
  readonly decisions: readonly MeetingDecision[];
  readonly actionItems: readonly MeetingActionItem[];
  readonly detailsParts: readonly string[];
  readonly richLinks: readonly MeetingRichLink[];
};

const extractTab = (
  tab: GeminiGoogleDocTab,
  fallbackId: string,
  depth: number,
  excludeSuggestions: boolean,
): ExtractedTabResult => {
  const tabId = trimOrNull(tab.tabProperties?.tabId) ?? fallbackId;
  const title = trimOrNull(tab.tabProperties?.title) ?? tabId;
  const nestingLevel = tab.tabProperties?.nestingLevel ?? depth;
  const elements = tab.documentTab?.body?.content ?? [];

  const blocks: string[] = [];
  let pendingList: string[] = [];
  let currentSection: SectionKey = "other";

  const summaryParts: string[] = [];
  const decisions: MeetingDecision[] = [];
  const actionItems: MeetingActionItem[] = [];
  const detailsParts: string[] = [];
  const richLinks: MeetingRichLink[] = [];

  const flushList = (): void => {
    if (pendingList.length > 0) {
      blocks.push(pendingList.join("\n"));
      pendingList = [];
    }
  };

  for (const element of elements) {
    if (element.paragraph !== undefined) {
      const para = extractParagraph(element.paragraph, excludeSuggestions);
      for (const link of para.richLinks) {
        richLinks.push({ ...link, tabTitle: title });
      }
      if (para.markdown === "") {
        continue;
      }

      if (para.isHeading) {
        flushList();
        const prefix = (para.headingStyle !== null ? HEADING_PREFIX_BY_STYLE[para.headingStyle] : undefined) ?? "## ";
        blocks.push(`${prefix}${para.markdown}`);
        currentSection = classifySectionHeading(para.plainText);
        continue;
      }

      if (para.isBullet) {
        pendingList.push(`${"  ".repeat(para.nestingLevel)}- ${para.markdown}`);
      } else {
        flushList();
        blocks.push(para.markdown);
      }

      switch (currentSection) {
        case "summary":
          summaryParts.push(para.plainText);
          break;
        case "decisions":
          decisions.push(parseDecisionLine(para.plainText));
          break;
        case "next_steps": {
          const primaryPerson = para.persons[0];
          actionItems.push({
            text: para.plainText,
            assigneeName: primaryPerson?.name ?? null,
            assigneeEmail: primaryPerson?.email ?? null,
          });
          break;
        }
        case "details":
          detailsParts.push(para.markdown);
          break;
        case "other":
          break;
        default:
          currentSection satisfies never;
      }
      continue;
    }

    if (element.table !== undefined) {
      flushList();
      const tableLinks: Omit<MeetingRichLink, "tabTitle">[] = [];
      const tableMd = renderTableMarkdown(element.table, excludeSuggestions, tableLinks);
      for (const link of tableLinks) {
        richLinks.push({ ...link, tabTitle: title });
      }
      if (tableMd !== "") {
        blocks.push(tableMd);
        if (currentSection === "details") {
          detailsParts.push(tableMd);
        }
      }
    }
  }
  flushList();

  const childResults = (tab.childTabs ?? []).map((child, idx) =>
    extractTab(child, `${tabId}.${String(idx)}`, depth + 1, excludeSuggestions),
  );

  const combinedMarkdownParts: string[] = [];
  if (blocks.length > 0) {
    combinedMarkdownParts.push(blocks.join("\n\n"));
  }
  for (const child of childResults) {
    if (child.tab.markdown !== "") {
      const hashes = "#".repeat(Math.min(6, 2 + Math.max(1, child.tab.nestingLevel)));
      combinedMarkdownParts.push(`${hashes} ${child.tab.title}\n\n${child.tab.markdown}`);
    }
  }

  return {
    tab: {
      tabId,
      title,
      nestingLevel,
      markdown: combinedMarkdownParts.join("\n\n"),
      childTabs: childResults.map((c) => c.tab),
    },
    summaryParts: [...summaryParts, ...childResults.flatMap((c) => c.summaryParts)],
    decisions: [...decisions, ...childResults.flatMap((c) => c.decisions)],
    actionItems: [...actionItems, ...childResults.flatMap((c) => c.actionItems)],
    detailsParts: [...detailsParts, ...childResults.flatMap((c) => c.detailsParts)],
    richLinks: [...richLinks, ...childResults.flatMap((c) => c.richLinks)],
  };
};

const deduplicateRichLinks = (links: readonly MeetingRichLink[]): readonly MeetingRichLink[] => {
  const seen = new Set<string>();
  const out: MeetingRichLink[] = [];
  for (const link of links) {
    if (seen.has(link.uri)) {
      continue;
    }
    seen.add(link.uri);
    out.push(link);
  }
  return out;
};

const deduplicateDecisions = (items: readonly MeetingDecision[]): readonly MeetingDecision[] => {
  const seen = new Set<string>();
  const out: MeetingDecision[] = [];
  for (const item of items) {
    const key = `${item.status}:${item.text.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out;
};

const deduplicateActionItems = (items: readonly MeetingActionItem[]): readonly MeetingActionItem[] => {
  const seen = new Set<string>();
  const out: MeetingActionItem[] = [];
  for (const item of items) {
    const key = `${item.assigneeEmail ?? ""}:${item.text.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(item);
  }
  return out;
};

const collectAllTabMarkdown = (tabs: readonly ParsedMeetingTab[]): readonly string[] => {
  const parts: string[] = [];
  for (const tab of tabs) {
    if (tab.markdown !== "") {
      parts.push(`## ${tab.title}\n\n${tab.markdown}`);
    }
  }
  return parts;
};

/**
 * Parses a Google Docs REST v1 multi-tab document (`documents.get?includeTabsContent=true`) into a
 * structured `ParsedMeetingNote`, extracting `Quick notes`, `Full notes`, recursive `childTabs`,
 * `Summary`, `Decisions` (with statuses), `Next steps` (with `@Person` name & email smart chips),
 * `Details`, and `RichLink` references. Gracefully preserves full Markdown when tabs or headings
 * are renamed or in another language (`§1`, `§6`).
 */
export const parseGeminiMeetingDoc = (
  rawDoc: unknown,
  options: { readonly excludeSuggestions?: boolean } = {},
): ParsedMeetingNote => {
  const doc = geminiGoogleDocumentSchema.parse(rawDoc);
  const excludeSuggestions = options.excludeSuggestions ?? true;

  const rawTabs: readonly GeminiGoogleDocTab[] =
    doc.tabs !== undefined && doc.tabs.length > 0
      ? doc.tabs
      : [
          {
            tabProperties: { tabId: "t.0", title: doc.title, nestingLevel: 0 },
            documentTab: { body: doc.body },
          },
        ];

  const extractedTabs = rawTabs.map((tab, idx) => extractTab(tab, `t.${String(idx)}`, 0, excludeSuggestions));

  const quickTab = extractedTabs.find((entry) => isQuickNotesTabTitle(entry.tab.title));
  const fullTab = extractedTabs.find((entry) => entry !== quickTab && isFullNotesTabTitle(entry.tab.title));

  // Preserve full Markdown even if tabs were renamed or written in another language (§1, §6).
  let quickNotesMarkdown = quickTab !== undefined && quickTab.tab.markdown !== "" ? quickTab.tab.markdown : null;
  let fullNotesMarkdown = fullTab !== undefined && fullTab.tab.markdown !== "" ? fullTab.tab.markdown : null;

  if (quickNotesMarkdown === null && fullNotesMarkdown === null) {
    if (extractedTabs.length === 1) {
      const sole = extractedTabs[0];
      fullNotesMarkdown = sole !== undefined && sole.tab.markdown !== "" ? sole.tab.markdown : null;
    } else if (extractedTabs.length >= 2) {
      const first = extractedTabs[0];
      const rest = extractedTabs.slice(1).filter((entry) => entry.tab.markdown !== "");
      quickNotesMarkdown = first !== undefined && first.tab.markdown !== "" ? first.tab.markdown : null;
      fullNotesMarkdown =
        rest.length === 1
          ? (rest[0]?.tab.markdown ?? null)
          : rest.length > 1
            ? rest.map((entry) => `## ${entry.tab.title}\n\n${entry.tab.markdown}`).join("\n\n")
            : null;
    }
  } else {
    // Append any additional top-level tabs beyond Quick/Full notes so zero content is ever lost.
    const extraTabs = extractedTabs.filter(
      (entry) => entry !== quickTab && entry !== fullTab && entry.tab.markdown !== "",
    );
    if (extraTabs.length > 0) {
      const extraBlock = extraTabs.map((entry) => `## ${entry.tab.title}\n\n${entry.tab.markdown}`).join("\n\n");
      fullNotesMarkdown = fullNotesMarkdown === null ? extraBlock : `${fullNotesMarkdown}\n\n${extraBlock}`;
    }
  }

  // Prefer Full notes for detailed Summary/Decisions/ActionItems/Details; fall back to Quick notes and other tabs.
  const orderedForExtraction: readonly ExtractedTabResult[] = [
    ...(fullTab !== undefined ? [fullTab] : []),
    ...extractedTabs.filter((entry) => entry !== fullTab && entry !== quickTab),
    ...(quickTab !== undefined ? [quickTab] : []),
  ];

  const summarySource = orderedForExtraction.find((entry) => entry.summaryParts.length > 0);
  const summary = summarySource !== undefined ? summarySource.summaryParts.join("\n\n") : null;

  const decisions = deduplicateDecisions(orderedForExtraction.flatMap((entry) => entry.decisions));

  const actionItemsFromFull = fullTab !== undefined && fullTab.actionItems.length > 0 ? fullTab.actionItems : [];
  const otherActionItems = orderedForExtraction
    .filter((entry) => entry !== fullTab)
    .flatMap((entry) => entry.actionItems);
  const actionItems = deduplicateActionItems(
    actionItemsFromFull.length > 0 ? actionItemsFromFull : otherActionItems,
  );

  const detailsParts = orderedForExtraction.flatMap((entry) => entry.detailsParts);
  const details = detailsParts.length > 0 ? detailsParts.join("\n\n") : null;

  const richLinks = deduplicateRichLinks(extractedTabs.flatMap((entry) => entry.richLinks));
  const renderedTabs = extractedTabs.map((entry) => entry.tab);
  const searchableText = [doc.title, ...collectAllTabMarkdown(renderedTabs)].join("\n\n").trim();

  return {
    documentId: doc.documentId,
    title: doc.title,
    revisionId: trimOrNull(doc.revisionId),
    quickNotesMarkdown,
    fullNotesMarkdown,
    tabs: renderedTabs,
    summary,
    decisions,
    actionItems,
    details,
    richLinks,
    searchableText,
  };
};

// ---------- Meet REST v2 transcript fallback formatting ----------

const participantKeyVariants = (resourceName: string): readonly string[] => {
  const trimmed = resourceName.trim();
  const lastSlash = trimmed.lastIndexOf("/");
  if (lastSlash === -1) {
    return [trimmed];
  }
  const shortId = trimmed.slice(lastSlash + 1);
  return shortId === "" ? [trimmed] : [trimmed, shortId];
};

const participantDisplayName = (participant: MeetParticipant): string | null =>
  trimOrNull(participant.signedinUser?.displayName) ??
  trimOrNull(participant.anonymousUser?.displayName) ??
  trimOrNull(participant.phoneUser?.displayName);

const formatUtcTimestamp = (iso: string): string => {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso.trim();
  }
  const date = new Date(ms);
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss} UTC`;
};

/**
 * Formats Google Meet REST v2 `TranscriptEntry[]` joined with `Participant[]` into speaker-
 * attributed timestamped Markdown for transcript-only fallback and pre-30-day snapshots (`§2`).
 * Entries are sorted chronologically by `startTime`, preserving original order on ties.
 */
export const formatTranscriptEntries = (
  rawEntries: readonly unknown[],
  rawParticipants: readonly unknown[] = [],
): FormattedTranscript => {
  const entries = rawEntries.map((entry) => meetTranscriptEntrySchema.parse(entry));
  const participants = rawParticipants.map((participant) => meetParticipantSchema.parse(participant));

  const speakerByKey = new Map<string, string>();
  for (const participant of participants) {
    const displayName = participantDisplayName(participant);
    if (displayName === null || participant.name === undefined) {
      continue;
    }
    for (const key of participantKeyVariants(participant.name)) {
      speakerByKey.set(key, displayName);
    }
  }

  const indexed = entries.map((entry, index) => ({
    entry,
    index,
    ms: Date.parse(entry.startTime),
  }));
  indexed.sort((a, b) => {
    const aValid = !Number.isNaN(a.ms);
    const bValid = !Number.isNaN(b.ms);
    if (aValid && bValid && a.ms !== b.ms) {
      return a.ms - b.ms;
    }
    return a.index - b.index;
  });

  const lines: string[] = [];
  const speakersSeen = new Set<string>();
  const speakers: string[] = [];

  for (const { entry } of indexed) {
    const text = entry.text.replace(/\r?\n/g, " ").trim();
    if (text === "") {
      continue;
    }
    let speaker = "Unknown speaker";
    for (const key of participantKeyVariants(entry.participant)) {
      const matched = speakerByKey.get(key);
      if (matched !== undefined) {
        speaker = matched;
        break;
      }
    }
    if (!speakersSeen.has(speaker)) {
      speakersSeen.add(speaker);
      speakers.push(speaker);
    }
    lines.push(`- [${formatUtcTimestamp(entry.startTime)}] **${speaker}:** ${text}`);
  }

  return {
    markdown: lines.join("\n"),
    entryCount: lines.length,
    speakers,
  };
};
