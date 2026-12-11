import { createHash } from "node:crypto";

import { secretRefSchema } from "@ostra/adapter-sdk";
import { buildSlackManifest } from "@ostra/adapter-slack";
import {
  bindSlackChannel,
  bindSlackChannelInputSchema,
  completeSlackOAuthInstall,
  confirmSlackLink,
  confirmSlackLinkInputSchema,
  connectSlackSocketMode,
  connectSlackSocketModeInputSchema,
  createSlackLinkState,
  disconnectSlackInstallation,
  disconnectSlackInstallationInputSchema,
  listProjectSlackChannels,
  matchSlackIdentityForDm,
  recheckSlackInstallation,
  recheckSlackInstallationInputSchema,
  renderSlackDm,
  slackHistoryRepliesEnabled,
  startSlackOAuthInstall,
  unbindSlackChannel,
  unbindSlackChannelInputSchema,
  unlinkSlackAccount,
  unlinkSlackAccountInputSchema,
} from "@ostra/domain";
import { projectIdSchema, slackInstallationIdSchema, slackLinkIdSchema } from "@ostra/protocol";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { adminProcedure, memberProcedure, projectProcedure, router, unwrap } from "../trpc/init.ts";

// Milestone 15, ticket 07 (F-057, F-167..F-169, F-172; ADR 0078, spec section 5.6):
// Slack workspace installations (Socket Mode default + optional HTTP/OAuth v2), verified member
// links and private-URL hand-off, project channel bindings with the restricted-project gate for
// private channels (Q399), and admin test DMs. Secrets live in the secret store as references only
// and are never returned, logged or echoed in errors.

const oauthCallbackUriOf = (publicUrl: string): string => `${publicUrl.replace(/\/+$/, "")}/api/slack/oauth/callback`;

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

const manifestInputSchema = z
  .strictObject({
    transport: z.enum(["socket_mode", "http"]).default("socket_mode"),
    appName: z.string().trim().min(1).max(35).optional(),
    installationId: slackInstallationIdSchema.optional(),
    tokenRotationEnabled: z.boolean().optional(),
    appLevelTokenRotationEnabled: z.boolean().optional(),
  })
  .optional();

const startOAuthInputSchema = z.strictObject({
  clientId: z.string().trim().min(1).max(200),
  clientSecret: z.string().trim().min(8).max(4096),
  transport: z.enum(["socket_mode", "http"]).default("http"),
  signingSecret: z.string().trim().min(8).max(4096).optional(),
  appToken: z.string().trim().min(10).max(4096).optional(),
});

const completeOAuthInputSchema = z.strictObject({
  installationId: slackInstallationIdSchema.optional(),
  code: z.string().trim().min(1).max(4096),
  state: z.string().trim().min(1).max(512),
});

const installationIdInputSchema = z.strictObject({
  installationId: slackInstallationIdSchema,
});

const availableChannelsInputSchema = z.strictObject({
  projectId: projectIdSchema,
  installationId: slackInstallationIdSchema,
  cursor: z.string().trim().min(1).max(500).optional(),
});

const installationsRouter = router({
  /**
   * Lists the organization's Slack installations. Any member sees workspace summaries; an
   * organization admin also sees transport, scopes, socket health, token expiry, clientId and
   * booleans for whether secrets are set — never any secret value or secret ref.
   */
  list: memberProcedure.query(async ({ ctx }) => {
    const { db } = ctx.deps;
    const isAdmin = ctx.scope.role === "admin";
    const rows = await db.slackInstallation.findMany({
      where: { organizationId: ctx.scope.organizationId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return {
      isAdmin,
      installations: rows.map((row) => ({
        id: slackInstallationIdSchema.parse(row.id),
        state: row.state,
        transport: row.transport,
        teamId: row.teamId,
        teamName: row.teamName,
        agentSessionsEnabled: row.agentSessionsEnabled,
        historyReplies: slackHistoryRepliesEnabled(row.scopes),
        createdAt: row.createdAt.getTime(),
        revokedAt: row.revokedAt?.getTime() ?? null,
        admin: isAdmin
          ? {
              clientId: row.clientId,
              botUserId: row.botUserId,
              appId: row.appId,
              scopes: row.scopes,
              hasBotToken: row.botTokenSecretRef !== null,
              hasAppToken: row.appTokenSecretRef !== null,
              hasRefreshToken: row.refreshTokenSecretRef !== null,
              hasAppTokenRefresh: row.appTokenRefreshSecretRef !== null,
              hasClientSecret: row.clientSecretSecretRef !== null,
              hasSigningSecret: row.signingSecretSecretRef !== null,
              tokenExpiresAt: row.tokenExpiresAt?.getTime() ?? null,
              appTokenExpiresAt: row.appTokenExpiresAt?.getTime() ?? null,
              socketConnectedAt: row.socketConnectedAt?.getTime() ?? null,
              socketLastError: row.socketLastError,
              lastCheckedAt: row.lastCheckedAt?.getTime() ?? null,
              lastError: row.lastError,
            }
          : null,
      })),
    };
  }),

  /** Generates the internal Slack app manifest (JSON + YAML + Create App URL) from `OSTRA_PUBLIC_URL` (org admin). */
  manifest: adminProcedure.input(manifestInputSchema).query(({ ctx, input }) => {
    const transport = input?.transport ?? "socket_mode";
    const built = buildSlackManifest({
      publicUrl: ctx.deps.settings.publicUrl,
      transport,
      ...(input?.appName === undefined ? {} : { appName: input.appName }),
      ...(input?.installationId === undefined ? {} : { installationId: input.installationId }),
      ...(input?.tokenRotationEnabled === undefined ? {} : { tokenRotationEnabled: input.tokenRotationEnabled }),
      ...(input?.appLevelTokenRotationEnabled === undefined ? {} : { appLevelTokenRotationEnabled: input.appLevelTokenRotationEnabled }),
    });
    return {
      transport,
      redirectUrl: oauthCallbackUriOf(ctx.deps.settings.publicUrl),
      json: built.json,
      yaml: built.yaml,
      createAppUrl: built.createAppUrl,
      manifest: built.manifest,
    };
  }),

  /** Connects a Slack workspace over Socket Mode (default) after verifying both tokens (org admin). */
  connectSocketMode: adminProcedure.input(connectSlackSocketModeInputSchema).mutation(async ({ ctx, input }) => {
    const { db, slack, ports, logger } = ctx.deps;
    const result = await connectSlackSocketMode({ db, slack, ...ports }, ctx.scope, input);
    const connected = unwrap(result, {
      forbidden: "FORBIDDEN",
      "bot-token-refused": "BAD_REQUEST",
      "app-token-refused": "BAD_REQUEST",
      unreachable: "BAD_GATEWAY",
      "workspace-taken": "CONFLICT",
    });
    logger.info("slack.connected_socket_mode", {
      organizationId: ctx.scope.organizationId,
      installationId: connected.installationId,
      teamId: connected.teamId,
    });
    return {
      installationId: connected.installationId,
      teamId: connected.teamId,
      teamName: connected.teamName,
      botUserId: connected.botUserId,
      appId: connected.appId,
      scopes: connected.scopes,
      transport: connected.transport,
    };
  }),

  /** Starts Slack OAuth v2 installation over HTTPS (org admin). */
  startOAuth: adminProcedure.input(startOAuthInputSchema).mutation(async ({ ctx, input }) => {
    const { db, slack, ports, settings, logger } = ctx.deps;
    const redirectUri = oauthCallbackUriOf(settings.publicUrl);
    const result = await startSlackOAuthInstall({ db, slack, ...ports }, ctx.scope, {
      ...input,
      redirectUri,
    });
    const started = unwrap(result, {
      forbidden: "FORBIDDEN",
      "invalid-input": "BAD_REQUEST",
      "app-token-refused": "BAD_REQUEST",
      unreachable: "BAD_GATEWAY",
    });
    logger.info("slack.oauth_started", {
      organizationId: ctx.scope.organizationId,
      installationId: started.installationId,
      transport: input.transport,
    });
    return {
      installationId: started.installationId,
      authorizeUrl: started.authorizeUrl,
      expiresAt: started.expiresAt,
    };
  }),

  /**
   * Completes Slack OAuth v2 consent return (org admin): validates the single-use SHA-256 state
   * hash in this organization, exchanges the code, enforces `(organizationId, teamId)` uniqueness,
   * and activates the installation. Never logs or echoes codes, states or tokens.
   */
  completeOAuth: adminProcedure.input(completeOAuthInputSchema).mutation(async ({ ctx, input }) => {
    const { db, slack, ports, settings, logger } = ctx.deps;
    let installationId = input.installationId;
    if (installationId === undefined) {
      const pending = await db.slackInstallation.findFirst({
        where: {
          organizationId: ctx.scope.organizationId,
          state: "pending",
          oauthStateHash: sha256Hex(input.state),
        },
        select: { id: true },
      });
      if (pending === null) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "The Slack install state is invalid or expired. Start again." });
      }
      installationId = slackInstallationIdSchema.parse(pending.id);
    }

    const result = await completeSlackOAuthInstall({ db, slack, ...ports }, ctx.scope, {
      installationId,
      code: input.code,
      state: input.state,
      redirectUri: oauthCallbackUriOf(settings.publicUrl),
    });

    if (!result.ok && result.error === "workspace-taken") {
      return {
        ok: false as const,
        error: "workspace-taken" as const,
        holder: result.holder,
        message: result.message,
      };
    }

    const completed = unwrap(result, {
      forbidden: "FORBIDDEN",
      "not-found": "NOT_FOUND",
      "not-pending": "CONFLICT",
      "invalid-state": "BAD_REQUEST",
      "state-expired": "BAD_REQUEST",
      "exchange-refused": "BAD_REQUEST",
      unreachable: "BAD_GATEWAY",
      changed: "CONFLICT",
    });

    logger.info("slack.oauth_completed", {
      organizationId: ctx.scope.organizationId,
      installationId: completed.installationId,
      teamId: completed.teamId,
    });

    return {
      ok: true as const,
      installationId: completed.installationId,
      teamId: completed.teamId,
      teamName: completed.teamName,
      botUserId: completed.botUserId,
      appId: completed.appId,
      scopes: completed.scopes,
      transport: completed.transport,
    };
  }),

  /** Re-checks the stored bot token (and app-level token for Socket Mode) with Slack (org admin). */
  check: adminProcedure.input(recheckSlackInstallationInputSchema).mutation(async ({ ctx, input }) => {
    const { db, slack, ports } = ctx.deps;
    const result = await recheckSlackInstallation({ db, slack, ...ports }, ctx.scope, input);
    const checked = unwrap(result, {
      forbidden: "FORBIDDEN",
      "not-found": "NOT_FOUND",
      "not-ready": "PRECONDITION_FAILED",
      unreachable: "BAD_GATEWAY",
    });
    return {
      installationId: checked.installationId,
      state: checked.state,
      teamName: checked.teamName,
      scopes: checked.scopes,
    };
  }),

  /**
   * Sends one metadata-only plain-text test DM to the calling organization admin's verified Slack
   * link (or confirmed-email Slack user fallback). Never logs tokens, email addresses or text.
   */
  sendTestDm: adminProcedure.input(installationIdInputSchema).mutation(async ({ ctx, input }) => {
    const { db, slack, ports, settings, logger } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const row = await db.slackInstallation.findFirst({
      where: { id: input.installationId, organizationId },
      select: { id: true, state: true, teamId: true, teamName: true, botTokenSecretRef: true },
    });
    if (row === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such Slack installation." });
    }
    if (row.state !== "active" || row.teamId === null || row.botTokenSecretRef === null) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This Slack installation is not active." });
    }
    const botRef = secretRefSchema.safeParse(row.botTokenSecretRef);
    if (!botRef.success) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This Slack installation has no usable bot token." });
    }
    const botSecret = await ports.adapters.secretStore.get(organizationId, botRef.data);
    if (!botSecret.ok) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The stored Slack bot token could not be read." });
    }

    const [account, organization] = await Promise.all([
      db.user.findUniqueOrThrow({ where: { id: ctx.user.userId }, select: { email: true } }),
      db.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true } }),
    ]);

    const matched = await matchSlackIdentityForDm(
      { db, slack, clock: ports.clock },
      {
        organizationId,
        installationId: input.installationId,
        installationTeamId: row.teamId,
        memberId: ctx.scope.memberId,
        email: account.email,
        botToken: botSecret.value,
      },
    );

    if (!matched.ok) {
      logger.info("slack.test_dm_skipped", { organizationId, installationId: input.installationId, reason: matched.reason });
      switch (matched.reason) {
        case "no-slack-account":
          return {
            ok: false as const,
            words: "Link your Slack account or use a confirmed Slack workspace email to receive a test message.",
          };
        case "refused":
          return {
            ok: false as const,
            words: `Slack refused looking up your account (${matched.code ?? "error"}).`,
          };
        case "unreachable":
          return { ok: false as const, words: "Slack did not answer. Try again in a moment." };
        default:
          return matched.reason satisfies never;
      }
    }

    const dm = renderSlackDm({
      detail: { kind: "test" },
      organizationName: organization.name,
      projectName: null,
      task: null,
      publicUrl: settings.publicUrl,
    });
    const posted = await slack.postDirectMessage({
      botToken: botSecret.value,
      slackUserId: matched.slackUserId,
      text: dm.text,
    });

    if (!posted.ok) {
      logger.info("slack.test_dm_failed", { organizationId, installationId: input.installationId, kind: posted.kind });
      return {
        ok: false as const,
        words: posted.kind === "unreachable" ? "Slack did not answer. Try again in a moment." : `Slack refused the test message (${posted.code}).`,
      };
    }

    logger.info("slack.test_dm_sent", {
      organizationId,
      installationId: input.installationId,
      source: matched.source,
    });

    return {
      ok: true as const,
      words: "Sent a test message to your Slack DMs.",
      matchedBy: matched.source,
    };
  }),

  /** Disconnects a Slack installation and deletes every secret it held from the secret store (org admin). */
  disconnect: adminProcedure.input(disconnectSlackInstallationInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports, logger } = ctx.deps;
    const result = await disconnectSlackInstallation({ db, ...ports }, ctx.scope, input);
    const disconnected = unwrap(result, {
      forbidden: "FORBIDDEN",
      "not-found": "NOT_FOUND",
      "already-revoked": "CONFLICT",
    });
    logger.info("slack.disconnected", {
      organizationId: ctx.scope.organizationId,
      installationId: disconnected.installationId,
      deletedSecrets: disconnected.deletedSecrets,
    });
    return {
      installationId: disconnected.installationId,
      deletedSecrets: disconnected.deletedSecrets,
    };
  }),
});

const linksRouter = router({
  /** Lists the calling member's verified Slack link and F-057 confirmed-email status per active workspace. */
  listMine: memberProcedure.query(async ({ ctx }) => {
    const { db } = ctx.deps;
    const { organizationId, memberId } = ctx.scope;
    const [installations, links, identities] = await Promise.all([
      db.slackInstallation.findMany({
        where: { organizationId, state: "active" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, teamId: true, teamName: true, transport: true },
      }),
      db.slackLink.findMany({
        where: { organizationId, memberId },
        select: { id: true, installationId: true, slackUserId: true, slackDisplayName: true, linkedAt: true },
      }),
      db.slackIdentity.findMany({
        where: { organizationId, memberId, emailConfirmed: true },
        select: { installationId: true, slackUserId: true, slackTeamId: true, checkedAt: true },
      }),
    ]);

    const linkByInstallation = new Map(links.map((link) => [link.installationId, link] as const));
    return {
      workspaces: installations.map((installation) => {
        const link = linkByInstallation.get(installation.id);
        const identity = identities.find(
          (candidate) =>
            (candidate.installationId === installation.id || candidate.installationId === null) &&
            installation.teamId !== null &&
            candidate.slackTeamId === installation.teamId,
        );
        return {
          installationId: slackInstallationIdSchema.parse(installation.id),
          teamId: installation.teamId,
          teamName: installation.teamName,
          transport: installation.transport,
          link:
            link === undefined
              ? null
              : {
                  linkId: slackLinkIdSchema.parse(link.id),
                  slackUserId: link.slackUserId,
                  slackDisplayName: link.slackDisplayName,
                  linkedAt: link.linkedAt.getTime(),
                },
          emailMatch:
            identity === undefined
              ? null
              : {
                  slackUserId: identity.slackUserId,
                  checkedAt: identity.checkedAt.getTime(),
                },
          dmReachable: link !== undefined || identity !== undefined,
        };
      }),
    };
  }),

  /** Creates a single-use private-URL hand-off state (10-minute TTL) for Account › Slack (F-168/c3). */
  createHandOff: memberProcedure.input(installationIdInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports, settings } = ctx.deps;
    const result = await createSlackLinkState(
      { db, clock: ports.clock },
      { kind: "panel", scope: ctx.scope, installationId: input.installationId },
    );
    const created = unwrap(result, {
      "not-found": "NOT_FOUND",
      "installation-not-active": "PRECONDITION_FAILED",
      "invalid-input": "BAD_REQUEST",
    });
    const confirmUrl = `${settings.publicUrl.replace(/\/+$/, "")}/account/slack/link?state=${encodeURIComponent(created.state)}`;
    return {
      stateId: created.stateId,
      state: created.state,
      confirmUrl,
      expiresAt: created.expiresAt,
    };
  }),

  /** Confirms a single-use Slack link state from `/account/slack/link?state=…` or panel hand-off (F-168/c2, c3). */
  confirm: memberProcedure.input(confirmSlackLinkInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports, logger } = ctx.deps;
    const result = await confirmSlackLink({ db, ...ports }, ctx.scope, input);
    const confirmed = unwrap(result, {
      "not-found": "NOT_FOUND",
      "already-used": "CONFLICT",
      expired: "BAD_REQUEST",
      "installation-not-active": "PRECONDITION_FAILED",
      "wrong-member": "FORBIDDEN",
      "already-linked": "CONFLICT",
      "invalid-input": "BAD_REQUEST",
    });
    logger.info("slack.link_confirmed", {
      organizationId: ctx.scope.organizationId,
      installationId: confirmed.installationId,
      memberId: ctx.scope.memberId,
    });
    return {
      linkId: confirmed.linkId,
      installationId: confirmed.installationId,
      slackUserId: confirmed.slackUserId,
    };
  }),

  /** Unlinks the calling member's verified Slack link for an installation (F-168/c3). */
  unlink: memberProcedure.input(unlinkSlackAccountInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports, logger } = ctx.deps;
    const result = await unlinkSlackAccount({ db, ...ports }, ctx.scope, input);
    const unlinked = unwrap(result, { "not-found": "NOT_FOUND" });
    logger.info("slack.link_removed", {
      organizationId: ctx.scope.organizationId,
      installationId: unlinked.installationId,
      memberId: ctx.scope.memberId,
    });
    return {
      installationId: unlinked.installationId,
      unlinked: unlinked.unlinked,
    };
  }),
});

const channelsRouter = router({
  /** Lists Slack channels bound to a project (any project reader). */
  list: projectProcedure("read", z.strictObject({ projectId: projectIdSchema })).query(async ({ ctx, input }) => {
    const { db } = ctx.deps;
    const [result, project] = await Promise.all([
      listProjectSlackChannels(db, ctx.scope, input.projectId),
      db.project.findFirst({
        where: { id: input.projectId, organizationId: ctx.scope.organizationId },
        select: { access: true },
      }),
    ]);
    const listed = unwrap(result, { "not-found": "NOT_FOUND" });
    return {
      projectAccess: project?.access ?? "open",
      channels: listed.channels,
    };
  }),

  /**
   * Lists Slack channels available on an active workspace installation via `conversations.list`,
   * annotated with privacy and binding status (project admin). Never reveals another project's name
   * or ID so restricted projects cannot leak.
   */
  available: projectProcedure("admin", availableChannelsInputSchema).query(async ({ ctx, input }) => {
    const { db, slack, ports } = ctx.deps;
    const organizationId = ctx.scope.organizationId;

    const installation = await db.slackInstallation.findFirst({
      where: { id: input.installationId, organizationId },
      select: { id: true, state: true, botTokenSecretRef: true },
    });
    if (installation === null) {
      throw new TRPCError({ code: "NOT_FOUND", message: "No such Slack installation." });
    }
    if (installation.state !== "active" || installation.botTokenSecretRef === null) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This Slack installation is not active." });
    }
    const botRef = secretRefSchema.safeParse(installation.botTokenSecretRef);
    if (!botRef.success) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "This Slack installation has no usable bot token." });
    }
    const botSecret = await ports.adapters.secretStore.get(organizationId, botRef.data);
    if (!botSecret.ok) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The stored Slack bot token could not be read." });
    }

    const [listed, boundRows] = await Promise.all([
      slack.listChannels({
        botToken: botSecret.value,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      }),
      db.slackProjectChannel.findMany({
        where: { organizationId, installationId: input.installationId },
        select: { slackChannelId: true, projectId: true },
      }),
    ]);

    if (!listed.ok) {
      throw new TRPCError({
        code: listed.kind === "unreachable" ? "BAD_GATEWAY" : "PRECONDITION_FAILED",
        message: listed.kind === "unreachable" ? "Slack did not answer. Try again in a moment." : `Slack refused listing channels (${listed.code}).`,
      });
    }

    const boundProjectByChannel = new Map(boundRows.map((row) => [row.slackChannelId, row.projectId] as const));
    return {
      channels: listed.channels.map((channel) => {
        const boundProjectId = boundProjectByChannel.get(channel.id);
        return {
          id: channel.id,
          name: channel.name,
          isPrivate: channel.isPrivate,
          isExtShared: channel.isExtShared,
          isMember: channel.isMember,
          boundToThisProject: boundProjectId === input.projectId,
          boundToOtherProject: boundProjectId !== undefined && boundProjectId !== input.projectId,
        };
      }),
      nextCursor: listed.nextCursor,
    };
  }),

  /** Binds a Slack channel to a project (project admin; private channels require a restricted project + confirmation, Q399). */
  bind: projectProcedure("admin", bindSlackChannelInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await bindSlackChannel({ db, ...ports }, ctx.scope, input);
    const bound = unwrap(result, {
      "not-found": "NOT_FOUND",
      forbidden: "FORBIDDEN",
      "installation-not-found": "NOT_FOUND",
      "installation-not-active": "PRECONDITION_FAILED",
      "private-channel-requires-restricted-project": "PRECONDITION_FAILED",
      "private-access-confirmation-required": "PRECONDITION_FAILED",
      "channel-already-bound": "CONFLICT",
    });
    return {
      channelId: bound.channelId,
      projectId: bound.projectId,
      installationId: bound.installationId,
      slackChannelId: bound.slackChannelId,
      channelName: bound.channelName,
      isPrivate: bound.isPrivate,
    };
  }),

  /** Unbinds a Slack channel from a project without touching tasks or threads (project admin). */
  unbind: projectProcedure("admin", unbindSlackChannelInputSchema).mutation(async ({ ctx, input }) => {
    const { db, ports } = ctx.deps;
    const result = await unbindSlackChannel({ db, ...ports }, ctx.scope, input);
    const unbound = unwrap(result, {
      "not-found": "NOT_FOUND",
      forbidden: "FORBIDDEN",
    });
    return {
      channelId: unbound.channelId,
      unbound: unbound.unbound,
    };
  }),
});

export const slackRouter = router({
  installations: installationsRouter,
  links: linksRouter,
  channels: channelsRouter,
});
