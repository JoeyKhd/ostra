import type { MeetingAttendanceTrust } from "@ostra/protocol";
import { z } from "zod";

import { meetParticipantSchema } from "./parse.ts";

// Milestone 17 (F-181/c3, Q412, ADR 0080, ticket 05): attendance trust classifier.
// Classifies a meeting's participant list against the organization's verified Workspace domains:
// - `"outside_attendees"` if any `anonymousUser`, `phoneUser`, explicit `external: true`, or
//   external-domain attendee email is present;
// - `"internal_only"` if at least one participant is recorded and every participant is an internal
//   `signedinUser`;
// - `"unknown"` when no participant list is available (e.g. a pasted Doc with no conferenceRecord).
// Never logs attendee names or emails.

export const meetingParticipantKindSchema = z.enum(["signedinUser", "anonymousUser", "phoneUser"]);
export type MeetingParticipantKind = z.infer<typeof meetingParticipantKindSchema>;

/** Stored snapshot of one meeting participant (`MeetingNote.participants` JSON element). Never logged. */
export const meetingParticipantSnapshotSchema = z.strictObject({
  kind: meetingParticipantKindSchema,
  displayName: z.string(),
  email: z.string().nullable().optional(),
  external: z.boolean(),
});
export type MeetingParticipantSnapshot = z.infer<typeof meetingParticipantSnapshotSchema>;

/** Input accepted by `classifyAttendance`: either raw Meet v2 `Participant` or normalized snapshot. */
export type AttendanceParticipantInput =
  | MeetingParticipantSnapshot
  | {
      readonly kind: MeetingParticipantKind;
      readonly displayName?: string | null;
      readonly email?: string | null;
      readonly external?: boolean;
    }
  | {
      readonly name?: string;
      readonly signedinUser?: { readonly user?: string; readonly displayName?: string };
      readonly anonymousUser?: { readonly displayName?: string };
      readonly phoneUser?: { readonly displayName?: string };
      readonly email?: string | null;
      readonly external?: boolean;
    };

export type OutsideAttendeeReason = "anonymous_user" | "phone_user" | "external_domain" | "marked_external";

export type AttendanceClassification = {
  readonly trust: MeetingAttendanceTrust;
  readonly participants: readonly MeetingParticipantSnapshot[];
  readonly outsideCount: number;
  readonly reasons: readonly OutsideAttendeeReason[];
};

const normalizeDomain = (raw: string): string | null => {
  const cleaned = raw.trim().toLowerCase().replace(/^@+/, "");
  return cleaned === "" ? null : cleaned;
};

const emailDomainOf = (email: string | null | undefined): string | null => {
  if (email === null || email === undefined) {
    return null;
  }
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) {
    return null;
  }
  return trimmed.slice(at + 1);
};

const normalizeWorkspaceDomains = (workspaceDomains: readonly string[]): ReadonlySet<string> => {
  const set = new Set<string>();
  for (const domain of workspaceDomains) {
    const normalized = normalizeDomain(domain);
    if (normalized !== null) {
      set.add(normalized);
    }
  }
  return set;
};

type ParsedParticipantInput = {
  readonly kind: MeetingParticipantKind;
  readonly displayName: string;
  readonly email: string | null;
  readonly explicitlyExternal: boolean;
};

const parseParticipantInput = (input: AttendanceParticipantInput): ParsedParticipantInput | null => {
  if ("kind" in input) {
    const kind = meetingParticipantKindSchema.safeParse(input.kind);
    if (!kind.success) {
      return null;
    }
    const email = input.email?.trim().toLowerCase() ?? "";
    return {
      kind: kind.data,
      displayName: (input.displayName ?? "").trim() || kind.data,
      email: email === "" ? null : email,
      explicitlyExternal: input.external === true,
    };
  }

  const parsed = meetParticipantSchema.safeParse(input);
  if (!parsed.success) {
    return null;
  }
  const rawEmail = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const email = rawEmail === "" ? null : rawEmail;
  const explicitlyExternal = input.external === true;

  if (parsed.data.anonymousUser !== undefined) {
    return {
      kind: "anonymousUser",
      displayName: (parsed.data.anonymousUser.displayName ?? "").trim() || "Anonymous caller",
      email,
      explicitlyExternal,
    };
  }
  if (parsed.data.phoneUser !== undefined) {
    return {
      kind: "phoneUser",
      displayName: (parsed.data.phoneUser.displayName ?? "").trim() || "Phone caller",
      email,
      explicitlyExternal,
    };
  }
  if (parsed.data.signedinUser !== undefined) {
    return {
      kind: "signedinUser",
      displayName: (parsed.data.signedinUser.displayName ?? "").trim() || "Signed-in participant",
      email,
      explicitlyExternal,
    };
  }
  return null;
};

/**
 * Classifies a meeting's attendance trust and produces normalized participant snapshots ready for
 * `MeetingNote.participants` (pre-30-day expiry snapshot, Q411, Q412).
 */
export const classifyAttendanceDetailed = (
  participants: readonly AttendanceParticipantInput[] | null | undefined,
  workspaceDomains: readonly string[] = [],
): AttendanceClassification => {
  if (participants === null || participants === undefined || participants.length === 0) {
    return { trust: "unknown", participants: [], outsideCount: 0, reasons: [] };
  }

  const internalDomains = normalizeWorkspaceDomains(workspaceDomains);
  const snapshots: MeetingParticipantSnapshot[] = [];
  const reasons = new Set<OutsideAttendeeReason>();
  let outsideCount = 0;
  let anonymousCount = 0;
  let phoneCount = 0;
  let internalCount = 0;
  let unverifiedSignedInCount = 0;

  for (const entry of participants) {
    const parsed = parseParticipantInput(entry);
    if (parsed === null) {
      continue;
    }

    let external = false;
    switch (parsed.kind) {
      case "anonymousUser":
        external = true;
        anonymousCount += 1;
        reasons.add("anonymous_user");
        break;
      case "phoneUser":
        external = true;
        phoneCount += 1;
        reasons.add("phone_user");
        break;
      case "signedinUser": {
        if (parsed.explicitlyExternal) {
          external = true;
          reasons.add("marked_external");
        }
        const domain = emailDomainOf(parsed.email);
        if (domain !== null) {
          if (internalDomains.size === 0) {
            if (!external) {
              unverifiedSignedInCount += 1;
            }
          } else if (!internalDomains.has(domain)) {
            external = true;
            reasons.add("external_domain");
          } else if (!external) {
            internalCount += 1;
          }
        } else if (!external) {
          internalCount += 1;
        }
        break;
      }
      default:
        parsed.kind satisfies never;
    }

    if (external) {
      outsideCount += 1;
    }
    snapshots.push({
      kind: parsed.kind,
      displayName: parsed.displayName,
      ...(parsed.email === null ? {} : { email: parsed.email }),
      external,
    });
  }

  if (snapshots.length === 0) {
    return { trust: "unknown", participants: [], outsideCount: 0, reasons: [] };
  }

  const trust: MeetingAttendanceTrust =
    outsideCount > 0
      ? "outside_attendees"
      : anonymousCount === 0 && phoneCount === 0 && unverifiedSignedInCount === 0 && internalCount > 0
        ? "internal_only"
        : "unknown";

  return {
    trust,
    participants: snapshots,
    outsideCount,
    reasons: [...reasons],
  };
};

/**
 * Classifies attendance trust (`"outside_attendees"` | `"internal_only"` | `"unknown"`) from
 * `conferenceRecords.participants` (or stored snapshots) and the organization's Workspace domains.
 */
export const classifyAttendance = (
  participants: readonly AttendanceParticipantInput[] | null | undefined,
  workspaceDomains: readonly string[] = [],
): MeetingAttendanceTrust => classifyAttendanceDetailed(participants, workspaceDomains).trust;
