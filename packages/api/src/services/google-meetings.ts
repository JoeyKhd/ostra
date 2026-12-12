import { createHash, randomUUID } from "node:crypto";

import { secretRefSchema } from "@ostra/adapter-sdk";
import type { Db, DbOrTx, Tx } from "@ostra/db";
import {
  classifyAttendanceDetailed,
  connectorAllowedInProject,
  extractGoogleServiceAccountSecretRef,
  extractLinkedTicketKeys,
  formatTranscriptEntries,
  getGoogleDocument,
  googleMeetScopes,
  listAllParticipants,
  listAllTranscriptEntries,
  listSmartNotes,
  listTranscripts,
  meetingAuditActions,
  meetingNoteImportedAuditData,
  mintGoogleServiceAccountToken,
  parseGeminiMeetingDoc,
  parseGoogleServiceAccountKey,
  refreshOAuthToken,
  renderMeetingNoteForAgent,
  resolveGoogleEndpoints,
  storedServerEntrySchema,
} from "@ostra/domain";
import type {
  AttachedBoardForMatching,
  GoogleApiFailure,
  GoogleMeetConferenceRecord,
  MeetingActionItem,
  MeetingDecision,
  MeetingParticipantSnapshot,
  OutboundDeps,
} from "@ostra/domain";
import {
  boardIdSchema,
  libraryItemIdSchema,
  meetingNoteIdSchema,
  meetingSourceIdSchema,
  organizationIdSchema,
  projectIdSchema,
  ticketIdSchema,
} from "@ostra/protocol";
import type {
  LibraryItemId,
  MeetingAttendanceTrust,
  MeetingNoteId,
  MeetingNoteSourceKind,
  MeetingSourceId,
  MemberId,
  OrganizationId,
  ProjectId,
} from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import type { ApiDeps } from "../trpc/context.ts";

// Milestone 17 (F-180..F-183, ADR 0080, ticket 09): Google Meet / Drive / Docs API helpers for the
// panel API — Drive folder ID normalization, project-scoped M16 Google connection resolution,
// token retrieval from the secret store (never logged or returned), and idempotent manual import
// of pasted Google Docs URLs, Meet codes, and checked recent conferences.

const DRIVE_FOLDER_ID_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;

const GOOGLE_GALLERY_SLUGS = new Set(["google-docs", "google-drive"]);
const GOOGLE_BUILTIN_REMOTE_URL = "builtin://google-docs";

/** Normalizes a Google Drive folder URL or bare folder ID into the folder ID, or `null` if invalid. */
export const normalizeDriveFolderId = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (!URL.canParse(trimmed)) {
      return null;
    }
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host !== "drive.google.com") {
      return null;
    }
    const match = /\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{4,128})(?:\/|$)/.exec(parsed.pathname);
    if (match?.[1] !== undefined) {
      return match[1];
    }
    const idParam = parsed.searchParams.get("id");
    if (idParam !== null && DRIVE_FOLDER_ID_PATTERN.test(idParam)) {
      return idParam;
    }
    return null;
  }
  return DRIVE_FOLDER_ID_PATTERN.test(trimmed) ? trimmed : null;
};

/** Maps a Google API client failure to a safe tRPC error (never echoing vendor body text or credentials). */
export const mapGoogleApiErrorToTrpc = (error: GoogleApiFailure, what: string): TRPCError => {
  switch (error.kind) {
    case "unauthorized":
      return new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Google refused the stored credentials for ${what}. Reconnect Google Workspace and try again.`,
      });
    case "forbidden":
      return new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `The connected Google account does not have access to ${what}. Share it or grant the required scope.`,
      });
    case "not-found":
      return new TRPCError({
        code: "NOT_FOUND",
        message: `${what} was not found in Google (it may have been deleted or expired after 30 days).`,
      });
    case "rate-limited":
      return new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `Google rate-limited requests for ${what}. Try again shortly.`,
      });
    case "bad-request":
      return new TRPCError({
        code: "BAD_REQUEST",
        message: `Google rejected the request for ${what}. Check the URL, folder ID, or Meet code.`,
      });
    case "invalid-response":
    case "unavailable":
    case "http-error":
      return new TRPCError({
        code: "BAD_GATEWAY",
        message: `Google did not return a usable answer for ${what}. Try again in a moment.`,
      });
    default:
      return error satisfies never;
  }
};

/** Outbound deps for Google Meet/Docs/Drive calls in the panel API. */
export const googleOutboundDepsOf = (deps: ApiDeps): OutboundDeps => ({
  fetch: deps.googleMeetingsFetch ?? deps.library.fetch,
  serverVersion: deps.library.serverVersion,
});

export type ResolvedGoogleConnection = {
  readonly id: LibraryItemId;
  readonly name: string;
  readonly gallerySlug: string | null;
  readonly healthState: "active" | "needs_reauth" | "disconnected" | "tools_changed";
  readonly projectScope: "all" | "selected";
  readonly workspaceDomains: readonly string[];
};

const externalIdentitySchema = z
  .looseObject({
    workspaceDomain: z.string().nullish(),
    domain: z.string().nullish(),
    accountEmail: z.string().nullish(),
    email: z.string().nullish(),
  })
  .nullable()
  .optional();

const workspaceDomainsOf = (externalIdentity: unknown): readonly string[] => {
  const parsed = externalIdentitySchema.safeParse(externalIdentity);
  if (!parsed.success || parsed.data === null || parsed.data === undefined) {
    return [];
  }
  const domains = new Set<string>();
  const addDomain = (raw: string | null | undefined): void => {
    const cleaned = raw?.trim().toLowerCase().replace(/^@+/, "") ?? "";
    if (cleaned !== "" && cleaned.includes(".")) {
      domains.add(cleaned);
    }
  };
  addDomain(parsed.data.workspaceDomain);
  addDomain(parsed.data.domain);
  for (const email of [parsed.data.accountEmail, parsed.data.email]) {
    if (email !== undefined && email !== null) {
      const at = email.lastIndexOf("@");
      if (at > 0) {
        addDomain(email.slice(at + 1));
      }
    }
  }
  return [...domains];
};

const isGoogleLibraryItem = (row: {
  readonly gallerySlug: string | null;
  readonly currentVersion: { readonly serverEntry: unknown } | null;
}): boolean => {
  if (row.gallerySlug !== null && GOOGLE_GALLERY_SLUGS.has(row.gallerySlug)) {
    return true;
  }
  const entry = storedServerEntrySchema.safeParse(row.currentVersion?.serverEntry);
  return entry.success && entry.data.remoteUrl === GOOGLE_BUILTIN_REMOTE_URL;
};

/**
 * Lists Google connections in `organizationId` that are allowed for `projectId` (ADR 0065).
 * Never returns tokens, secrets, or secret references.
 */
export const listProjectGoogleConnections = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  projectId: ProjectId,
): Promise<readonly ResolvedGoogleConnection[]> => {
  const rows = await db.libraryItem.findMany({
    where: {
      organizationId,
      kind: "mcp_server",
      removedAt: null,
      OR: [
        { gallerySlug: { in: [...GOOGLE_GALLERY_SLUGS] } },
        { currentVersion: { is: { serverEntry: { path: ["remoteUrl"], equals: GOOGLE_BUILTIN_REMOTE_URL } } } },
      ],
    },
    orderBy: [{ installedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      name: true,
      gallerySlug: true,
      healthState: true,
      projectScope: true,
      externalIdentity: true,
      projects: { select: { projectId: true } },
      currentVersion: { select: { serverEntry: true } },
    },
  });

  const allowed: ResolvedGoogleConnection[] = [];
  for (const row of rows) {
    if (!isGoogleLibraryItem(row)) {
      continue;
    }
    const projectIds = row.projects.map((entry) => projectIdSchema.parse(entry.projectId));
    if (!connectorAllowedInProject({ projectScope: row.projectScope, projectIds }, projectId)) {
      continue;
    }
    allowed.push({
      id: libraryItemIdSchema.parse(row.id),
      name: row.name,
      gallerySlug: row.gallerySlug,
      healthState: row.healthState,
      projectScope: row.projectScope,
      workspaceDomains: workspaceDomainsOf(row.externalIdentity),
    });
  }
  return allowed;
};

/**
 * Validates and resolves a Google connection (`LibraryItem`) for `projectId`.
 * Enforces organization ownership, non-removed status, active health state, and ADR 0065 project scope.
 */
export const resolveGoogleConnectionForProject = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  projectId: ProjectId,
  requestedConnectionId?: LibraryItemId,
): Promise<ResolvedGoogleConnection> => {
  if (requestedConnectionId !== undefined) {
    const row = await db.libraryItem.findFirst({
      where: { id: requestedConnectionId, organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        name: true,
        gallerySlug: true,
        healthState: true,
        projectScope: true,
        externalIdentity: true,
        projects: { select: { projectId: true } },
        currentVersion: { select: { serverEntry: true } },
      },
    });
    if (row === null || !isGoogleLibraryItem(row)) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such Google Workspace connection in this organization." });
    }
    const projectIds = row.projects.map((entry) => projectIdSchema.parse(entry.projectId));
    if (!connectorAllowedInProject({ projectScope: row.projectScope, projectIds }, projectId)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This Google Workspace connection is not allowed for this project.",
      });
    }
    if (row.healthState === "disconnected" || row.healthState === "needs_reauth") {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This Google Workspace connection is disconnected or needs re-authorization.",
      });
    }
    return {
      id: libraryItemIdSchema.parse(row.id),
      name: row.name,
      gallerySlug: row.gallerySlug,
      healthState: row.healthState,
      projectScope: row.projectScope,
      workspaceDomains: workspaceDomainsOf(row.externalIdentity),
    };
  }

  // Prefer a connection already bound to an enabled MeetingSource on this project.
  const existingSource = await db.meetingSource.findFirst({
    where: { organizationId, projectId, enabled: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { googleConnectionId: true },
  });
  if (existingSource !== null) {
    try {
      return await resolveGoogleConnectionForProject(
        db,
        organizationId,
        projectId,
        libraryItemIdSchema.parse(existingSource.googleConnectionId),
      );
    } catch {
      // Fall through to scan other allowed connections if the source's connection was disconnected.
    }
  }

  const allowed = await listProjectGoogleConnections(db, organizationId, projectId);
  const active = allowed.find((conn) => conn.healthState === "active" || conn.healthState === "tools_changed");
  if (active === undefined) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Connect a Google Workspace account for this project first.",
    });
  }
  return active;
};

/**
 * Resolves a valid Bearer access token for a Google Workspace `LibraryItem` from core's secret store
 * (either via M16 `OAuthGrant` with refresh, or via a Service Account key stored in secret inputs).
 * Never logs or exposes any token or secret reference.
 */
export const resolveGoogleAccessToken = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  connectionId: LibraryItemId,
): Promise<string> => {
  const { db, ports, settings } = deps;
  const secretStore = ports.adapters.secretStore;
  const nowMs = ports.clock.now();

  const grant = await db.oAuthGrant.findFirst({
    where: { organizationId, itemId: connectionId },
    include: {
      clientRegistration: {
        select: { clientId: true, clientSecretRef: true },
      },
    },
  });

  if (grant !== null) {
    const accessRef = secretRefSchema.safeParse(grant.accessTokenSecretRef);
    const expired = grant.expiresAt !== null && grant.expiresAt.getTime() <= nowMs + 60_000;

    if (!expired && accessRef.success) {
      const stored = await secretStore.get(organizationId, accessRef.data);
      if (stored.ok && stored.value.trim() !== "") {
        return stored.value;
      }
    }

    if (grant.refreshTokenSecretRef !== null) {
      const refreshRef = secretRefSchema.safeParse(grant.refreshTokenSecretRef);
      if (refreshRef.success) {
        const refreshSecret = await secretStore.get(organizationId, refreshRef.data);
        if (refreshSecret.ok && refreshSecret.value.trim() !== "") {
          let clientSecret: string | undefined;
          if (grant.clientRegistration.clientSecretRef !== null) {
            const clientSecretRef = secretRefSchema.safeParse(grant.clientRegistration.clientSecretRef);
            if (clientSecretRef.success) {
              const loaded = await secretStore.get(organizationId, clientSecretRef.data);
              if (loaded.ok) {
                clientSecret = loaded.value;
              }
            }
          }
          const endpoints = resolveGoogleEndpoints(settings.connectors.googleApiUrl);
          const tokenEndpoint = settings.connectors.googleApiUrl !== null ? endpoints.tokenUrl : grant.tokenEndpoint;
          const refreshed = await refreshOAuthToken(googleOutboundDepsOf(deps), {
            tokenEndpoint,
            refreshToken: refreshSecret.value,
            clientId: grant.clientRegistration.clientId,
            ...(clientSecret === undefined ? {} : { clientSecret }),
            nowMs,
          });
          if (refreshed.ok) {
            const savedAccess = await secretStore.put({ organizationId, purpose: "oauth_access_token" }, refreshed.accessToken);
            if (!savedAccess.ok) {
              return refreshed.accessToken;
            }
            let nextRefreshRef = grant.refreshTokenSecretRef;
            if (refreshed.refreshToken !== null) {
              const savedRefresh = await secretStore.put({ organizationId, purpose: "oauth_refresh_token" }, refreshed.refreshToken);
              if (savedRefresh.ok) {
                nextRefreshRef = savedRefresh.value;
              }
            }
            await db.oAuthGrant.update({
              where: { id: grant.id },
              data: {
                accessTokenSecretRef: savedAccess.value,
                refreshTokenSecretRef: nextRefreshRef,
                expiresAt: refreshed.expiresAtMs === null ? null : new Date(refreshed.expiresAtMs),
                lastRefreshedAt: new Date(nowMs),
              },
            });
            if (accessRef.success && accessRef.data !== savedAccess.value) {
              await secretStore.delete(organizationId, accessRef.data).catch(() => undefined);
            }
            if (nextRefreshRef !== grant.refreshTokenSecretRef) {
              await secretStore.delete(organizationId, refreshRef.data).catch(() => undefined);
            }
            return refreshed.accessToken;
          }
        }
      }
    }

    if (accessRef.success) {
      const fallback = await secretStore.get(organizationId, accessRef.data);
      if (fallback.ok && fallback.value.trim() !== "") {
        return fallback.value;
      }
    }
  }

  // Fallback: Service Account JSON stored in the LibraryItem's currentVersion serverInputs.
  const item = await db.libraryItem.findFirst({
    where: { id: connectionId, organizationId, removedAt: null },
    select: { currentVersion: { select: { serverInputs: true } } },
  });
  const serviceAccountRef = extractGoogleServiceAccountSecretRef(item?.currentVersion?.serverInputs);
  if (serviceAccountRef !== null) {
    const loaded = await secretStore.get(organizationId, serviceAccountRef);
    if (loaded.ok) {
      const parsedKey = parseGoogleServiceAccountKey(loaded.value);
      if (parsedKey.ok) {
        const minted = await mintGoogleServiceAccountToken(googleOutboundDepsOf(deps), parsedKey.key, {
          scopes: googleMeetScopes(),
          apiBaseUrlOverride: settings.connectors.googleApiUrl,
          nowMs,
        });
        if (minted.ok) {
          return minted.accessToken;
        }
      }
    }
  }

  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: "This Google Workspace connection has no usable token. Reconnect Google Workspace and try again.",
  });
};

// ---------- Blob storage helpers for meeting snapshots & transcripts ----------

const encoder = new TextEncoder();
const POSTGRES_BLOB_CHUNK_BYTES = 1024 * 1024;

/** Stores UTF-8 Markdown into a project-scoped `Blob` (`taskId: null`) inside the caller's transaction. */
export const storeMeetingTextBlobInTx = async (
  tx: Tx,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly purpose: "meeting_note_snapshot" | "meeting_transcript";
    readonly markdown: string;
  },
): Promise<{ readonly blobId: string; readonly size: number; readonly sha256: string }> => {
  const bytes = encoder.encode(input.markdown);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const blob = await tx.blob.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: null,
      store: "postgres",
      key: `postgres:pending:${randomUUID()}`,
      purpose: input.purpose,
      contentType: "text/markdown",
      size: bytes.length,
      sha256,
    },
    select: { id: true },
  });
  await tx.blob.update({
    where: { id: blob.id },
    data: { key: `postgres:${blob.id}` },
  });
  const chunks: {
    organizationId: string;
    blobId: string;
    ordinal: number;
    offset: number;
    bytes: Uint8Array<ArrayBuffer>;
  }[] = [];
  if (bytes.length === 0) {
    chunks.push({
      organizationId: input.organizationId,
      blobId: blob.id,
      ordinal: 0,
      offset: 0,
      bytes: Uint8Array.from([]),
    });
  } else {
    for (let offset = 0, ordinal = 0; offset < bytes.length; offset += POSTGRES_BLOB_CHUNK_BYTES, ordinal += 1) {
      const end = Math.min(offset + POSTGRES_BLOB_CHUNK_BYTES, bytes.length);
      chunks.push({
        organizationId: input.organizationId,
        blobId: blob.id,
        ordinal,
        offset,
        bytes: Uint8Array.from(bytes.subarray(offset, end)),
      });
    }
  }
  await tx.blobChunk.createMany({ data: chunks });
  return { blobId: blob.id, size: bytes.length, sha256 };
};

// ---------- Deterministic ticket matching + idempotent note upsert ----------

const loadAttachedBoardsForMatchingInTx = async (
  tx: Tx,
  organizationId: OrganizationId,
  projectId: ProjectId,
): Promise<readonly AttachedBoardForMatching[]> => {
  const boards = await tx.board.findMany({
    where: {
      organizationId,
      projectId,
      detachedAt: null,
      connection: { state: { not: "revoked" } },
    },
    select: {
      id: true,
      key: true,
      externalId: true,
      connection: { select: { kind: true } },
    },
  });
  const out: AttachedBoardForMatching[] = [];
  for (const board of boards) {
    const kind = board.connection.kind;
    if (kind !== "linear" && kind !== "jira" && kind !== "github_issues") {
      continue;
    }
    out.push({
      boardId: boardIdSchema.parse(board.id),
      trackerKind: kind,
      key: board.key,
      ...(kind === "github_issues" ? { repoFullName: board.key ?? board.externalId } : {}),
    });
  }
  return out;
};

type UpsertMeetingNoteInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly actorMemberId: MemberId;
  readonly meetingSourceId: MeetingSourceId | null;
  readonly googleDocId: string | null;
  readonly googleDocUrl: string | null;
  readonly googleDocRevisionId: string | null;
  readonly conferenceRecordName: string | null;
  readonly smartNoteName: string | null;
  readonly meetingCode: string | null;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly title: string;
  readonly meetingStartedAt: Date | null;
  readonly meetingEndedAt: Date | null;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly participants: readonly MeetingParticipantSnapshot[];
  readonly outsideAttendeeCount: number;
  readonly decisions: readonly MeetingDecision[];
  readonly actionItems: readonly MeetingActionItem[];
  readonly quickNotesMarkdown: string | null;
  readonly fullNotesMarkdown: string | null;
  readonly transcriptMarkdown: string | null;
  readonly searchableText: string;
  readonly manual: boolean;
};

export type IngestedMeetingNoteResult = {
  readonly meetingNoteId: MeetingNoteId;
  readonly created: boolean;
  readonly updated: boolean;
  readonly sourceKind: MeetingNoteSourceKind;
  readonly attendanceTrust: MeetingAttendanceTrust;
  readonly linkedTicketsCount: number;
};

const upsertMeetingNoteInTx = async (
  tx: Tx,
  deps: Pick<ApiDeps, "ports">,
  input: UpsertMeetingNoteInput,
): Promise<IngestedMeetingNoteResult> => {
  const now = new Date(deps.ports.clock.now());
  const existing =
    input.googleDocId !== null
      ? await tx.meetingNote.findFirst({
          where: { organizationId: input.organizationId, projectId: input.projectId, googleDocId: input.googleDocId },
          select: { id: true, googleDocRevisionId: true, snapshotBlobId: true, transcriptBlobId: true },
        })
      : input.conferenceRecordName !== null
        ? await tx.meetingNote.findFirst({
            where: {
              organizationId: input.organizationId,
              projectId: input.projectId,
              conferenceRecordName: input.conferenceRecordName,
              googleDocId: null,
            },
            select: { id: true, googleDocRevisionId: true, snapshotBlobId: true, transcriptBlobId: true },
          })
        : null;

  const unchangedRevision =
    existing !== null &&
    input.googleDocRevisionId !== null &&
    existing.googleDocRevisionId !== null &&
    existing.googleDocRevisionId === input.googleDocRevisionId;

  const attachedBoards = await loadAttachedBoardsForMatchingInTx(tx, input.organizationId, input.projectId);
  const matchedKeys = extractLinkedTicketKeys(input.searchableText, attachedBoards);

  let transcriptBlobId = existing?.transcriptBlobId ?? null;
  if (input.transcriptMarkdown !== null && input.transcriptMarkdown.trim() !== "" && (!unchangedRevision || transcriptBlobId === null)) {
    const storedTranscript = await storeMeetingTextBlobInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      purpose: "meeting_transcript",
      markdown: input.transcriptMarkdown,
    });
    transcriptBlobId = storedTranscript.blobId;
  }

  let snapshotBlobId = existing?.snapshotBlobId ?? null;
  if (!unchangedRevision || snapshotBlobId === null) {
    const rendered = renderMeetingNoteForAgent({
      title: input.title,
      meetingStartedAt: input.meetingStartedAt,
      attendanceTrust: input.attendanceTrust,
      sourceKind: input.sourceKind,
      meetingCode: input.meetingCode,
      linkedTicketKeys: matchedKeys.map((match) => match.ticketKey),
      quickNotesMarkdown: input.quickNotesMarkdown,
      fullNotesMarkdown: input.fullNotesMarkdown,
      decisions: input.decisions,
      actionItems: input.actionItems,
      transcriptMarkdown: input.transcriptMarkdown,
      hasTranscriptBlob: transcriptBlobId !== null,
    });
    const storedSnapshot = await storeMeetingTextBlobInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      purpose: "meeting_note_snapshot",
      markdown: rendered.markdown,
    });
    snapshotBlobId = storedSnapshot.blobId;
  }

  const participantsJson = input.participants.map((participant) => ({
    kind: participant.kind,
    displayName: participant.displayName,
    ...(participant.email === undefined ? {} : { email: participant.email }),
    external: participant.external,
  }));
  const decisionsJson = input.decisions.map((decision) => ({ text: decision.text, status: decision.status }));
  const actionItemsJson = input.actionItems.map((item) => ({
    text: item.text,
    assigneeName: item.assigneeName,
    assigneeEmail: item.assigneeEmail,
  }));

  let meetingNoteId: MeetingNoteId;
  let created = false;
  let updated = false;

  if (existing === null) {
    const inserted = await tx.meetingNote.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        meetingSourceId: input.meetingSourceId,
        googleDocId: input.googleDocId,
        googleDocUrl: input.googleDocUrl,
        googleDocRevisionId: input.googleDocRevisionId,
        conferenceRecordName: input.conferenceRecordName,
        smartNoteName: input.smartNoteName,
        meetingCode: input.meetingCode,
        sourceKind: input.sourceKind,
        title: input.title.slice(0, 512),
        meetingStartedAt: input.meetingStartedAt,
        meetingEndedAt: input.meetingEndedAt,
        attendanceTrust: input.attendanceTrust,
        participants: participantsJson,
        decisions: decisionsJson,
        actionItems: actionItemsJson,
        quickNotesMarkdown: input.quickNotesMarkdown,
        fullNotesMarkdown: input.fullNotesMarkdown,
        snapshotBlobId,
        transcriptBlobId,
        lastSyncedAt: now,
        syncErrorCode: null,
      },
      select: { id: true },
    });
    meetingNoteId = meetingNoteIdSchema.parse(inserted.id);
    created = true;
  } else if (unchangedRevision) {
    await tx.meetingNote.update({
      where: { id: existing.id },
      data: { lastSyncedAt: now, syncErrorCode: null },
    });
    meetingNoteId = meetingNoteIdSchema.parse(existing.id);
  } else {
    await tx.meetingNote.update({
      where: { id: existing.id },
      data: {
        ...(input.meetingSourceId === null ? {} : { meetingSourceId: input.meetingSourceId }),
        googleDocUrl: input.googleDocUrl,
        googleDocRevisionId: input.googleDocRevisionId,
        ...(input.conferenceRecordName === null ? {} : { conferenceRecordName: input.conferenceRecordName }),
        ...(input.smartNoteName === null ? {} : { smartNoteName: input.smartNoteName }),
        ...(input.meetingCode === null ? {} : { meetingCode: input.meetingCode }),
        sourceKind: input.sourceKind,
        title: input.title.slice(0, 512),
        meetingStartedAt: input.meetingStartedAt,
        meetingEndedAt: input.meetingEndedAt,
        attendanceTrust: input.attendanceTrust,
        participants: participantsJson,
        decisions: decisionsJson,
        actionItems: actionItemsJson,
        quickNotesMarkdown: input.quickNotesMarkdown,
        fullNotesMarkdown: input.fullNotesMarkdown,
        snapshotBlobId,
        transcriptBlobId,
        lastSyncedAt: now,
        syncErrorCode: null,
      },
    });
    meetingNoteId = meetingNoteIdSchema.parse(existing.id);
    updated = true;
  }

  let linkedTicketsCount = 0;
  if (matchedKeys.length > 0) {
    const tickets = await tx.ticket.findMany({
      where: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        removedAt: null,
        OR: matchedKeys.map((match) => ({ boardId: match.boardId, key: match.ticketKey })),
      },
      select: { id: true },
    });
    for (const ticket of tickets) {
      await tx.meetingNoteTicketLink.upsert({
        where: { meetingNoteId_ticketId: { meetingNoteId, ticketId: ticket.id } },
        create: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          meetingNoteId,
          ticketId: ticket.id,
          linkSource: "auto",
          createdByMemberId: null,
        },
        update: {},
      });
      linkedTicketsCount += 1;
    }
  }

  await deps.ports.audit.recordInTx(tx, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    actor: { kind: "member", id: input.actorMemberId },
    action: meetingAuditActions.noteImported,
    entity: "project",
    entityId: input.projectId,
    data: meetingNoteImportedAuditData({
      meetingNoteId,
      ...(input.meetingSourceId === null ? {} : { sourceId: input.meetingSourceId }),
      noteSourceKind: input.sourceKind,
      attendanceTrust: input.attendanceTrust,
      linkedTicketsCount,
      participantCount: input.participants.length,
      outsideAttendeeCount: input.outsideAttendeeCount,
      decisionCount: input.decisions.length,
      actionItemCount: input.actionItems.length,
      hasTranscript: transcriptBlobId !== null,
      manual: input.manual,
    }),
  });

  await deps.ports.notices.emitInTx(tx, {
    organizationId: input.organizationId,
    projectId: input.projectId,
    entity: "project",
    entityId: input.projectId,
  });

  return {
    meetingNoteId,
    created,
    updated,
    sourceKind: input.sourceKind,
    attendanceTrust: input.attendanceTrust,
    linkedTicketsCount,
  };
};

/**
 * Ingests a pasted Google Docs document ID directly into `projectId` (supports in-person / Zoom /
 * Teams Gemini notes that may lack a `conferenceRecord`, F-180/c3).
 */
export const ingestGoogleDocById = async (
  deps: ApiDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly actorMemberId: MemberId;
    readonly connection: ResolvedGoogleConnection;
    readonly accessToken: string;
    readonly documentId: string;
    readonly googleDocUrl?: string | null;
    readonly meetingSourceId?: MeetingSourceId | null;
    readonly manual?: boolean;
  },
): Promise<IngestedMeetingNoteResult> => {
  const outbound = googleOutboundDepsOf(deps);
  const docResult = await getGoogleDocument(outbound, input.accessToken, {
    documentId: input.documentId,
    apiBaseUrlOverride: deps.settings.connectors.googleApiUrl,
  });
  if (!docResult.ok) {
    throw mapGoogleApiErrorToTrpc(docResult.error, "the Google Doc");
  }

  const parsed = parseGeminiMeetingDoc(docResult.data);
  const hasGeminiStructure =
    (parsed.quickNotesMarkdown !== null && parsed.fullNotesMarkdown !== null) ||
    parsed.decisions.length > 0 ||
    parsed.actionItems.length > 0;
  const sourceKind: MeetingNoteSourceKind = hasGeminiStructure ? "gemini_notes" : "pasted_doc";

  const canonicalUrl =
    input.googleDocUrl !== undefined && input.googleDocUrl !== null && input.googleDocUrl.trim() !== ""
      ? input.googleDocUrl.trim()
      : `https://docs.google.com/document/d/${encodeURIComponent(parsed.documentId)}/edit`;

  const result = await deps.db.$transaction((tx) =>
    upsertMeetingNoteInTx(tx, deps, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actorMemberId: input.actorMemberId,
      meetingSourceId: input.meetingSourceId ?? null,
      googleDocId: parsed.documentId,
      googleDocUrl: canonicalUrl,
      googleDocRevisionId: parsed.revisionId,
      conferenceRecordName: null,
      smartNoteName: null,
      meetingCode: null,
      sourceKind,
      title: parsed.title || "Untitled meeting note",
      meetingStartedAt: null,
      meetingEndedAt: null,
      attendanceTrust: "unknown",
      participants: [],
      outsideAttendeeCount: 0,
      decisions: parsed.decisions,
      actionItems: parsed.actionItems,
      quickNotesMarkdown: parsed.quickNotesMarkdown,
      fullNotesMarkdown: parsed.fullNotesMarkdown,
      transcriptMarkdown: null,
      searchableText: parsed.searchableText,
      manual: input.manual ?? true,
    }),
  );

  deps.logger.info("meetings.note_imported", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId: result.meetingNoteId,
    sourceKind: result.sourceKind,
    linkedTicketsCount: result.linkedTicketsCount,
  });

  return result;
};

const parseIsoDateOrNull = (raw: string | null | undefined): Date | null => {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return null;
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms);
};

/**
 * Ingests a single Google Meet `ConferenceRecord` into `projectId`: reads participants (classifying
 * `Outside attendees`), fetches Gemini `smartNotes` Doc (with `includeTabsContent=true`) or falls
 * back to `transcripts` / `transcripts.entries`, snapshots transcript + participants before 30-day
 * expiry, and deterministically links mentioned tickets.
 */
export const ingestConferenceRecord = async (
  deps: ApiDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly projectId: ProjectId;
    readonly actorMemberId: MemberId;
    readonly connection: ResolvedGoogleConnection;
    readonly accessToken: string;
    readonly conference: GoogleMeetConferenceRecord;
    readonly meetingCode?: string | null;
    readonly meetingSourceId?: MeetingSourceId | null;
    readonly manual?: boolean;
  },
): Promise<IngestedMeetingNoteResult> => {
  const outbound = googleOutboundDepsOf(deps);
  const apiBaseUrlOverride = deps.settings.connectors.googleApiUrl;
  const confName = input.conference.name;
  const meetingCode = input.meetingCode ?? null;

  const [participantsRes, smartNotesRes, transcriptsRes] = await Promise.all([
    listAllParticipants(outbound, input.accessToken, {
      conferenceRecordName: confName,
      apiBaseUrlOverride,
    }),
    listSmartNotes(outbound, input.accessToken, {
      conferenceRecordName: confName,
      apiBaseUrlOverride,
    }),
    listTranscripts(outbound, input.accessToken, {
      conferenceRecordName: confName,
      apiBaseUrlOverride,
    }),
  ]);

  if (!smartNotesRes.ok && !transcriptsRes.ok) {
    throw mapGoogleApiErrorToTrpc(smartNotesRes.error, "the Google Meet conference");
  }

  const rawParticipants = participantsRes.ok ? participantsRes.data.participants : [];
  const normalizedParticipants = rawParticipants.map((participant) => {
    switch (participant.identity.kind) {
      case "signedinUser":
        return {
          name: participant.name,
          signedinUser: {
            ...(participant.identity.user === null ? {} : { user: participant.identity.user }),
            displayName: participant.identity.displayName,
          },
        };
      case "anonymousUser":
      case "unknown":
        return {
          name: participant.name,
          anonymousUser: { displayName: participant.identity.displayName },
        };
      case "phoneUser":
        return {
          name: participant.name,
          phoneUser: { displayName: participant.identity.displayName },
        };
      default:
        return participant.identity satisfies never;
    }
  });
  const attendance = classifyAttendanceDetailed(normalizedParticipants, input.connection.workspaceDomains);

  const generatedSmartNote = smartNotesRes.ok
    ? smartNotesRes.data.smartNotes.find(
        (note) => note.state === "FILE_GENERATED" && note.docsDestination !== null,
      ) ?? null
    : null;

  const generatedTranscript = transcriptsRes.ok
    ? transcriptsRes.data.transcripts.find((item) => item.state === "FILE_GENERATED") ??
      transcriptsRes.data.transcripts[0] ??
      null
    : null;

  // Snapshot speaker-attributed transcript entries before Meet's 30-day API expiry whenever available.
  let transcriptMarkdown: string | null = null;
  if (generatedTranscript !== null) {
    const entriesRes = await listAllTranscriptEntries(outbound, input.accessToken, {
      transcriptName: generatedTranscript.name,
      apiBaseUrlOverride,
    });
    if (entriesRes.ok && entriesRes.data.entries.length > 0) {
      const formatted = formatTranscriptEntries(
        entriesRes.data.entries.map((entry) => ({
          name: entry.name,
          participant: entry.participant,
          text: entry.text,
          ...(entry.languageCode === null ? {} : { languageCode: entry.languageCode }),
          startTime: entry.startTime,
          ...(entry.endTime === null ? {} : { endTime: entry.endTime }),
        })),
        normalizedParticipants,
      );
      if (formatted.markdown.trim() !== "") {
        transcriptMarkdown = formatted.markdown;
      }
    }
  }

  let googleDocId: string | null = null;
  let googleDocUrl: string | null = null;
  let googleDocRevisionId: string | null = null;
  let smartNoteName: string | null = null;
  let sourceKind: MeetingNoteSourceKind = "transcript";
  let title = meetingCode !== null ? `Google Meet (${meetingCode})` : "Google Meet recording";
  let quickNotesMarkdown: string | null = null;
  let fullNotesMarkdown: string | null = null;
  let decisions: readonly MeetingDecision[] = [];
  let actionItems: readonly MeetingActionItem[] = [];
  let searchableText = transcriptMarkdown ?? "";

  if (generatedSmartNote?.docsDestination !== null && generatedSmartNote?.docsDestination !== undefined) {
    const docId = generatedSmartNote.docsDestination.document;
    const docRes = await getGoogleDocument(outbound, input.accessToken, {
      documentId: docId,
      apiBaseUrlOverride,
    });
    if (!docRes.ok) {
      throw mapGoogleApiErrorToTrpc(docRes.error, "the Gemini meeting notes Doc");
    }
    const parsed = parseGeminiMeetingDoc(docRes.data);
    googleDocId = parsed.documentId;
    googleDocUrl =
      generatedSmartNote.docsDestination.exportUri ??
      `https://docs.google.com/document/d/${encodeURIComponent(parsed.documentId)}/edit`;
    googleDocRevisionId = parsed.revisionId;
    smartNoteName = generatedSmartNote.name;
    sourceKind = "gemini_notes";
    title = parsed.title || title;
    quickNotesMarkdown = parsed.quickNotesMarkdown;
    fullNotesMarkdown = parsed.fullNotesMarkdown;
    decisions = parsed.decisions;
    actionItems = parsed.actionItems;
    searchableText = [parsed.searchableText, transcriptMarkdown ?? ""].filter((part) => part !== "").join("\n\n");
  } else if (generatedTranscript?.docsDestination !== null && generatedTranscript?.docsDestination !== undefined) {
    const docId = generatedTranscript.docsDestination.document;
    const docRes = await getGoogleDocument(outbound, input.accessToken, {
      documentId: docId,
      apiBaseUrlOverride,
    });
    if (docRes.ok) {
      const parsed = parseGeminiMeetingDoc(docRes.data);
      googleDocId = parsed.documentId;
      googleDocUrl =
        generatedTranscript.docsDestination.exportUri ??
        `https://docs.google.com/document/d/${encodeURIComponent(parsed.documentId)}/edit`;
      googleDocRevisionId = parsed.revisionId;
      title = parsed.title || title;
      fullNotesMarkdown = parsed.fullNotesMarkdown ?? parsed.quickNotesMarkdown;
      searchableText = [parsed.searchableText, transcriptMarkdown ?? ""].filter((part) => part !== "").join("\n\n");
    }
  } else if (transcriptMarkdown === null) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "This conference has no generated Gemini notes or transcript yet.",
    });
  }

  const result = await deps.db.$transaction((tx) =>
    upsertMeetingNoteInTx(tx, deps, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actorMemberId: input.actorMemberId,
      meetingSourceId: input.meetingSourceId ?? null,
      googleDocId,
      googleDocUrl,
      googleDocRevisionId,
      conferenceRecordName: confName,
      smartNoteName,
      meetingCode,
      sourceKind,
      title,
      meetingStartedAt: parseIsoDateOrNull(input.conference.startTime),
      meetingEndedAt: parseIsoDateOrNull(input.conference.endTime),
      attendanceTrust: attendance.trust,
      participants: attendance.participants,
      outsideAttendeeCount: attendance.outsideCount,
      decisions,
      actionItems,
      quickNotesMarkdown,
      fullNotesMarkdown,
      transcriptMarkdown,
      searchableText,
      manual: input.manual ?? true,
    }),
  );

  deps.logger.info("meetings.note_imported", {
    organizationId: input.organizationId,
    projectId: input.projectId,
    meetingNoteId: result.meetingNoteId,
    sourceKind: result.sourceKind,
    attendanceTrust: result.attendanceTrust,
    linkedTicketsCount: result.linkedTicketsCount,
  });

  return result;
};

/** Helper to read a project-scoped `Blob` (`taskId: null`) as UTF-8 text via `deps.blobStore.read`. */
export const readMeetingBlobMarkdown = async (
  deps: Pick<ApiDeps, "blobStore">,
  organizationId: OrganizationId,
  blobId: string | null,
): Promise<string | null> => {
  if (blobId === null) {
    return null;
  }
  const read = await deps.blobStore.read(organizationId, null, blobId);
  if (read.kind !== "found") {
    return null;
  }
  const buffer = await new Response(read.blob.stream).arrayBuffer();
  return new TextDecoder().decode(buffer);
};

/** Validates a `ticketId` belongs to `(organizationId, projectId)` and is not removed. */
export const requireProjectTicket = async (
  db: Db,
  organizationId: OrganizationId,
  projectId: ProjectId,
  ticketId: string,
) => {
  const row = await db.ticket.findFirst({
    where: { id: ticketId, organizationId, projectId, removedAt: null },
    select: { id: true, key: true, title: true },
  });
  if (row === null) {
    throw new TRPCError({ code: "NOT_FOUND", message: "No such ticket in this project." });
  }
  return { id: ticketIdSchema.parse(row.id), key: row.key, title: row.title };
};

export { libraryItemIdSchema, meetingNoteIdSchema, meetingSourceIdSchema, organizationIdSchema, projectIdSchema };
