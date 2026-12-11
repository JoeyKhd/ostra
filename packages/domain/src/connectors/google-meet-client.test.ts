import { createGuardedFetch } from "@ostra/adapter-sdk";
import {
  createGeminiMeetingNotesDocFixture,
  createGoogleMeetFolderFixture,
  createMeetConferenceFixture,
  generateTestGoogleServiceAccountKey,
  GOOGLE_MIME_DOCUMENT,
  GOOGLE_MIME_SHORTCUT,
  startFakeGoogleMeetServer,
} from "@ostra/adapter-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import type { OutboundDeps } from "../library/outbound.ts";
import {
  buildGoogleWebOAuthAuthorizeUrl,
  GOOGLE_CALENDAR_SCOPE_EVENTS_READONLY,
  GOOGLE_DOCS_SCOPE_READONLY,
  GOOGLE_DRIVE_SCOPE_READONLY,
  GOOGLE_MEET_SCOPE_SPACE_READONLY,
  googleDocsScopes,
  googleMeetScopes,
  mintGoogleServiceAccountToken,
  parseGoogleServiceAccountKey,
  resolveGoogleEndpoints,
} from "./google-docs-client.ts";
import {
  buildMeetConferenceFilter,
  createGoogleMeetRateBudget,
  extractGoogleDocIdFromInput,
  getChangesStartPageToken,
  getConferenceRecord,
  getSmartNote,
  getTranscript,
  GOOGLE_MEET_READ_RATE_LIMIT_PER_MINUTE,
  isConferenceRecordExpired,
  isGoogleMeetNotFoundOrExpired,
  listAllParticipants,
  listAllTranscriptEntries,
  listConferenceRecords,
  listDriveChanges,
  listDriveFolderItems,
  listFolderMeetDocs,
  listParticipants,
  listSmartNotes,
  listTranscriptEntries,
  listTranscripts,
  normalizeMeetCode,
} from "./google-meet-client.ts";
import {
  classifyMeetAttendanceTrust,
  formatTranscriptEntriesMarkdown,
  parseGeminiMeetingNotesDoc,
  readMeetingDocument,
} from "./google-meet-notes-parser.ts";
import { generateOAuthState, generatePkceS256 } from "./mcp-oauth.ts";

const loopbackDeps = (): OutboundDeps => ({
  fetch: createGuardedFetch({ privateHosts: ["127.0.0.1"], setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
  serverVersion: "1.0.0-test",
});

const strictPublicDeps = (): OutboundDeps => ({
  fetch: createGuardedFetch({ privateHosts: [], setting: "OSTRA_LIBRARY_PRIVATE_HOSTS" }),
  serverVersion: "1.0.0-test",
});

const openServers: { readonly close: () => Promise<void> }[] = [];

const startTracked = async (options?: Parameters<typeof startFakeGoogleMeetServer>[0]) => {
  const server = await startFakeGoogleMeetServer(options);
  openServers.push(server);
  return server;
};

afterEach(async () => {
  while (openServers.length > 0) {
    const server = openServers.pop();
    if (server !== undefined) {
      await server.close();
    }
  }
});

describe("Google Meet REST v2 client, Drive folder/shortcut poller & Gemini notes parser (M17-04, ADR 0080)", () => {
  it("F-180/c1: adds meetings.space.readonly and optional calendar.events.readonly beside M16 scopes, enforces Internal OAuth params, SSRF guards, and rejects plain Service Accounts on Meet v2", async () => {
    const deps = loopbackDeps();

    expect(googleDocsScopes(false)).toEqual([GOOGLE_DOCS_SCOPE_READONLY, GOOGLE_DRIVE_SCOPE_READONLY]);
    expect(googleMeetScopes()).toEqual([
      GOOGLE_DOCS_SCOPE_READONLY,
      GOOGLE_DRIVE_SCOPE_READONLY,
      GOOGLE_MEET_SCOPE_SPACE_READONLY,
    ]);
    expect(googleMeetScopes({ includeCalendar: true })).toEqual([
      GOOGLE_DOCS_SCOPE_READONLY,
      GOOGLE_DRIVE_SCOPE_READONLY,
      GOOGLE_MEET_SCOPE_SPACE_READONLY,
      GOOGLE_CALENDAR_SCOPE_EVENTS_READONLY,
    ]);

    expect(resolveGoogleEndpoints().meetBaseUrl).toBe("https://meet.googleapis.com");

    const sa = await generateTestGoogleServiceAccountKey({
      clientEmail: "meet-drive@acme.iam.gserviceaccount.com",
      projectId: "acme",
    });
    const parsedSa = parseGoogleServiceAccountKey(sa.jsonKey);
    expect(parsedSa.ok).toBe(true);
    if (!parsedSa.ok) return;

    const server = await startTracked({
      serviceAccounts: [{ clientEmail: sa.clientEmail, publicKeyPem: sa.publicKeyPem }],
      oauthClients: [{ clientId: "internal-workspace-client", clientSecret: "internal-secret" }],
      documents: [createGeminiMeetingNotesDocFixture({ documentId: "doc-sa-ok" })],
      conferenceRecords: [createMeetConferenceFixture({ id: "conf-sa-check" })],
    });

    // 3LO Web OAuth authorize URL carries Meet + optional Calendar scopes & Internal offline consent
    const pkce = generatePkceS256();
    const state = generateOAuthState();
    const authUrl = buildGoogleWebOAuthAuthorizeUrl({
      clientId: "internal-workspace-client",
      redirectUri: "http://localhost:3000/api/oauth/mcp/callback",
      codeChallenge: pkce.codeChallenge,
      state: state.state,
      writeEnabled: false,
      includeMeet: true,
      includeCalendar: true,
      apiBaseUrlOverride: server.origin,
    });
    const parsedAuth = new URL(authUrl);
    expect(parsedAuth.searchParams.get("access_type")).toBe("offline");
    expect(parsedAuth.searchParams.get("prompt")).toBe("consent");
    const scopes = (parsedAuth.searchParams.get("scope") ?? "").split(" ");
    expect(scopes).toEqual([
      GOOGLE_DOCS_SCOPE_READONLY,
      GOOGLE_DRIVE_SCOPE_READONLY,
      GOOGLE_MEET_SCOPE_SPACE_READONLY,
      GOOGLE_CALENDAR_SCOPE_EVENTS_READONLY,
    ]);

    // Plain Service Account token reads Docs v1 cleanly but is rejected (403) on Meet REST v2
    const saToken = await mintGoogleServiceAccountToken(deps, parsedSa.key, {
      scopes: googleMeetScopes(),
      apiBaseUrlOverride: server.origin,
    });
    expect(saToken.ok).toBe(true);
    if (!saToken.ok) return;

    const saMeetRes = await listConferenceRecords(deps, saToken.accessToken, {
      apiBaseUrlOverride: server.origin,
    });
    expect(saMeetRes).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });

    const saDocRes = await readMeetingDocument(deps, saToken.accessToken, {
      documentId: "doc-sa-ok",
      apiBaseUrlOverride: server.origin,
    });
    expect(saDocRes.ok).toBe(true);

    // SSRF guard blocks loopback unless allowlisted
    const userToken = server.issueTestToken({ scopes: googleMeetScopes() }).accessToken;
    const blocked = await listConferenceRecords(strictPublicDeps(), userToken, {
      apiBaseUrlOverride: server.origin,
    });
    expect(blocked).toEqual({
      ok: false,
      error: { kind: "unavailable", failure: { kind: "unavailable", reason: "private-address" } },
    });
  });

  it("F-180/c2: lists Google Meet/<subfolder> and project folders with supportsAllDrives=true, resolves Drive shortcuts gracefully skipping broken/unshared targets, and polls Drive changes cursors", async () => {
    const deps = loopbackDeps();
    const folderFixture = createGoogleMeetFolderFixture({ sharedDrive: true, driveId: "0ASharedMeet" });
    const unsharedTarget = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-unshared-target",
      title: "Host Only Notes",
      forbidden: true,
      sharedDrive: true,
      driveId: "0ASharedMeet",
    });

    const server = await startTracked({
      documents: [folderFixture.notesDoc, unsharedTarget],
      driveFiles: [
        ...folderFixture.driveFiles,
        {
          id: "shortcut-broken-404",
          name: "Deleted Notes (shortcut)",
          mimeType: GOOGLE_MIME_SHORTCUT,
          parents: [folderFixture.projectFolderId],
          sharedDrive: true,
          driveId: "0ASharedMeet",
          shortcutDetails: {
            targetId: "gdoc-does-not-exist",
            targetMimeType: GOOGLE_MIME_DOCUMENT,
          },
        },
        {
          id: "shortcut-unshared-403",
          name: "Unshared Notes (shortcut)",
          mimeType: GOOGLE_MIME_SHORTCUT,
          parents: [folderFixture.projectFolderId],
          sharedDrive: true,
          driveId: "0ASharedMeet",
          shortcutDetails: {
            targetId: "gdoc-unshared-target",
            targetMimeType: GOOGLE_MIME_DOCUMENT,
          },
        },
      ],
    });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    // Project folder resolves valid shortcut, filters .vid & trashed shortcuts, and records 404/403 targets without failing
    const projectDocs = await listFolderMeetDocs(deps, accessToken, {
      folderId: folderFixture.projectFolderId,
      apiBaseUrlOverride: server.origin,
    });
    expect(projectDocs.ok).toBe(true);
    if (!projectDocs.ok) return;

    expect(projectDocs.data.docs).toHaveLength(1);
    expect(projectDocs.data.docs[0]).toMatchObject({
      docId: folderFixture.notesDoc.documentId,
      name: folderFixture.notesDoc.title,
      driveId: "0ASharedMeet",
      viaShortcutId: folderFixture.shortcutId,
      folderId: folderFixture.projectFolderId,
    });
    expect(projectDocs.data.skippedShortcuts).toEqual([
      { shortcutId: "shortcut-broken-404", targetId: "gdoc-does-not-exist", reason: "not-found", status: 404 },
      { shortcutId: "shortcut-unshared-403", targetId: "gdoc-unshared-target", reason: "forbidden", status: 403 },
    ]);

    // Walking "Google Meet/<subfolder>" tree discovers subfolder and nested Doc
    const meetRootDocs = await listFolderMeetDocs(deps, accessToken, {
      folderId: folderFixture.rootFolderId,
      includeSubfolders: true,
      maxDepth: 1,
      apiBaseUrlOverride: server.origin,
    });
    expect(meetRootDocs.ok).toBe(true);
    if (!meetRootDocs.ok) return;
    expect(meetRootDocs.data.subfolders.map((f) => f.id)).toEqual([folderFixture.subfolderId]);
    expect(meetRootDocs.data.docs.map((d) => d.docId)).toEqual([folderFixture.notesDoc.documentId]);

    // Verify supportsAllDrives=true & includeItemsFromAllDrives=true & parent query sent
    const rawItems = await listDriveFolderItems(deps, accessToken, {
      folderId: folderFixture.projectFolderId,
      apiBaseUrlOverride: server.origin,
    });
    expect(rawItems.ok).toBe(true);
    const filesReq = server.requests.find((entry) => entry.pathname === "/drive/v3/files");
    expect(filesReq?.query["supportsAllDrives"]).toBe("true");
    expect(filesReq?.query["includeItemsFromAllDrives"]).toBe("true");
    expect(filesReq?.query["q"]).toContain(`'${folderFixture.projectFolderId}' in parents and trashed = false`);

    // Incremental Drive changes: startPageToken -> upsert + delete -> paginated changes -> caught up
    const startToken = await getChangesStartPageToken(deps, accessToken, {
      apiBaseUrlOverride: server.origin,
    });
    expect(startToken).toEqual({ ok: true, data: { startPageToken: "1" } });
    if (!startToken.ok) return;

    server.upsertDocument(
      createGeminiMeetingNotesDocFixture({
        documentId: "gdoc-incremental-1",
        parents: [folderFixture.projectFolderId],
        sharedDrive: true,
        driveId: "0ASharedMeet",
      }),
    );
    server.deleteDocument("gdoc-incremental-1");

    const changesPage1 = await listDriveChanges(deps, accessToken, {
      pageToken: startToken.data.startPageToken,
      pageSize: 1,
      apiBaseUrlOverride: server.origin,
    });
    expect(changesPage1.ok).toBe(true);
    if (!changesPage1.ok) return;
    expect(changesPage1.data.changes).toHaveLength(1);
    expect(changesPage1.data.changes[0]).toMatchObject({ fileId: "gdoc-incremental-1", removed: false });
    expect(changesPage1.data.changes[0]?.file?.parents).toEqual([folderFixture.projectFolderId]);
    expect(changesPage1.data.nextPageToken).toBe("2");
    expect(changesPage1.data.newStartPageToken).toBeNull();

    const changesPage2 = await listDriveChanges(deps, accessToken, {
      pageToken: changesPage1.data.nextPageToken ?? "",
      pageSize: 1,
      apiBaseUrlOverride: server.origin,
    });
    expect(changesPage2.ok).toBe(true);
    if (!changesPage2.ok) return;
    expect(changesPage2.data.changes).toHaveLength(1);
    expect(changesPage2.data.changes[0]).toMatchObject({ fileId: "gdoc-incremental-1", removed: true });
    expect(changesPage2.data.newStartPageToken).toBe("3");

    const changesReq = server.requests.find((entry) => entry.pathname === "/drive/v3/changes");
    expect(changesReq?.query["supportsAllDrives"]).toBe("true");
    expect(changesReq?.query["includeItemsFromAllDrives"]).toBe("true");
  });

  it("F-180/c4: builds Meet v2 EBNF filters, paginates conferenceRecords in descending order, and tracks smartNotes STARTED -> ENDED -> FILE_GENERATED transitions", async () => {
    const deps = loopbackDeps();
    expect(
      buildMeetConferenceFilter({
        meetingCode: "https://meet.google.com/ABC-DEFG-HIJ?authuser=0",
        startTimeAfter: "2026-12-09T00:00:00.000Z",
        endTimeIsNull: false,
      }),
    ).toBe('space.meeting_code = "abc-defg-hij" AND start_time >= "2026-12-09T00:00:00.000Z" AND end_time IS NOT NULL');

    const server = await startTracked({
      conferenceRecords: [
        createMeetConferenceFixture({
          id: "conf-1",
          spaceName: "spaces/space-a",
          meetingCode: "abc-defg-hij",
          startTime: "2026-12-08T10:00:00.000Z",
          endTime: "2026-12-08T10:30:00.000Z",
          smartNoteId: "sn-1",
          smartNoteState: "FILE_GENERATED",
          smartNoteDocId: "gdoc-1",
        }),
        createMeetConferenceFixture({
          id: "conf-2",
          spaceName: "spaces/space-a",
          meetingCode: "abc-defg-hij",
          startTime: "2026-12-10T14:00:00.000Z",
          endTime: "2026-12-10T14:45:00.000Z",
          smartNoteId: "sn-2",
          smartNoteState: "STARTED",
        }),
        {
          id: "conf-live",
          spaceName: "spaces/space-b",
          meetingCode: "xyz-mnop-qrs",
          startTime: "2026-12-11T09:00:00.000Z",
        },
      ],
    });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    // Paginated descending conferenceRecords.list
    const page1 = await listConferenceRecords(deps, accessToken, {
      pageSize: 2,
      apiBaseUrlOverride: server.origin,
    });
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.data.conferenceRecords.map((r) => r.id)).toEqual(["conf-live", "conf-2"]);
    expect(page1.data.nextPageToken).not.toBeNull();

    const page2 = await listConferenceRecords(deps, accessToken, {
      pageSize: 2,
      pageToken: page1.data.nextPageToken ?? "",
      apiBaseUrlOverride: server.origin,
    });
    expect(page2.ok).toBe(true);
    if (!page2.ok) return;
    expect(page2.data.conferenceRecords.map((r) => r.id)).toEqual(["conf-1"]);
    expect(page2.data.nextPageToken).toBeNull();

    // Filtered by structured EBNF filter (meetingCode + startTimeAfter)
    const filtered = await listConferenceRecords(deps, accessToken, {
      filter: { meetingCode: "abc-defg-hij", startTimeAfter: "2026-12-09T00:00:00.000Z" },
      apiBaseUrlOverride: server.origin,
    });
    expect(filtered.ok).toBe(true);
    if (!filtered.ok) return;
    expect(filtered.data.conferenceRecords.map((r) => r.id)).toEqual(["conf-2"]);

    // Ongoing conferences via endTimeIsNull: true
    const ongoing = await listConferenceRecords(deps, accessToken, {
      filter: { endTimeIsNull: true },
      apiBaseUrlOverride: server.origin,
    });
    expect(ongoing.ok).toBe(true);
    if (!ongoing.ok) return;
    expect(ongoing.data.conferenceRecords.map((r) => r.id)).toEqual(["conf-live"]);

    // smartNotes STARTED -> ENDED -> FILE_GENERATED
    const snList = await listSmartNotes(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-2",
      apiBaseUrlOverride: server.origin,
    });
    expect(snList.ok).toBe(true);
    if (!snList.ok) return;
    expect(snList.data.smartNotes[0]).toMatchObject({
      name: "conferenceRecords/conf-2/smartNotes/sn-2",
      state: "STARTED",
      docsDestination: null,
    });

    server.setSmartNoteState("conf-2", "sn-2", { state: "ENDED", endTime: "2026-12-10T14:46:00.000Z" });
    const snEnded = await getSmartNote(deps, accessToken, {
      name: "conferenceRecords/conf-2/smartNotes/sn-2",
      apiBaseUrlOverride: server.origin,
    });
    expect(snEnded.ok).toBe(true);
    if (snEnded.ok) {
      expect(snEnded.data.state).toBe("ENDED");
      expect(snEnded.data.docsDestination).toBeNull();
    }

    server.setSmartNoteState("conf-2", "sn-2", {
      state: "FILE_GENERATED",
      docsDestination: { document: "gdoc-generated-2" },
    });
    const snReady = await getSmartNote(deps, accessToken, {
      name: "conferenceRecords/conf-2/smartNotes/sn-2",
      apiBaseUrlOverride: server.origin,
    });
    expect(snReady.ok).toBe(true);
    if (snReady.ok) {
      expect(snReady.data.state).toBe("FILE_GENERATED");
      expect(snReady.data.docsDestination).toEqual({
        document: "gdoc-generated-2",
        exportUri: "https://docs.google.com/document/d/gdoc-generated-2/view",
      });
    }
  });

  it("F-180/c5: handles 30-day expireTime 404s, 403/404 Docs, 429 Retry-After, 600 req/min rate budget, malformed JSON, unknown vendor fields, and leaks zero content in errors", async () => {
    const deps = loopbackDeps();
    const docSecretText = "TOP_SECRET_MEETING_NOTE_CONTENT_DO_NOT_LOG";
    const geminiDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-survives",
      title: "Sensitive Roadmap Title",
    });
    const forbiddenDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-forbidden",
      title: docSecretText,
      forbidden: true,
    });
    const deletedDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-deleted",
      deleted: true,
    });
    const conf = createMeetConferenceFixture({
      id: "conf-30d",
      startTime: "2026-12-01T10:00:00.000Z",
      endTime: "2026-12-01T11:00:00.000Z",
      smartNoteDocId: "gdoc-survives",
    });

    const server = await startTracked({
      documents: [geminiDoc, forbiddenDoc, deletedDoc],
      conferenceRecords: [conf],
      now: "2026-12-10T12:00:00.000Z",
      injectUnknownVendorFields: true,
    });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    // Before 30-day expiry: conference record is readable & unknown vendor fields tolerated
    const before = await getConferenceRecord(deps, accessToken, {
      conferenceRecordName: "conf-30d",
      apiBaseUrlOverride: server.origin,
    });
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    expect(isConferenceRecordExpired(before.data, Date.parse("2026-12-10T12:00:00.000Z"))).toBe(false);
    expect(isConferenceRecordExpired(before.data, Date.parse("2027-01-05T00:00:00.000Z"))).toBe(true);

    // Advance clock past 30-day expireTime -> 404 on Meet v2, while exported Doc still reads cleanly
    server.advanceTimeByDays(25);
    const expiredConf = await getConferenceRecord(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-30d",
      apiBaseUrlOverride: server.origin,
    });
    expect(expiredConf).toEqual({ ok: false, error: { kind: "not-found", status: 404 } });
    if (!expiredConf.ok) {
      expect(isGoogleMeetNotFoundOrExpired(expiredConf.error)).toBe(true);
    }

    const survivingDoc = await readMeetingDocument(deps, accessToken, {
      documentId: "gdoc-survives",
      apiBaseUrlOverride: server.origin,
    });
    expect(survivingDoc.ok).toBe(true);

    // 403 unshared Doc & 404 deleted Doc return clean typed errors with zero secrets/titles/tokens
    const unsharedRes = await readMeetingDocument(deps, accessToken, {
      documentId: "gdoc-forbidden",
      apiBaseUrlOverride: server.origin,
    });
    expect(unsharedRes).toEqual({ ok: false, error: { kind: "forbidden", status: 403 } });
    const serializedUnshared = JSON.stringify(unsharedRes);
    expect(serializedUnshared).not.toContain(accessToken);
    expect(serializedUnshared).not.toContain(docSecretText);

    const deletedRes = await readMeetingDocument(deps, accessToken, {
      documentId: "gdoc-deleted",
      apiBaseUrlOverride: server.origin,
    });
    expect(deletedRes).toEqual({ ok: false, error: { kind: "not-found", status: 404 } });

    // 429 Retry-After handling + rate budget cooldown & recovery
    let clockMs = 1_700_000_000_000;
    const budget = createGoogleMeetRateBudget({
      limit: GOOGLE_MEET_READ_RATE_LIMIT_PER_MINUTE,
      nowMs: () => clockMs,
    });
    expect(budget.limit).toBe(600);

    server.injectFault({
      method: "GET",
      pathMatch: "/v2/conferenceRecords",
      status: 429,
      retryAfter: "7",
      times: 1,
    });
    const limited = await listConferenceRecords(deps, accessToken, {
      apiBaseUrlOverride: server.origin,
      rateBudget: budget,
      rateBudgetKey: "user-1",
    });
    expect(limited).toEqual({ ok: false, error: { kind: "rate-limited", status: 429, retryAfterSeconds: 7 } });

    // Immediate next call is gated locally by the 7s cooldown without hitting the server
    const reqCountBeforeCooldown = server.requests.length;
    const gated = await listConferenceRecords(deps, accessToken, {
      apiBaseUrlOverride: server.origin,
      rateBudget: budget,
      rateBudgetKey: "user-1",
    });
    expect(gated).toEqual({ ok: false, error: { kind: "rate-limited", status: 429, retryAfterSeconds: 7 } });
    expect(server.requests.length).toBe(reqCountBeforeCooldown);

    // After cooldown expires, requests resume cleanly
    clockMs += 8_000;
    const recovered = await listConferenceRecords(deps, accessToken, {
      apiBaseUrlOverride: server.origin,
      rateBudget: budget,
      rateBudgetKey: "user-1",
    });
    expect(recovered.ok).toBe(true);

    // Local sliding-window budget exhaustion
    let smallClock = 1_700_000_000_000;
    const smallBudget = createGoogleMeetRateBudget({ limit: 2, windowMs: 60_000, nowMs: () => smallClock });
    expect(smallBudget.consume("u").allowed).toBe(true);
    expect(smallBudget.consume("u").allowed).toBe(true);
    const exhausted = smallBudget.consume("u");
    expect(exhausted).toEqual({ allowed: false, remaining: 0, retryAfterSeconds: 60, resetAtMs: smallClock + 60_000 });
    smallClock += 61_000;
    expect(smallBudget.remaining("u")).toBe(2);

    // Malformed vendor JSON payload -> invalid-response (zero raw payload echoed)
    server.injectFault({
      method: "GET",
      pathMatch: "/v1/documents/gdoc-survives",
      status: 200,
      rawBody: "{corrupt-json-SECRET_BODY",
      times: 1,
    });
    const malformed = await readMeetingDocument(deps, accessToken, {
      documentId: "gdoc-survives",
      apiBaseUrlOverride: server.origin,
    });
    expect(malformed).toEqual({ ok: false, error: { kind: "invalid-response", status: 200 } });
    expect(JSON.stringify(malformed)).not.toContain("SECRET_BODY");
  });

  it("F-181/c1: always sends includeTabsContent=true and extracts Quick notes, Full notes, nested childTabs, Summary, Decisions with statuses, Next steps with PersonProperties.email, Details, and RichLink", async () => {
    const deps = loopbackDeps();
    const geminiDoc = createGeminiMeetingNotesDocFixture({
      documentId: "gdoc-gemini-full",
      revisionId: "rev-88",
      ticketKey: "ENG-42",
      transcriptDocId: "gdoc-transcript-88",
      includeChildTab: true,
    });
    const nonEnglishDoc = {
      documentId: "gdoc-es-notes",
      title: "Reunion de Arquitectura",
      revisionId: "rev-es-1",
      tabs: [
        {
          tabId: "t.es.1",
          title: "Notas rapidas",
          paragraphs: [
            { text: "Resumen", heading: "HEADING_2" as const },
            { text: "Se acordo desplegar el viernes." },
          ],
        },
      ],
    };

    const server = await startTracked({
      documents: [geminiDoc, nonEnglishDoc],
      injectUnknownVendorFields: true,
    });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    const res = await readMeetingDocument(deps, accessToken, {
      documentId: "gdoc-gemini-full",
      apiBaseUrlOverride: server.origin,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // Prove includeTabsContent=true was sent on the wire
    const getDocReq = server.requests.find((entry) => entry.pathname === "/v1/documents/gdoc-gemini-full");
    expect(getDocReq?.query["includeTabsContent"]).toBe("true");
    expect(getDocReq?.query["suggestionsViewMode"]).toBe("PREVIEW_WITHOUT_SUGGESTIONS");

    const { parsed } = res.data;
    expect(parsed.documentId).toBe("gdoc-gemini-full");
    expect(parsed.revisionId).toBe("rev-88");
    expect(parsed.hasTwoGeminiTabs).toBe(true);
    expect(parsed.quickNotesMarkdown).toContain("Team aligned on zero-Pub/Sub polling for ENG-42");
    expect(parsed.fullNotesMarkdown).toContain("[Aligned]");
    expect(parsed.fullDocumentMarkdown).toContain("### Attachments [tab: t.full.appendix]");
    expect(parsed.summary).toContain("Detailed architecture review covering ENG-42");

    // All 4 Gemini Decision statuses extracted cleanly
    expect(parsed.decisions).toEqual([
      {
        status: "aligned",
        text: "Keep Google OAuth tokens exclusively in core's secret store and never inject them into runner boxes.",
        rawText: "[Aligned] Keep Google OAuth tokens exclusively in core's secret store and never inject them into runner boxes.",
      },
      {
        status: "needs_further_discussion",
        text: "Confirm whether optional Calendar event attachments should sync on v1.1.",
        rawText: "[Needs further discussions] Confirm whether optional Calendar event attachments should sync on v1.1.",
      },
      {
        status: "disagreed",
        text: "Rejected blind ingestion of a member's entire Google Meet root folder.",
        rawText: "[Disagreed] Rejected blind ingestion of a member's entire Google Meet root folder.",
      },
      {
        status: "shelved",
        text: "Postponed Workspace Events Cloud Pub/Sub subscriptions until an install asks for sub-minute push.",
        rawText: "[Shelved] Postponed Workspace Events Cloud Pub/Sub subscriptions until an install asks for sub-minute push.",
      },
    ]);

    // Next steps preserve PersonProperties.name & PersonProperties.email smart chips
    expect(parsed.nextSteps).toHaveLength(2);
    expect(parsed.nextSteps[0]).toMatchObject({
      assigneeName: "Ana Silva",
      assigneeEmail: "ana@acme.example",
      sourceTabTitle: "Full notes",
    });
    expect(parsed.nextSteps[0]?.text).toContain("Ana Silva to add exponential backoff retries on ENG-42");
    expect(parsed.nextSteps[1]).toMatchObject({
      assigneeName: "Ben Chen",
      assigneeEmail: "ben@acme.example",
      sourceTabTitle: "Full notes",
    });

    // Details & RichLink (including linkedDocId extracted from transcript Doc URL)
    expect(parsed.details).toContain("Full speaker-attributed utterances are linked");
    expect(parsed.richLinks).toEqual([
      expect.objectContaining({
        title: "Sprint Planning - Transcript",
        uri: "https://docs.google.com/document/d/gdoc-transcript-88/edit",
        mimeType: GOOGLE_MIME_DOCUMENT,
        linkedDocId: "gdoc-transcript-88",
      }),
    ]);

    // Nested child tab preserved
    expect(parsed.tabs[1]?.childTabs).toHaveLength(1);
    expect(parsed.tabs[1]?.childTabs[0]?.title).toBe("Attachments");
    expect(parsed.tabs[1]?.childTabs[0]?.richLinks[0]?.linkedDocId).toBe("gdoc-transcript-88");

    // Non-English / renamed Doc gracefully preserves full Markdown without crashing
    const esRes = await readMeetingDocument(deps, accessToken, {
      documentId: "gdoc-es-notes",
      apiBaseUrlOverride: server.origin,
    });
    expect(esRes.ok).toBe(true);
    if (esRes.ok) {
      expect(esRes.data.parsed.hasTwoGeminiTabs).toBe(false);
      expect(esRes.data.parsed.fullDocumentMarkdown).toContain("Se acordo desplegar el viernes.");
    }

    // Legacy single-tab body (no `tabs` array) also parses cleanly
    const legacyParsed = parseGeminiMeetingNotesDoc({
      documentId: "gdoc-legacy",
      title: "Legacy Single-Tab Note",
      body: {
        content: [
          {
            paragraph: {
              paragraphStyle: { namedStyleType: "HEADING_2" },
              elements: [{ textRun: { content: "Next steps\n" } }],
            },
          },
          {
            paragraph: {
              bullet: { listId: "l1", nestingLevel: 0 },
              elements: [
                { person: { personProperties: { name: "Cara Lin", email: "cara@acme.example" } } },
                { textRun: { content: " to ship migration\n" } },
              ],
            },
          },
        ],
      },
    });
    expect(legacyParsed.nextSteps).toHaveLength(1);
    expect(legacyParsed.nextSteps[0]?.assigneeEmail).toBe("cara@acme.example");
  });

  it("F-181/c2: falls back to Meet transcripts and paginated transcripts.entries when no smartNotes Doc exists and formats speaker-attributed Markdown", async () => {
    const deps = loopbackDeps();
    const conf = createMeetConferenceFixture({
      id: "conf-transcript-only",
      includeSmartNote: false,
      transcriptId: "tr-main",
      transcriptState: "FILE_GENERATED",
      transcriptDocId: "gdoc-transcript-fallback",
    });
    const server = await startTracked({ conferenceRecords: [conf] });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    const smartNotes = await listSmartNotes(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-transcript-only",
      apiBaseUrlOverride: server.origin,
    });
    expect(smartNotes).toEqual({ ok: true, data: { smartNotes: [], nextPageToken: null } });

    const transcripts = await listTranscripts(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-transcript-only",
      apiBaseUrlOverride: server.origin,
    });
    expect(transcripts.ok).toBe(true);
    if (!transcripts.ok) return;
    expect(transcripts.data.transcripts).toHaveLength(1);
    const transcriptName = transcripts.data.transcripts[0]?.name ?? "";
    expect(transcripts.data.transcripts[0]?.state).toBe("FILE_GENERATED");
    expect(transcripts.data.transcripts[0]?.docsDestination?.document).toBe("gdoc-transcript-fallback");

    const singleTranscript = await getTranscript(deps, accessToken, {
      name: transcriptName,
      apiBaseUrlOverride: server.origin,
    });
    expect(singleTranscript.ok).toBe(true);

    // Single page check + full pagination helper
    const firstPage = await listTranscriptEntries(deps, accessToken, {
      transcriptName,
      pageSize: 2,
      apiBaseUrlOverride: server.origin,
    });
    expect(firstPage.ok).toBe(true);
    if (!firstPage.ok) return;
    expect(firstPage.data.transcriptEntries).toHaveLength(2);
    expect(firstPage.data.nextPageToken).not.toBeNull();

    const allEntries = await listAllTranscriptEntries(deps, accessToken, {
      transcriptName,
      pageSize: 2,
      apiBaseUrlOverride: server.origin,
    });
    expect(allEntries.ok).toBe(true);
    if (!allEntries.ok) return;
    expect(allEntries.data.truncated).toBe(false);
    expect(allEntries.data.entries).toHaveLength(3);

    const participantsRes = await listAllParticipants(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-transcript-only",
      apiBaseUrlOverride: server.origin,
    });
    expect(participantsRes.ok).toBe(true);
    if (!participantsRes.ok) return;

    const formatted = formatTranscriptEntriesMarkdown(allEntries.data.entries, participantsRes.data.participants);
    expect(formatted).toContain("- [10:03:00] **Ana Silva**: Let us finalize ENG-42 polling backoff before Friday.");
    expect(formatted).toContain("- [10:04:00] **Ben Chen**: Sounds good, I will make sure Drive shortcuts resolve cleanly on Shared Drives.");
  });

  it("F-181/c3: returns signedinUser, anonymousUser and phoneUser participants and deterministically classifies Outside attendees trust", async () => {
    const deps = loopbackDeps();
    const internalConf = createMeetConferenceFixture({ id: "conf-internal", outsideAttendees: false });
    const outsideConf = createMeetConferenceFixture({ id: "conf-outside", outsideAttendees: true });
    const server = await startTracked({ conferenceRecords: [internalConf, outsideConf] });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    // Paginated participants list covering all three identity kinds
    const page1 = await listParticipants(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-outside",
      pageSize: 2,
      apiBaseUrlOverride: server.origin,
    });
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    expect(page1.data.participants.map((p) => p.identity.kind)).toEqual(["signedinUser", "signedinUser"]);
    expect(page1.data.nextPageToken).not.toBeNull();

    const allOutside = await listAllParticipants(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-outside",
      pageSize: 2,
      apiBaseUrlOverride: server.origin,
    });
    expect(allOutside.ok).toBe(true);
    if (!allOutside.ok) return;
    expect(allOutside.data.participants.map((p) => p.identity.kind)).toEqual([
      "signedinUser",
      "signedinUser",
      "anonymousUser",
      "phoneUser",
    ]);

    const outsideTrust = classifyMeetAttendanceTrust(allOutside.data.participants, {
      workspaceDomains: ["acme.example"],
    });
    expect(outsideTrust).toEqual({
      trust: "outside_attendees",
      reasons: ["anonymous_participant", "phone_participant"],
      internalCount: 2,
      anonymousCount: 1,
      phoneCount: 1,
      externalEmailCount: 0,
    });

    // Internal-only conference stays internal_only when all doc emails match workspace domain
    const allInternal = await listAllParticipants(deps, accessToken, {
      conferenceRecordName: "conferenceRecords/conf-internal",
      apiBaseUrlOverride: server.origin,
    });
    expect(allInternal.ok).toBe(true);
    if (!allInternal.ok) return;

    expect(
      classifyMeetAttendanceTrust(allInternal.data.participants, {
        workspaceDomains: ["acme.example"],
        docPersonEmails: ["ana@acme.example", "ben@acme.example"],
      }),
    ).toEqual({
      trust: "internal_only",
      reasons: [],
      internalCount: 2,
      anonymousCount: 0,
      phoneCount: 0,
      externalEmailCount: 0,
    });

    // External email domain flags Outside attendees even when all Meet participants are signedinUser
    expect(
      classifyMeetAttendanceTrust(allInternal.data.participants, {
        workspaceDomains: ["@acme.example"],
        docPersonEmails: ["ana@acme.example", "contractor@partner.org"],
      }),
    ).toEqual({
      trust: "outside_attendees",
      reasons: ["external_email_domain"],
      internalCount: 2,
      anonymousCount: 0,
      phoneCount: 0,
      externalEmailCount: 1,
    });

    // Pasted Doc with no conference record participants -> unknown
    expect(classifyMeetAttendanceTrust([], { workspaceDomains: ["acme.example"] })).toEqual({
      trust: "unknown",
      reasons: ["no_participants"],
      internalCount: 0,
      anonymousCount: 0,
      phoneCount: 0,
      externalEmailCount: 0,
    });
  });

  it("F-181/c6: validates Meet code & Doc URL normalizers, rejects malformed resource paths, and tolerates unknown vendor fields across every endpoint", async () => {
    const deps = loopbackDeps();
    expect(normalizeMeetCode("ABC-DEFG-HIJ")).toBe("abc-defg-hij");
    expect(normalizeMeetCode("https://meet.google.com/abc-defg-hij?pli=1")).toBe("abc-defg-hij");
    expect(normalizeMeetCode("https://evil.example/abc-defg-hij")).toBeNull();
    expect(normalizeMeetCode("not-a-code")).toBeNull();

    expect(extractGoogleDocIdFromInput("https://docs.google.com/document/d/1AbC_dEf2345678/edit?tab=t.0")).toBe("1AbC_dEf2345678");
    expect(extractGoogleDocIdFromInput("https://docs.google.com/document/u/1/d/1AbC_dEf2345678/view")).toBe("1AbC_dEf2345678");
    expect(extractGoogleDocIdFromInput("https://drive.google.com/open?id=1AbC_dEf2345678")).toBe("1AbC_dEf2345678");
    expect(extractGoogleDocIdFromInput("gdoc-gemini-notes-1")).toBe("gdoc-gemini-notes-1");
    expect(extractGoogleDocIdFromInput("https://evil.example/document/d/1AbC_dEf2345678")).toBeNull();

    // Path traversal / malformed resource names fail locally with 400 bad-request
    expect(await getConferenceRecord(deps, "tok", { conferenceRecordName: "../secret" })).toEqual({
      ok: false,
      error: { kind: "bad-request", status: 400 },
    });
    expect(await getSmartNote(deps, "tok", { name: "conferenceRecords/c1/wrong/n1" })).toEqual({
      ok: false,
      error: { kind: "bad-request", status: 400 },
    });
    expect(await listTranscriptEntries(deps, "tok", { transcriptName: "invalid" })).toEqual({
      ok: false,
      error: { kind: "bad-request", status: 400 },
    });

    // End-to-end contract sweep with injectUnknownVendorFields: true across Meet, Docs & Drive
    const folderFixture = createGoogleMeetFolderFixture();
    const conf = createMeetConferenceFixture({ id: "conf-vendor-extras" });
    const server = await startTracked({
      documents: [folderFixture.notesDoc],
      driveFiles: folderFixture.driveFiles,
      conferenceRecords: [conf],
      injectUnknownVendorFields: true,
    });
    const { accessToken } = server.issueTestToken({ scopes: googleMeetScopes() });

    const [confsRes, snRes, trRes, entriesRes, partRes, folderRes, startTokRes, docRes] = await Promise.all([
      listConferenceRecords(deps, accessToken, { apiBaseUrlOverride: server.origin }),
      listSmartNotes(deps, accessToken, { conferenceRecordName: "conf-vendor-extras", apiBaseUrlOverride: server.origin }),
      listTranscripts(deps, accessToken, { conferenceRecordName: "conf-vendor-extras", apiBaseUrlOverride: server.origin }),
      listTranscriptEntries(deps, accessToken, {
        transcriptName: "conferenceRecords/conf-vendor-extras/transcripts/tr-1",
        apiBaseUrlOverride: server.origin,
      }),
      listParticipants(deps, accessToken, { conferenceRecordName: "conf-vendor-extras", apiBaseUrlOverride: server.origin }),
      listFolderMeetDocs(deps, accessToken, { folderId: folderFixture.projectFolderId, apiBaseUrlOverride: server.origin }),
      getChangesStartPageToken(deps, accessToken, { apiBaseUrlOverride: server.origin }),
      readMeetingDocument(deps, accessToken, { documentId: folderFixture.notesDoc.documentId, apiBaseUrlOverride: server.origin }),
    ]);

    expect(confsRes.ok).toBe(true);
    expect(snRes.ok).toBe(true);
    expect(trRes.ok).toBe(true);
    expect(entriesRes.ok).toBe(true);
    expect(partRes.ok).toBe(true);
    expect(folderRes.ok).toBe(true);
    expect(startTokRes.ok).toBe(true);
    expect(docRes.ok).toBe(true);
  });
});
