import type { MeetingAttendanceTrust, MeetingNoteSourceKind } from "@ostra/protocol";
import { ArchiveIcon, FileTextIcon, NotebookTextIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";
import { plural, t } from "@/lib/messages";

// Milestone 17 (F-180..F-183; ADR 0021, ADR 0080): local inline SVG marks for Google Meet, Docs
// and Drive (zero third-party browser fetches), reusable badges (SourceKind, Outside attendees,
// 30d snapshot), and pure date/attendance/error formatting helpers.

const THIRTY_DAYS_MS = 30 * 86_400_000;

export const GoogleMeetMark = ({ size = 18, className }: { readonly size?: number; readonly className?: string }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    data-meeting-mark="google-meet"
    className={cn("inline-block shrink-0", className)}
  >
    <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5H13v4.5H3.5V7.5Z" fill="#00832D" />
    <path d="M13 5.5h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2V5.5Z" fill="#00AC47" />
    <path d="M3.5 10h9.5v8.5H5.5a2 2 0 0 1-2-2V10Z" fill="#0066DA" />
    <path d="M3.5 14.5H8v4H5.5a2 2 0 0 1-2-2v-2Z" fill="#2684FC" />
    <path d="M17 9.4l3.5-2.6c.6-.45 1.5-.02 1.5.73v8.94c0 .75-.9 1.18-1.5.73L17 14.6V9.4Z" fill="#00AC47" />
    <path d="M13 5.5h2a2 2 0 0 1 2 2V10h-4V5.5Z" fill="#FFBA00" />
    <path d="M3.5 5.5H8v4.5H3.5V7.5a2 2 0 0 1 0-2Z" fill="#EA4335" />
  </svg>
);

export const GoogleDocsMark = ({ size = 16, className }: { readonly size?: number; readonly className?: string }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    data-meeting-mark="google-docs"
    className={cn("inline-block shrink-0", className)}
  >
    <path d="M6 3.5h8.2L19 8.3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5A1.5 1.5 0 0 1 6.5 3.5Z" fill="#4285F4" />
    <path d="M14.2 3.5V8.3H19" fill="#A1C2FA" />
    <path d="M8.5 12h7M8.5 14.8h7M8.5 17.4h4.5" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const GoogleDriveMark = ({ size = 16, className }: { readonly size?: number; readonly className?: string }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    data-meeting-mark="google-drive"
    className={cn("inline-block shrink-0", className)}
  >
    <path d="M8.6 4h6.8l5.2 9.2h-6.8L8.6 4Z" fill="#F4B400" />
    <path d="M3.4 13.2L8.6 4l3.4 6-5.2 9.2-3.4-6Z" fill="#0F9D58" />
    <path d="M6.8 19.2h10.4l3.4-6H10.2l-3.4 6Z" fill="#4285F4" />
  </svg>
);

export const MeetingIconBox = ({
  kind = "meet",
  size = "md",
  className,
}: {
  readonly kind?: "meet" | "docs" | "drive";
  readonly size?: "sm" | "md" | "lg";
  readonly className?: string;
}) => {
  const dim = size === "sm" ? "size-6" : size === "lg" ? "size-9" : "size-7";
  const iconSize = size === "sm" ? 14 : size === "lg" ? 20 : 16;
  let icon: ReactNode;
  switch (kind) {
    case "meet":
      icon = <GoogleMeetMark size={iconSize} />;
      break;
    case "docs":
      icon = <GoogleDocsMark size={iconSize} />;
      break;
    case "drive":
      icon = <GoogleDriveMark size={iconSize} />;
      break;
    default:
      icon = kind satisfies never;
  }
  return (
    <span
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-[7px] border border-line bg-surface",
        dim,
        className,
      )}
    >
      {icon}
    </span>
  );
};

export const sourceKindLabel = (kind: MeetingNoteSourceKind): string => {
  switch (kind) {
    case "gemini_notes":
      return t("meetings.sourceKind.gemini_notes");
    case "transcript":
      return t("meetings.sourceKind.transcript");
    case "pasted_doc":
      return t("meetings.sourceKind.pasted_doc");
    default:
      return kind satisfies never;
  }
};

export const SourceKindBadge = ({ kind, className }: { readonly kind: MeetingNoteSourceKind; readonly className?: string }) => (
  <span
    data-source-kind={kind}
    className={cn(
      "inline-flex items-center gap-1 rounded-[5px] border border-line bg-surface px-1.5 py-[1px] text-[11.5px] font-medium text-muted",
      className,
    )}
  >
    {kind === "transcript" ? (
      <FileTextIcon aria-hidden className="size-3 shrink-0 stroke-[1.75] text-faint" />
    ) : (
      <NotebookTextIcon aria-hidden className="size-3 shrink-0 stroke-[1.75] text-faint" />
    )}
    {sourceKindLabel(kind)}
  </span>
);

/**
 * Dashed neutral `Outside attendees` badge matching GitHub Issues' `Outside` convention.
 * Strictly neutral — never amber (reserved for Needs you) and never red.
 */
export const OutsideAttendeesBadge = ({ className }: { readonly className?: string }) => (
  <span
    data-testid="outside-attendees-badge"
    className={cn(
      "inline-flex items-center gap-1 rounded-[5px] border border-dashed border-line-2 bg-surface px-1.5 py-[1px] text-[11.5px] font-medium text-text-2",
      className,
    )}
  >
    <UsersIcon aria-hidden className="size-3 shrink-0 stroke-[1.75] text-muted" />
    {t("meetings.badges.outsideAttendees")}
  </span>
);

/** Calm teal chip indicating participants/transcript were snapshotted before Google Meet's 30-day API expiry. */
export const SnapshotPreservedBadge = ({ long = false, className }: { readonly long?: boolean; readonly className?: string }) => (
  <span
    data-testid="snapshot-preserved-badge"
    className={cn(
      "inline-flex items-center gap-1 rounded-[5px] border border-teal/35 bg-surface px-1.5 py-[1px] text-[11.5px] font-medium text-teal",
      className,
    )}
  >
    <ArchiveIcon aria-hidden className="size-3 shrink-0 stroke-[1.75]" />
    {long ? t("meetings.badges.snapshotExpiredBanner") : t("meetings.badges.snapshotPreserved")}
  </span>
);

export const attendanceTrustLabel = (trust: MeetingAttendanceTrust): string => {
  switch (trust) {
    case "internal_only":
      return t("meetings.badges.internalOnly");
    case "outside_attendees":
      return t("meetings.badges.outsideAttendees");
    case "unknown":
      return t("meetings.badges.attendanceUnknown");
    default:
      return trust satisfies never;
  }
};

export const isPast30Days = (at: number | null, now: number = Date.now()): boolean =>
  at !== null && now - at > THIRTY_DAYS_MS;

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const WEEKDAY_DATE = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });

const hhmm = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const isSameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Formats a meeting timestamp for dense list rows: `Today · 10:00`, `Yesterday · 15:30`, or `9 Dec · 09:30`. */
export const formatMeetingDate = (at: number | null, now: number = Date.now()): string => {
  if (at === null) return t("meetings.time.unknown");
  const date = new Date(at);
  const current = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  const time = hhmm(at);
  if (isSameDay(date, current)) return t("meetings.time.todayAt", { time });
  if (isSameDay(date, yesterday)) return t("meetings.time.yesterdayAt", { time });
  return t("meetings.time.dateAt", { date: SHORT_DATE.format(date), time });
};

/** Formats a meeting date + time range for detail headers: `Thu 10 Dec · 15:30–16:15`. */
export const formatMeetingRange = (start: number | null, end: number | null): string => {
  if (start === null) return t("meetings.time.unknown");
  const date = WEEKDAY_DATE.format(new Date(start));
  const startTime = hhmm(start);
  if (end === null || end <= start) return t("meetings.time.dateAt", { date, time: startTime });
  return t("meetings.time.dateRange", { date, start: startTime, end: hhmm(end) });
};

/** Formats a short calendar date (`10 Dec`) for compact task/sidebar rows. */
export const formatMeetingShortDay = (at: number | null): string => {
  if (at === null) return t("meetings.time.unknown");
  return SHORT_DATE.format(new Date(at));
};

/** Formats duration in minutes (`42 min`), or `null` when unavailable. */
export const formatMeetingDuration = (start: number | null, end: number | null): string | null => {
  if (start === null || end === null || end <= start) return null;
  const minutes = Math.max(1, Math.round((end - start) / 60_000));
  return t("units.minutes", { n: minutes });
};

export type MeetingParticipantView = {
  readonly kind: "signedinUser" | "anonymousUser" | "phoneUser";
  readonly displayName: string;
  readonly email: string | null;
  readonly external: boolean;
};

/** Summarizes non-internal callers for the `Outside attendees` caution callout. */
export const outsideAttendeesSummary = (participants: readonly MeetingParticipantView[]): string => {
  const externalCount = participants.filter((p) => p.kind === "signedinUser" && p.external).length;
  const phoneCount = participants.filter((p) => p.kind === "phoneUser").length;
  const anonCount = participants.filter((p) => p.kind === "anonymousUser").length;

  const parts: string[] = [];
  if (externalCount > 0) {
    parts.push(plural(externalCount, "meetings.detail.outsideExternalOne", "meetings.detail.outsideExternalOther"));
  }
  if (phoneCount > 0) {
    parts.push(plural(phoneCount, "meetings.detail.outsidePhoneOne", "meetings.detail.outsidePhoneOther"));
  }
  if (anonCount > 0) {
    parts.push(plural(anonCount, "meetings.detail.outsideAnonOne", "meetings.detail.outsideAnonOther"));
  }
  if (parts.length === 0) return t("meetings.detail.outsideFallback");
  return parts.join(", ");
};

export type SourceErrorDisplay = {
  readonly badge: string;
  readonly tone: "red" | "muted";
  readonly detail: string;
};

/** Translates a source's `lastErrorCode` (`403`, `404`, `ENDED`, etc.) into plain product words. */
export const describeSourceError = (code: string | null): SourceErrorDisplay | null => {
  if (code === null || code.trim() === "") return null;
  const normalized = code.trim().toUpperCase();
  if (normalized === "403" || normalized.includes("FORBIDDEN") || normalized.includes("UNSHARED")) {
    return {
      badge: t("meetings.sources.error403Badge"),
      tone: "red",
      detail: t("meetings.sources.error403Detail"),
    };
  }
  if (normalized === "404" || normalized.includes("NOT_FOUND")) {
    return {
      badge: t("meetings.sources.error404Badge"),
      tone: "muted",
      detail: t("meetings.sources.error404Detail"),
    };
  }
  if (normalized === "ENDED" || normalized === "STARTED" || normalized.includes("BACKOFF")) {
    return {
      badge: t("meetings.sources.errorEndedBadge"),
      tone: "muted",
      detail: t("meetings.sources.errorEndedDetail"),
    };
  }
  return {
    badge: t("meetings.sources.errorGenericBadge", { code }),
    tone: "red",
    detail: t("meetings.sources.errorGenericDetail"),
  };
};

/** Computes two-letter initials for a participant name or email. */
export const initialsOf = (name: string): string => {
  const words = name.trim().split(/[\s@._-]+/).filter((w) => w.length > 0);
  if (words.length === 0) return "?";
  const first = words[0]?.[0] ?? "?";
  const second = words[1]?.[0] ?? words[0]?.[1] ?? "";
  return `${first}${second}`.toUpperCase();
};
