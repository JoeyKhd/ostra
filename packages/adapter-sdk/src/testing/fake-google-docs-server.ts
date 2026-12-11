import { createHash, createVerify, generateKeyPair, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { promisify } from "node:util";

import { z } from "zod";

import {
  compileDriveFilesQuery,
  compileMeetConferenceFilter,
  consumeMatchingFault,
  FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS,
  GOOGLE_MIME_DOCUMENT,
  GOOGLE_SCOPE_DRIVE_MEET_READONLY,
  GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
  GOOGLE_SCOPE_MEET_CREATED,
  GOOGLE_SCOPE_MEET_READONLY,
  parseOffsetPagination,
  serializeConferenceRecord,
  serializeDriveFile,
  serializeParticipant,
  serializeSmartNote,
  serializeTranscript,
  serializeTranscriptEntry,
  slicePage,
  toMutableConferenceRecord,
  toMutableDriveFile,
} from "./fake-google-meet.ts";
import type {
  ActiveFault,
  DriveChangeEntry,
  FakeGoogleDriveFile,
  FakeGoogleFault,
  FakeGoogleParagraphElement,
  FakeGooglePersonChip,
  FakeGoogleRichLink,
  FakeMeetArtifactState,
  FakeMeetConferenceRecord,
  FakeMeetDocsDestination,
  FakeMeetTranscriptEntry,
  MutableConferenceRecord,
  MutableDriveFile,
} from "./fake-google-meet.ts";

// Milestone 16 (F-177, ADR 0079) & Milestone 17 (F-180, F-181, ADR 0080): loopback HTTP fake for
// Google OAuth (3LO Web OAuth enforcing `access_type=offline` & `prompt=consent` + RS256 Service
// Account JWT cryptographic verification with zero DWD), Docs REST v1 (`includeTabsContent=true`,
// `PREVIEW_WITHOUT_SUGGESTIONS`, multi-tab + recursive `childTabs`, `Person` & `RichLink` elements,
// `documents.create`, `documents.batchUpdate`), Drive REST v3 (`supportsAllDrives=true` &
// `includeItemsFromAllDrives=true` enforcement on Shared Drives, folder & shortcut queries,
// `changes/startPageToken` & `changes`, `files.export?mimeType=text/markdown`, mandatory `fields`
// on `comments.list`), Meet REST v2 (`conferenceRecords` with EBNF filter and 30-day `expireTime`
// deletion, `smartNotes`, `transcripts`, `transcripts.entries`, `participants`), fault injection,
// and optional hosted `*mcp.googleapis.com/mcp/v1self` answering HTTP 200 on unauthenticated
// `tools/list`.

export const GOOGLE_SCOPE_DOCS_READONLY = "https://www.googleapis.com/auth/documents.readonly";
export const GOOGLE_SCOPE_DOCS_RW = "https://www.googleapis.com/auth/documents";
export const GOOGLE_SCOPE_DRIVE_READONLY = "https://www.googleapis.com/auth/drive.readonly";
export const GOOGLE_SCOPE_DRIVE_FILE = "https://www.googleapis.com/auth/drive.file";
export const GOOGLE_SCOPE_DRIVE_RW = "https://www.googleapis.com/auth/drive";

export type FakeGoogleParagraph = {
  readonly text: string;
  /** Optional Google Docs namedStyleType (e.g. `"HEADING_1"`, `"HEADING_2"`, `"NORMAL_TEXT"`). */
  readonly heading?: "HEADING_1" | "HEADING_2" | "HEADING_3" | "HEADING_4" | "NORMAL_TEXT";
  /** Optional bullet list item flag. */
  readonly bullet?: boolean;
  /** Optional link URL applied to the run. */
  readonly linkUrl?: string;
  /** Optional suggested insertion text (omitted when `suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`). */
  readonly suggestedText?: string;
  /** Optional inline elements (`text`, `person` smart chips, `richLink`). Overrides `text`/`person`/`richLink` shorthands when set. */
  readonly elements?: readonly FakeGoogleParagraphElement[];
  /** Shorthand `@Person` smart chip prepended before `text` when `elements` is omitted. */
  readonly person?: FakeGooglePersonChip;
  /** Shorthand `RichLink` element appended after `text` when `elements` is omitted. */
  readonly richLink?: FakeGoogleRichLink;
};

export type FakeGoogleTable = {
  readonly rows: readonly (readonly string[])[];
};

export type FakeGoogleDocTab = {
  readonly tabId: string;
  readonly title: string;
  readonly paragraphs: readonly FakeGoogleParagraph[];
  readonly tables?: readonly FakeGoogleTable[];
  readonly childTabs?: readonly FakeGoogleDocTab[];
};

export type FakeGoogleDoc = {
  readonly documentId: string;
  readonly title: string;
  readonly revisionId?: string;
  readonly tabs: readonly FakeGoogleDocTab[];
  /** Drive parent folder IDs (e.g. `["folder-meet-project-a"]`). */
  readonly parents?: readonly string[];
  /** When true, marked trashed in Drive v3 (`trashed = true`). */
  readonly trashed?: boolean;
  /** When true, reads return 404 Not Found (simulates a deleted Doc). */
  readonly deleted?: boolean;
  /** When true, file lives in a Shared Drive: Drive v3 returns 404 / omits it unless `supportsAllDrives=true`. */
  readonly sharedDrive?: boolean;
  readonly driveId?: string;
  readonly modifiedTime?: string;
  /** Optional allowlist of emails (service accounts or OAuth users) allowed to read/write this doc. */
  readonly allowedPrincipals?: readonly string[];
  /** When true, reads return 403 Forbidden (simulates an unshared Doc). */
  readonly forbidden?: boolean;
  /** Optional unknown extra vendor fields attached to Docs v1 / Drive v3 payloads. */
  readonly extraFields?: Readonly<Record<string, unknown>>;
};

export type FakeGoogleComment = {
  readonly id: string;
  readonly fileId: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly content: string;
  readonly resolved?: boolean;
  readonly quotedText?: string;
  readonly createdTime?: string;
};

export type FakeGoogleOAuthClient = {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUris?: readonly string[];
};

export type FakeGoogleServiceAccount = {
  readonly clientEmail: string;
  readonly publicKeyPem: string;
};

export type GeneratedTestServiceAccount = {
  readonly clientEmail: string;
  readonly projectId: string;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  readonly jsonKey: string;
};

export type FakeGoogleDocsOptions = {
  readonly oauthClients?: readonly FakeGoogleOAuthClient[];
  readonly serviceAccounts?: readonly FakeGoogleServiceAccount[];
  readonly documents?: readonly FakeGoogleDoc[];
  readonly driveFiles?: readonly FakeGoogleDriveFile[];
  readonly conferenceRecords?: readonly FakeMeetConferenceRecord[];
  readonly comments?: readonly FakeGoogleComment[];
  readonly faults?: readonly FakeGoogleFault[];
  /** Virtual clock ISO timestamp or epoch ms for 30-day Meet `expireTime` simulation. */
  readonly now?: string | number;
  /** Enforce `expireTime <= now` on Meet v2 conference records (auto-enabled when `now` is provided). */
  readonly enforceExpireTime?: boolean;
  /** Attach unknown extra vendor fields to Meet/Docs/Drive payloads to prove tolerant Zod schemas. */
  readonly injectUnknownVendorFields?: boolean;
  /** Reject plain Service Account JWT tokens on Meet REST v2 endpoints (matches Google Meet API §4). Default: `true`. */
  readonly forbidServiceAccountOnMeet?: boolean;
  /** Enforce `access_type=offline` & `prompt=consent` on `/o/oauth2/v2/auth`. Default: `true`. */
  readonly requireOfflineConsent?: boolean;
  /** Reject Service Account JWT assertions that include `sub` (Domain-Wide Delegation). Default: `true`. */
  readonly forbidDwd?: boolean;
  /** Enable hosted `*mcp.googleapis.com/mcp/v1self` endpoint answering HTTP 200 on unauthenticated `tools/list`. Default: `true`. */
  readonly enableHostedMcp?: boolean;
  /** Default OAuth user email bound to 3LO tokens. Default: `"docs-bot@acme.example"`. */
  readonly oauthUserEmail?: string;
};

export type FakeGoogleRequestRecord = {
  readonly method: string;
  readonly pathname: string;
  readonly query: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
};

export type FakeGoogleDocsServer = {
  readonly origin: string;
  readonly authUrl: string;
  readonly tokenUrl: string;
  readonly hostedMcpUrl: string;
  readonly requests: readonly FakeGoogleRequestRecord[];
  readonly registerServiceAccount: (account: FakeGoogleServiceAccount) => void;
  readonly upsertDocument: (doc: FakeGoogleDoc) => void;
  readonly deleteDocument: (documentId: string) => void;
  readonly upsertDriveFile: (file: FakeGoogleDriveFile) => void;
  readonly deleteDriveFile: (fileId: string) => void;
  readonly upsertConferenceRecord: (record: FakeMeetConferenceRecord) => void;
  readonly setSmartNoteState: (
    conferenceId: string,
    smartNoteId: string,
    update: {
      readonly state: FakeMeetArtifactState;
      readonly endTime?: string;
      readonly docsDestination?: FakeMeetDocsDestination;
    },
  ) => void;
  readonly setTranscriptState: (
    conferenceId: string,
    transcriptId: string,
    update: {
      readonly state: FakeMeetArtifactState;
      readonly endTime?: string;
      readonly docsDestination?: FakeMeetDocsDestination;
      readonly entries?: readonly FakeMeetTranscriptEntry[];
    },
  ) => void;
  readonly expireConference: (conferenceId: string, expired?: boolean) => void;
  readonly setNow: (isoOrMs: string | number | null) => void;
  readonly advanceTimeByDays: (days: number) => void;
  readonly setEnforceExpireTime: (enforce: boolean) => void;
  readonly injectFault: (fault: FakeGoogleFault) => void;
  readonly clearFaults: () => void;
  readonly setInjectUnknownVendorFields: (enabled: boolean) => void;
  readonly revokeAllGrants: () => void;
  readonly issueTestToken: (options?: {
    readonly scopes?: readonly string[];
    readonly principal?: string;
    readonly isServiceAccount?: boolean;
  }) => {
    readonly accessToken: string;
    readonly refreshToken: string;
  };
  readonly close: () => Promise<void>;
};

export type FakeGoogleMeetOptions = FakeGoogleDocsOptions;
export type FakeGoogleMeetServer = FakeGoogleDocsServer;

type AuthCodeRecord = {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly scopes: readonly string[];
  used: boolean;
};

type TokenGrant = {
  readonly grantId: string;
  readonly principal: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly isServiceAccount: boolean;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number;
  revoked: boolean;
};

type MutableTab = {
  readonly tabId: string;
  readonly title: string;
  paragraphs: FakeGoogleParagraph[];
  readonly tables: readonly FakeGoogleTable[];
  readonly childTabs: MutableTab[];
};

type MutableDoc = {
  readonly documentId: string;
  readonly title: string;
  revisionId: string;
  readonly tabs: MutableTab[];
  readonly parents: readonly string[];
  readonly trashed: boolean;
  deleted: boolean;
  readonly sharedDrive: boolean;
  readonly driveId: string | null;
  modifiedTime: string;
  readonly allowedPrincipals: readonly string[] | null;
  readonly forbidden: boolean;
  readonly extraFields: Readonly<Record<string, unknown>> | null;
};

const jwtHeaderSchema = z.looseObject({
  alg: z.string(),
  typ: z.string().optional(),
});

const jwtPayloadSchema = z.looseObject({
  iss: z.string().min(1),
  aud: z.string().min(1),
  scope: z.string().min(1),
  iat: z.number(),
  exp: z.number(),
  sub: z.string().optional(),
});

const createDocSchema = z.looseObject({
  title: z.string().min(1),
});

const batchUpdateSchema = z.looseObject({
  requests: z.array(z.looseObject({})),
});

const insertTextRequestSchema = z.looseObject({
  insertText: z.looseObject({
    text: z.string(),
    endOfSegmentLocation: z.looseObject({ tabId: z.string().optional() }).optional(),
    location: z.looseObject({ index: z.number().optional(), tabId: z.string().optional() }).optional(),
  }),
});

const replaceAllTextRequestSchema = z.looseObject({
  replaceAllText: z.looseObject({
    containsText: z.looseObject({ text: z.string(), matchCase: z.boolean().optional() }),
    replaceText: z.string(),
    tabsCriteria: z.looseObject({ tabIds: z.array(z.string()).optional() }).optional(),
  }),
});

const createCommentBodySchema = z.looseObject({
  content: z.string().min(1),
});

const rpcSchema = z.looseObject({
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z
    .looseObject({
      name: z.string().optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
      protocolVersion: z.string().optional(),
    })
    .optional(),
});

const toMutableTab = (tab: FakeGoogleDocTab): MutableTab => ({
  tabId: tab.tabId,
  title: tab.title,
  paragraphs: [...tab.paragraphs],
  tables: [...(tab.tables ?? [])],
  childTabs: (tab.childTabs ?? []).map(toMutableTab),
});

const toMutableDoc = (doc: FakeGoogleDoc): MutableDoc => ({
  documentId: doc.documentId,
  title: doc.title,
  revisionId: doc.revisionId ?? "rev-1",
  tabs: doc.tabs.map(toMutableTab),
  parents: [...(doc.parents ?? [])],
  trashed: doc.trashed ?? false,
  deleted: doc.deleted ?? false,
  sharedDrive: doc.sharedDrive ?? false,
  driveId: doc.sharedDrive === true ? (doc.driveId ?? "0ADriveSharedFake") : null,
  modifiedTime: doc.modifiedTime ?? "2026-12-11T00:00:00.000Z",
  allowedPrincipals: doc.allowedPrincipals ?? null,
  forbidden: doc.forbidden ?? false,
  extraFields: doc.extraFields ?? null,
});

const serializeDocAsDriveFile = (doc: MutableDoc, injectUnknownVendorFields: boolean): Record<string, unknown> => ({
  id: doc.documentId,
  name: doc.title,
  mimeType: GOOGLE_MIME_DOCUMENT,
  modifiedTime: doc.modifiedTime,
  webViewLink: `https://docs.google.com/document/d/${doc.documentId}/edit`,
  trashed: doc.trashed,
  ...(doc.parents.length > 0 ? { parents: [...doc.parents] } : {}),
  ...(doc.driveId === null ? {} : { driveId: doc.driveId }),
  ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
  ...(doc.extraFields ?? {}),
});

const buildDocsBody = (tab: MutableTab, omitSuggestions: boolean): Record<string, unknown> => {
  const content: Record<string, unknown>[] = [];
  let cursor = 1;
  let personCounter = 0;
  let richLinkCounter = 0;

  const pushPersonElement = (elements: Record<string, unknown>[], person: FakeGooglePersonChip): void => {
    personCounter += 1;
    elements.push({
      startIndex: cursor,
      endIndex: cursor + 1,
      person: {
        personId: person.personId ?? `kix.person.${String(personCounter)}`,
        personProperties: {
          name: person.name,
          email: person.email,
        },
      },
    });
    cursor += 1;
  };

  const pushRichLinkElement = (elements: Record<string, unknown>[], richLink: FakeGoogleRichLink): void => {
    richLinkCounter += 1;
    elements.push({
      startIndex: cursor,
      endIndex: cursor + 1,
      richLink: {
        richLinkId: richLink.richLinkId ?? `kix.richlink.${String(richLinkCounter)}`,
        richLinkProperties: {
          title: richLink.title,
          uri: richLink.uri,
          ...(richLink.mimeType === undefined ? {} : { mimeType: richLink.mimeType }),
        },
      },
    });
    cursor += 1;
  };

  const pushTextElement = (elements: Record<string, unknown>[], text: string, linkUrl?: string): void => {
    const textStyle: Record<string, unknown> = {};
    if (linkUrl !== undefined) {
      textStyle["link"] = { url: linkUrl };
    }
    elements.push({
      startIndex: cursor,
      endIndex: cursor + text.length,
      textRun: {
        content: text,
        ...(Object.keys(textStyle).length > 0 ? { textStyle } : {}),
      },
    });
    cursor += text.length;
  };

  for (const para of tab.paragraphs) {
    const paraStart = cursor;
    const elements: Record<string, unknown>[] = [];

    if (para.elements !== undefined) {
      let endsWithNewline = false;
      for (const el of para.elements) {
        switch (el.kind) {
          case "text":
            pushTextElement(elements, el.text, el.linkUrl);
            endsWithNewline = el.text.endsWith("\n");
            break;
          case "person":
            pushPersonElement(elements, el.person);
            endsWithNewline = false;
            break;
          case "richLink":
            pushRichLinkElement(elements, el.richLink);
            endsWithNewline = false;
            break;
          default: {
            el satisfies never;
          }
        }
      }
      if (!endsWithNewline) {
        pushTextElement(elements, "\n");
      }
    } else {
      if (para.person !== undefined) {
        pushPersonElement(elements, para.person);
      }
      if (para.richLink !== undefined) {
        if (para.text !== "") {
          pushTextElement(elements, para.person !== undefined ? ` ${para.text} ` : `${para.text} `, para.linkUrl);
        } else if (para.person !== undefined) {
          pushTextElement(elements, " ");
        }
        pushRichLinkElement(elements, para.richLink);
        pushTextElement(elements, "\n");
      } else {
        const prefix = para.person !== undefined && para.text !== "" ? " " : "";
        pushTextElement(elements, `${prefix}${para.text}\n`, para.linkUrl);
      }
    }

    if (!omitSuggestions && para.suggestedText !== undefined) {
      const suggestion = `${para.suggestedText}\n`;
      elements.push({
        startIndex: cursor,
        endIndex: cursor + suggestion.length,
        textRun: {
          content: suggestion,
          suggestedInsertionIds: ["suggest-1"],
        },
      });
      cursor += suggestion.length;
    }

    const paragraph: Record<string, unknown> = {
      elements,
      paragraphStyle: { namedStyleType: para.heading ?? "NORMAL_TEXT" },
    };
    if (para.bullet === true) {
      paragraph["bullet"] = { listId: "list-1", nestingLevel: 0 };
    }
    content.push({ startIndex: paraStart, endIndex: cursor, paragraph });
  }

  for (const table of tab.tables) {
    const tableRows = table.rows.map((cells) => ({
      tableCells: cells.map((cell) => ({
        content: [
          {
            paragraph: {
              elements: [{ textRun: { content: `${cell}\n` } }],
              paragraphStyle: { namedStyleType: "NORMAL_TEXT" },
            },
          },
        ],
      })),
    }));
    content.push({ table: { rows: table.rows.length, columns: table.rows[0]?.length ?? 0, tableRows } });
  }

  return { content };
};

const serializeTab = (tab: MutableTab, index: number, nestingLevel: number, omitSuggestions: boolean): Record<string, unknown> => ({
  tabProperties: {
    tabId: tab.tabId,
    title: tab.title,
    index,
    nestingLevel,
  },
  documentTab: {
    body: buildDocsBody(tab, omitSuggestions),
  },
  ...(tab.childTabs.length > 0
    ? { childTabs: tab.childTabs.map((child, childIndex) => serializeTab(child, childIndex, nestingLevel + 1, omitSuggestions)) }
    : {}),
});

const findTabById = (tabs: readonly MutableTab[], tabId: string): MutableTab | null => {
  for (const tab of tabs) {
    if (tab.tabId === tabId) {
      return tab;
    }
    const nested = findTabById(tab.childTabs, tabId);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
};

const collectAllTabs = (tabs: readonly MutableTab[]): MutableTab[] => {
  const out: MutableTab[] = [];
  for (const tab of tabs) {
    out.push(tab);
    out.push(...collectAllTabs(tab.childTabs));
  }
  return out;
};

const renderParagraphText = (para: FakeGoogleParagraph): string => {
  if (para.elements !== undefined) {
    return para.elements
      .map((el) => {
        switch (el.kind) {
          case "text":
            return el.text;
          case "person":
            return el.person.name;
          case "richLink":
            return `[${el.richLink.title}](${el.richLink.uri})`;
          default: {
            el satisfies never;
            return "";
          }
        }
      })
      .join("")
      .trimEnd();
  }
  const parts: string[] = [];
  if (para.person !== undefined) {
    parts.push(para.person.name);
  }
  if (para.text !== "") {
    parts.push(para.text);
  }
  if (para.richLink !== undefined) {
    parts.push(`[${para.richLink.title}](${para.richLink.uri})`);
  }
  return parts.join(" ");
};

const renderSingleTabMarkdown = (tab: MutableTab): string => {
  const lines: string[] = [];
  for (const para of tab.paragraphs) {
    const text = renderParagraphText(para);
    if (para.heading === "HEADING_1") {
      lines.push(`# ${text}`);
    } else if (para.heading === "HEADING_2") {
      lines.push(`## ${text}`);
    } else if (para.heading === "HEADING_3") {
      lines.push(`### ${text}`);
    } else if (para.bullet === true) {
      lines.push(`- ${text}`);
    } else {
      lines.push(text);
    }
  }
  return `${lines.join("\n\n")}\n`;
};

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of request) {
    chunks.push(chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk), "utf8"));
  }
  return Buffer.concat(chunks).toString("utf8");
};

const sendJson = (response: ServerResponse, status: number, body: unknown, extraHeaders: Readonly<Record<string, string>> = {}): void => {
  response.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  response.end(JSON.stringify(body));
};

const normalizeHeaders = (raw: IncomingMessage["headers"]): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") {
      out[key.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      out[key.toLowerCase()] = value.join(", ");
    }
  }
  return out;
};

const s256 = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");
const randomToken = (prefix: string): string => `${prefix}_${randomBytes(16).toString("base64url")}`;

const listenOnLoopback = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
};

const closeServer = (server: Server): Promise<void> =>
  new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => {
      resolve();
    });
  });

const generateKeyPairAsync = promisify(generateKeyPair);

/**
 * Generates an ephemeral RSA-2048 Google Service Account JSON key for tests (zero hardcoded keys).
 */
export const generateTestGoogleServiceAccountKey = async (
  options: { readonly clientEmail?: string; readonly projectId?: string; readonly tokenUri?: string } = {},
): Promise<GeneratedTestServiceAccount> => {
  const projectId = options.projectId ?? "ostra-test-project";
  const clientEmail = options.clientEmail ?? `ostra-docs@${projectId}.iam.gserviceaccount.com`;
  const { publicKey, privateKey } = await generateKeyPairAsync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const jsonKey = JSON.stringify({
    type: "service_account",
    project_id: projectId,
    private_key_id: randomBytes(12).toString("hex"),
    private_key: privateKey,
    client_email: clientEmail,
    client_id: "100000000000000000001",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: options.tokenUri ?? "https://oauth2.googleapis.com/token",
  });
  return {
    clientEmail,
    projectId,
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
    jsonKey,
  };
};

/**
 * Starts a loopback fake Google OAuth + Docs REST v1 + Drive REST v3 + Meet REST v2 + optional
 * hosted `/mcp/v1self` test server (M16 F-177 ADR 0079 & M17 F-180/F-181 ADR 0080).
 */
export const startFakeGoogleDocsServer = async (options: FakeGoogleDocsOptions = {}): Promise<FakeGoogleDocsServer> => {
  const requireOfflineConsent = options.requireOfflineConsent ?? true;
  const forbidDwd = options.forbidDwd ?? true;
  const forbidServiceAccountOnMeet = options.forbidServiceAccountOnMeet ?? true;
  const enableHostedMcp = options.enableHostedMcp ?? true;
  const oauthUserEmail = options.oauthUserEmail ?? "docs-bot@acme.example";

  const oauthClients = new Map<string, FakeGoogleOAuthClient>();
  for (const client of options.oauthClients ?? []) {
    oauthClients.set(client.clientId, client);
  }

  const serviceAccounts = new Map<string, FakeGoogleServiceAccount>();
  for (const sa of options.serviceAccounts ?? []) {
    serviceAccounts.set(sa.clientEmail, sa);
  }

  const docs = new Map<string, MutableDoc>();
  for (const doc of options.documents ?? []) {
    docs.set(doc.documentId, toMutableDoc(doc));
  }

  const driveFiles = new Map<string, MutableDriveFile>();
  for (const file of options.driveFiles ?? []) {
    driveFiles.set(file.id, toMutableDriveFile(file));
  }

  const conferences = new Map<string, MutableConferenceRecord>();
  for (const rec of options.conferenceRecords ?? []) {
    conferences.set(rec.id, toMutableConferenceRecord(rec));
  }

  const activeFaults: ActiveFault[] = (options.faults ?? []).map((fault) => ({
    fault,
    remaining: fault.times ?? 1,
  }));

  const parseClockValue = (value: string | number): number => {
    if (typeof value === "number") {
      return value;
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  };

  let nowMs: number | null = options.now === undefined ? null : parseClockValue(options.now);
  let enforceExpireTime = options.enforceExpireTime ?? options.now !== undefined;
  let injectUnknownVendorFields = options.injectUnknownVendorFields ?? false;

  const getNowMs = (): number => nowMs ?? Date.now();
  const getNowIso = (): string => new Date(getNowMs()).toISOString();

  const driveChanges: DriveChangeEntry[] = [];
  let nextChangeSeq = 1;

  const recordDriveChange = (entry: Omit<DriveChangeEntry, "seq" | "time">): void => {
    driveChanges.push({
      ...entry,
      seq: nextChangeSeq,
      time: getNowIso(),
    });
    nextChangeSeq += 1;
  };

  const comments: FakeGoogleComment[] = [...(options.comments ?? [])];
  const authCodes = new Map<string, AuthCodeRecord>();
  const grants = new Map<string, TokenGrant>();
  const requests: FakeGoogleRequestRecord[] = [];

  let origin = "";

  const authenticate = (headers: Readonly<Record<string, string>>): TokenGrant | null => {
    const auth = headers["authorization"];
    if (auth?.toLowerCase().startsWith("bearer ") !== true) {
      return null;
    }
    const token = auth.slice(7).trim();
    for (const grant of grants.values()) {
      if (grant.accessToken === token && !grant.revoked && grant.expiresAt > Date.now()) {
        return grant;
      }
    }
    return null;
  };

  const hasAnyScope = (grant: TokenGrant, allowed: readonly string[]): boolean => allowed.some((scope) => grant.scopes.includes(scope));

  const DRIVE_READ_SCOPES: readonly string[] = [
    GOOGLE_SCOPE_DRIVE_READONLY,
    GOOGLE_SCOPE_DRIVE_FILE,
    GOOGLE_SCOPE_DRIVE_RW,
    GOOGLE_SCOPE_DRIVE_METADATA_READONLY,
    GOOGLE_SCOPE_DRIVE_MEET_READONLY,
  ];

  const DRIVE_CONTENT_READ_SCOPES: readonly string[] = [
    GOOGLE_SCOPE_DRIVE_READONLY,
    GOOGLE_SCOPE_DRIVE_FILE,
    GOOGLE_SCOPE_DRIVE_RW,
    GOOGLE_SCOPE_DRIVE_MEET_READONLY,
  ];

  const canAccessDoc = (grant: TokenGrant, doc: MutableDoc): boolean => {
    if (doc.forbidden) {
      return false;
    }
    if (doc.allowedPrincipals !== null && !doc.allowedPrincipals.includes(grant.principal)) {
      return false;
    }
    return true;
  };

  const canAccessDriveFile = (grant: TokenGrant, file: MutableDriveFile): boolean => {
    if (file.forbidden) {
      return false;
    }
    if (file.allowedPrincipals !== null && !file.allowedPrincipals.includes(grant.principal)) {
      return false;
    }
    return true;
  };

  const canAccessConference = (grant: TokenGrant, record: MutableConferenceRecord): boolean => {
    if (record.allowedPrincipals !== null && !record.allowedPrincipals.includes(grant.principal)) {
      return false;
    }
    return true;
  };

  const isConferenceExpired = (record: MutableConferenceRecord): boolean => {
    if (record.expired) {
      return true;
    }
    if (!enforceExpireTime) {
      return false;
    }
    const expireMs = Date.parse(record.expireTime);
    return !Number.isNaN(expireMs) && expireMs <= getNowMs();
  };

  const authenticateMeet = (headers: Readonly<Record<string, string>>, response: ServerResponse): TokenGrant | null => {
    const grant = authenticate(headers);
    if (grant === null) {
      sendJson(response, 401, { error: { code: 401, message: "Unauthenticated", status: "UNAUTHENTICATED" } });
      return null;
    }
    if (forbidServiceAccountOnMeet && grant.isServiceAccount) {
      sendJson(response, 403, {
        error: {
          code: 403,
          message: "Meet REST API requires user authentication (service accounts without DWD are not permitted)",
          status: "PERMISSION_DENIED",
        },
      });
      return null;
    }
    if (!hasAnyScope(grant, [GOOGLE_SCOPE_MEET_READONLY, GOOGLE_SCOPE_MEET_CREATED])) {
      sendJson(response, 403, { error: { code: 403, message: "Insufficient Meet scope", status: "PERMISSION_DENIED" } });
      return null;
    }
    return grant;
  };

  const resolveAccessibleConference = (
    conferenceId: string,
    grant: TokenGrant,
    response: ServerResponse,
  ): MutableConferenceRecord | null => {
    const record = conferences.get(conferenceId);
    if (record === undefined || isConferenceExpired(record)) {
      sendJson(response, 404, {
        error: { code: 404, message: "Conference record not found or expired", status: "NOT_FOUND" },
      });
      return null;
    }
    if (!canAccessConference(grant, record)) {
      sendJson(response, 403, {
        error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" },
      });
      return null;
    }
    return record;
  };

  const handleToken = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const form = new URLSearchParams(await readBody(request));
    const grantType = form.get("grant_type") ?? "";

    if (grantType === "authorization_code") {
      const code = form.get("code");
      const clientId = form.get("client_id");
      const clientSecret = form.get("client_secret");
      const redirectUri = form.get("redirect_uri");
      const codeVerifier = form.get("code_verifier");
      const record = code === null ? undefined : authCodes.get(code);
      if (
        record === undefined ||
        record.used ||
        clientId === null ||
        record.clientId !== clientId ||
        record.redirectUri !== redirectUri ||
        codeVerifier === null ||
        s256(codeVerifier) !== record.codeChallenge
      ) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Invalid code or PKCE verifier" });
        return;
      }
      const client = oauthClients.get(clientId);
      if (client !== undefined && client.clientSecret !== clientSecret) {
        sendJson(response, 401, { error: "invalid_client", error_description: "Invalid client_secret" });
        return;
      }
      record.used = true;
      const grantId = randomToken("g_grant");
      const accessToken = randomToken("ya29");
      const refreshToken = randomToken("1//refresh");
      grants.set(grantId, {
        grantId,
        principal: oauthUserEmail,
        clientId,
        scopes: record.scopes,
        isServiceAccount: false,
        accessToken,
        refreshToken,
        expiresAt: Date.now() + 3600_000,
        revoked: false,
      });
      sendJson(response, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: refreshToken,
        scope: record.scopes.join(" "),
      });
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = form.get("refresh_token");
      const clientId = form.get("client_id");
      const clientSecret = form.get("client_secret");
      let matched: TokenGrant | null = null;
      for (const grant of grants.values()) {
        if (grant.refreshToken === refreshToken) {
          matched = grant;
          break;
        }
      }
      if (matched === null || matched.revoked) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Token has been expired or revoked" });
        return;
      }
      if (clientId !== null) {
        const client = oauthClients.get(clientId);
        if (client !== undefined && client.clientSecret !== clientSecret) {
          sendJson(response, 401, { error: "invalid_client" });
          return;
        }
      }
      const nextAccess = randomToken("ya29");
      matched.accessToken = nextAccess;
      matched.expiresAt = Date.now() + 3600_000;
      sendJson(response, 200, {
        access_token: nextAccess,
        token_type: "Bearer",
        expires_in: 3600,
        scope: matched.scopes.join(" "),
      });
      return;
    }

    if (grantType === "urn:ietf:params:oauth:grant-type:jwt-bearer") {
      const assertion = form.get("assertion");
      if (assertion === null) {
        sendJson(response, 400, { error: "invalid_request", error_description: "Missing JWT assertion" });
        return;
      }
      const segments = assertion.split(".");
      if (segments.length !== 3) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Malformed JWT assertion" });
        return;
      }
      const [headerB64 = "", payloadB64 = "", signatureB64 = ""] = segments;
      let headerJson: unknown;
      let payloadJson: unknown;
      try {
        headerJson = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
        payloadJson = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
      } catch {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Unparseable JWT segments" });
        return;
      }
      const header = jwtHeaderSchema.safeParse(headerJson);
      const payload = jwtPayloadSchema.safeParse(payloadJson);
      if (!header.success || !payload.success || header.data.alg !== "RS256") {
        sendJson(response, 400, { error: "invalid_grant", error_description: "JWT must use RS256 with iss, aud, scope, iat, exp" });
        return;
      }
      if (forbidDwd && payload.data.sub !== undefined && payload.data.sub !== "") {
        sendJson(response, 400, { error: "unauthorized_client", error_description: "Domain-Wide Delegation (sub) is not allowed" });
        return;
      }
      const validAudiences = new Set<string>([`${origin}/token`, `${origin}/oauth2/v4/token`]);
      if (!validAudiences.has(payload.data.aud)) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Invalid JWT audience" });
        return;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (payload.data.exp <= payload.data.iat || payload.data.exp - payload.data.iat > 3600 || payload.data.exp <= nowSec - 60) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Invalid or expired JWT lifetime" });
        return;
      }
      const sa = serviceAccounts.get(payload.data.iss);
      if (sa === undefined) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Unknown service account issuer" });
        return;
      }
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`${headerB64}.${payloadB64}`);
      verifier.end();
      const verified = verifier.verify(sa.publicKeyPem, Buffer.from(signatureB64, "base64url"));
      if (!verified) {
        sendJson(response, 400, { error: "invalid_grant", error_description: "Invalid RS256 signature" });
        return;
      }
      const scopes = payload.data.scope.split(/\s+/).filter((entry) => entry.length > 0);
      const grantId = randomToken("sa_grant");
      const accessToken = randomToken("ya29_sa");
      grants.set(grantId, {
        grantId,
        principal: sa.clientEmail,
        clientId: sa.clientEmail,
        scopes,
        isServiceAccount: true,
        accessToken,
        refreshToken: null,
        expiresAt: Date.now() + 3600_000,
        revoked: false,
      });
      sendJson(response, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 3600,
      });
      return;
    }

    sendJson(response, 400, { error: "unsupported_grant_type" });
  };

  const handleHostedMcp = async (request: IncomingMessage, headers: Readonly<Record<string, string>>, response: ServerResponse): Promise<void> => {
    let json: unknown;
    try {
      json = JSON.parse(await readBody(request));
    } catch {
      sendJson(response, 400, { error: "invalid_json" });
      return;
    }
    const parsed = rpcSchema.safeParse(json);
    if (!parsed.success) {
      sendJson(response, 400, { error: "invalid_rpc" });
      return;
    }
    if (parsed.data.id === undefined) {
      response.writeHead(202).end();
      return;
    }

    const rpcMethod = parsed.data.method;
    // Google's hosted *mcp.googleapis.com answers HTTP 200 on unauthenticated initialize & tools/list!
    if (rpcMethod === "initialize") {
      sendJson(
        response,
        200,
        {
          jsonrpc: "2.0",
          id: parsed.data.id,
          result: {
            protocolVersion: parsed.data.params?.protocolVersion ?? "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "google-hosted-mcp", version: "1.0.0" },
          },
        },
        { "mcp-session-id": "google-hosted-mcp-session" },
      );
      return;
    }
    if (rpcMethod === "tools/list") {
      sendJson(response, 200, {
        jsonrpc: "2.0",
        id: parsed.data.id,
        result: {
          tools: [
            { name: "read_doc", description: "Read a Google Doc.", inputSchema: { type: "object", properties: { documentId: { type: "string" } } } },
            { name: "search_files", description: "Search Google Drive files.", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
          ],
        },
      });
      return;
    }

    const grant = authenticate(headers);
    if (grant === null) {
      sendJson(
        response,
        401,
        { error: "invalid_token" },
        { "www-authenticate": `Bearer realm="googleapis", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/v1self"` },
      );
      return;
    }

    const toolName = parsed.data.params?.name ?? "";
    const args = parsed.data.params?.arguments ?? {};
    if (toolName === "read_doc") {
      const docId = typeof args["documentId"] === "string" ? args["documentId"] : "";
      const doc = docs.get(docId);
      if (doc === undefined || !canAccessDoc(grant, doc)) {
        sendJson(response, 200, { jsonrpc: "2.0", id: parsed.data.id, result: { isError: true, content: [{ type: "text", text: "Not found" }] } });
        return;
      }
      const first = doc.tabs[0];
      sendJson(response, 200, {
        jsonrpc: "2.0",
        id: parsed.data.id,
        result: { content: [{ type: "text", text: first === undefined ? "" : renderSingleTabMarkdown(first) }] },
      });
      return;
    }
    sendJson(response, 200, { jsonrpc: "2.0", id: parsed.data.id, result: { content: [{ type: "text", text: `ok:${toolName}` }] } });
  };

  const server = createServer((request, response) => {
    void (async () => {
      const method = request.method ?? "GET";
      const url = new URL(request.url ?? "/", origin || "http://127.0.0.1");
      const pathname = url.pathname;
      const headers = normalizeHeaders(request.headers);
      const query: Record<string, string> = {};
      for (const [key, value] of url.searchParams.entries()) {
        query[key] = value;
      }
      requests.push({ method, pathname, query, headers });

      // Fault injection (403, 404, 429 with Retry-After, malformed payloads)
      const matchedFault = consumeMatchingFault(activeFaults, method, pathname);
      if (matchedFault !== null) {
        const faultHeaders: Record<string, string> = {};
        if (matchedFault.retryAfter !== undefined) {
          faultHeaders["retry-after"] = matchedFault.retryAfter;
        }
        if (matchedFault.rawBody !== undefined) {
          response.writeHead(matchedFault.status, { "content-type": "application/json", ...faultHeaders });
          response.end(matchedFault.rawBody);
          return;
        }
        const defaultBody = {
          error: {
            code: matchedFault.status,
            message:
              matchedFault.status === 429
                ? "Quota exceeded"
                : matchedFault.status === 403
                  ? "The caller does not have permission"
                  : matchedFault.status === 404
                    ? "Requested entity was not found"
                    : "Injected fault",
          },
        };
        sendJson(response, matchedFault.status, matchedFault.body ?? defaultBody, faultHeaders);
        return;
      }

      // Hosted Google MCP RFC 9728 / RFC 8414 discovery
      if (
        enableHostedMcp &&
        method === "GET" &&
        (pathname === "/.well-known/oauth-protected-resource/mcp/v1self" || pathname === "/.well-known/oauth-protected-resource")
      ) {
        sendJson(response, 200, {
          resource: `${origin}/mcp/v1self`,
          authorization_servers: [origin],
          scopes_supported: [GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY],
          bearer_methods_supported: ["header"],
        });
        return;
      }
      if (enableHostedMcp && method === "GET" && (pathname === "/.well-known/oauth-authorization-server" || pathname === "/.well-known/openid-configuration")) {
        sendJson(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/o/oauth2/v2/auth`,
          token_endpoint: `${origin}/token`,
          revocation_endpoint: `${origin}/revoke`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: false,
          authorization_response_iss_parameter_supported: true,
        });
        return;
      }
      if (enableHostedMcp && pathname === "/mcp/v1self") {
        if (method === "POST") {
          await handleHostedMcp(request, headers, response);
          return;
        }
        response.writeHead(405).end();
        return;
      }

      // Google OAuth 2.0
      if (method === "GET" && pathname === "/o/oauth2/v2/auth") {
        const clientId = url.searchParams.get("client_id");
        const redirectUri = url.searchParams.get("redirect_uri");
        const codeChallenge = url.searchParams.get("code_challenge");
        const codeChallengeMethod = url.searchParams.get("code_challenge_method");
        const state = url.searchParams.get("state");
        const scope = url.searchParams.get("scope") ?? `${GOOGLE_SCOPE_DOCS_READONLY} ${GOOGLE_SCOPE_DRIVE_READONLY}`;
        if (
          url.searchParams.get("response_type") !== "code" ||
          clientId === null ||
          redirectUri === null ||
          codeChallenge === null ||
          codeChallengeMethod !== "S256" ||
          state === null
        ) {
          sendJson(response, 400, { error: "invalid_request", error_description: "Missing required OAuth parameters" });
          return;
        }
        if (requireOfflineConsent && (url.searchParams.get("access_type") !== "offline" || url.searchParams.get("prompt") !== "consent")) {
          sendJson(response, 400, { error: "invalid_request", error_description: "Google 3LO requires access_type=offline and prompt=consent" });
          return;
        }
        if (oauthClients.size > 0 && !oauthClients.has(clientId)) {
          sendJson(response, 400, { error: "invalid_client" });
          return;
        }
        const code = randomToken("g_code");
        authCodes.set(code, {
          code,
          clientId,
          redirectUri,
          codeChallenge,
          scopes: scope.split(/\s+/).filter((entry) => entry.length > 0),
          used: false,
        });
        const callback = new URL(redirectUri);
        callback.searchParams.set("code", code);
        callback.searchParams.set("state", state);
        callback.searchParams.set("iss", origin);
        response.writeHead(302, { location: callback.toString() });
        response.end();
        return;
      }

      if (method === "POST" && (pathname === "/token" || pathname === "/oauth2/v4/token")) {
        await handleToken(request, response);
        return;
      }

      if (method === "POST" && pathname === "/revoke") {
        const form = new URLSearchParams(await readBody(request));
        const token = form.get("token");
        for (const grant of grants.values()) {
          if (grant.accessToken === token || grant.refreshToken === token) {
            grant.revoked = true;
          }
        }
        sendJson(response, 200, {});
        return;
      }

      // Meet REST v2
      if (method === "GET" && pathname === "/v2/conferenceRecords") {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const compiled = compileMeetConferenceFilter(url.searchParams.get("filter") ?? "");
        if (!compiled.ok) {
          sendJson(response, 400, { error: { code: 400, message: compiled.message, status: "INVALID_ARGUMENT" } });
          return;
        }
        const pageParams = parseOffsetPagination(url.searchParams, { defaultSize: 25, maxSize: 100 });
        if (!pageParams.ok) {
          sendJson(response, 400, { error: { code: 400, message: pageParams.message, status: "INVALID_ARGUMENT" } });
          return;
        }
        const visible = [...conferences.values()]
          .filter((rec) => !isConferenceExpired(rec))
          .filter((rec) => canAccessConference(grant, rec))
          .filter((rec) => compiled.matches(rec))
          .sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));
        const page = slicePage(visible, pageParams.offset, pageParams.pageSize);
        sendJson(response, 200, {
          conferenceRecords: page.items.map((rec) => serializeConferenceRecord(rec, injectUnknownVendorFields)),
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      const smartNoteGetMatch = /^\/v2\/conferenceRecords\/([^/]+)\/smartNotes\/([^/]+)$/.exec(pathname);
      if (method === "GET" && smartNoteGetMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(smartNoteGetMatch[1] ?? "");
        const noteId = decodeURIComponent(smartNoteGetMatch[2] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const note = rec.smartNotes.get(noteId);
        if (note === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "SmartNote not found", status: "NOT_FOUND" } });
          return;
        }
        sendJson(response, 200, serializeSmartNote(rec.id, note, injectUnknownVendorFields));
        return;
      }

      const smartNotesListMatch = /^\/v2\/conferenceRecords\/([^/]+)\/smartNotes$/.exec(pathname);
      if (method === "GET" && smartNotesListMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(smartNotesListMatch[1] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const pageParams = parseOffsetPagination(url.searchParams, { defaultSize: 10, maxSize: 100 });
        if (!pageParams.ok) {
          sendJson(response, 400, { error: { code: 400, message: pageParams.message, status: "INVALID_ARGUMENT" } });
          return;
        }
        const ordered = [...rec.smartNotes.values()].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
        const page = slicePage(ordered, pageParams.offset, pageParams.pageSize);
        sendJson(response, 200, {
          smartNotes: page.items.map((note) => serializeSmartNote(rec.id, note, injectUnknownVendorFields)),
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      const transcriptEntryGetMatch = /^\/v2\/conferenceRecords\/([^/]+)\/transcripts\/([^/]+)\/entries\/([^/]+)$/.exec(pathname);
      if (method === "GET" && transcriptEntryGetMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(transcriptEntryGetMatch[1] ?? "");
        const transcriptId = decodeURIComponent(transcriptEntryGetMatch[2] ?? "");
        const entryId = decodeURIComponent(transcriptEntryGetMatch[3] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const transcript = rec.transcripts.get(transcriptId);
        const entry = transcript?.entries.find((item) => item.id === entryId);
        if (transcript === undefined || entry === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "TranscriptEntry not found", status: "NOT_FOUND" } });
          return;
        }
        sendJson(response, 200, serializeTranscriptEntry(rec.id, transcript.id, entry, injectUnknownVendorFields));
        return;
      }

      const transcriptEntriesListMatch = /^\/v2\/conferenceRecords\/([^/]+)\/transcripts\/([^/]+)\/entries$/.exec(pathname);
      if (method === "GET" && transcriptEntriesListMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(transcriptEntriesListMatch[1] ?? "");
        const transcriptId = decodeURIComponent(transcriptEntriesListMatch[2] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const transcript = rec.transcripts.get(transcriptId);
        if (transcript === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "Transcript not found", status: "NOT_FOUND" } });
          return;
        }
        const pageParams = parseOffsetPagination(url.searchParams, { defaultSize: 10, maxSize: 100 });
        if (!pageParams.ok) {
          sendJson(response, 400, { error: { code: 400, message: pageParams.message, status: "INVALID_ARGUMENT" } });
          return;
        }
        const ordered = [...transcript.entries].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
        const page = slicePage(ordered, pageParams.offset, pageParams.pageSize);
        sendJson(response, 200, {
          transcriptEntries: page.items.map((entry) =>
            serializeTranscriptEntry(rec.id, transcript.id, entry, injectUnknownVendorFields),
          ),
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      const transcriptGetMatch = /^\/v2\/conferenceRecords\/([^/]+)\/transcripts\/([^/]+)$/.exec(pathname);
      if (method === "GET" && transcriptGetMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(transcriptGetMatch[1] ?? "");
        const transcriptId = decodeURIComponent(transcriptGetMatch[2] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const transcript = rec.transcripts.get(transcriptId);
        if (transcript === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "Transcript not found", status: "NOT_FOUND" } });
          return;
        }
        sendJson(response, 200, serializeTranscript(rec.id, transcript, injectUnknownVendorFields));
        return;
      }

      const transcriptsListMatch = /^\/v2\/conferenceRecords\/([^/]+)\/transcripts$/.exec(pathname);
      if (method === "GET" && transcriptsListMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(transcriptsListMatch[1] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const pageParams = parseOffsetPagination(url.searchParams, { defaultSize: 10, maxSize: 100 });
        if (!pageParams.ok) {
          sendJson(response, 400, { error: { code: 400, message: pageParams.message, status: "INVALID_ARGUMENT" } });
          return;
        }
        const ordered = [...rec.transcripts.values()].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
        const page = slicePage(ordered, pageParams.offset, pageParams.pageSize);
        sendJson(response, 200, {
          transcripts: page.items.map((transcript) => serializeTranscript(rec.id, transcript, injectUnknownVendorFields)),
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      const participantGetMatch = /^\/v2\/conferenceRecords\/([^/]+)\/participants\/([^/]+)$/.exec(pathname);
      if (method === "GET" && participantGetMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(participantGetMatch[1] ?? "");
        const participantId = decodeURIComponent(participantGetMatch[2] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const participant = rec.participants.get(participantId);
        if (participant === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "Participant not found", status: "NOT_FOUND" } });
          return;
        }
        sendJson(response, 200, serializeParticipant(rec.id, participant, injectUnknownVendorFields));
        return;
      }

      const participantsListMatch = /^\/v2\/conferenceRecords\/([^/]+)\/participants$/.exec(pathname);
      if (method === "GET" && participantsListMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(participantsListMatch[1] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        const pageParams = parseOffsetPagination(url.searchParams, { defaultSize: 100, maxSize: 250 });
        if (!pageParams.ok) {
          sendJson(response, 400, { error: { code: 400, message: pageParams.message, status: "INVALID_ARGUMENT" } });
          return;
        }
        const ordered = [...rec.participants.values()].sort(
          (a, b) => Date.parse(a.earliestStartTime ?? rec.startTime) - Date.parse(b.earliestStartTime ?? rec.startTime),
        );
        const page = slicePage(ordered, pageParams.offset, pageParams.pageSize);
        sendJson(response, 200, {
          participants: page.items.map((participant) =>
            serializeParticipant(rec.id, participant, injectUnknownVendorFields),
          ),
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      const conferenceGetMatch = /^\/v2\/conferenceRecords\/([^/]+)$/.exec(pathname);
      if (method === "GET" && conferenceGetMatch !== null) {
        const grant = authenticateMeet(headers, response);
        if (grant === null) {
          return;
        }
        const confId = decodeURIComponent(conferenceGetMatch[1] ?? "");
        const rec = resolveAccessibleConference(confId, grant, response);
        if (rec === null) {
          return;
        }
        sendJson(response, 200, serializeConferenceRecord(rec, injectUnknownVendorFields));
        return;
      }

      // Docs REST v1
      if (method === "POST" && pathname === "/v1/documents") {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, [GOOGLE_SCOPE_DOCS_RW])) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient scope for documents.create" } });
          return;
        }
        let json: unknown;
        try {
          json = JSON.parse(await readBody(request));
        } catch {
          sendJson(response, 400, { error: { code: 400, message: "Invalid JSON" } });
          return;
        }
        const parsed = createDocSchema.safeParse(json);
        if (!parsed.success) {
          sendJson(response, 400, { error: { code: 400, message: "Missing title" } });
          return;
        }
        const documentId = randomToken("gdoc");
        const created = toMutableDoc({
          documentId,
          title: parsed.data.title,
          tabs: [{ tabId: "t.0", title: "Tab 1", paragraphs: [{ text: "" }] }],
        });
        docs.set(documentId, created);
        sendJson(response, 200, {
          documentId: created.documentId,
          title: created.title,
          revisionId: created.revisionId,
          tabs: created.tabs.map((tab, idx) => serializeTab(tab, idx, 0, true)),
        });
        return;
      }

      const batchUpdateMatch = /^\/v1\/documents\/([^/:]+):batchUpdate$/.exec(pathname);
      if (method === "POST" && batchUpdateMatch !== null) {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, [GOOGLE_SCOPE_DOCS_RW])) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient scope for documents.batchUpdate" } });
          return;
        }
        const docId = decodeURIComponent(batchUpdateMatch[1] ?? "");
        const doc = docs.get(docId);
        if (doc === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "Document not found" } });
          return;
        }
        if (!canAccessDoc(grant, doc)) {
          sendJson(response, 403, { error: { code: 403, message: "The caller does not have permission" } });
          return;
        }
        let json: unknown;
        try {
          json = JSON.parse(await readBody(request));
        } catch {
          sendJson(response, 400, { error: { code: 400, message: "Invalid JSON" } });
          return;
        }
        const parsed = batchUpdateSchema.safeParse(json);
        if (!parsed.success) {
          sendJson(response, 400, { error: { code: 400, message: "Missing requests array" } });
          return;
        }
        const replies: Record<string, unknown>[] = [];
        for (const reqItem of parsed.data.requests) {
          const insert = insertTextRequestSchema.safeParse(reqItem);
          if (insert.success) {
            const tabId = insert.data.insertText.endOfSegmentLocation?.tabId ?? insert.data.insertText.location?.tabId ?? doc.tabs[0]?.tabId ?? "t.0";
            const target = findTabById(doc.tabs, tabId) ?? doc.tabs[0];
            if (target !== undefined) {
              target.paragraphs.push({ text: insert.data.insertText.text.replace(/\n$/, "") });
            }
            replies.push({});
            continue;
          }
          const replace = replaceAllTextRequestSchema.safeParse(reqItem);
          if (replace.success) {
            const needle = replace.data.replaceAllText.containsText.text;
            const replacement = replace.data.replaceAllText.replaceText;
            const tabIds = replace.data.replaceAllText.tabsCriteria?.tabIds;
            const targets =
              tabIds !== undefined && tabIds.length > 0
                ? collectAllTabs(doc.tabs).filter((tab) => tabIds.includes(tab.tabId))
                : collectAllTabs(doc.tabs);
            let occurrencesChanged = 0;
            for (const tab of targets) {
              tab.paragraphs = tab.paragraphs.map((para) => {
                if (!para.text.includes(needle)) {
                  return para;
                }
                const parts = para.text.split(needle);
                occurrencesChanged += parts.length - 1;
                return { ...para, text: parts.join(replacement) };
              });
            }
            replies.push({ replaceAllText: { occurrencesChanged } });
            continue;
          }
          replies.push({});
        }
        doc.revisionId = `rev-${String(Date.now())}`;
        sendJson(response, 200, { documentId: doc.documentId, replies });
        return;
      }

      const getDocMatch = /^\/v1\/documents\/([^/]+)$/.exec(pathname);
      if (method === "GET" && getDocMatch !== null) {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, [GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DOCS_RW])) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient Docs scope" } });
          return;
        }
        const docId = decodeURIComponent(getDocMatch[1] ?? "");
        const doc = docs.get(docId);
        if (doc === undefined || doc.deleted) {
          sendJson(response, 404, { error: { code: 404, message: "Document not found", status: "NOT_FOUND" } });
          return;
        }
        if (!canAccessDoc(grant, doc)) {
          sendJson(response, 403, { error: { code: 403, message: "The caller does not have permission", status: "PERMISSION_DENIED" } });
          return;
        }
        const includeTabs = url.searchParams.get("includeTabsContent") === "true";
        const omitSuggestions = url.searchParams.get("suggestionsViewMode") === "PREVIEW_WITHOUT_SUGGESTIONS";
        const vendorExtras = {
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
          ...(doc.extraFields ?? {}),
        };
        if (includeTabs) {
          sendJson(response, 200, {
            documentId: doc.documentId,
            title: doc.title,
            revisionId: doc.revisionId,
            tabs: doc.tabs.map((tab, idx) => serializeTab(tab, idx, 0, omitSuggestions)),
            ...vendorExtras,
          });
          return;
        }
        const primary = doc.tabs[0];
        sendJson(response, 200, {
          documentId: doc.documentId,
          title: doc.title,
          revisionId: doc.revisionId,
          body: primary === undefined ? { content: [] } : buildDocsBody(primary, omitSuggestions),
          ...vendorExtras,
        });
        return;
      }

      // Drive REST v3
      if (method === "GET" && pathname === "/drive/v3/changes/startPageToken") {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, DRIVE_READ_SCOPES)) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive scope" } });
          return;
        }
        sendJson(response, 200, {
          kind: "drive#startPageToken",
          startPageToken: String(nextChangeSeq),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      if (method === "GET" && pathname === "/drive/v3/changes") {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, DRIVE_READ_SCOPES)) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive scope" } });
          return;
        }
        const rawPageToken = url.searchParams.get("pageToken");
        if (rawPageToken === null || !/^\d+$/.test(rawPageToken)) {
          sendJson(response, 400, { error: { code: 400, message: "Missing or invalid pageToken parameter" } });
          return;
        }
        const startSeq = Number(rawPageToken);
        if (startSeq < 1) {
          sendJson(response, 400, { error: { code: 400, message: "Invalid pageToken value" } });
          return;
        }
        const rawSize = url.searchParams.get("pageSize");
        let pageSize = 100;
        if (rawSize !== null && rawSize !== "") {
          const parsedSize = Number(rawSize);
          if (!Number.isInteger(parsedSize) || parsedSize <= 0) {
            sendJson(response, 400, { error: { code: 400, message: "Invalid pageSize parameter" } });
            return;
          }
          pageSize = Math.min(parsedSize, 1000);
        }
        const supportsAllDrives = url.searchParams.get("supportsAllDrives") === "true";
        const includeItemsFromAllDrives = url.searchParams.get("includeItemsFromAllDrives") === "true";

        const visibleChanges = driveChanges
          .filter((entry) => entry.seq >= startSeq)
          .filter((entry) => !entry.sharedDrive || (supportsAllDrives && includeItemsFromAllDrives))
          .filter((entry) => entry.allowedPrincipals === null || entry.allowedPrincipals.includes(grant.principal));

        const pageItems = visibleChanges.slice(0, pageSize);
        const hasMore = visibleChanges.length > pageSize;
        const lastInPage = pageItems[pageItems.length - 1];
        const nextPageToken = hasMore && lastInPage !== undefined ? String(lastInPage.seq + 1) : undefined;

        sendJson(response, 200, {
          kind: "drive#changeList",
          ...(nextPageToken === undefined ? { newStartPageToken: String(nextChangeSeq) } : { nextPageToken }),
          changes: pageItems.map((entry) => ({
            kind: "drive#change",
            changeType: "file",
            time: entry.time,
            removed: entry.removed,
            fileId: entry.fileId,
            ...(entry.fileSnapshot === null ? {} : { file: entry.fileSnapshot }),
          })),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      if (method === "GET" && pathname === "/drive/v3/files") {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, DRIVE_READ_SCOPES)) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive scope" } });
          return;
        }
        const supportsAllDrives = url.searchParams.get("supportsAllDrives") === "true";
        const includeItemsFromAllDrives = url.searchParams.get("includeItemsFromAllDrives") === "true";
        const compiledQuery = compileDriveFilesQuery(url.searchParams.get("q") ?? "");
        if (!compiledQuery.ok) {
          sendJson(response, 400, { error: { code: 400, message: compiledQuery.message } });
          return;
        }
        const pageParams = parseOffsetPagination(url.searchParams, { defaultSize: 100, maxSize: 1000 });
        if (!pageParams.ok) {
          sendJson(response, 400, { error: { code: 400, message: pageParams.message } });
          return;
        }

        type Candidate = {
          readonly name: string;
          readonly modifiedTime: string;
          readonly payload: Record<string, unknown>;
        };
        const candidates: Candidate[] = [];

        for (const doc of docs.values()) {
          if (doc.deleted || !canAccessDoc(grant, doc)) {
            continue;
          }
          if (doc.sharedDrive && !(supportsAllDrives && includeItemsFromAllDrives)) {
            continue;
          }
          if (
            !compiledQuery.matches({
              id: doc.documentId,
              name: doc.title,
              mimeType: GOOGLE_MIME_DOCUMENT,
              parents: doc.parents,
              trashed: doc.trashed,
            })
          ) {
            continue;
          }
          candidates.push({
            name: doc.title,
            modifiedTime: doc.modifiedTime,
            payload: serializeDocAsDriveFile(doc, injectUnknownVendorFields),
          });
        }

        for (const file of driveFiles.values()) {
          if (!canAccessDriveFile(grant, file)) {
            continue;
          }
          if (file.sharedDrive && !(supportsAllDrives && includeItemsFromAllDrives)) {
            continue;
          }
          if (
            !compiledQuery.matches({
              id: file.id,
              name: file.name,
              mimeType: file.mimeType,
              parents: file.parents,
              trashed: file.trashed,
            })
          ) {
            continue;
          }
          candidates.push({
            name: file.name,
            modifiedTime: file.modifiedTime,
            payload: serializeDriveFile(file, injectUnknownVendorFields),
          });
        }

        const orderBy = (url.searchParams.get("orderBy") ?? "").trim().toLowerCase();
        if (orderBy === "modifiedtime desc") {
          candidates.sort((a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime));
        } else if (orderBy === "modifiedtime" || orderBy === "modifiedtime asc") {
          candidates.sort((a, b) => Date.parse(a.modifiedTime) - Date.parse(b.modifiedTime));
        } else if (orderBy === "name" || orderBy === "name asc") {
          candidates.sort((a, b) => a.name.localeCompare(b.name));
        } else if (orderBy === "name desc") {
          candidates.sort((a, b) => b.name.localeCompare(a.name));
        }

        const page = slicePage(candidates, pageParams.offset, pageParams.pageSize);
        sendJson(response, 200, {
          files: page.items.map((item) => item.payload),
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
          ...(injectUnknownVendorFields ? FAKE_GOOGLE_UNKNOWN_VENDOR_FIELDS : {}),
        });
        return;
      }

      const exportMatch = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(pathname);
      if (method === "GET" && exportMatch !== null) {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, DRIVE_CONTENT_READ_SCOPES)) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive scope" } });
          return;
        }
        if (url.searchParams.get("mimeType") !== "text/markdown") {
          sendJson(response, 400, { error: { code: 400, message: "Unsupported export mimeType" } });
          return;
        }
        const fileId = decodeURIComponent(exportMatch[1] ?? "");
        const doc = docs.get(fileId);
        if (doc === undefined || doc.deleted || (doc.sharedDrive && url.searchParams.get("supportsAllDrives") !== "true")) {
          sendJson(response, 404, { error: { code: 404, message: "File not found" } });
          return;
        }
        if (!canAccessDoc(grant, doc)) {
          sendJson(response, 403, { error: { code: 403, message: "Forbidden" } });
          return;
        }
        const first = doc.tabs[0];
        const md = first === undefined ? "" : renderSingleTabMarkdown(first);
        response.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
        response.end(md);
        return;
      }

      const commentsMatch = /^\/drive\/v3\/files\/([^/]+)\/comments$/.exec(pathname);
      if (commentsMatch !== null) {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        const fields = url.searchParams.get("fields");
        if (fields === null || fields.trim() === "") {
          sendJson(response, 400, { error: { code: 400, message: "The 'fields' parameter is required for comments endpoints" } });
          return;
        }
        const fileId = decodeURIComponent(commentsMatch[1] ?? "");
        const doc = docs.get(fileId);
        if (doc === undefined) {
          sendJson(response, 404, { error: { code: 404, message: "File not found" } });
          return;
        }
        if (!canAccessDoc(grant, doc)) {
          sendJson(response, 403, { error: { code: 403, message: "Forbidden" } });
          return;
        }
        if (method === "GET") {
          if (!hasAnyScope(grant, [GOOGLE_SCOPE_DRIVE_READONLY, GOOGLE_SCOPE_DRIVE_FILE, GOOGLE_SCOPE_DRIVE_RW])) {
            sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive scope" } });
            return;
          }
          const matched = comments
            .filter((comment) => comment.fileId === fileId)
            .map((comment) => ({
              id: comment.id,
              author: { displayName: comment.authorName, emailAddress: comment.authorEmail },
              content: comment.content,
              resolved: comment.resolved ?? false,
              createdTime: comment.createdTime ?? "2026-12-11T00:00:00.000Z",
              ...(comment.quotedText === undefined ? {} : { quotedFileContent: { value: comment.quotedText } }),
            }));
          sendJson(response, 200, { comments: matched });
          return;
        }
        if (method === "POST") {
          if (!hasAnyScope(grant, [GOOGLE_SCOPE_DRIVE_FILE, GOOGLE_SCOPE_DRIVE_RW])) {
            sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive write scope" } });
            return;
          }
          let json: unknown;
          try {
            json = JSON.parse(await readBody(request));
          } catch {
            sendJson(response, 400, { error: { code: 400, message: "Invalid JSON" } });
            return;
          }
          const parsed = createCommentBodySchema.safeParse(json);
          if (!parsed.success) {
            sendJson(response, 400, { error: { code: 400, message: "Missing content" } });
            return;
          }
          const created: FakeGoogleComment = {
            id: randomToken("gcomment"),
            fileId,
            authorName: grant.principal,
            authorEmail: grant.principal,
            content: parsed.data.content,
            createdTime: new Date().toISOString(),
          };
          comments.push(created);
          sendJson(response, 200, {
            id: created.id,
            author: { displayName: created.authorName, emailAddress: created.authorEmail },
            content: created.content,
            resolved: false,
            createdTime: created.createdTime,
          });
          return;
        }
      }

      const fileGetMatch = /^\/drive\/v3\/files\/([^/]+)$/.exec(pathname);
      if (method === "GET" && fileGetMatch !== null) {
        const grant = authenticate(headers);
        if (grant === null) {
          sendJson(response, 401, { error: { code: 401, message: "Unauthenticated" } });
          return;
        }
        if (!hasAnyScope(grant, DRIVE_READ_SCOPES)) {
          sendJson(response, 403, { error: { code: 403, message: "Insufficient Drive scope" } });
          return;
        }
        const fileId = decodeURIComponent(fileGetMatch[1] ?? "");
        const doc = docs.get(fileId);
        if (doc !== undefined) {
          if (doc.deleted || (doc.sharedDrive && url.searchParams.get("supportsAllDrives") !== "true")) {
            sendJson(response, 404, { error: { code: 404, message: "File not found", status: "NOT_FOUND" } });
            return;
          }
          if (!canAccessDoc(grant, doc)) {
            sendJson(response, 403, { error: { code: 403, message: "Forbidden", status: "PERMISSION_DENIED" } });
            return;
          }
          sendJson(response, 200, serializeDocAsDriveFile(doc, injectUnknownVendorFields));
          return;
        }
        const driveFile = driveFiles.get(fileId);
        if (driveFile === undefined || (driveFile.sharedDrive && url.searchParams.get("supportsAllDrives") !== "true")) {
          sendJson(response, 404, { error: { code: 404, message: "File not found", status: "NOT_FOUND" } });
          return;
        }
        if (!canAccessDriveFile(grant, driveFile)) {
          sendJson(response, 403, { error: { code: 403, message: "Forbidden", status: "PERMISSION_DENIED" } });
          return;
        }
        sendJson(response, 200, serializeDriveFile(driveFile, injectUnknownVendorFields));
        return;
      }

      sendJson(response, 404, { error: { code: 404, message: "Not found" } });
    })();
  });

  const port = await listenOnLoopback(server);
  origin = `http://127.0.0.1:${String(port)}`;

  return {
    origin,
    authUrl: `${origin}/o/oauth2/v2/auth`,
    tokenUrl: `${origin}/token`,
    hostedMcpUrl: `${origin}/mcp/v1self`,
    requests,
    registerServiceAccount: (account) => {
      serviceAccounts.set(account.clientEmail, account);
    },
    upsertDocument: (doc) => {
      const mutable = toMutableDoc(doc);
      docs.set(doc.documentId, mutable);
      recordDriveChange({
        fileId: mutable.documentId,
        removed: mutable.deleted,
        sharedDrive: mutable.sharedDrive,
        allowedPrincipals: mutable.allowedPrincipals,
        fileSnapshot: mutable.deleted ? null : serializeDocAsDriveFile(mutable, injectUnknownVendorFields),
      });
    },
    deleteDocument: (documentId) => {
      const existing = docs.get(documentId);
      if (existing !== undefined) {
        existing.deleted = true;
        recordDriveChange({
          fileId: existing.documentId,
          removed: true,
          sharedDrive: existing.sharedDrive,
          allowedPrincipals: existing.allowedPrincipals,
          fileSnapshot: null,
        });
      }
    },
    upsertDriveFile: (file) => {
      const mutable = toMutableDriveFile(file);
      driveFiles.set(file.id, mutable);
      recordDriveChange({
        fileId: mutable.id,
        removed: false,
        sharedDrive: mutable.sharedDrive,
        allowedPrincipals: mutable.allowedPrincipals,
        fileSnapshot: serializeDriveFile(mutable, injectUnknownVendorFields),
      });
    },
    deleteDriveFile: (fileId) => {
      const existing = driveFiles.get(fileId);
      if (existing !== undefined) {
        driveFiles.delete(fileId);
        recordDriveChange({
          fileId: existing.id,
          removed: true,
          sharedDrive: existing.sharedDrive,
          allowedPrincipals: existing.allowedPrincipals,
          fileSnapshot: null,
        });
      }
    },
    upsertConferenceRecord: (record) => {
      conferences.set(record.id, toMutableConferenceRecord(record));
    },
    setSmartNoteState: (conferenceId, smartNoteId, update) => {
      const rec = conferences.get(conferenceId);
      if (rec === undefined) {
        throw new Error(`Unknown conferenceRecord: ${conferenceId}`);
      }
      const existing = rec.smartNotes.get(smartNoteId);
      if (existing === undefined) {
        rec.smartNotes.set(smartNoteId, {
          id: smartNoteId,
          state: update.state,
          startTime: rec.startTime,
          endTime: update.endTime ?? rec.endTime,
          docsDestination: update.docsDestination ?? null,
          extraFields: null,
        });
        return;
      }
      existing.state = update.state;
      if (update.endTime !== undefined) {
        existing.endTime = update.endTime;
      }
      if (update.docsDestination !== undefined) {
        existing.docsDestination = update.docsDestination;
      }
    },
    setTranscriptState: (conferenceId, transcriptId, update) => {
      const rec = conferences.get(conferenceId);
      if (rec === undefined) {
        throw new Error(`Unknown conferenceRecord: ${conferenceId}`);
      }
      const existing = rec.transcripts.get(transcriptId);
      if (existing === undefined) {
        rec.transcripts.set(transcriptId, {
          id: transcriptId,
          state: update.state,
          startTime: rec.startTime,
          endTime: update.endTime ?? rec.endTime,
          docsDestination: update.docsDestination ?? null,
          entries: [...(update.entries ?? [])],
          extraFields: null,
        });
        return;
      }
      existing.state = update.state;
      if (update.endTime !== undefined) {
        existing.endTime = update.endTime;
      }
      if (update.docsDestination !== undefined) {
        existing.docsDestination = update.docsDestination;
      }
      if (update.entries !== undefined) {
        existing.entries = [...update.entries];
      }
    },
    expireConference: (conferenceId, expired = true) => {
      const rec = conferences.get(conferenceId);
      if (rec === undefined) {
        throw new Error(`Unknown conferenceRecord: ${conferenceId}`);
      }
      rec.expired = expired;
    },
    setNow: (isoOrMs) => {
      if (isoOrMs === null) {
        nowMs = null;
        return;
      }
      nowMs = parseClockValue(isoOrMs);
      enforceExpireTime = true;
    },
    advanceTimeByDays: (days) => {
      const base = nowMs ?? Date.now();
      nowMs = base + days * 86_400_000;
      enforceExpireTime = true;
    },
    setEnforceExpireTime: (enforce) => {
      enforceExpireTime = enforce;
    },
    injectFault: (fault) => {
      activeFaults.push({ fault, remaining: fault.times ?? 1 });
    },
    clearFaults: () => {
      activeFaults.length = 0;
    },
    setInjectUnknownVendorFields: (enabled) => {
      injectUnknownVendorFields = enabled;
    },
    revokeAllGrants: () => {
      for (const grant of grants.values()) {
        grant.revoked = true;
      }
    },
    issueTestToken: (tokenOptions = {}) => {
      const grantId = randomToken("g_grant");
      const accessToken = randomToken("ya29");
      const refreshToken = randomToken("1//refresh");
      grants.set(grantId, {
        grantId,
        principal: tokenOptions.principal ?? oauthUserEmail,
        clientId: options.oauthClients?.[0]?.clientId ?? "test-google-client",
        scopes: tokenOptions.scopes ?? [GOOGLE_SCOPE_DOCS_READONLY, GOOGLE_SCOPE_DRIVE_READONLY],
        isServiceAccount: tokenOptions.isServiceAccount ?? false,
        accessToken,
        refreshToken,
        expiresAt: Date.now() + 3600_000,
        revoked: false,
      });
      return { accessToken, refreshToken };
    },
    close: () => closeServer(server),
  };
};

/**
 * Alias for `startFakeGoogleDocsServer` emphasizing Milestone 17's Google Meet REST v2, Docs v1
 * and Drive v3 fake harness (F-180, F-181, ADR 0080).
 */
export const startFakeGoogleMeetServer = startFakeGoogleDocsServer;
