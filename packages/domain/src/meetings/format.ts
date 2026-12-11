import {
  FILES_ROOT_DIR,
  FILE_TEXT_SUFFIX,
  MEETING_FILES_FOLDER,
  SAFE_FILE_NAME_MADE_MAX_CHARS,
  fencedNoteText,
  fileBoxPathOf,
  fileBoxPathSchema,
  markedBlock,
  quotedNoteLine,
  runnerLimits,
  safeFileName,
  safeFileNameSchema,
  truncateBytes,
  untrustedMeetingDataBanner,
  utf8ByteLength,
} from "@ostra/protocol";
import type { FileBoxPath, MeetingAttendanceTrust, MeetingNoteSourceKind, SafeFileName, TicketKey } from "@ostra/protocol";

import type { MeetingActionItem, MeetingDecision, MeetingDecisionStatus } from "./parse.ts";

// Milestone 17 (F-181/c5, F-182/c3, ADR 0044, ADR 0049, ADR 0070, ADR 0080, ticket 05):
// Safe `.ostra/meetings/<slug>.md` filename generation and canonical untrusted Markdown rendering.
// Every untrusted section is wrapped in `markedBlock` + `fencedNoteText` under
// `untrustedMeetingDataBanner`, so prompt-injection attempts, closing backtick fences, forged
// `<ostra-data>` tags, Markdown headings, and shell metacharacters can never break framing.
// Never logs titles, note text, transcripts, or emails.

/** Inline transcript cap in rendered `.ostra/meetings/` snapshots (spec section 5.4: 256 KiB). */
export const MEETING_TRANSCRIPT_INLINE_MAX_BYTES = 256 * 1024;

/** Maximum total size of a rendered meeting note snapshot (aligned with `meeting_notes_read` cap). */
export const MEETING_NOTE_RENDER_MAX_BYTES = runnerLimits.meetingNoteMarkdownMaxBytes;

export type MeetingSlugInput = {
  readonly title: string;
  readonly meetingStartedAt?: Date | number | string | null;
  readonly id?: string | null;
};

export type MeetingFileSlugResult = {
  /** Base slug without `.md` extension. */
  readonly slug: string;
  /** Safe filename (`<YYYY-MM-DD>-<slug>.md` or `<slug>.md`), max 120 chars. */
  readonly fileName: SafeFileName;
  /** Relative path under `.ostra/`: `meetings/<fileName>`. */
  readonly boxPath: FileBoxPath;
  /** Full path from workspace root: `.ostra/meetings/<fileName>`. */
  readonly workspacePath: string;
};

const formatDatePrefixUtc = (value: Date | number | string | null | undefined): string | null => {
  if (value === null || value === undefined) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (Number.isNaN(ms)) {
    return null;
  }
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const slugifyTitle = (rawTitle: string): string =>
  rawTitle
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const shortIdFallback = (id: string | null | undefined): string => {
  const cleaned = (id ?? "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase().slice(0, 8);
  return cleaned === "" ? "meeting" : `meeting-${cleaned}`;
};

/**
 * Generates a deterministic, filesystem-safe `.ostra/meetings/<YYYY-MM-DD>-<slug>.md` filename
 * via `@ostra/protocol`'s `safeFileName`, capped at 120 chars (`SAFE_FILE_NAME_MADE_MAX_CHARS`).
 * Neutralizes path traversal, shell metacharacters, accents, and Windows reserved device names
 * (`CON`, `NUL`, `COM1`, ...). Deduplicates case-insensitively against `taken`.
 */
export const meetingFileSlug = (
  note: MeetingSlugInput,
  taken: readonly string[] = [],
): MeetingFileSlugResult => {
  const used = new Set(
    taken.map((entry) => {
      const base = entry.split("/").at(-1) ?? entry;
      return base.toLowerCase();
    }),
  );

  const datePrefix = formatDatePrefixUtc(note.meetingStartedAt);
  const titleSlug = slugifyTitle(note.title);
  const baseBody = titleSlug === "" ? shortIdFallback(note.id) : titleSlug;
  const rawBaseStem = datePrefix === null ? baseBody : `${datePrefix}-${baseBody}`;

  const firstSafe = safeFileName(`${rawBaseStem}${FILE_TEXT_SUFFIX}`, "md");
  const baseStem = firstSafe.slice(0, -FILE_TEXT_SUFFIX.length);

  let fileName = firstSafe;
  for (let n = 2; used.has(fileName.toLowerCase()); n += 1) {
    const suffix = `-${String(n)}`;
    const maxStem = SAFE_FILE_NAME_MADE_MAX_CHARS - FILE_TEXT_SUFFIX.length - suffix.length;
    const trimmed = baseStem.slice(0, Math.max(1, maxStem)).replace(/[-. ]+$/, "") || "meeting";
    fileName = safeFileName(`${trimmed}${suffix}${FILE_TEXT_SUFFIX}`, "md");
  }

  const validatedFileName = safeFileNameSchema.parse(fileName);
  const boxPath = fileBoxPathSchema.parse(fileBoxPathOf({ folder: MEETING_FILES_FOLDER, name: validatedFileName }));
  return {
    slug: validatedFileName.slice(0, -FILE_TEXT_SUFFIX.length),
    fileName: validatedFileName,
    boxPath,
    workspacePath: `${FILES_ROOT_DIR}/${boxPath}`,
  };
};

// ---------- Canonical untrusted `.ostra/meetings/` & MCP Markdown rendering ----------

export type MeetingNoteForAgent = {
  readonly title: string;
  readonly meetingStartedAt?: Date | number | string | null;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly meetingCode?: string | null;
  readonly linkedTicketKeys?: readonly TicketKey[];
  readonly quickNotesMarkdown?: string | null;
  readonly fullNotesMarkdown?: string | null;
  readonly decisions?: readonly MeetingDecision[];
  readonly actionItems?: readonly MeetingActionItem[];
  readonly transcriptMarkdown?: string | null;
  /** True when a full transcript blob is stored separately (used in the truncation note). */
  readonly hasTranscriptBlob?: boolean;
};

export type RenderMeetingNoteOptions = {
  /** Inline transcript cap in UTF-8 bytes (defaults to `MEETING_TRANSCRIPT_INLINE_MAX_BYTES`, 256 KiB). */
  readonly maxTranscriptBytes?: number;
  /** Total rendered Markdown cap in UTF-8 bytes (defaults to `MEETING_NOTE_RENDER_MAX_BYTES`, 512 KiB). */
  readonly maxTotalBytes?: number;
};

export type RenderedMeetingNote = {
  readonly markdown: string;
  readonly bytes: number;
  readonly transcriptTruncated: boolean;
  readonly contentTruncated: boolean;
};

const attendanceLabel = (trust: MeetingAttendanceTrust): string => {
  switch (trust) {
    case "internal_only":
      return "Internal only";
    case "outside_attendees":
      return "Outside attendees (external, anonymous, or phone callers)";
    case "unknown":
      return "Unknown (participant list unavailable)";
    default:
      return trust satisfies never;
  }
};

const sourceKindLabel = (kind: MeetingNoteSourceKind): string => {
  switch (kind) {
    case "gemini_notes":
      return "Gemini notes";
    case "transcript":
      return "Meet transcript";
    case "pasted_doc":
      return "Pasted Google Doc";
    default:
      return kind satisfies never;
  }
};

const decisionStatusLabel = (status: MeetingDecisionStatus): string => {
  switch (status) {
    case "aligned":
      return "Aligned";
    case "needs_further_discussion":
      return "Needs further discussions";
    case "disagreed":
      return "Disagreed";
    case "shelved":
      return "Shelved";
    case "unknown":
      return "Unmarked";
    default:
      return status satisfies never;
  }
};

const formatIsoOrUnknown = (value: Date | number | string | null | undefined): string => {
  if (value === null || value === undefined) {
    return "Unknown";
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "Unknown" : date.toISOString();
};

const formatDecisionsBlock = (decisions: readonly MeetingDecision[]): string =>
  decisions.map((decision) => `- [${decisionStatusLabel(decision.status)}] ${decision.text}`).join("\n");

const formatActionItemsBlock = (items: readonly MeetingActionItem[]): string =>
  items
    .map((item) => {
      const assigneeParts: string[] = [];
      if (item.assigneeName !== null && item.assigneeName.trim() !== "") {
        assigneeParts.push(`@${item.assigneeName.trim()}`);
      }
      if (item.assigneeEmail !== null && item.assigneeEmail.trim() !== "") {
        assigneeParts.push(`<${item.assigneeEmail.trim()}>`);
      }
      const assigneeSuffix = assigneeParts.length > 0 ? ` (assignee: ${assigneeParts.join(" ")})` : "";
      return `- ${item.text}${assigneeSuffix}`;
    })
    .join("\n");

const TRANSCRIPT_TRUNCATION_NOTE =
  "[Transcript truncated to inline limit; full speaker-attributed transcript is preserved in the meeting note snapshot.]";

const CONTENT_TRUNCATION_NOTE =
  "[Meeting note truncated to fit the agent context cap.]";

const buildSection = (heading: string, label: string, body: string, trailingNote?: string): string => {
  const parts = [`## ${heading}`, markedBlock(label, fencedNoteText(body))];
  if (trailingNote !== undefined) {
    parts.push(trailingNote);
  }
  return parts.join("\n\n");
};

/**
 * Renders the canonical `.ostra/meetings/<slug>.md` (and `meeting_notes_read`) Markdown snapshot
 * for an agent. Every untrusted section is fenced with `fencedNoteText` inside `<ostra-data>`
 * (`markedBlock`) beneath `untrustedMeetingDataBanner`, and inline transcripts are capped at
 * 256 KiB (`maxTranscriptBytes`) with an explicit truncation notice.
 */
export const renderMeetingNoteForAgent = (
  note: MeetingNoteForAgent,
  options: RenderMeetingNoteOptions = {},
): RenderedMeetingNote => {
  const maxTranscriptBytes = Math.max(256, options.maxTranscriptBytes ?? MEETING_TRANSCRIPT_INLINE_MAX_BYTES);
  const maxTotalBytes = Math.max(4096, options.maxTotalBytes ?? MEETING_NOTE_RENDER_MAX_BYTES);

  const metadataLines: string[] = [
    `# Meeting note: ${quotedNoteLine(note.title)}`,
    "",
    untrustedMeetingDataBanner(note.attendanceTrust),
    "",
    `- Date: ${formatIsoOrUnknown(note.meetingStartedAt)}`,
    `- Attendance: ${attendanceLabel(note.attendanceTrust)}`,
    `- Source: ${sourceKindLabel(note.sourceKind)}`,
  ];
  if (note.meetingCode !== undefined && note.meetingCode !== null && note.meetingCode.trim() !== "") {
    metadataLines.push(`- Meet code: ${quotedNoteLine(note.meetingCode)}`);
  }
  if (note.linkedTicketKeys !== undefined && note.linkedTicketKeys.length > 0) {
    metadataLines.push(`- Linked tickets: ${note.linkedTicketKeys.join(", ")}`);
  }

  const sections: string[] = [metadataLines.join("\n")];

  const quick = note.quickNotesMarkdown?.trim() ?? "";
  if (quick !== "") {
    sections.push(buildSection("Quick notes", "meeting-quick-notes", quick));
  }

  const full = note.fullNotesMarkdown?.trim() ?? "";
  if (full !== "") {
    sections.push(buildSection("Full notes", "meeting-full-notes", full));
  }

  if (note.decisions !== undefined && note.decisions.length > 0) {
    sections.push(buildSection("Decisions", "meeting-decisions", formatDecisionsBlock(note.decisions)));
  }

  if (note.actionItems !== undefined && note.actionItems.length > 0) {
    sections.push(buildSection("Next steps", "meeting-next-steps", formatActionItemsBlock(note.actionItems)));
  }

  let transcriptTruncated = false;
  const rawTranscript = note.transcriptMarkdown?.trim() ?? "";
  if (rawTranscript !== "") {
    const rawBytes = utf8ByteLength(rawTranscript);
    if (rawBytes > maxTranscriptBytes) {
      transcriptTruncated = true;
      const cut = truncateBytes(rawTranscript, maxTranscriptBytes);
      const noteLine =
        note.hasTranscriptBlob === true
          ? `${TRANSCRIPT_TRUNCATION_NOTE} (Stored transcript blob exceeds ${String(Math.floor(maxTranscriptBytes / 1024))} KiB.)`
          : TRANSCRIPT_TRUNCATION_NOTE;
      sections.push(buildSection("Transcript excerpt", "meeting-transcript", cut, noteLine));
    } else {
      sections.push(buildSection("Transcript", "meeting-transcript", rawTranscript));
    }
  }

  let rendered = `${sections.join("\n\n")}\n`;
  let bytes = utf8ByteLength(rendered);
  let contentTruncated = false;

  if (bytes > maxTotalBytes) {
    contentTruncated = true;
    // Rebuild cleanly inside the cap by trimming the largest trailing section (transcript, then full notes, then quick notes).
    const baseSections = [metadataLines.join("\n")];
    const remainingBudget = (): number => maxTotalBytes - utf8ByteLength(`${baseSections.join("\n\n")}\n\n${CONTENT_TRUNCATION_NOTE}\n`) - 512;

    const appendBounded = (heading: string, label: string, text: string, noteLine?: string): void => {
      const budget = remainingBudget();
      if (budget <= 128) {
        return;
      }
      if (utf8ByteLength(text) <= budget) {
        baseSections.push(buildSection(heading, label, text, noteLine));
      } else {
        const cut = truncateBytes(text, budget);
        baseSections.push(buildSection(heading, label, cut, noteLine ?? CONTENT_TRUNCATION_NOTE));
      }
    };

    if (quick !== "") {
      appendBounded("Quick notes", "meeting-quick-notes", quick);
    }
    if (note.decisions !== undefined && note.decisions.length > 0) {
      appendBounded("Decisions", "meeting-decisions", formatDecisionsBlock(note.decisions));
    }
    if (note.actionItems !== undefined && note.actionItems.length > 0) {
      appendBounded("Next steps", "meeting-next-steps", formatActionItemsBlock(note.actionItems));
    }
    if (full !== "") {
      appendBounded("Full notes", "meeting-full-notes", full);
    }
    if (rawTranscript !== "") {
      const capped = utf8ByteLength(rawTranscript) > maxTranscriptBytes ? truncateBytes(rawTranscript, maxTranscriptBytes) : rawTranscript;
      if (capped !== rawTranscript) {
        transcriptTruncated = true;
      }
      appendBounded(
        transcriptTruncated ? "Transcript excerpt" : "Transcript",
        "meeting-transcript",
        capped,
        transcriptTruncated ? TRANSCRIPT_TRUNCATION_NOTE : undefined,
      );
    }

    rendered = `${baseSections.join("\n\n")}\n\n${CONTENT_TRUNCATION_NOTE}\n`;
    bytes = utf8ByteLength(rendered);
    if (bytes > maxTotalBytes) {
      rendered = truncateBytes(rendered, maxTotalBytes);
      bytes = utf8ByteLength(rendered);
    }
  }

  return {
    markdown: rendered,
    bytes,
    transcriptTruncated,
    contentTruncated,
  };
};
