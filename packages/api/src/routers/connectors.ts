import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretRef } from "@ostra/adapter-sdk";
import { Prisma } from "@ostra/db";
import type { Db, DbEnum, DbOrTx } from "@ostra/db";
import {
  buildGoogleWebOAuthAuthorizeUrl,
  buildOAuthAuthorizeUrl,
  callOut,
  canonicalizeMcpResource,
  cimdClientIdFor,
  computeToolListHash,
  CONNECTOR_GALLERY,
  connectorAuditActions,
  detectReferencedGalleryConnectors,
  diffToolListAgainstHash,
  discoverAuthorizationServerMetadata,
  exchangeAuthorizationCode,
  exchangeGoogleOAuthCode,
  extractGoogleServiceAccountSecretRef,
  galleryConnectorBySlug,
  galleryConnectorSlugSchema,
  generateOAuthState,
  generatePkceS256,
  GOOGLE_DRIVE_SCOPE_FILE,
  GOOGLE_DRIVE_SCOPE_READONLY,
  GOOGLE_DRIVE_SCOPE_RW,
  GOOGLE_SA_HEADER_KEY,
  GOOGLE_SA_SECRET_VAR,
  googleDocsScopes,
  hashOAuthState,
  isGalleryConnectorSlug,
  isLoopbackOrigin,
  isPublicHttpsOrigin,
  jsonOf,
  mergeOAuthScopes,
  mintGoogleServiceAccountToken,
  notionMcpGetSelf,
  notionRestGetMe,
  oauthCallbackUrlFor,
  parseGoogleServiceAccountKey,
  parseNotionOAuthIdentity,
  probeMcpOAuthRequirement,
  profilesForMember,
  projectsLosingConnectorAccess,
  refreshOAuthToken,
  releaseBox,
  resolveGalleryConnectorUrl,
  resolveGoogleEndpoints,
  resolveNotionEndpoints,
  revokeOAuthTokens,
  searchGoogleDocs,
  selectClientRegistration,
  selectInitialScopes,
  storedServerEntrySchema,
  storedServerInputsSchema,
  storedToolNamesSchema,
  suggestConnectorItemName,
  toolListDiffSchema,
  validateOAuthCallback,
  visibleProjects,
} from "@ostra/domain";
import type {
  ConnectorHealthState,
  ConnectorProjectScope,
  GalleryConnector,
  GalleryConnectorSlug,
  MemberScope,
  OutboundDeps,
} from "@ostra/domain";
import {
  agentProfileIdSchema,
  boxIdSchema,
  libraryItemIdSchema,
  memberIdSchema,
  projectIdSchema,
  taskIdSchema,
} from "@ostra/protocol";
import type {
  AgentProfileId,
  LibraryItemId,
  MemberId,
  OrganizationId,
  ProjectId,
} from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import {
  builtinConnectorToolDescriptors,
  builtinKindFromRemoteUrl,
  builtinRemoteUrlFor,
  fetchMcpToolDescriptors,
} from "../services/connector-tools.ts";
import type { ApiDeps } from "../trpc/context.ts";
import { adminProcedure, memberProcedure, router } from "../trpc/init.ts";

// Milestone 16 (F-173..F-179, ADR 0079, ticket 09):
// Connectors gallery, MCP OAuth 2.1 broker endpoints, Notion & Google Docs setup, per-project
// scoping (ADR 0065), read-only/write opt-in (Q404), tool-list rug-pull review (Q407), manual
// health recheck, and RFC 7009 disconnect.
//
// Security invariants:
// - Every mutation requires `adminProcedure` (F-173/c5, F-003/c2).
// - Tokens, client secrets, PKCE verifiers and Service Account private keys live strictly as
//   `SecretRef`s in `SecretStoreAdapter` — never in DB plaintext, API responses, logs, or audit.
// - Non-admin members only see connectors allowed on projects they can open, and only see allowed
//   project IDs/names for projects they can open (ADR 0026 / `every-record.test.ts`).
// - Every lifecycle, OAuth, scope, write, tool-hash, and disconnect write records an IDs-only audit
//   entry (`connectorAuditActions`).

const OAUTH_ATTEMPT_TTL_MS = 10 * 60 * 1000;
const HOLDING_BOX_STATES: readonly DbEnum.BoxState[] = ["ready", "idle", "stopped"];

const SECRET_PURPOSE_OAUTH_CLIENT = "library-oauth-client-secret";
const SECRET_PURPOSE_OAUTH_VERIFIER = "library-oauth-pkce-verifier";
const SECRET_PURPOSE_OAUTH_ACCESS = "library-oauth-access-token";
const SECRET_PURPOSE_OAUTH_REFRESH = "library-oauth-refresh-token";
const SECRET_PURPOSE_BEARER = "library-connector-bearer";
const SECRET_PURPOSE_NOTION_REST = "library-connector-notion-rest";
const SECRET_PURPOSE_GOOGLE_SA = "library-connector-google-sa";

/** Display-safe external identity summary kept on `LibraryItem.externalIdentity` (never secrets). */
const externalIdentitySchema = z.looseObject({
  workspaceId: z.string().nullable().optional(),
  workspaceName: z.string().nullable().optional(),
  botId: z.string().nullable().optional(),
  botName: z.string().nullable().optional(),
  accountLabel: z.string().nullable().optional(),
  accountEmail: z.string().nullable().optional(),
  workspaceDomain: z.string().nullable().optional(),
  serviceAccountEmail: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
});

export type ConnectorExternalIdentity = {
  readonly workspaceId: string | null;
  readonly workspaceName: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly accountLabel: string | null;
  readonly accountEmail?: string | null;
  readonly workspaceDomain?: string | null;
  readonly serviceAccountEmail: string | null;
  readonly projectId: string | null;
};

export type ConnectorPendingToolsDiff = {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
};

export type ConnectorAuthKind =
  | "oauth"
  | "bearer_token"
  | "google_service_account"
  | "notion_rest_token"
  | "oauth_client_credentials"
  | "custom";

export type ConnectorView = {
  readonly itemId: LibraryItemId;
  readonly name: string;
  readonly gallerySlug: string | null;
  readonly iconKey: GalleryConnectorSlug | null;
  readonly sourceKind: DbEnum.LibraryItemSourceKind;
  readonly remoteUrl: string | null;
  readonly authMode: ConnectorAuthKind;
  readonly healthState: ConnectorHealthState;
  readonly projectScope: ConnectorProjectScope;
  readonly projects: readonly { readonly projectId: ProjectId; readonly name: string }[];
  readonly everyProfile: boolean;
  readonly profiles: readonly { readonly profileId: AgentProfileId; readonly name: string; readonly attachedAt: number }[];
  readonly readOnly: boolean;
  readonly writeEnabled: boolean;
  readonly externalIdentity: ConnectorExternalIdentity | null;
  readonly oauth: {
    readonly issuer: string;
    readonly resource: string;
    readonly registrationMode: DbEnum.OAuthClientRegistrationMode;
    readonly scopesGranted: readonly string[];
    readonly scopesNeeded: readonly string[];
    readonly expiresAt: number | null;
    readonly lastRefreshedAt: number | null;
    readonly authorizedBy: { readonly memberId: MemberId; readonly name: string | null };
    readonly authorizedAt: number;
  } | null;
  readonly toolNames: readonly string[];
  readonly toolListHash: string | null;
  readonly pendingToolDiff: ConnectorPendingToolsDiff | null;
  readonly pendingToolListHash: string | null;
  readonly lastHealthCheckAt: number | null;
  readonly lastErrorCode: string | null;
  readonly installedBy: { readonly memberId: MemberId; readonly name: string | null };
  readonly installedAt: number;
};

export type GalleryConnectorCatalogEntry = GalleryConnector & {
  readonly connectedCount: number;
};

/** Ostra-owned pending OAuth attempt configuration stored in `OAuthAttempt.pendingConfig` (zero secrets). */
const pendingOAuthConfigSchema = z.strictObject({
  mode: z.enum(["mcp", "google-builtin"]),
  gallerySlug: galleryConnectorSlugSchema.nullable(),
  label: z.string().max(120).nullable(),
  remoteUrl: z.string().min(1).max(2048),
  projectScope: z.enum(["all", "selected"]),
  projectIds: z.array(projectIdSchema).max(200),
  writeEnabled: z.boolean(),
  authorizationEndpoint: z.url(),
  tokenEndpoint: z.url(),
  revocationEndpoint: z.url().nullable(),
  clientRegistrationId: z.string().min(1),
  issuerParamRequired: z.boolean(),
});

type PendingOAuthConfig = z.infer<typeof pendingOAuthConfigSchema>;

const gallerySourceMetaSchema = z.looseObject({
  kind: z.literal("gallery"),
  slug: z.string().optional(),
  authMode: z.enum(["oauth", "bearer_token", "google_service_account", "notion_rest_token", "oauth_client_credentials"]).optional(),
});

const outboundOf = (deps: ApiDeps): OutboundDeps => ({
  fetch: deps.library.fetch,
  serverVersion: deps.library.serverVersion,
});

const notFound = (what: string): TRPCError => new TRPCError({ code: "NOT_FOUND", message: `No such ${what}` });

const nonEmptyTrimmed = (value: string | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed !== "" ? trimmed : null;
};

const parseExternalIdentity = (raw: unknown): ConnectorExternalIdentity | null => {
  if (raw === null || raw === undefined) return null;
  const parsed = externalIdentitySchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    workspaceId: parsed.data.workspaceId ?? null,
    workspaceName: parsed.data.workspaceName ?? null,
    botId: parsed.data.botId ?? null,
    botName: parsed.data.botName ?? null,
    accountLabel: parsed.data.accountLabel ?? null,
    ...(parsed.data.accountEmail !== undefined && parsed.data.accountEmail !== null ? { accountEmail: parsed.data.accountEmail } : {}),
    ...(parsed.data.workspaceDomain !== undefined && parsed.data.workspaceDomain !== null ? { workspaceDomain: parsed.data.workspaceDomain } : {}),
    serviceAccountEmail: parsed.data.serviceAccountEmail ?? null,
    projectId: parsed.data.projectId ?? null,
  };
};

const googleExtraIdentitySchema = z.looseObject({
  email: z.string().optional(),
  accountEmail: z.string().optional(),
  account_email: z.string().optional(),
  workspaceDomain: z.string().optional(),
  hd: z.string().optional(),
});

const googleDriveAboutSchema = z.looseObject({
  user: z
    .looseObject({
      emailAddress: z.string().optional(),
    })
    .optional(),
});

const resolveGoogleOAuthAccountIdentity = async (
  outbound: OutboundDeps,
  accessToken: string,
  extraFields: Readonly<Record<string, unknown>>,
  googleApiUrl: string | null,
): Promise<{ readonly accountEmail: string | null; readonly workspaceDomain: string | null }> => {
  const parsedExtra = googleExtraIdentitySchema.safeParse(extraFields);
  let emailCandidate =
    nonEmptyTrimmed(parsedExtra.success ? parsedExtra.data.accountEmail : undefined) ??
    nonEmptyTrimmed(parsedExtra.success ? parsedExtra.data.account_email : undefined) ??
    nonEmptyTrimmed(parsedExtra.success ? parsedExtra.data.email : undefined);
  const explicitDomain =
    nonEmptyTrimmed(parsedExtra.success ? parsedExtra.data.workspaceDomain : undefined) ??
    nonEmptyTrimmed(parsedExtra.success ? parsedExtra.data.hd : undefined);

  if (emailCandidate === null) {
    try {
      const endpoints = resolveGoogleEndpoints(googleApiUrl);
      const url = new URL(`${endpoints.driveBaseUrl}/drive/v3/about`);
      url.searchParams.set("fields", "user(emailAddress)");
      const res = await callOut(outbound, url.toString(), {
        method: "GET",
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        maxBytes: 64 * 1024,
        signal: AbortSignal.timeout(5_000),
        followRedirects: false,
      });
      if (res.ok && res.answer.status >= 200 && res.answer.status < 300) {
        const parsedAbout = googleDriveAboutSchema.safeParse(jsonOf(res.answer.bytes));
        if (parsedAbout.success) {
          emailCandidate = nonEmptyTrimmed(parsedAbout.data.user?.emailAddress);
        }
      }
    } catch {
      // Best-effort email resolution; never fail OAuth completion if Drive about is unavailable.
    }
  }

  const normalizedEmail = emailCandidate?.includes("@") === true ? emailCandidate.toLowerCase() : null;
  let workspaceDomain: string | null = null;
  if (explicitDomain !== null) {
    const cleaned = explicitDomain.toLowerCase().replace(/^@+/, "");
    if (cleaned.includes(".")) {
      workspaceDomain = cleaned;
    }
  }
  if (workspaceDomain === null && normalizedEmail !== null) {
    const at = normalizedEmail.lastIndexOf("@");
    const derived = at > 0 ? normalizedEmail.slice(at + 1) : "";
    if (derived.includes(".")) {
      workspaceDomain = derived;
    }
  }
  return { accountEmail: normalizedEmail, workspaceDomain };
};

const toExternalIdentityJson = (identity: ConnectorExternalIdentity): Prisma.InputJsonObject => ({
  workspaceId: identity.workspaceId,
  workspaceName: identity.workspaceName,
  botId: identity.botId,
  botName: identity.botName,
  accountLabel: identity.accountLabel,
  ...(identity.accountEmail !== undefined && identity.accountEmail !== null ? { accountEmail: identity.accountEmail } : {}),
  ...(identity.workspaceDomain !== undefined && identity.workspaceDomain !== null ? { workspaceDomain: identity.workspaceDomain } : {}),
  serviceAccountEmail: identity.serviceAccountEmail,
  projectId: identity.projectId,
});

const parsePendingToolDiff = (raw: unknown): ConnectorPendingToolsDiff | null => {
  if (raw === null || raw === undefined) return null;
  const parsed = toolListDiffSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    added: parsed.data.added,
    removed: parsed.data.removed,
    changed: parsed.data.changed,
  };
};

const storeSecretOrThrow = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  purpose: string,
  value: string,
): Promise<SecretRef> => {
  const stored = await deps.ports.adapters.secretStore.put({ organizationId, purpose }, value);
  if (!stored.ok) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Could not store connector credentials securely" });
  }
  return stored.value;
};

const readSecretOrNull = async (deps: ApiDeps, organizationId: OrganizationId, rawRef: string | null | undefined): Promise<string | null> => {
  if (rawRef === null || rawRef === undefined) return null;
  const parsed = secretRefSchema.safeParse(rawRef);
  if (!parsed.success) return null;
  const res = await deps.ports.adapters.secretStore.get(organizationId, parsed.data);
  return res.ok ? res.value : null;
};

const deleteSecretBestEffort = async (deps: ApiDeps, organizationId: OrganizationId, rawRef: string | null | undefined): Promise<void> => {
  if (rawRef === null || rawRef === undefined) return;
  const parsed = secretRefSchema.safeParse(rawRef);
  if (!parsed.success) return;
  await deps.ports.adapters.secretStore.delete(organizationId, parsed.data).catch(() => undefined);
};

/** Validates that every projectId exists inside `organizationId`, deduplicating in order. */
const validateOrgProjects = async (
  db: Db,
  organizationId: OrganizationId,
  projectScope: ConnectorProjectScope,
  rawProjectIds: readonly ProjectId[],
): Promise<readonly ProjectId[]> => {
  if (projectScope === "all") {
    return [];
  }
  const unique = [...new Set(rawProjectIds)];
  if (unique.length === 0) {
    return [];
  }
  const found = await db.project.findMany({
    where: { organizationId, id: { in: unique } },
    select: { id: true },
  });
  if (found.length !== unique.length) {
    throw notFound("project");
  }
  return unique;
};

/** Releases idle/ready/stopped boxes whose task prompt referenced a newly connected gallery connector so the next turn picks up the MCP server without disturbing unrelated warm boxes. */
const releaseIdleBoxesReferencingConnector = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  gallerySlug: GalleryConnectorSlug | null,
  projectScope: ConnectorProjectScope,
  projectIds: readonly ProjectId[],
): Promise<{ readonly released: number; readonly waiting: number }> => {
  if (gallerySlug === null) {
    return { released: 0, waiting: 0 };
  }
  if (projectScope === "selected" && projectIds.length === 0) {
    return { released: 0, waiting: 0 };
  }
  const boxes = await deps.db.box.findMany({
    where: {
      organizationId,
      ...(projectScope === "all" ? {} : { projectId: { in: [...projectIds] } }),
      state: { in: [...HOLDING_BOX_STATES] },
    },
    select: {
      id: true,
      taskId: true,
      task: { select: { prompt: true } },
      sessions: {
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { state: true },
      },
    },
    orderBy: { id: "asc" },
  });
  let released = 0;
  let waiting = 0;
  for (const box of boxes) {
    const prompt = box.task.prompt;
    if (prompt === null || !detectReferencedGalleryConnectors([prompt]).some((c) => c.slug === gallerySlug)) {
      continue;
    }
    const latestSession = box.sessions[0];
    if (latestSession?.state === "running") {
      waiting += 1;
      continue;
    }
    const res = await deps.db.$transaction((tx) =>
      releaseBox(
        {
          tx,
          outbox: deps.ports.outbox,
          jobs: deps.ports.jobs,
          notices: deps.ports.notices,
          clock: deps.ports.clock,
        },
        {
          organizationId,
          taskId: taskIdSchema.parse(box.taskId),
          boxId: boxIdSchema.parse(box.id),
          reason: "requested",
        },
      ),
    );
    if (res.ok && res.outcome !== "already") {
      released += 1;
    }
  }
  return { released, waiting };
};

/** Releases idle/ready/stopped boxes in projects whose connector access changed; leaves running turns until done (ADR 0065, F-175/c4). */
export const releaseBoxesForProjects = async (
  deps: ApiDeps,
  organizationId: OrganizationId,
  projectIds: readonly ProjectId[],
): Promise<{ readonly released: number; readonly waiting: number }> => {
  if (projectIds.length === 0) {
    return { released: 0, waiting: 0 };
  }
  const boxes = await deps.db.box.findMany({
    where: { organizationId, projectId: { in: [...projectIds] }, state: { in: [...HOLDING_BOX_STATES] } },
    select: {
      id: true,
      taskId: true,
      sessions: {
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { state: true },
      },
    },
    orderBy: { id: "asc" },
  });
  let released = 0;
  let waiting = 0;
  for (const box of boxes) {
    const latestSession = box.sessions[0];
    if (latestSession?.state === "running") {
      waiting += 1;
      continue;
    }
    const res = await deps.db.$transaction((tx) =>
      releaseBox(
        {
          tx,
          outbox: deps.ports.outbox,
          jobs: deps.ports.jobs,
          notices: deps.ports.notices,
          clock: deps.ports.clock,
        },
        {
          organizationId,
          taskId: taskIdSchema.parse(box.taskId),
          boxId: boxIdSchema.parse(box.id),
          reason: "requested",
        },
      ),
    );
    if (res.ok && res.outcome !== "already") {
      released += 1;
    }
  }
  return { released, waiting };
};

/** Selects a unique `LibraryItem` name for an organization (supporting multiple connections per gallery slug, F-173/c4). */
const pickUniqueItemName = async (
  db: DbOrTx,
  organizationId: OrganizationId,
  gallerySlug: GalleryConnectorSlug | null,
  label: string | null | undefined,
  remoteUrl: string,
): Promise<string> => {
  const existing = await db.libraryItem.findMany({
    where: { organizationId, kind: "mcp_server", removedAt: null },
    select: { name: true },
  });
  const existingNames = existing.map((row) => row.name);
  if (gallerySlug !== null) {
    return suggestConnectorItemName(gallerySlug, existingNames, label ?? undefined);
  }
  const hostSlug = (() => {
    try {
      return new URL(remoteUrl).hostname.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "mcp";
    } catch {
      return "mcp";
    }
  })();
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const cleanLabel = (label ?? hostSlug)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "") || "mcp";
  if (!taken.has(cleanLabel)) return cleanLabel;
  for (let n = 2; ; n += 1) {
    const tail = `-${String(n)}`;
    const candidate = `${cleanLabel.slice(0, 64 - tail.length).replace(/-+$/, "") || "mcp"}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
};

const connectorItemSelect = {
  id: true,
  kind: true,
  name: true,
  sourceKind: true,
  source: true,
  gallerySlug: true,
  projectScope: true,
  healthState: true,
  everyProfile: true,
  readOnly: true,
  writeEnabled: true,
  externalIdentity: true,
  toolListHash: true,
  pendingToolNames: true,
  pendingToolListHash: true,
  lastHealthCheckAt: true,
  lastErrorCode: true,
  installedByMemberId: true,
  installedAt: true,
  currentVersion: {
    select: {
      id: true,
      serverEntry: true,
      serverInputs: true,
      toolNames: true,
    },
  },
  projects: {
    select: { projectId: true },
    orderBy: { createdAt: "asc" },
  },
  profiles: {
    select: { profileId: true, attachedAt: true },
    orderBy: { attachedAt: "asc" },
  },
  oauthGrant: {
    select: {
      issuer: true,
      resource: true,
      scopesGranted: true,
      scopesNeeded: true,
      expiresAt: true,
      lastRefreshedAt: true,
      authorizedByMemberId: true,
      authorizedAt: true,
      clientRegistration: {
        select: {
          registrationMode: true,
        },
      },
    },
  },
} as const satisfies Prisma.LibraryItemSelect;

type ConnectorItemRow = Prisma.LibraryItemGetPayload<{ select: typeof connectorItemSelect }>;

const authModeOfRow = (row: ConnectorItemRow, remoteUrl: string | null): ConnectorAuthKind => {
  const sourceMeta = gallerySourceMetaSchema.safeParse(row.source);
  if (sourceMeta.success && sourceMeta.data.authMode !== undefined) {
    return sourceMeta.data.authMode;
  }
  if (row.oauthGrant !== null) return "oauth";
  const builtinKind = builtinKindFromRemoteUrl(remoteUrl);
  if (builtinKind === "google-docs") return "google_service_account";
  if (builtinKind === "notion-rest") return "notion_rest_token";
  if (row.sourceKind === "gallery") return "bearer_token";
  return "custom";
};

const loadConnectorViews = async (
  db: Db,
  scope: MemberScope,
  rows: readonly ConnectorItemRow[],
): Promise<readonly ConnectorView[]> => {
  const organizationId = scope.organizationId;
  const memberIds = [
    ...new Set(
      rows.flatMap((row) => [
        row.installedByMemberId,
        ...(row.oauthGrant === null ? [] : [row.oauthGrant.authorizedByMemberId]),
      ]),
    ),
  ];
  const [orgProjects, visibleProfiles, members] = await Promise.all([
    db.project.findMany({
      where: { organizationId },
      select: { id: true, organizationId: true, access: true, name: true },
    }),
    profilesForMember(db, scope, { projectId: null }),
    memberIds.length === 0
      ? Promise.resolve([])
      : db.member.findMany({
          where: { organizationId, id: { in: memberIds } },
          select: { id: true, user: { select: { name: true } } },
        }),
  ]);

  const projectInfos = orgProjects.map((project) => ({
    id: projectIdSchema.parse(project.id),
    organizationId: scope.organizationId,
    access: project.access,
    name: project.name,
  }));
  const allowedProjects = visibleProjects(scope, projectInfos);
  const projectNames = new Map<string, string>(allowedProjects.map((project) => [project.id, project.name]));
  const profileNames = new Map<string, string>(visibleProfiles.map((profile) => [profile.profileId, profile.name]));
  const memberNames = new Map<string, string | null>(members.map((member) => [member.id, member.user.name]));

  const isAdmin = scope.role === "admin";
  const views: ConnectorView[] = [];

  for (const row of rows) {
    // Non-admin members only see `all` connectors or `selected` connectors that include at least
    // one project they can open, and never see restricted project IDs they cannot open.
    const visibleItemProjects = row.projects.flatMap((link) => {
      const name = projectNames.get(link.projectId);
      return name === undefined ? [] : [{ projectId: projectIdSchema.parse(link.projectId), name }];
    });
    if (!isAdmin && row.projectScope === "selected" && visibleItemProjects.length === 0) {
      continue;
    }

    const entry = storedServerEntrySchema.safeParse(row.currentVersion?.serverEntry);
    const remoteUrl = entry.success ? entry.data.remoteUrl : null;
    const tools = storedToolNamesSchema.safeParse(row.currentVersion?.toolNames);
    const iconKey: GalleryConnectorSlug | null =
      row.gallerySlug !== null && isGalleryConnectorSlug(row.gallerySlug) ? row.gallerySlug : null;

    views.push({
      itemId: libraryItemIdSchema.parse(row.id),
      name: row.name,
      gallerySlug: row.gallerySlug,
      iconKey,
      sourceKind: row.sourceKind,
      remoteUrl,
      authMode: authModeOfRow(row, remoteUrl),
      healthState: row.healthState,
      projectScope: row.projectScope,
      projects: visibleItemProjects,
      everyProfile: row.everyProfile,
      profiles: row.profiles.flatMap((link) => {
        const name = profileNames.get(link.profileId);
        return name === undefined ? [] : [{ profileId: agentProfileIdSchema.parse(link.profileId), name, attachedAt: link.attachedAt.getTime() }];
      }),
      readOnly: row.readOnly,
      writeEnabled: row.writeEnabled,
      externalIdentity: parseExternalIdentity(row.externalIdentity),
      oauth:
        row.oauthGrant === null
          ? null
          : {
              issuer: row.oauthGrant.issuer,
              resource: row.oauthGrant.resource,
              registrationMode: row.oauthGrant.clientRegistration.registrationMode,
              scopesGranted: row.oauthGrant.scopesGranted,
              scopesNeeded: row.oauthGrant.scopesNeeded,
              expiresAt: row.oauthGrant.expiresAt?.getTime() ?? null,
              lastRefreshedAt: row.oauthGrant.lastRefreshedAt?.getTime() ?? null,
              authorizedBy: {
                memberId: memberIdSchema.parse(row.oauthGrant.authorizedByMemberId),
                name: memberNames.get(row.oauthGrant.authorizedByMemberId) ?? null,
              },
              authorizedAt: row.oauthGrant.authorizedAt.getTime(),
            },
      toolNames: tools.success ? tools.data : [],
      toolListHash: row.toolListHash,
      pendingToolDiff: parsePendingToolDiff(row.pendingToolNames),
      pendingToolListHash: row.pendingToolListHash,
      lastHealthCheckAt: row.lastHealthCheckAt?.getTime() ?? null,
      lastErrorCode: row.lastErrorCode,
      installedBy: {
        memberId: memberIdSchema.parse(row.installedByMemberId),
        name: memberNames.get(row.installedByMemberId) ?? null,
      },
      installedAt: row.installedAt.getTime(),
    });
  }

  return views;
};

/** Upserts an `OAuthClientRegistration` row per `(organizationId, issuer, registrationMode)` keeping any secret solely in `SecretStoreAdapter`. */
const upsertClientRegistration = async (
  deps: ApiDeps,
  input: {
    readonly organizationId: OrganizationId;
    readonly issuer: string;
    readonly clientId: string;
    readonly clientSecret: string | null;
    readonly registrationMode: DbEnum.OAuthClientRegistrationMode;
    readonly applicationType: DbEnum.OAuthApplicationType;
  },
): Promise<{ readonly id: string; readonly clientSecretRef: string | null }> => {
  const existing = await deps.db.oAuthClientRegistration.findUnique({
    where: {
      organizationId_issuer_registrationMode: {
        organizationId: input.organizationId,
        issuer: input.issuer,
        registrationMode: input.registrationMode,
      },
    },
    select: { id: true, clientSecretRef: true },
  });

  let nextSecretRef: string | null = existing?.clientSecretRef ?? null;
  if (input.clientSecret !== null && input.clientSecret !== "") {
    nextSecretRef = await storeSecretOrThrow(deps, input.organizationId, SECRET_PURPOSE_OAUTH_CLIENT, input.clientSecret);
  }

  if (existing !== null) {
    const updated = await deps.db.oAuthClientRegistration.update({
      where: { id: existing.id },
      data: {
        clientId: input.clientId,
        clientSecretRef: nextSecretRef,
        applicationType: input.applicationType,
      },
      select: { id: true, clientSecretRef: true },
    });
    if (existing.clientSecretRef !== null && existing.clientSecretRef !== nextSecretRef) {
      await deleteSecretBestEffort(deps, input.organizationId, existing.clientSecretRef);
    }
    return updated;
  }

  return deps.db.oAuthClientRegistration.create({
    data: {
      organizationId: input.organizationId,
      issuer: input.issuer,
      clientId: input.clientId,
      clientSecretRef: nextSecretRef,
      registrationMode: input.registrationMode,
      applicationType: input.applicationType,
    },
    select: { id: true, clientSecretRef: true },
  });
};

// ---------- input schemas ----------

const projectScopeInput = {
  projectScope: z.enum(["all", "selected"]).default("all"),
  projectIds: z.array(projectIdSchema).max(200).default([]),
};

const startOAuthInput = z.strictObject({
  gallerySlug: galleryConnectorSlugSchema.optional(),
  itemId: libraryItemIdSchema.optional(),
  remoteUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
  regionId: z.string().min(1).max(64).optional(),
  urlOptionId: z.string().min(1).max(64).optional(),
  urlParams: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
  label: z.string().max(120).optional(),
  ...projectScopeInput,
  writeEnabled: z.boolean().optional(),
  clientId: z.string().min(1).max(512).optional(),
  clientSecret: z.string().min(1).max(4096).optional(),
  googleMode: z.enum(["builtin", "hosted"]).optional(),
});

const completeOAuthInput = z.strictObject({
  code: z.string().min(1).max(4096),
  state: z.string().min(1).max(1024),
  iss: z.string().max(2048).optional(),
});

const connectBearerInput = z.strictObject({
  gallerySlug: galleryConnectorSlugSchema.optional(),
  remoteUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
  regionId: z.string().min(1).max(64).optional(),
  urlOptionId: z.string().min(1).max(64).optional(),
  urlParams: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
  label: z.string().max(120).optional(),
  token: z.string().min(1).max(8192),
  headerName: z.string().min(1).max(128).optional(),
  headerPrefix: z.string().max(64).optional(),
  ...projectScopeInput,
  writeEnabled: z.boolean().optional(),
});

const connectNotionRestInput = z.strictObject({
  label: z.string().max(120).optional(),
  token: z.string().min(1).max(8192),
  ...projectScopeInput,
  writeEnabled: z.boolean().default(false),
});

const connectGoogleServiceAccountInput = z.strictObject({
  label: z.string().max(120).optional(),
  serviceAccountJson: z.string().min(1).max(65_536),
  ...projectScopeInput,
  writeEnabled: z.boolean().default(false),
});

const itemInput = z.strictObject({ itemId: libraryItemIdSchema });

const setProjectsInput = z.strictObject({
  itemId: libraryItemIdSchema,
  projectScope: z.enum(["all", "selected"]),
  projectIds: z.array(projectIdSchema).max(200).default([]),
});

const setWriteEnabledInput = z.strictObject({
  itemId: libraryItemIdSchema,
  writeEnabled: z.boolean(),
});

// ---------- router ----------

export const connectorsRouter = router({
  /** Curated catalog of the 24 remote MCP connectors with local `iconKey`, auth modes, CIMD status and callback URL (F-173/c1). */
  catalog: memberProcedure.query(async ({ ctx }) => {
    const publicUrl = ctx.deps.settings.publicUrl;
    const rows = await ctx.deps.db.libraryItem.findMany({
      where: { organizationId: ctx.scope.organizationId, kind: "mcp_server", removedAt: null, gallerySlug: { not: null } },
      select: connectorItemSelect,
    });
    const visible = await loadConnectorViews(ctx.deps.db, ctx.scope, rows);
    const counts = new Map<string, number>();
    for (const view of visible) {
      if (view.gallerySlug !== null) {
        counts.set(view.gallerySlug, (counts.get(view.gallerySlug) ?? 0) + 1);
      }
    }
    const connectors: readonly GalleryConnectorCatalogEntry[] = CONNECTOR_GALLERY.map((entry) => ({
      ...entry,
      connectedCount: counts.get(entry.slug) ?? 0,
    }));
    return {
      cimdAvailable: isPublicHttpsOrigin(publicUrl),
      cimdUrl: cimdClientIdFor(publicUrl),
      callbackUrl: oauthCallbackUrlFor(publicUrl),
      connectors,
    };
  }),

  /** Installed MCP connectors visible to the member, with health, project scope, identity and tool diff — never secrets (F-173, F-175/c5). */
  list: memberProcedure.query(async ({ ctx }) => {
    const rows = await ctx.deps.db.libraryItem.findMany({
      where: { organizationId: ctx.scope.organizationId, kind: "mcp_server", removedAt: null },
      orderBy: [{ installedAt: "asc" }, { id: "asc" }],
      select: connectorItemSelect,
    });
    return loadConnectorViews(ctx.deps.db, ctx.scope, rows);
  }),

  /** One installed connector's full view for a member who can access it (F-175/c5). */
  get: memberProcedure.input(itemInput).query(async ({ ctx, input }) => {
    const row = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId: ctx.scope.organizationId, kind: "mcp_server", removedAt: null },
      select: connectorItemSelect,
    });
    if (row === null) {
      throw notFound("connector");
    }
    const [view] = await loadConnectorViews(ctx.deps.db, ctx.scope, [row]);
    if (view === undefined) {
      throw notFound("connector");
    }
    return { ...view, canManage: ctx.scope.role === "admin" };
  }),

  /**
   * Starts OAuth 2.1 Authorization Code + PKCE (`S256`) for a gallery or custom MCP connector
   * (or re-authorizes an existing one). Runs the Q402 registration waterfall (pre-registered ->
   * public HTTPS CIMD -> DCR persisted per issuer -> manual credentials prompt) (F-174/c3, c4, F-177/c1).
   */
  startOAuth: adminProcedure.input(startOAuthInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const publicUrl = ctx.deps.settings.publicUrl;
    const callbackUrl = oauthCallbackUrlFor(publicUrl);
    const outbound = outboundOf(ctx.deps);

    const existingItem =
      input.itemId === undefined
        ? null
        : await ctx.deps.db.libraryItem.findFirst({
            where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
            select: {
              id: true,
              name: true,
              gallerySlug: true,
              projectScope: true,
              writeEnabled: true,
              currentVersion: { select: { serverEntry: true } },
              projects: { select: { projectId: true } },
              oauthGrant: { select: { scopesGranted: true, scopesNeeded: true, issuer: true, resource: true } },
            },
          });
    if (input.itemId !== undefined && existingItem === null) {
      throw notFound("connector");
    }

    const gallerySlug: GalleryConnectorSlug | null =
      input.gallerySlug ??
      (existingItem?.gallerySlug !== null && existingItem?.gallerySlug !== undefined && isGalleryConnectorSlug(existingItem.gallerySlug)
        ? existingItem.gallerySlug
        : null);
    const galleryEntry = gallerySlug === null ? null : galleryConnectorBySlug(gallerySlug);

    const projectScope: ConnectorProjectScope = existingItem !== null ? existingItem.projectScope : input.projectScope;
    const projectIds =
      existingItem !== null
        ? existingItem.projects.map((p) => projectIdSchema.parse(p.projectId))
        : await validateOrgProjects(ctx.deps.db, organizationId, projectScope, input.projectIds);
    const writeEnabled = input.writeEnabled ?? existingItem?.writeEnabled ?? (galleryEntry?.defaultReadOnly === true ? false : false);

    // Branch A: Google Docs 3LO Web OAuth for core's built-in `google-docs` MCP surface (F-177/c1).
    const existingRemoteEntry = storedServerEntrySchema.safeParse(existingItem?.currentVersion?.serverEntry);
    const existingIsGoogleBuiltin = existingRemoteEntry.success && builtinKindFromRemoteUrl(existingRemoteEntry.data.remoteUrl) === "google-docs";
    const useGoogleBuiltin =
      (gallerySlug === "google-docs" && input.googleMode !== "hosted" && input.remoteUrl === undefined) ||
      existingIsGoogleBuiltin;

    if (useGoogleBuiltin) {
      const endpoints = resolveGoogleEndpoints(ctx.deps.settings.connectors.googleApiUrl);
      const issuer = new URL(endpoints.authUrl).origin;
      const persistedPrereg = await ctx.deps.db.oAuthClientRegistration.findUnique({
        where: {
          organizationId_issuer_registrationMode: {
            organizationId,
            issuer,
            registrationMode: "preregistered",
          },
        },
        select: { id: true, clientId: true, clientSecretRef: true },
      });

      const resolvedClientId = nonEmptyTrimmed(input.clientId) ?? persistedPrereg?.clientId ?? null;
      if (resolvedClientId === null) {
        return {
          kind: "needs_manual_credentials" as const,
          reason: "preregistered-required" as const,
          callbackUrl,
          issuer,
        };
      }

      const registration = await upsertClientRegistration(ctx.deps, {
        organizationId,
        issuer,
        clientId: resolvedClientId,
        clientSecret: input.clientSecret ?? null,
        registrationMode: "preregistered",
        applicationType: isLoopbackOrigin(callbackUrl) ? "native" : "web",
      });

      const pkce = generatePkceS256();
      const statePair = generateOAuthState();
      const verifierRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_VERIFIER, pkce.codeVerifier);
      const baseScopes = googleDocsScopes(writeEnabled);
      const scopesRequested = mergeOAuthScopes(
        mergeOAuthScopes(existingItem?.oauthGrant?.scopesGranted ?? [], existingItem?.oauthGrant?.scopesNeeded ?? []),
        baseScopes,
      );

      const extraScopes = mergeOAuthScopes(
        existingItem?.oauthGrant?.scopesGranted ?? [],
        existingItem?.oauthGrant?.scopesNeeded ?? [],
      ).filter((scope) => !baseScopes.includes(scope));

      const authorizeUrl = buildGoogleWebOAuthAuthorizeUrl({
        clientId: resolvedClientId,
        redirectUri: callbackUrl,
        codeChallenge: pkce.codeChallenge,
        state: statePair.state,
        writeEnabled,
        ...(extraScopes.length === 0 ? {} : { extraScopes }),
        apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
      });

      const pendingConfig: PendingOAuthConfig = {
        mode: "google-builtin",
        gallerySlug: "google-docs",
        label: nonEmptyTrimmed(input.label) ?? existingItem?.name ?? null,
        remoteUrl: builtinRemoteUrlFor("google-docs"),
        projectScope,
        projectIds: [...projectIds],
        writeEnabled,
        authorizationEndpoint: endpoints.authUrl,
        tokenEndpoint: endpoints.tokenUrl,
        revocationEndpoint: endpoints.revokeUrl,
        clientRegistrationId: registration.id,
        issuerParamRequired: true,
      };

      await ctx.deps.db.oAuthAttempt.create({
        data: {
          organizationId,
          itemId: existingItem?.id ?? null,
          memberId: ctx.scope.memberId,
          stateHash: statePair.stateHash,
          codeVerifierSecretRef: verifierRef,
          issuer,
          resource: builtinRemoteUrlFor("google-docs"),
          redirectUri: callbackUrl,
          scopesRequested: [...scopesRequested],
          pendingConfig,
          expiresAt: new Date(ctx.deps.ports.clock.now() + OAUTH_ATTEMPT_TTL_MS),
        },
      });

      ctx.deps.logger.info("connectors.oauth.started", {
        organizationId,
        gallerySlug: "google-docs",
        registrationMode: "preregistered",
        reauth: existingItem !== null,
      });

      return {
        kind: "authorize" as const,
        authorizeUrl,
        registrationMode: "preregistered" as const,
        callbackUrl,
        issuer,
      };
    }

    // Branch B: Remote MCP OAuth 2.1 discovery (RFC 9728 -> RFC 8414 §3.1 / OIDC -> Q402 waterfall).
    let effectiveUrl: string | null = input.remoteUrl ?? null;
    if (effectiveUrl === null && existingRemoteEntry.success) {
      effectiveUrl = existingRemoteEntry.data.remoteUrl;
    }
    if (effectiveUrl === null && galleryEntry !== null) {
      if (galleryEntry.slug === "notion" && ctx.deps.settings.connectors.notionApiUrl !== null) {
        effectiveUrl = resolveNotionEndpoints(ctx.deps.settings.connectors.notionApiUrl).mcpUrl;
      } else if (galleryEntry.slug === "google-docs" && ctx.deps.settings.connectors.googleApiUrl !== null) {
        effectiveUrl = `${ctx.deps.settings.connectors.googleApiUrl}/mcp/v1self`;
      } else {
        effectiveUrl = resolveGalleryConnectorUrl(galleryEntry, {
          ...(input.regionId === undefined ? {} : { regionId: input.regionId }),
          ...(input.urlOptionId === undefined ? {} : { urlOptionId: input.urlOptionId }),
          ...(input.urlParams === undefined ? {} : { params: input.urlParams }),
        });
      }
    }
    if (effectiveUrl === null) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a connector from the gallery or provide an MCP server URL" });
    }

    const probe = await probeMcpOAuthRequirement(outbound, effectiveUrl);
    if (probe.kind === "unavailable") {
      throw new TRPCError({ code: "BAD_GATEWAY", message: "The MCP server could not be reached for OAuth discovery" });
    }
    if (probe.kind !== "oauth") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This MCP server did not advertise OAuth Protected Resource Metadata (RFC 9728)" });
    }

    const issuer = probe.prm.authorization_servers[0];
    if (issuer === undefined) {
      throw new TRPCError({ code: "BAD_GATEWAY", message: "The MCP server's Protected Resource Metadata listed no authorization server" });
    }

    const asResult = await discoverAuthorizationServerMetadata(outbound, issuer);
    if (!asResult.ok) {
      switch (asResult.kind) {
        case "pkce-s256-unsupported":
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This authorization server does not advertise PKCE S256 support, which ostra requires" });
        case "issuer-mismatch":
          throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Authorization server metadata issuer did not match the advertised issuer" });
        case "unavailable":
        case "not-found":
        case "invalid":
          throw new TRPCError({ code: "BAD_GATEWAY", message: "Could not read valid OAuth Authorization Server metadata" });
        default:
          return asResult satisfies never;
      }
    }

    const existingRegs = await ctx.deps.db.oAuthClientRegistration.findMany({
      where: { organizationId, issuer: asResult.metadata.issuer },
      select: { id: true, registrationMode: true, clientId: true, clientSecretRef: true },
    });
    const persistedPrereg = existingRegs.find((reg) => reg.registrationMode === "preregistered") ?? null;
    const persistedDcr = existingRegs.find((reg) => reg.registrationMode === "dcr") ?? null;

    const preregisteredInput =
      input.clientId !== undefined
        ? { clientId: input.clientId, clientSecret: input.clientSecret ?? null }
        : persistedPrereg !== null
          ? {
              clientId: persistedPrereg.clientId,
              clientSecret: await readSecretOrNull(ctx.deps, organizationId, persistedPrereg.clientSecretRef),
            }
          : null;

    const existingDcrInput =
      persistedDcr !== null
        ? {
            clientId: persistedDcr.clientId,
            clientSecret: await readSecretOrNull(ctx.deps, organizationId, persistedDcr.clientSecretRef),
          }
        : null;

    const selected = await selectClientRegistration(outbound, {
      asMetadata: asResult.metadata,
      publicUrl,
      redirectUri: callbackUrl,
      preregistered: preregisteredInput,
      existingDcr: existingDcrInput,
    });

    if (!selected.ok) {
      if (selected.kind === "manual-required") {
        return {
          kind: "needs_manual_credentials" as const,
          reason: selected.reason,
          callbackUrl: selected.callbackUrl,
          issuer: selected.issuer,
        };
      }
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Could not register an OAuth client with this authorization server" });
    }

    const registration = await upsertClientRegistration(ctx.deps, {
      organizationId,
      issuer: asResult.metadata.issuer,
      clientId: selected.clientId,
      clientSecret: selected.clientSecret,
      registrationMode: selected.mode,
      applicationType: selected.applicationType,
    });

    const pkce = generatePkceS256();
    const statePair = generateOAuthState();
    const verifierRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_VERIFIER, pkce.codeVerifier);

    const galleryScopes =
      galleryEntry?.oauthHints === undefined
        ? []
        : writeEnabled
          ? mergeOAuthScopes(galleryEntry.oauthHints.defaultScopes ?? [], galleryEntry.oauthHints.writeScopes ?? [])
          : (galleryEntry.oauthHints.defaultScopes ?? []);

    const scopesRequested = selectInitialScopes({
      challengeScopes: probe.challengeScopes,
      ...(probe.prm.scopes_supported === undefined ? {} : { prmScopes: probe.prm.scopes_supported }),
      ...(asResult.metadata.scopes_supported === undefined ? {} : { asScopes: asResult.metadata.scopes_supported }),
      extraScopes: mergeOAuthScopes(
        mergeOAuthScopes(existingItem?.oauthGrant?.scopesGranted ?? [], existingItem?.oauthGrant?.scopesNeeded ?? []),
        galleryScopes,
      ),
    });

    const resource = canonicalizeMcpResource(probe.prm.resource);
    const authorizeUrl = buildOAuthAuthorizeUrl({
      authorizationEndpoint: asResult.metadata.authorization_endpoint,
      clientId: selected.clientId,
      redirectUri: selected.redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: statePair.state,
      resource,
      scopes: scopesRequested,
    });

    const pendingConfig: PendingOAuthConfig = {
      mode: "mcp",
      gallerySlug,
      label: nonEmptyTrimmed(input.label) ?? existingItem?.name ?? null,
      remoteUrl: effectiveUrl,
      projectScope,
      projectIds: [...projectIds],
      writeEnabled,
      authorizationEndpoint: asResult.metadata.authorization_endpoint,
      tokenEndpoint: asResult.metadata.token_endpoint,
      revocationEndpoint: asResult.metadata.revocation_endpoint ?? null,
      clientRegistrationId: registration.id,
      issuerParamRequired: asResult.metadata.authorization_response_iss_parameter_supported !== false,
    };

    await ctx.deps.db.oAuthAttempt.create({
      data: {
        organizationId,
        itemId: existingItem?.id ?? null,
        memberId: ctx.scope.memberId,
        stateHash: statePair.stateHash,
        codeVerifierSecretRef: verifierRef,
        issuer: asResult.metadata.issuer,
        resource,
        redirectUri: selected.redirectUri,
        scopesRequested: [...scopesRequested],
        pendingConfig,
        expiresAt: new Date(ctx.deps.ports.clock.now() + OAUTH_ATTEMPT_TTL_MS),
      },
    });

    ctx.deps.logger.info("connectors.oauth.started", {
      organizationId,
      gallerySlug: gallerySlug ?? "custom",
      registrationMode: selected.mode,
      reauth: existingItem !== null,
    });

    return {
      kind: "authorize" as const,
      authorizeUrl,
      registrationMode: selected.mode,
      callbackUrl: selected.redirectUri,
      issuer: asResult.metadata.issuer,
    };
  }),

  /**
   * Completes an OAuth 2.1 authorization callback: checks single-use state + strict RFC 9207 `iss`,
   * exchanges the authorization code with PKCE `code_verifier` + RFC 8707 `resource`, verifies
   * tools/identity, stores tokens solely in `SecretStoreAdapter`, and audits (F-174/c4, F-176/c3, F-177/c1).
   */
  completeOAuth: adminProcedure.input(completeOAuthInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const nowMs = ctx.deps.ports.clock.now();
    const now = new Date(nowMs);
    const stateHash = hashOAuthState(input.state);

    const attempt = await ctx.deps.db.oAuthAttempt.findUnique({
      where: { stateHash },
      select: {
        id: true,
        organizationId: true,
        itemId: true,
        memberId: true,
        stateHash: true,
        codeVerifierSecretRef: true,
        issuer: true,
        resource: true,
        redirectUri: true,
        scopesRequested: true,
        pendingConfig: true,
        expiresAt: true,
        consumedAt: true,
      },
    });

    if (attempt?.organizationId !== organizationId || attempt.memberId !== ctx.scope.memberId) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "That sign-in attempt was not found or belongs to another session. Start connecting again." });
    }
    if (attempt.consumedAt !== null) {
      throw new TRPCError({ code: "CONFLICT", message: "That sign-in callback was already used. Start connecting again if needed." });
    }
    if (attempt.expiresAt.getTime() <= nowMs) {
      await deleteSecretBestEffort(ctx.deps, organizationId, attempt.codeVerifierSecretRef);
      throw new TRPCError({ code: "BAD_REQUEST", message: "That sign-in attempt expired. Start connecting again." });
    }

    const parsedConfig = pendingOAuthConfigSchema.safeParse(attempt.pendingConfig);
    if (!parsedConfig.success) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Stored sign-in configuration could not be read" });
    }
    const config = parsedConfig.data;

    // Validate callback state and exact RFC 9207 `iss` BEFORE consuming or exchanging the code.
    const validated = validateOAuthCallback({
      params: {
        code: input.code,
        state: input.state,
        ...(input.iss === undefined ? {} : { iss: input.iss }),
      },
      expectedStateHash: attempt.stateHash,
      expectedIssuer: attempt.issuer,
      issuerParamRequired: config.issuerParamRequired,
    });
    if (!validated.ok) {
      if (validated.kind === "issuer-mismatch" || validated.kind === "issuer-missing") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The authorization server issuer did not match. Sign-in was refused for security." });
      }
      throw new TRPCError({ code: "BAD_REQUEST", message: "The sign-in callback parameters were invalid. Start connecting again." });
    }

    // Atomically mark attempt consumed so replayed callbacks are always rejected.
    const claimed = await ctx.deps.db.oAuthAttempt.updateMany({
      where: { id: attempt.id, consumedAt: null },
      data: { consumedAt: now },
    });
    if (claimed.count !== 1) {
      throw new TRPCError({ code: "CONFLICT", message: "That sign-in callback was already used." });
    }

    const codeVerifier = await readSecretOrNull(ctx.deps, organizationId, attempt.codeVerifierSecretRef);
    await deleteSecretBestEffort(ctx.deps, organizationId, attempt.codeVerifierSecretRef);
    if (codeVerifier === null) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "The sign-in verifier is no longer available. Start connecting again." });
    }

    const registration = await ctx.deps.db.oAuthClientRegistration.findFirst({
      where: { id: config.clientRegistrationId, organizationId },
      select: { id: true, clientId: true, clientSecretRef: true, registrationMode: true },
    });
    if (registration === null) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The OAuth client registration for this attempt is missing. Start connecting again." });
    }
    const clientSecret = await readSecretOrNull(ctx.deps, organizationId, registration.clientSecretRef);
    const outbound = outboundOf(ctx.deps);

    const tokenResult =
      config.mode === "google-builtin"
        ? await exchangeGoogleOAuthCode(outbound, {
            code: validated.code,
            redirectUri: attempt.redirectUri,
            codeVerifier,
            clientId: registration.clientId,
            clientSecret: clientSecret ?? "",
            apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
          })
        : await exchangeAuthorizationCode(outbound, {
            tokenEndpoint: config.tokenEndpoint,
            code: validated.code,
            redirectUri: attempt.redirectUri,
            codeVerifier,
            clientId: registration.clientId,
            clientSecret,
            resource: attempt.resource,
            nowMs,
          });

    if (!tokenResult.ok) {
      ctx.deps.logger.warn("connectors.oauth.exchange_failed", {
        organizationId,
        gallerySlug: config.gallerySlug ?? "custom",
        kind: tokenResult.kind,
      });
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Exchanging the sign-in code for tokens failed. Try connecting again." });
    }

    // Verify access, collect tool descriptors + canonical hash, and extract safe identity.
    let toolNames: readonly string[] = [];
    let toolListHash: string | null = null;
    let externalIdentity: ConnectorExternalIdentity | null = null;

    if (config.mode === "google-builtin") {
      const check = await searchGoogleDocs(outbound, tokenResult.accessToken, {
        pageSize: 1,
        apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
      });
      if (!check.ok) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: "Signed in to Google, but verifying Drive access failed. Check enabled APIs and scopes." });
      }
      const descriptors = builtinConnectorToolDescriptors("google-docs", config.writeEnabled);
      toolNames = descriptors.map((t) => t.name);
      toolListHash = computeToolListHash(descriptors);
      const googleIdentity = await resolveGoogleOAuthAccountIdentity(
        outbound,
        tokenResult.accessToken,
        tokenResult.extraFields,
        ctx.deps.settings.connectors.googleApiUrl,
      );
      externalIdentity = {
        workspaceId: null,
        workspaceName: null,
        botId: null,
        botName: null,
        accountLabel: googleIdentity.accountEmail ?? "Google Workspace OAuth",
        ...(googleIdentity.accountEmail === null ? {} : { accountEmail: googleIdentity.accountEmail }),
        ...(googleIdentity.workspaceDomain === null ? {} : { workspaceDomain: googleIdentity.workspaceDomain }),
        serviceAccountEmail: null,
        projectId: null,
      };
    } else {
      const fetched = await fetchMcpToolDescriptors(outbound, config.remoteUrl, {
        Authorization: `Bearer ${tokenResult.accessToken}`,
      });
      if (fetched.kind === "tools") {
        toolNames = fetched.names;
        toolListHash = computeToolListHash(fetched.tools);
      } else {
        throw new TRPCError({ code: "BAD_GATEWAY", message: "Authorized with OAuth, but listing tools from the MCP server failed" });
      }

      if (config.gallerySlug === "notion") {
        const fromExchange = parseNotionOAuthIdentity(tokenResult.extraFields);
        const fromSelf =
          fromExchange !== null
            ? null
            : await notionMcpGetSelf(outbound, tokenResult.accessToken, {
                apiBaseUrlOverride: ctx.deps.settings.connectors.notionApiUrl,
              });
        const notionId = fromExchange ?? (fromSelf?.ok === true ? fromSelf.data : null);
        if (notionId !== null) {
          externalIdentity = {
            workspaceId: notionId.workspaceId,
            workspaceName: notionId.workspaceName,
            botId: notionId.botId,
            botName: notionId.botName,
            accountLabel: notionId.workspaceName ?? notionId.botName,
            serviceAccountEmail: null,
            projectId: null,
          };
        }
      }
    }

    // Store tokens strictly in SecretStoreAdapter.
    const accessTokenRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_ACCESS, tokenResult.accessToken);
    let refreshTokenRef: SecretRef | null = null;
    if (tokenResult.refreshToken !== null) {
      try {
        refreshTokenRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_REFRESH, tokenResult.refreshToken);
      } catch (err) {
        await deleteSecretBestEffort(ctx.deps, organizationId, accessTokenRef);
        throw err;
      }
    }

    const scopesGranted = tokenResult.scopes.length > 0 ? tokenResult.scopes : attempt.scopesRequested;
    const expiresAt = tokenResult.expiresAtMs === null ? null : new Date(tokenResult.expiresAtMs);

    const oldSecretRefs: string[] = [];
    let saved: { readonly itemId: LibraryItemId; readonly name: string };
    try {
      saved = await ctx.deps.db.$transaction(async (tx) => {
      let itemId: string;
      let itemName: string;
      const isNew = attempt.itemId === null;

      if (attempt.itemId !== null) {
        const existing = await tx.libraryItem.findFirst({
          where: { id: attempt.itemId, organizationId, removedAt: null },
          select: {
            id: true,
            name: true,
            currentVersionId: true,
            oauthGrant: { select: { id: true, accessTokenSecretRef: true, refreshTokenSecretRef: true } },
          },
        });
        if (existing === null) {
          throw notFound("connector");
        }
        itemId = existing.id;
        itemName = existing.name;
        if (existing.oauthGrant !== null) {
          oldSecretRefs.push(existing.oauthGrant.accessTokenSecretRef);
          if (existing.oauthGrant.refreshTokenSecretRef !== null) {
            oldSecretRefs.push(existing.oauthGrant.refreshTokenSecretRef);
          }
        }
        await tx.libraryItem.update({
          where: { id: itemId },
          data: {
            healthState: "active",
            toolListHash,
            pendingToolNames: Prisma.DbNull,
            pendingToolListHash: null,
            lastHealthCheckAt: now,
            lastErrorCode: null,
            ...(externalIdentity === null ? {} : { externalIdentity: toExternalIdentityJson(externalIdentity) }),
          },
        });
        if (existing.currentVersionId !== null) {
          await tx.libraryItemVersion.update({
            where: { id: existing.currentVersionId },
            data: { toolNames: [...toolNames], needsOAuth: false },
          });
        }
      } else {
        const gallery = config.gallerySlug === null ? null : galleryConnectorBySlug(config.gallerySlug);
        itemName = await pickUniqueItemName(tx, organizationId, config.gallerySlug, config.label, config.remoteUrl);
        const createdItem = await tx.libraryItem.create({
          data: {
            organizationId,
            kind: "mcp_server",
            name: itemName,
            sourceKind: config.gallerySlug !== null ? "gallery" : "registry",
            source:
              config.gallerySlug !== null
                ? { kind: "gallery", slug: config.gallerySlug, authMode: "oauth", url: config.remoteUrl }
                : { kind: "gallery", authMode: "oauth", url: config.remoteUrl },
            gallerySlug: config.gallerySlug,
            projectScope: config.projectScope,
            everyProfile: true,
            healthState: "active",
            readOnly: !config.writeEnabled,
            writeEnabled: config.writeEnabled,
            externalIdentity: externalIdentity === null ? Prisma.DbNull : toExternalIdentityJson(externalIdentity),
            toolListHash,
            lastHealthCheckAt: now,
            installedByMemberId: ctx.scope.memberId,
            installedAt: now,
          },
          select: { id: true },
        });
        itemId = createdItem.id;

        const version = await tx.libraryItemVersion.create({
          data: {
            organizationId,
            itemId,
            number: 1,
            state: "current",
            serverEntry: {
              transport: "streamable-http",
              remoteUrl: config.remoteUrl,
              description: gallery?.summary ?? null,
              variables: [],
              headers: [],
              fixedHeaders: {},
            },
            serverInputs: { variables: {}, headers: {} },
            toolNames: [...toolNames],
            needsOAuth: false,
            fetchedAt: now,
            decidedByMemberId: ctx.scope.memberId,
            decidedAt: now,
          },
          select: { id: true },
        });
        await tx.libraryItem.update({ where: { id: itemId }, data: { currentVersionId: version.id } });

        if (config.projectScope === "selected" && config.projectIds.length > 0) {
          await tx.libraryItemProject.createMany({
            data: config.projectIds.map((projectId) => ({
              organizationId,
              itemId,
              projectId,
              addedByMemberId: ctx.scope.memberId,
            })),
          });
        }
      }

      await tx.oAuthGrant.upsert({
        where: { itemId },
        create: {
          organizationId,
          itemId,
          issuer: attempt.issuer,
          resource: attempt.resource,
          authorizationEndpoint: config.authorizationEndpoint,
          tokenEndpoint: config.tokenEndpoint,
          revocationEndpoint: config.revocationEndpoint,
          clientRegistrationId: registration.id,
          accessTokenSecretRef: accessTokenRef,
          refreshTokenSecretRef: refreshTokenRef,
          scopesGranted: [...scopesGranted],
          scopesNeeded: [],
          expiresAt,
          authorizedByMemberId: ctx.scope.memberId,
          authorizedAt: now,
          lastRefreshedAt: now,
        },
        update: {
          issuer: attempt.issuer,
          resource: attempt.resource,
          authorizationEndpoint: config.authorizationEndpoint,
          tokenEndpoint: config.tokenEndpoint,
          revocationEndpoint: config.revocationEndpoint,
          clientRegistrationId: registration.id,
          accessTokenSecretRef: accessTokenRef,
          refreshTokenSecretRef: refreshTokenRef,
          scopesGranted: [...scopesGranted],
          scopesNeeded: [],
          expiresAt,
          authorizedByMemberId: ctx.scope.memberId,
          authorizedAt: now,
          lastRefreshedAt: now,
        },
      });

      const brandedItemId = libraryItemIdSchema.parse(itemId);
      if (isNew) {
        await ctx.deps.ports.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: { kind: "member", id: ctx.scope.memberId },
          action: connectorAuditActions.connected,
          entity: "library-item",
          entityId: brandedItemId,
          data: {
            gallerySlug: config.gallerySlug ?? "custom",
            authMode: "oauth",
            projectScope: config.projectScope,
            projectCount: config.projectIds.length,
            writeEnabled: config.writeEnabled,
          },
        });
      }
      await ctx.deps.ports.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: connectorAuditActions.oauthGranted,
        entity: "library-item",
        entityId: brandedItemId,
        data: {
          registrationMode: registration.registrationMode,
          scopeCount: scopesGranted.length,
          hasRefreshToken: refreshTokenRef !== null,
        },
      });
      await ctx.deps.ports.notices.emitInTx(tx, {
        organizationId,
        projectId: null,
        entity: "organization",
        entityId: organizationId,
      });

      return { itemId: brandedItemId, name: itemName };
    });
    } catch (err) {
      await deleteSecretBestEffort(ctx.deps, organizationId, accessTokenRef);
      await deleteSecretBestEffort(ctx.deps, organizationId, refreshTokenRef);
      throw err;
    }

    for (const oldRef of oldSecretRefs) {
      await deleteSecretBestEffort(ctx.deps, organizationId, oldRef);
    }

    await releaseIdleBoxesReferencingConnector(
      ctx.deps,
      organizationId,
      config.gallerySlug,
      config.projectScope,
      config.projectIds.map((id) => projectIdSchema.parse(id)),
    );

    ctx.deps.logger.info("connectors.oauth.completed", {
      organizationId,
      itemId: saved.itemId,
      gallerySlug: config.gallerySlug ?? "custom",
    });

    return { itemId: saved.itemId, name: saved.name, healthState: "active" as const };
  }),

  /** Connects a remote MCP server with a static Bearer token (e.g. Notion Business/Enterprise MCP token, F-176/c2, c3). */
  connectBearer: adminProcedure.input(connectBearerInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const now = new Date(ctx.deps.ports.clock.now());
    const gallery = input.gallerySlug === undefined ? null : galleryConnectorBySlug(input.gallerySlug);
    const projectIds = await validateOrgProjects(ctx.deps.db, organizationId, input.projectScope, input.projectIds);

    let effectiveUrl = input.remoteUrl ?? null;
    if (effectiveUrl === null && gallery !== null) {
      if (gallery.slug === "notion" && ctx.deps.settings.connectors.notionApiUrl !== null) {
        effectiveUrl = resolveNotionEndpoints(ctx.deps.settings.connectors.notionApiUrl).mcpUrl;
      } else {
        effectiveUrl = resolveGalleryConnectorUrl(gallery, {
          ...(input.regionId === undefined ? {} : { regionId: input.regionId }),
          ...(input.urlOptionId === undefined ? {} : { urlOptionId: input.urlOptionId }),
          ...(input.urlParams === undefined ? {} : { params: input.urlParams }),
        });
      }
    }
    if (effectiveUrl === null) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a gallery connector or provide an MCP server URL" });
    }

    const headerName = input.headerName ?? gallery?.bearerHeader?.name ?? "Authorization";
    const headerPrefix = input.headerPrefix ?? gallery?.bearerHeader?.prefix ?? "Bearer ";
    const headerValue = `${headerPrefix}${input.token}`;
    const outbound = outboundOf(ctx.deps);
    const fetched = await fetchMcpToolDescriptors(outbound, effectiveUrl, { [headerName]: headerValue });
    if (fetched.kind === "unauthorized" || fetched.kind === "forbidden") {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The MCP server refused that token. Check that it is active and has the required permissions." });
    }
    if (fetched.kind !== "tools") {
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Could not reach the MCP server to verify the token" });
    }

    let externalIdentity: ConnectorExternalIdentity | null = null;
    if (input.gallerySlug === "notion") {
      const self = await notionMcpGetSelf(outbound, input.token, {
        apiBaseUrlOverride: ctx.deps.settings.connectors.notionApiUrl,
      });
      if (self.ok) {
        externalIdentity = {
          workspaceId: self.data.workspaceId,
          workspaceName: self.data.workspaceName,
          botId: self.data.botId,
          botName: self.data.botName,
          accountLabel: self.data.workspaceName ?? self.data.botName,
          serviceAccountEmail: null,
          projectId: null,
        };
      }
    }

    const secretRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_BEARER, headerValue);
    const writeEnabled = input.writeEnabled ?? false;
    const toolListHash = computeToolListHash(fetched.tools);

    let created: { readonly itemId: LibraryItemId; readonly name: string };
    try {
      created = await ctx.deps.db.$transaction(async (tx) => {
        const itemName = await pickUniqueItemName(tx, organizationId, input.gallerySlug ?? null, input.label, effectiveUrl);
        const item = await tx.libraryItem.create({
          data: {
            organizationId,
            kind: "mcp_server",
            name: itemName,
            sourceKind: input.gallerySlug !== undefined ? "gallery" : "registry",
            source: { kind: "gallery", ...(input.gallerySlug === undefined ? {} : { slug: input.gallerySlug }), authMode: "bearer_token", url: effectiveUrl },
            gallerySlug: input.gallerySlug ?? null,
            projectScope: input.projectScope,
            everyProfile: true,
            healthState: "active",
            readOnly: !writeEnabled,
            writeEnabled,
            externalIdentity: externalIdentity === null ? Prisma.DbNull : toExternalIdentityJson(externalIdentity),
            toolListHash,
            lastHealthCheckAt: now,
            installedByMemberId: ctx.scope.memberId,
            installedAt: now,
          },
          select: { id: true },
        });

        const version = await tx.libraryItemVersion.create({
          data: {
            organizationId,
            itemId: item.id,
            number: 1,
            state: "current",
            serverEntry: {
              transport: "streamable-http",
              remoteUrl: effectiveUrl,
              description: gallery?.summary ?? null,
              variables: [],
              headers: [{ name: headerName, isSecret: true, isRequired: true, description: "Connector bearer token" }],
              fixedHeaders: {},
            },
            serverInputs: {
              variables: {},
              headers: { [headerName]: { kind: "secret", ref: secretRef } },
            },
            toolNames: [...fetched.names],
            needsOAuth: false,
            fetchedAt: now,
            decidedByMemberId: ctx.scope.memberId,
            decidedAt: now,
          },
          select: { id: true },
        });
        await tx.libraryItem.update({ where: { id: item.id }, data: { currentVersionId: version.id } });

        if (input.projectScope === "selected" && projectIds.length > 0) {
          await tx.libraryItemProject.createMany({
            data: projectIds.map((projectId) => ({
              organizationId,
              itemId: item.id,
              projectId,
              addedByMemberId: ctx.scope.memberId,
            })),
          });
        }

        const itemId = libraryItemIdSchema.parse(item.id);
        await ctx.deps.ports.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: { kind: "member", id: ctx.scope.memberId },
          action: connectorAuditActions.connected,
          entity: "library-item",
          entityId: itemId,
          data: {
            gallerySlug: input.gallerySlug ?? "custom",
            authMode: "bearer_token",
            projectScope: input.projectScope,
            projectCount: projectIds.length,
            writeEnabled,
          },
        });
        await ctx.deps.ports.notices.emitInTx(tx, {
          organizationId,
          projectId: null,
          entity: "organization",
          entityId: organizationId,
        });

        return { itemId, name: itemName };
      });
    } catch (err) {
      await deleteSecretBestEffort(ctx.deps, organizationId, secretRef);
      throw err;
    }

    await releaseIdleBoxesReferencingConnector(
      ctx.deps,
      organizationId,
      input.gallerySlug ?? null,
      input.projectScope,
      projectIds,
    );

    ctx.deps.logger.info("connectors.bearer.connected", {
      organizationId,
      itemId: created.itemId,
      gallerySlug: input.gallerySlug ?? "custom",
    });

    return { itemId: created.itemId, name: created.name, toolNames: fetched.names, externalIdentity };
  }),

  /** Connects an optional Notion internal REST token (`ntn_...`) via core's built-in Notion REST MCP surface (F-176/c2, c3). */
  connectNotionRest: adminProcedure.input(connectNotionRestInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const now = new Date(ctx.deps.ports.clock.now());
    const projectIds = await validateOrgProjects(ctx.deps.db, organizationId, input.projectScope, input.projectIds);
    const outbound = outboundOf(ctx.deps);

    const me = await notionRestGetMe(outbound, input.token, {
      apiBaseUrlOverride: ctx.deps.settings.connectors.notionApiUrl,
    });
    if (!me.ok) {
      if (me.error.kind === "unauthorized" || me.error.kind === "forbidden") {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Notion refused that internal integration token. Check that it starts with ntn_ and is active." });
      }
      throw new TRPCError({ code: "BAD_GATEWAY", message: "Could not reach Notion's REST API to verify that token" });
    }

    const externalIdentity: ConnectorExternalIdentity = {
      workspaceId: me.data.workspaceId,
      workspaceName: me.data.workspaceName,
      botId: me.data.botId,
      botName: me.data.botName,
      accountLabel: me.data.workspaceName ?? me.data.botName,
      serviceAccountEmail: null,
      projectId: null,
    };

    const secretRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_NOTION_REST, input.token);
    const descriptors = builtinConnectorToolDescriptors("notion-rest", input.writeEnabled);
    const toolNames = descriptors.map((t) => t.name);
    const toolListHash = computeToolListHash(descriptors);
    const remoteUrl = builtinRemoteUrlFor("notion-rest");
    const gallery = galleryConnectorBySlug("notion");

    let created: { readonly itemId: LibraryItemId; readonly name: string };
    try {
      created = await ctx.deps.db.$transaction(async (tx) => {
        const itemName = await pickUniqueItemName(tx, organizationId, "notion", input.label, remoteUrl);
        const item = await tx.libraryItem.create({
          data: {
            organizationId,
            kind: "mcp_server",
            name: itemName,
            sourceKind: "gallery",
            source: { kind: "gallery", slug: "notion", authMode: "notion_rest_token", builtinMcpKind: "notion-rest" },
            gallerySlug: "notion",
            projectScope: input.projectScope,
            everyProfile: true,
            healthState: "active",
            readOnly: !input.writeEnabled,
            writeEnabled: input.writeEnabled,
            externalIdentity: toExternalIdentityJson(externalIdentity),
            toolListHash,
            lastHealthCheckAt: now,
            installedByMemberId: ctx.scope.memberId,
            installedAt: now,
          },
          select: { id: true },
        });

        const version = await tx.libraryItemVersion.create({
          data: {
            organizationId,
            itemId: item.id,
            number: 1,
            state: "current",
            serverEntry: {
              transport: "streamable-http",
              remoteUrl,
              description: gallery?.summary ?? null,
              variables: [],
              headers: [{ name: "Authorization", isSecret: true, isRequired: true, description: "Notion internal REST token" }],
              fixedHeaders: {},
            },
            serverInputs: {
              variables: {},
              headers: { Authorization: { kind: "secret", ref: secretRef } },
            },
            toolNames: [...toolNames],
            needsOAuth: false,
            fetchedAt: now,
            decidedByMemberId: ctx.scope.memberId,
            decidedAt: now,
          },
          select: { id: true },
        });
        await tx.libraryItem.update({ where: { id: item.id }, data: { currentVersionId: version.id } });

        if (input.projectScope === "selected" && projectIds.length > 0) {
          await tx.libraryItemProject.createMany({
            data: projectIds.map((projectId) => ({
              organizationId,
              itemId: item.id,
              projectId,
              addedByMemberId: ctx.scope.memberId,
            })),
          });
        }

        const itemId = libraryItemIdSchema.parse(item.id);
        await ctx.deps.ports.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: { kind: "member", id: ctx.scope.memberId },
          action: connectorAuditActions.connected,
          entity: "library-item",
          entityId: itemId,
          data: {
            gallerySlug: "notion",
            authMode: "notion_rest_token",
            projectScope: input.projectScope,
            projectCount: projectIds.length,
            writeEnabled: input.writeEnabled,
          },
        });
        await ctx.deps.ports.notices.emitInTx(tx, {
          organizationId,
          projectId: null,
          entity: "organization",
          entityId: organizationId,
        });

        return { itemId, name: itemName };
      });
    } catch (err) {
      await deleteSecretBestEffort(ctx.deps, organizationId, secretRef);
      throw err;
    }

    await releaseIdleBoxesReferencingConnector(ctx.deps, organizationId, "notion", input.projectScope, projectIds);

    ctx.deps.logger.info("connectors.notion_rest.connected", { organizationId, itemId: created.itemId });
    return { itemId: created.itemId, name: created.name, toolNames, externalIdentity };
  }),

  /**
   * Connects Google Docs with a direct-shared GCP Service Account JSON key (RS256 JWT, zero DWD):
   * validates JSON + RSA key, stores solely in `SecretStoreAdapter`, tests Drive access with
   * `supportsAllDrives=true`, records `client_email` as `externalIdentity`, and binds to core's
   * built-in `google-docs` MCP surface (F-177/c1).
   */
  connectGoogleServiceAccount: adminProcedure.input(connectGoogleServiceAccountInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const nowMs = ctx.deps.ports.clock.now();
    const now = new Date(nowMs);
    const projectIds = await validateOrgProjects(ctx.deps.db, organizationId, input.projectScope, input.projectIds);

    const parsed = parseGoogleServiceAccountKey(input.serviceAccountJson);
    if (!parsed.ok) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "That file is not a valid Google Cloud Service Account JSON key with an RSA private key",
      });
    }

    const outbound = outboundOf(ctx.deps);
    const scopes = googleDocsScopes(input.writeEnabled);
    const minted = await mintGoogleServiceAccountToken(outbound, parsed.key, {
      scopes,
      apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
      nowMs,
    });
    if (!minted.ok) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Google refused that Service Account key. Check that the key is active and has not been revoked.",
      });
    }

    const driveCheck = await searchGoogleDocs(outbound, minted.accessToken, {
      pageSize: 1,
      apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
    });
    if (!driveCheck.ok) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Google Drive API check failed. Confirm that docs.googleapis.com and drive.googleapis.com are enabled on the GCP project.",
      });
    }

    const externalIdentity: ConnectorExternalIdentity = {
      workspaceId: null,
      workspaceName: null,
      botId: null,
      botName: null,
      accountLabel: parsed.key.client_email,
      serviceAccountEmail: parsed.key.client_email,
      projectId: parsed.key.project_id,
    };

    const secretRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_GOOGLE_SA, input.serviceAccountJson);
    const descriptors = builtinConnectorToolDescriptors("google-docs", input.writeEnabled);
    const toolNames = descriptors.map((t) => t.name);
    const toolListHash = computeToolListHash(descriptors);
    const remoteUrl = builtinRemoteUrlFor("google-docs");
    const gallery = galleryConnectorBySlug("google-docs");

    let created: { readonly itemId: LibraryItemId; readonly name: string };
    try {
      created = await ctx.deps.db.$transaction(async (tx) => {
        const itemName = await pickUniqueItemName(tx, organizationId, "google-docs", input.label, remoteUrl);
        const item = await tx.libraryItem.create({
          data: {
            organizationId,
            kind: "mcp_server",
            name: itemName,
            sourceKind: "gallery",
            source: { kind: "gallery", slug: "google-docs", authMode: "google_service_account", builtinMcpKind: "google-docs" },
            gallerySlug: "google-docs",
            projectScope: input.projectScope,
            everyProfile: true,
            healthState: "active",
            readOnly: !input.writeEnabled,
            writeEnabled: input.writeEnabled,
            externalIdentity: toExternalIdentityJson(externalIdentity),
            toolListHash,
            lastHealthCheckAt: now,
            installedByMemberId: ctx.scope.memberId,
            installedAt: now,
          },
          select: { id: true },
        });

        const version = await tx.libraryItemVersion.create({
          data: {
            organizationId,
            itemId: item.id,
            number: 1,
            state: "current",
            serverEntry: {
              transport: "streamable-http",
              remoteUrl,
              description: gallery?.summary ?? null,
              variables: [],
              headers: [{ name: GOOGLE_SA_HEADER_KEY, isSecret: true, isRequired: true, description: "GCP Service Account JSON key" }],
              fixedHeaders: {},
            },
            serverInputs: {
              variables: { [GOOGLE_SA_SECRET_VAR]: { kind: "secret", ref: secretRef } },
              headers: { [GOOGLE_SA_HEADER_KEY]: { kind: "secret", ref: secretRef } },
            },
            toolNames: [...toolNames],
            needsOAuth: false,
            fetchedAt: now,
            decidedByMemberId: ctx.scope.memberId,
            decidedAt: now,
          },
          select: { id: true },
        });
        await tx.libraryItem.update({ where: { id: item.id }, data: { currentVersionId: version.id } });

        if (input.projectScope === "selected" && projectIds.length > 0) {
          await tx.libraryItemProject.createMany({
            data: projectIds.map((projectId) => ({
              organizationId,
              itemId: item.id,
              projectId,
              addedByMemberId: ctx.scope.memberId,
            })),
          });
        }

        const itemId = libraryItemIdSchema.parse(item.id);
        await ctx.deps.ports.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: { kind: "member", id: ctx.scope.memberId },
          action: connectorAuditActions.connected,
          entity: "library-item",
          entityId: itemId,
          data: {
            gallerySlug: "google-docs",
            authMode: "google_service_account",
            projectScope: input.projectScope,
            projectCount: projectIds.length,
            writeEnabled: input.writeEnabled,
          },
        });
        await ctx.deps.ports.notices.emitInTx(tx, {
          organizationId,
          projectId: null,
          entity: "organization",
          entityId: organizationId,
        });

        return { itemId, name: itemName };
      });
    } catch (err) {
      await deleteSecretBestEffort(ctx.deps, organizationId, secretRef);
      throw err;
    }

    await releaseIdleBoxesReferencingConnector(ctx.deps, organizationId, "google-docs", input.projectScope, projectIds);

    ctx.deps.logger.info("connectors.google_sa.connected", { organizationId, itemId: created.itemId });
    return { itemId: created.itemId, name: created.name, toolNames, externalIdentity };
  }),

  /** Sets a connector's project scope (`all` vs `selected`), releases boxes in projects losing access, and audits (F-175/c1, c4, F-179/c4). */
  setProjects: adminProcedure.input(setProjectsInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const item = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
      select: { id: true, projectScope: true, projects: { select: { projectId: true } } },
    });
    if (item === null) {
      throw notFound("connector");
    }

    const nextProjectIds = await validateOrgProjects(ctx.deps.db, organizationId, input.projectScope, input.projectIds);
    const allOrgProjects = await ctx.deps.db.project.findMany({ where: { organizationId }, select: { id: true } });
    const allOrgProjectIds = allOrgProjects.map((project) => projectIdSchema.parse(project.id));

    const before = {
      projectScope: item.projectScope,
      projectIds: item.projects.map((p) => projectIdSchema.parse(p.projectId)),
    };
    const after = {
      projectScope: input.projectScope,
      projectIds: nextProjectIds,
    };
    const losing = projectsLosingConnectorAccess(before, after, allOrgProjectIds);

    await ctx.deps.db.$transaction(async (tx) => {
      await tx.libraryItem.update({
        where: { id: item.id },
        data: { projectScope: input.projectScope },
      });
      await tx.libraryItemProject.deleteMany({ where: { organizationId, itemId: item.id } });
      if (input.projectScope === "selected" && nextProjectIds.length > 0) {
        await tx.libraryItemProject.createMany({
          data: nextProjectIds.map((projectId) => ({
            organizationId,
            itemId: item.id,
            projectId,
            addedByMemberId: ctx.scope.memberId,
          })),
        });
      }
      await ctx.deps.ports.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: connectorAuditActions.scopeChanged,
        entity: "library-item",
        entityId: input.itemId,
        data: {
          projectScope: input.projectScope,
          projectCount: nextProjectIds.length,
          removedProjectCount: losing.length,
        },
      });
      await ctx.deps.ports.notices.emitInTx(tx, {
        organizationId,
        projectId: null,
        entity: "organization",
        entityId: organizationId,
      });
    });

    const boxOutcome = await releaseBoxesForProjects(ctx.deps, organizationId, losing);
    ctx.deps.logger.info("connectors.scope.changed", {
      organizationId,
      itemId: input.itemId,
      projectScope: input.projectScope,
      removedProjects: losing.length,
      boxesReleased: boxOutcome.released,
      boxesWaiting: boxOutcome.waiting,
    });

    return {
      itemId: input.itemId,
      projectScope: input.projectScope,
      projectIds: nextProjectIds,
      boxesReleased: boxOutcome.released,
      boxesWaiting: boxOutcome.waiting,
    };
  }),

  /** Toggles read-only default vs explicit admin write opt-in, updating built-in tool lists and auditing (Q404, F-176/c4, F-177/c4, F-179/c4). */
  setWriteEnabled: adminProcedure.input(setWriteEnabledInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const item = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        gallerySlug: true,
        projectScope: true,
        projects: { select: { projectId: true } },
        currentVersionId: true,
        currentVersion: { select: { serverEntry: true } },
        oauthGrant: { select: { id: true, scopesGranted: true, scopesNeeded: true } },
      },
    });
    if (item === null) {
      throw notFound("connector");
    }

    const parsedEntry = storedServerEntrySchema.safeParse(item.currentVersion?.serverEntry);
    const builtinKind = parsedEntry.success ? builtinKindFromRemoteUrl(parsedEntry.data.remoteUrl) : null;
    const galleryEntry =
      item.gallerySlug !== null && isGalleryConnectorSlug(item.gallerySlug)
        ? galleryConnectorBySlug(item.gallerySlug)
        : null;

    let missingWriteScopes: readonly string[] = [];
    if (input.writeEnabled && item.oauthGrant !== null) {
      const granted = new Set(item.oauthGrant.scopesGranted);
      if (builtinKind === "google-docs") {
        missingWriteScopes = googleDocsScopes(true).filter(
          (scope) =>
            !granted.has(scope) &&
            !((scope === GOOGLE_DRIVE_SCOPE_FILE || scope === GOOGLE_DRIVE_SCOPE_READONLY) && granted.has(GOOGLE_DRIVE_SCOPE_RW)),
        );
      } else if (galleryEntry?.oauthHints?.writeScopes !== undefined && galleryEntry.oauthHints.writeScopes.length > 0) {
        missingWriteScopes = galleryEntry.oauthHints.writeScopes.filter((scope) => !granted.has(scope));
      }
    }

    const needsWriteReauth = input.writeEnabled && item.oauthGrant !== null && missingWriteScopes.length > 0;
    const builtinTools =
      builtinKind === null || needsWriteReauth ? null : builtinConnectorToolDescriptors(builtinKind, input.writeEnabled);

    await ctx.deps.db.$transaction(async (tx) => {
      await tx.libraryItem.update({
        where: { id: item.id },
        data: {
          writeEnabled: input.writeEnabled,
          readOnly: !input.writeEnabled,
          ...(needsWriteReauth ? { healthState: "needs_reauth", lastErrorCode: "insufficient_scope" } : {}),
          ...(builtinTools === null ? {} : { toolListHash: computeToolListHash(builtinTools) }),
        },
      });
      if (needsWriteReauth && item.oauthGrant !== null) {
        await tx.oAuthGrant.update({
          where: { id: item.oauthGrant.id },
          data: {
            scopesNeeded: [...mergeOAuthScopes(item.oauthGrant.scopesNeeded, missingWriteScopes)],
          },
        });
      }
      if (builtinTools !== null && item.currentVersionId !== null) {
        await tx.libraryItemVersion.update({
          where: { id: item.currentVersionId },
          data: { toolNames: builtinTools.map((t) => t.name) },
        });
      }
      await ctx.deps.ports.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: connectorAuditActions.writeChanged,
        entity: "library-item",
        entityId: input.itemId,
        data: { writeEnabled: input.writeEnabled, needsReauth: needsWriteReauth },
      });
      await ctx.deps.ports.notices.emitInTx(tx, {
        organizationId,
        projectId: null,
        entity: "organization",
        entityId: organizationId,
      });
    });

    if (!input.writeEnabled) {
      const affectedProjectIds =
        item.projectScope === "all"
          ? (await ctx.deps.db.project.findMany({ where: { organizationId }, select: { id: true } })).map((p) => projectIdSchema.parse(p.id))
          : item.projects.map((p) => projectIdSchema.parse(p.projectId));
      await releaseBoxesForProjects(ctx.deps, organizationId, affectedProjectIds);
    }

    return { itemId: input.itemId, writeEnabled: input.writeEnabled, readOnly: !input.writeEnabled };
  }),

  /** Accepts a pending `tools_changed` hash diff, promoting `pendingToolListHash` and auditing (F-179/c3, c4). */
  acceptToolChanges: adminProcedure.input(itemInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const item = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        healthState: true,
        pendingToolNames: true,
        pendingToolListHash: true,
        currentVersionId: true,
        currentVersion: { select: { toolNames: true } },
      },
    });
    if (item === null) {
      throw notFound("connector");
    }
    if (item.healthState !== "tools_changed" || item.pendingToolListHash === null) {
      throw new TRPCError({ code: "CONFLICT", message: "This connector has no pending tool changes to accept" });
    }

    const nextHash = item.pendingToolListHash;
    const diff = parsePendingToolDiff(item.pendingToolNames);
    const prevNamesParsed = storedToolNamesSchema.safeParse(item.currentVersion?.toolNames);
    const prevNames = prevNamesParsed.success ? prevNamesParsed.data : [];
    const nextNamesSet = new Set(prevNames);
    if (diff !== null) {
      for (const removed of diff.removed) nextNamesSet.delete(removed);
      for (const added of diff.added) nextNamesSet.add(added);
    }
    const nextNames = [...nextNamesSet].sort();

    await ctx.deps.db.$transaction(async (tx) => {
      await tx.libraryItem.update({
        where: { id: item.id },
        data: {
          toolListHash: nextHash,
          pendingToolNames: Prisma.DbNull,
          pendingToolListHash: null,
          healthState: "active",
          lastErrorCode: null,
        },
      });
      if (item.currentVersionId !== null && diff !== null) {
        await tx.libraryItemVersion.update({
          where: { id: item.currentVersionId },
          data: { toolNames: nextNames },
        });
      }
      await ctx.deps.ports.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: connectorAuditActions.toolsAccepted,
        entity: "library-item",
        entityId: input.itemId,
        data: {
          addedCount: diff?.added.length ?? 0,
          removedCount: diff?.removed.length ?? 0,
          changedCount: diff?.changed.length ?? 0,
        },
      });
      await ctx.deps.ports.notices.emitInTx(tx, {
        organizationId,
        projectId: null,
        entity: "organization",
        entityId: organizationId,
      });
    });

    return { itemId: input.itemId, healthState: "active" as const, toolListHash: nextHash };
  }),

  /** Dismisses a pending `tools_changed` alert without promoting the hash, and audits (F-179/c3, c4). */
  dismissToolChanges: adminProcedure.input(itemInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const item = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
      select: { id: true, healthState: true },
    });
    if (item === null) {
      throw notFound("connector");
    }
    if (item.healthState !== "tools_changed") {
      throw new TRPCError({ code: "CONFLICT", message: "This connector has no pending tool changes to dismiss" });
    }

    await ctx.deps.db.$transaction(async (tx) => {
      await tx.libraryItem.update({
        where: { id: item.id },
        data: {
          pendingToolNames: Prisma.DbNull,
          pendingToolListHash: null,
          healthState: "active",
          lastErrorCode: null,
        },
      });
      await ctx.deps.ports.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: connectorAuditActions.toolsDismissed,
        entity: "library-item",
        entityId: input.itemId,
        data: {},
      });
      await ctx.deps.ports.notices.emitInTx(tx, {
        organizationId,
        projectId: null,
        entity: "organization",
        entityId: organizationId,
      });
    });

    return { itemId: input.itemId, healthState: "active" as const };
  }),

  /** Runs an immediate health and canonical `toolListHash` check (flagging `tools_changed` or `needs_reauth`) (F-179/c3, c4). */
  recheck: adminProcedure.input(itemInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const nowMs = ctx.deps.ports.clock.now();
    const now = new Date(nowMs);
    const outbound = outboundOf(ctx.deps);

    const item = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        gallerySlug: true,
        healthState: true,
        writeEnabled: true,
        toolListHash: true,
        currentVersionId: true,
        currentVersion: { select: { serverEntry: true, serverInputs: true, toolNames: true } },
        oauthGrant: {
          select: {
            id: true,
            resource: true,
            tokenEndpoint: true,
            expiresAt: true,
            accessTokenSecretRef: true,
            refreshTokenSecretRef: true,
            clientRegistration: { select: { clientId: true, clientSecretRef: true } },
          },
        },
      },
    });
    if (item === null) {
      throw notFound("connector");
    }

    const persistHealthUpdate = async (data: Prisma.LibraryItemUpdateInput, nextState: ConnectorHealthState): Promise<void> => {
      if (nextState !== item.healthState) {
        await ctx.deps.db.$transaction(async (tx) => {
          await tx.libraryItem.update({ where: { id: item.id }, data });
          await ctx.deps.ports.notices.emitInTx(tx, {
            organizationId,
            projectId: null,
            entity: "organization",
            entityId: organizationId,
          });
        });
      } else {
        await ctx.deps.db.libraryItem.update({ where: { id: item.id }, data });
      }
    };

    const entryParsed = storedServerEntrySchema.safeParse(item.currentVersion?.serverEntry);
    const inputsParsed = storedServerInputsSchema.safeParse(item.currentVersion?.serverInputs);
    const prevToolsParsed = storedToolNamesSchema.safeParse(item.currentVersion?.toolNames);
    const previousNames = prevToolsParsed.success ? prevToolsParsed.data : [];
    const remoteUrl = entryParsed.success ? entryParsed.data.remoteUrl : null;
    const builtinKind = builtinKindFromRemoteUrl(remoteUrl);

    // Built-in Google Docs (Service Account or 3LO OAuth)
    if (builtinKind === "google-docs") {
      const refreshGoogleGrant = async (): Promise<
        { readonly kind: "refreshed"; readonly accessToken: string } | { readonly kind: "invalid_grant" } | { readonly kind: "failed" }
      > => {
        const grant = item.oauthGrant;
        const refreshSecretRef = grant?.refreshTokenSecretRef ?? null;
        if (grant === null || refreshSecretRef === null) {
          return { kind: "failed" };
        }
        const refreshToken = await readSecretOrNull(ctx.deps, organizationId, refreshSecretRef);
        if (refreshToken === null) {
          return { kind: "failed" };
        }
        const clientSecret = await readSecretOrNull(ctx.deps, organizationId, grant.clientRegistration.clientSecretRef);
        const endpoints = resolveGoogleEndpoints(ctx.deps.settings.connectors.googleApiUrl);
        const tokenEndpoint = ctx.deps.settings.connectors.googleApiUrl !== null ? endpoints.tokenUrl : grant.tokenEndpoint;
        const refreshed = await refreshOAuthToken(outbound, {
          tokenEndpoint,
          refreshToken,
          clientId: grant.clientRegistration.clientId,
          clientSecret,
          nowMs,
        });
        if (refreshed.ok) {
          const newAccessRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_ACCESS, refreshed.accessToken);
          let newRefreshRef = grant.refreshTokenSecretRef;
          let storedNewRefreshRef: SecretRef | null = null;
          if (refreshed.refreshToken !== null) {
            try {
              storedNewRefreshRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_REFRESH, refreshed.refreshToken);
              newRefreshRef = storedNewRefreshRef;
            } catch (err) {
              await deleteSecretBestEffort(ctx.deps, organizationId, newAccessRef);
              throw err;
            }
          }
          const oldAccessRef = grant.accessTokenSecretRef;
          const oldRefreshRef = grant.refreshTokenSecretRef;
          try {
            await ctx.deps.db.oAuthGrant.update({
              where: { id: grant.id },
              data: {
                accessTokenSecretRef: newAccessRef,
                refreshTokenSecretRef: newRefreshRef,
                expiresAt: refreshed.expiresAtMs === null ? null : new Date(refreshed.expiresAtMs),
                lastRefreshedAt: now,
              },
            });
          } catch (err) {
            await deleteSecretBestEffort(ctx.deps, organizationId, newAccessRef);
            await deleteSecretBestEffort(ctx.deps, organizationId, storedNewRefreshRef);
            throw err;
          }
          if (oldAccessRef !== newAccessRef) {
            await deleteSecretBestEffort(ctx.deps, organizationId, oldAccessRef);
          }
          if (storedNewRefreshRef !== null && oldRefreshRef !== newRefreshRef) {
            await deleteSecretBestEffort(ctx.deps, organizationId, oldRefreshRef);
          }
          return { kind: "refreshed", accessToken: refreshed.accessToken };
        }
        if (refreshed.kind === "oauth-error" && refreshed.isInvalidGrant) {
          await deleteSecretBestEffort(ctx.deps, organizationId, grant.accessTokenSecretRef);
          await deleteSecretBestEffort(ctx.deps, organizationId, grant.refreshTokenSecretRef);
          await ctx.deps.db.$transaction(async (tx) => {
            await tx.libraryItem.update({
              where: { id: item.id },
              data: { healthState: "needs_reauth", lastHealthCheckAt: now, lastErrorCode: "invalid_grant" },
            });
            await ctx.deps.ports.audit.recordInTx(tx, {
              organizationId,
              projectId: null,
              actor: { kind: "member", id: ctx.scope.memberId },
              action: connectorAuditActions.refreshFailed,
              entity: "library-item",
              entityId: input.itemId,
              data: { errorCode: "invalid_grant" },
            });
            if (item.healthState !== "needs_reauth") {
              await ctx.deps.ports.notices.emitInTx(tx, {
                organizationId,
                projectId: null,
                entity: "organization",
                entityId: organizationId,
              });
            }
          });
          return { kind: "invalid_grant" };
        }
        return { kind: "failed" };
      };

      let accessToken: string | null = null;
      let refreshedAlready = false;
      if (item.oauthGrant !== null) {
        const expired = item.oauthGrant.expiresAt !== null && item.oauthGrant.expiresAt.getTime() <= nowMs + 60_000;
        if (!expired) {
          accessToken = await readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.accessTokenSecretRef);
        }
        if (accessToken === null) {
          const refreshed = await refreshGoogleGrant();
          if (refreshed.kind === "invalid_grant") {
            return { itemId: input.itemId, healthState: "needs_reauth" as const, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
          }
          if (refreshed.kind === "refreshed") {
            accessToken = refreshed.accessToken;
            refreshedAlready = true;
          } else if (expired) {
            accessToken = await readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.accessTokenSecretRef);
          }
        }
      } else {
        const saRef = extractGoogleServiceAccountSecretRef(item.currentVersion?.serverInputs);
        if (saRef !== null) {
          const saJson = await readSecretOrNull(ctx.deps, organizationId, saRef);
          const parsedSa = saJson === null ? null : parseGoogleServiceAccountKey(saJson);
          if (parsedSa?.ok === true) {
            const minted = await mintGoogleServiceAccountToken(outbound, parsedSa.key, {
              scopes: googleDocsScopes(item.writeEnabled),
              apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
              nowMs,
            });
            if (minted.ok) {
              accessToken = minted.accessToken;
            }
          }
        }
      }
      if (accessToken === null) {
        await persistHealthUpdate(
          { healthState: "needs_reauth", lastHealthCheckAt: now, lastErrorCode: "credentials_unavailable" },
          "needs_reauth",
        );
        return { itemId: input.itemId, healthState: "needs_reauth" as const, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
      }
      let check = await searchGoogleDocs(outbound, accessToken, {
        pageSize: 1,
        apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
      });
      if (!check.ok && check.error.kind === "unauthorized" && item.oauthGrant !== null && !refreshedAlready) {
        const refreshed = await refreshGoogleGrant();
        if (refreshed.kind === "invalid_grant") {
          return { itemId: input.itemId, healthState: "needs_reauth" as const, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
        }
        if (refreshed.kind === "refreshed") {
          check = await searchGoogleDocs(outbound, refreshed.accessToken, {
            pageSize: 1,
            apiBaseUrlOverride: ctx.deps.settings.connectors.googleApiUrl,
          });
        }
      }
      const nextState: ConnectorHealthState = check.ok ? "active" : check.error.kind === "unauthorized" ? "needs_reauth" : item.healthState;
      await persistHealthUpdate(
        {
          healthState: nextState,
          lastHealthCheckAt: now,
          lastErrorCode: check.ok ? null : check.error.kind,
        },
        nextState,
      );
      return { itemId: input.itemId, healthState: nextState, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
    }

    // Built-in Notion REST (`ntn_...`)
    if (builtinKind === "notion-rest") {
      const authInput = inputsParsed.success ? inputsParsed.data.headers["Authorization"] : undefined;
      const token = authInput?.kind === "secret" ? await readSecretOrNull(ctx.deps, organizationId, authInput.ref) : null;
      if (token === null) {
        await persistHealthUpdate(
          { healthState: "needs_reauth", lastHealthCheckAt: now, lastErrorCode: "credentials_unavailable" },
          "needs_reauth",
        );
        return { itemId: input.itemId, healthState: "needs_reauth" as const, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
      }
      const me = await notionRestGetMe(outbound, token, { apiBaseUrlOverride: ctx.deps.settings.connectors.notionApiUrl });
      const nextState: ConnectorHealthState = me.ok ? "active" : me.error.kind === "unauthorized" ? "needs_reauth" : item.healthState;
      await persistHealthUpdate(
        {
          healthState: nextState,
          lastHealthCheckAt: now,
          lastErrorCode: me.ok ? null : me.error.kind,
        },
        nextState,
      );
      return { itemId: input.itemId, healthState: nextState, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
    }

    // Remote Streamable HTTP MCP server (OAuth or Bearer / static headers)
    if (remoteUrl === null) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This connector has no configured remote MCP endpoint" });
    }

    const headers: Record<string, string> = {};
    if (item.oauthGrant !== null) {
      const accessToken = await readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.accessTokenSecretRef);
      if (accessToken !== null) {
        headers["Authorization"] = `Bearer ${accessToken}`;
      }
    } else if (inputsParsed.success) {
      for (const [key, val] of Object.entries(inputsParsed.data.headers)) {
        if (val.kind === "plain") {
          headers[key] = val.value;
        } else {
          const secret = await readSecretOrNull(ctx.deps, organizationId, val.ref);
          if (secret !== null) {
            headers[key] = secret;
          }
        }
      }
    }

    let fetched = await fetchMcpToolDescriptors(outbound, remoteUrl, headers);

    // Single refresh attempt on 401 for OAuth grants (rotates refresh token atomically, detects terminal `invalid_grant`).
    if (fetched.kind === "unauthorized" && item.oauthGrant?.refreshTokenSecretRef !== null && item.oauthGrant !== null) {
      const refreshToken = await readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.refreshTokenSecretRef);
      if (refreshToken !== null) {
        const clientSecret = await readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.clientRegistration.clientSecretRef);
        const refreshed = await refreshOAuthToken(outbound, {
          tokenEndpoint: item.oauthGrant.tokenEndpoint,
          refreshToken,
          clientId: item.oauthGrant.clientRegistration.clientId,
          clientSecret,
          resource: item.oauthGrant.resource,
          nowMs,
        });
        if (refreshed.ok) {
          const newAccessRef = await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_ACCESS, refreshed.accessToken);
          const newRefreshRef =
            refreshed.refreshToken === null
              ? item.oauthGrant.refreshTokenSecretRef
              : await storeSecretOrThrow(ctx.deps, organizationId, SECRET_PURPOSE_OAUTH_REFRESH, refreshed.refreshToken);
          const oldAccessRef = item.oauthGrant.accessTokenSecretRef;
          const oldRefreshRef = item.oauthGrant.refreshTokenSecretRef;
          await ctx.deps.db.oAuthGrant.update({
            where: { id: item.oauthGrant.id },
            data: {
              accessTokenSecretRef: newAccessRef,
              refreshTokenSecretRef: newRefreshRef,
              expiresAt: refreshed.expiresAtMs === null ? null : new Date(refreshed.expiresAtMs),
              lastRefreshedAt: now,
            },
          });
          await deleteSecretBestEffort(ctx.deps, organizationId, oldAccessRef);
          if (refreshed.refreshToken !== null && oldRefreshRef !== newRefreshRef) {
            await deleteSecretBestEffort(ctx.deps, organizationId, oldRefreshRef);
          }
          headers["Authorization"] = `Bearer ${refreshed.accessToken}`;
          fetched = await fetchMcpToolDescriptors(outbound, remoteUrl, headers);
        } else if (refreshed.kind === "oauth-error" && refreshed.isInvalidGrant) {
          await deleteSecretBestEffort(ctx.deps, organizationId, item.oauthGrant.accessTokenSecretRef);
          await deleteSecretBestEffort(ctx.deps, organizationId, item.oauthGrant.refreshTokenSecretRef);
          await ctx.deps.db.$transaction(async (tx) => {
            await tx.libraryItem.update({
              where: { id: item.id },
              data: { healthState: "needs_reauth", lastHealthCheckAt: now, lastErrorCode: "invalid_grant" },
            });
            await ctx.deps.ports.audit.recordInTx(tx, {
              organizationId,
              projectId: null,
              actor: { kind: "member", id: ctx.scope.memberId },
              action: connectorAuditActions.refreshFailed,
              entity: "library-item",
              entityId: input.itemId,
              data: { errorCode: "invalid_grant" },
            });
            if (item.healthState !== "needs_reauth") {
              await ctx.deps.ports.notices.emitInTx(tx, {
                organizationId,
                projectId: null,
                entity: "organization",
                entityId: organizationId,
              });
            }
          });
          return { itemId: input.itemId, healthState: "needs_reauth" as const, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
        }
      }
    }

    if (fetched.kind === "unauthorized") {
      await persistHealthUpdate(
        { healthState: "needs_reauth", lastHealthCheckAt: now, lastErrorCode: "unauthorized" },
        "needs_reauth",
      );
      return { itemId: input.itemId, healthState: "needs_reauth" as const, toolNames: previousNames, pendingToolDiff: null, lastHealthCheckAt: nowMs };
    }

    if (fetched.kind !== "tools") {
      await ctx.deps.db.libraryItem.update({
        where: { id: item.id },
        data: { lastHealthCheckAt: now, lastErrorCode: fetched.kind },
      });
      throw new TRPCError({ code: "BAD_GATEWAY", message: "The MCP server could not be reached for a health check" });
    }

    const diff = diffToolListAgainstHash({
      previousHash: item.toolListHash,
      previousNames,
      currentTools: fetched.tools,
    });

    if (diff.hasChanges) {
      const pendingDiff: ConnectorPendingToolsDiff = {
        added: diff.added,
        removed: diff.removed,
        changed: diff.metadataChangedOnly ? [...fetched.names].sort() : [],
      };
      await ctx.deps.db.$transaction(async (tx) => {
        await tx.libraryItem.update({
          where: { id: item.id },
          data: {
            healthState: "tools_changed",
            pendingToolNames: pendingDiff,
            pendingToolListHash: diff.currentHash,
            lastHealthCheckAt: now,
            lastErrorCode: null,
          },
        });
        await ctx.deps.ports.audit.recordInTx(tx, {
          organizationId,
          projectId: null,
          actor: { kind: "member", id: ctx.scope.memberId },
          action: connectorAuditActions.toolsChanged,
          entity: "library-item",
          entityId: input.itemId,
          data: {
            addedCount: pendingDiff.added.length,
            removedCount: pendingDiff.removed.length,
            changedCount: pendingDiff.changed.length,
          },
        });
        await ctx.deps.ports.notices.emitInTx(tx, {
          organizationId,
          projectId: null,
          entity: "organization",
          entityId: organizationId,
        });
      });

      return {
        itemId: input.itemId,
        healthState: "tools_changed" as const,
        toolNames: fetched.names,
        pendingToolDiff: pendingDiff,
        lastHealthCheckAt: nowMs,
      };
    }

    await persistHealthUpdate(
      {
        healthState: "active",
        toolListHash: diff.currentHash,
        pendingToolNames: Prisma.DbNull,
        pendingToolListHash: null,
        lastHealthCheckAt: now,
        lastErrorCode: null,
      },
      "active",
    );
    if (item.currentVersionId !== null) {
      await ctx.deps.db.libraryItemVersion.update({
        where: { id: item.currentVersionId },
        data: { toolNames: [...fetched.names] },
      });
    }

    return {
      itemId: input.itemId,
      healthState: "active" as const,
      toolNames: fetched.names,
      pendingToolDiff: null,
      lastHealthCheckAt: nowMs,
    };
  }),

  /**
   * Disconnects a connector: attempts best-effort RFC 7009 token revocation, deletes all stored
   * `SecretRef`s, detaches from every profile, releases affected boxes, and audits (F-174/c7, F-179/c4).
   */
  disconnect: adminProcedure.input(itemInput).mutation(async ({ ctx, input }) => {
    const organizationId = ctx.scope.organizationId;
    const now = new Date(ctx.deps.ports.clock.now());
    const item = await ctx.deps.db.libraryItem.findFirst({
      where: { id: input.itemId, organizationId, kind: "mcp_server", removedAt: null },
      select: {
        id: true,
        projectScope: true,
        projects: { select: { projectId: true } },
        currentVersion: { select: { serverInputs: true } },
        oauthGrant: {
          select: {
            id: true,
            revocationEndpoint: true,
            accessTokenSecretRef: true,
            refreshTokenSecretRef: true,
            clientRegistration: { select: { clientId: true, clientSecretRef: true } },
          },
        },
        oauthAttempts: { select: { codeVerifierSecretRef: true } },
      },
    });
    if (item === null) {
      throw notFound("connector");
    }

    let revocationAttempted = false;
    const refsToDelete: string[] = [];

    if (item.oauthGrant !== null) {
      const [refreshToken, accessToken, clientSecret] = await Promise.all([
        readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.refreshTokenSecretRef),
        readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.accessTokenSecretRef),
        readSecretOrNull(ctx.deps, organizationId, item.oauthGrant.clientRegistration.clientSecretRef),
      ]);
      const revoked = await revokeOAuthTokens(outboundOf(ctx.deps), {
        revocationEndpoint: item.oauthGrant.revocationEndpoint,
        refreshToken,
        accessToken,
        clientId: item.oauthGrant.clientRegistration.clientId,
        clientSecret,
      }).catch(() => ({ attempted: false, refreshRevoked: false, accessRevoked: false }));
      revocationAttempted = revoked.attempted;
      refsToDelete.push(item.oauthGrant.accessTokenSecretRef);
      if (item.oauthGrant.refreshTokenSecretRef !== null) {
        refsToDelete.push(item.oauthGrant.refreshTokenSecretRef);
      }
    }

    for (const attempt of item.oauthAttempts) {
      refsToDelete.push(attempt.codeVerifierSecretRef);
    }

    const parsedInputs = storedServerInputsSchema.safeParse(item.currentVersion?.serverInputs);
    if (parsedInputs.success) {
      for (const entry of Object.values(parsedInputs.data.headers)) {
        if (entry.kind === "secret") refsToDelete.push(entry.ref);
      }
      for (const entry of Object.values(parsedInputs.data.variables)) {
        if (entry.kind === "secret") refsToDelete.push(entry.ref);
      }
    }

    const affectedProjectIds =
      item.projectScope === "all"
        ? (await ctx.deps.db.project.findMany({ where: { organizationId }, select: { id: true } })).map((p) => projectIdSchema.parse(p.id))
        : item.projects.map((p) => projectIdSchema.parse(p.projectId));

    await ctx.deps.db.$transaction(async (tx) => {
      if (item.oauthGrant !== null) {
        await tx.oAuthGrant.delete({ where: { id: item.oauthGrant.id } });
      }
      await tx.oAuthAttempt.deleteMany({ where: { organizationId, itemId: item.id } });
      await tx.libraryItemProject.deleteMany({ where: { organizationId, itemId: item.id } });
      await tx.agentProfileLibraryItem.deleteMany({ where: { organizationId, itemId: item.id } });
      await tx.libraryItem.update({
        where: { id: item.id },
        data: {
          healthState: "disconnected",
          everyProfile: false,
          pendingToolNames: Prisma.DbNull,
          pendingToolListHash: null,
          removedAt: now,
          removedByMemberId: ctx.scope.memberId,
        },
      });
      await ctx.deps.ports.audit.recordInTx(tx, {
        organizationId,
        projectId: null,
        actor: { kind: "member", id: ctx.scope.memberId },
        action: connectorAuditActions.disconnected,
        entity: "library-item",
        entityId: input.itemId,
        data: { revocationAttempted },
      });
      await ctx.deps.ports.notices.emitInTx(tx, {
        organizationId,
        projectId: null,
        entity: "organization",
        entityId: organizationId,
      });
    });

    for (const ref of new Set(refsToDelete)) {
      await deleteSecretBestEffort(ctx.deps, organizationId, ref);
    }

    await releaseBoxesForProjects(ctx.deps, organizationId, affectedProjectIds);
    ctx.deps.logger.info("connectors.disconnected", { organizationId, itemId: input.itemId, revocationAttempted });

    return { itemId: input.itemId, disconnectedAt: now.getTime(), revocationAttempted };
  }),
});
