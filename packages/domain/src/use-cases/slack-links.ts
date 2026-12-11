import { createHash, randomBytes } from "node:crypto";

import type { Db } from "@ostra/db";
import {
  memberIdSchema,
  organizationIdSchema,
  projectIdSchema,
  slackInstallationIdSchema,
  slackLinkIdSchema,
} from "@ostra/protocol";
import type { MemberId, OrganizationId, ProjectId, SlackInstallationId, SlackLinkId } from "@ostra/protocol";
import { z } from "zod";

import { scopeForMembership } from "../access.ts";
import type { MemberScope, ProjectRole } from "../access.ts";
import type { Ports } from "../ports.ts";
import type { UseCaseResult } from "./common.ts";
import type { SlackConnectKit } from "./slack-installation.ts";

// Milestone 15, ticket 04 (F-168, F-057/c5; ADR 0078, Q398): verified Slack links (`SlackLink`)
// required for every inbound Slack action, single-use signed link hand-off state (`SlackLinkState`,
// 10-minute TTL, SHA-256 hash stored only), unlinking, actor resolution (never using email), and
// confirmed-email fallback (`SlackIdentity`) strictly limited to one-way F-057 notification DMs.

/** How long a Slack link state nonce stays valid (10 minutes, F-168/c2). */
export const SLACK_LINK_STATE_TTL_MS = 10 * 60_000;

const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

const slackUserIdSchema = z
  .string()
  .trim()
  .regex(/^[UW][A-Z0-9_]{2,63}$/, "a Slack user ID");

export type SlackLinkDeps = Pick<Ports, "audit" | "notices" | "clock"> & {
  readonly db: Db;
};

// ---------- create link state (standardized app auth OR Account › Slack hand-off) ----------

export type CreateSlackLinkStateInput =
  | {
      /** Initiated inside Slack via `user_connection` → `apps.user.connection.requestAuth`. */
      readonly kind: "slack";
      readonly organizationId: OrganizationId;
      readonly installationId: SlackInstallationId;
      readonly slackUserId: string;
    }
  | {
      /** Initiated in the panel on Account › Slack (private-URL hand-off, F-168/c3). */
      readonly kind: "panel";
      readonly scope: MemberScope;
      readonly installationId: SlackInstallationId;
    };

export type CreateSlackLinkStateResult = UseCaseResult<
  {
    readonly stateId: string;
    /** Raw 32-byte single-use state nonce; only its SHA-256 hash is stored. Never log this value. */
    readonly state: string;
    readonly expiresAt: number;
  },
  "not-found" | "installation-not-active" | "invalid-input"
>;

/**
 * Creates a single-use link state (10-minute TTL, SHA-256 hash stored only) for either Slack's
 * standardized app authentication (`user_connection`) or Account › Slack's private-URL hand-off.
 */
export const createSlackLinkState = async (
  deps: Pick<SlackLinkDeps, "db" | "clock">,
  input: CreateSlackLinkStateInput,
): Promise<CreateSlackLinkStateResult> => {
  const organizationId = input.kind === "slack" ? input.organizationId : input.scope.organizationId;
  if (input.kind === "slack" && !slackUserIdSchema.safeParse(input.slackUserId).success) {
    return { ok: false, error: "invalid-input", message: "Invalid Slack user ID." };
  }

  const installation = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId },
    select: { id: true, state: true },
  });
  if (installation === null) {
    return { ok: false, error: "not-found", message: "No such Slack installation." };
  }
  if (installation.state !== "active") {
    return { ok: false, error: "installation-not-active", message: "This Slack installation is not active." };
  }

  const state = randomBytes(32).toString("base64url");
  const stateHash = sha256Hex(state);
  const expiresAt = deps.clock.now() + SLACK_LINK_STATE_TTL_MS;

  const created = await deps.db.slackLinkState.create({
    data: {
      organizationId,
      installationId: input.installationId,
      slackUserId: input.kind === "slack" ? input.slackUserId : null,
      memberId: input.kind === "panel" ? input.scope.memberId : null,
      stateHash,
      expiresAt: new Date(expiresAt),
    },
    select: { id: true },
  });

  return { ok: true, stateId: created.id, state, expiresAt };
};

// ---------- confirm link (single-use, active member, same organization) ----------

export const confirmSlackLinkInputSchema = z.strictObject({
  /** Raw single-use state nonce from `/account/slack/link?state=…` or panel hand-off. */
  state: z.string().trim().min(16).max(512),
  /** Required when confirming a panel-initiated hand-off; must match when Slack-initiated. */
  slackUserId: slackUserIdSchema.optional(),
  /** Untrusted display label from Slack (shown in UI only, never logged or trusted). */
  slackDisplayName: z.string().trim().min(1).max(200).nullable().optional(),
});
export type ConfirmSlackLinkInput = z.infer<typeof confirmSlackLinkInputSchema>;

export type ConfirmSlackLinkResult = UseCaseResult<
  {
    readonly linkId: SlackLinkId;
    readonly installationId: SlackInstallationId;
    readonly slackUserId: string;
  },
  "not-found" | "already-used" | "expired" | "installation-not-active" | "wrong-member" | "already-linked" | "invalid-input"
>;

/**
 * Confirms a Slack link (F-168/c2, c3): validates the SHA-256 hash, single-use flag, 10-minute TTL,
 * active installation and active membership in the same organization, prevents hijacking another
 * member's Slack user ID, writes `SlackLink`, and audits `slack.linked`.
 */
export const confirmSlackLink = async (
  deps: SlackLinkDeps,
  scope: MemberScope,
  input: ConfirmSlackLinkInput,
): Promise<ConfirmSlackLinkResult> => {
  const stateHash = sha256Hex(input.state);
  const now = deps.clock.now();

  return deps.db.$transaction(async (tx): Promise<ConfirmSlackLinkResult> => {
    const stateRow = await tx.slackLinkState.findFirst({
      where: { stateHash, organizationId: scope.organizationId },
      include: { installation: { select: { id: true, state: true } } },
    });
    if (stateRow === null) {
      return { ok: false, error: "not-found", message: "No such Slack link request." };
    }
    if (stateRow.consumedAt !== null) {
      return { ok: false, error: "already-used", message: "This Slack link request has already been used." };
    }
    if (now > stateRow.expiresAt.getTime()) {
      return { ok: false, error: "expired", message: "This Slack link request has expired. Start again." };
    }
    if (stateRow.installation.state !== "active") {
      return { ok: false, error: "installation-not-active", message: "This Slack installation is not active." };
    }
    if (stateRow.memberId !== null && stateRow.memberId !== scope.memberId) {
      return { ok: false, error: "wrong-member", message: "This Slack link request belongs to another member." };
    }

    const slackUserId = stateRow.slackUserId ?? input.slackUserId ?? null;
    if (slackUserId === null) {
      return { ok: false, error: "invalid-input", message: "A Slack user ID is required to complete this link." };
    }
    if (stateRow.slackUserId !== null && input.slackUserId !== undefined && input.slackUserId !== stateRow.slackUserId) {
      return { ok: false, error: "invalid-input", message: "The Slack user ID does not match this link request." };
    }

    const member = await tx.member.findFirst({
      where: { id: scope.memberId, organizationId: scope.organizationId, state: "active" },
      select: { id: true },
    });
    if (member === null) {
      return { ok: false, error: "not-found", message: "No active membership found." };
    }

    // Refuse if another member of this installation already holds this Slack user ID.
    const conflict = await tx.slackLink.findUnique({
      where: { installationId_slackUserId: { installationId: stateRow.installationId, slackUserId } },
      select: { memberId: true },
    });
    if (conflict !== null && conflict.memberId !== scope.memberId) {
      return { ok: false, error: "already-linked", message: "That Slack user is already linked to another member." };
    }

    // Single-use compare-and-set so concurrent confirms cannot both succeed.
    const consumed = await tx.slackLinkState.updateMany({
      where: { id: stateRow.id, consumedAt: null },
      data: { consumedAt: new Date(now) },
    });
    if (consumed.count !== 1) {
      return { ok: false, error: "already-used", message: "This Slack link request has already been used." };
    }

    const link = await tx.slackLink.upsert({
      where: { installationId_memberId: { installationId: stateRow.installationId, memberId: scope.memberId } },
      create: {
        organizationId: scope.organizationId,
        installationId: stateRow.installationId,
        memberId: scope.memberId,
        slackUserId,
        slackDisplayName: input.slackDisplayName ?? null,
        linkedAt: new Date(now),
      },
      update: {
        slackUserId,
        slackDisplayName: input.slackDisplayName ?? null,
        linkedAt: new Date(now),
      },
      select: { id: true },
    });

    const installationId = slackInstallationIdSchema.parse(stateRow.installationId);
    const linkId = slackLinkIdSchema.parse(link.id);

    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: null,
      actor: { kind: "member", id: scope.memberId },
      action: "slack.linked",
      entity: "member",
      entityId: scope.memberId,
      data: { installationId, slackUserId },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: null,
      entity: "member",
      entityId: scope.memberId,
    });

    return { ok: true, linkId, installationId, slackUserId };
  });
};

// ---------- unlink (F-168/c3) ----------

export const unlinkSlackAccountInputSchema = z.strictObject({
  installationId: slackInstallationIdSchema,
});
export type UnlinkSlackAccountInput = z.infer<typeof unlinkSlackAccountInputSchema>;

export type UnlinkSlackAccountResult = UseCaseResult<
  { readonly installationId: SlackInstallationId; readonly unlinked: true },
  "not-found"
>;

/**
 * Unlinks a member's verified Slack link for one installation (F-168/c3). Immediately blocks all
 * subsequent inbound Slack actions from that Slack user and audits `slack.unlinked`.
 */
export const unlinkSlackAccount = async (
  deps: SlackLinkDeps,
  scope: MemberScope,
  input: UnlinkSlackAccountInput,
): Promise<UnlinkSlackAccountResult> =>
  deps.db.$transaction(async (tx): Promise<UnlinkSlackAccountResult> => {
    const existing = await tx.slackLink.findFirst({
      where: {
        organizationId: scope.organizationId,
        installationId: input.installationId,
        memberId: scope.memberId,
      },
      select: { id: true, slackUserId: true },
    });
    if (existing === null) {
      return { ok: false, error: "not-found", message: "No Slack account is linked for this workspace." };
    }
    await tx.slackLink.delete({ where: { id: existing.id } });
    await deps.audit.recordInTx(tx, {
      organizationId: scope.organizationId,
      projectId: null,
      actor: { kind: "member", id: scope.memberId },
      action: "slack.unlinked",
      entity: "member",
      entityId: scope.memberId,
      data: { installationId: input.installationId, slackUserId: existing.slackUserId },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: scope.organizationId,
      projectId: null,
      entity: "member",
      entityId: scope.memberId,
    });
    return { ok: true, installationId: input.installationId, unlinked: true };
  });

// ---------- inbound actor resolution (F-168/c1, c4, c6; Q398: email NEVER authorizes actions) ----------

export type ResolveSlackActorInput = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  /** The installation's own Slack workspace `teamId`. */
  readonly installationTeamId: string;
  readonly slackUserId: string;
  /** The Slack user's `team_id` from the event or `users.info`, if present. */
  readonly userTeamId?: string | null;
  readonly isBot?: boolean;
  readonly isStranger?: boolean;
  readonly deleted?: boolean;
};

export type SlackActorResolution =
  | { readonly kind: "linked"; readonly linkId: SlackLinkId; readonly memberId: MemberId; readonly scope: MemberScope }
  | { readonly kind: "unlinked" }
  | { readonly kind: "ignored"; readonly reason: "bot" | "outsider" | "deleted" };

/**
 * Resolves an inbound Slack user to an active ostra member for actions (starting, steering,
 * stopping, reopening, answering). Bots and Slack Connect outsiders are ignored; unlinked users
 * never fall back to `SlackIdentity` or email matching (F-168/c1, c4, c6; Q398).
 */
export const resolveSlackActor = async (
  db: Pick<Db, "slackLink">,
  input: ResolveSlackActorInput,
): Promise<SlackActorResolution> => {
  if (input.isBot === true) {
    return { kind: "ignored", reason: "bot" };
  }
  if (input.isStranger === true || (input.userTeamId !== undefined && input.userTeamId !== null && input.userTeamId !== input.installationTeamId)) {
    return { kind: "ignored", reason: "outsider" };
  }
  if (input.deleted === true) {
    return { kind: "ignored", reason: "deleted" };
  }

  const link = await db.slackLink.findFirst({
    where: {
      organizationId: input.organizationId,
      installationId: input.installationId,
      slackUserId: input.slackUserId,
    },
    select: {
      id: true,
      memberId: true,
      member: {
        select: {
          id: true,
          organizationId: true,
          role: true,
          state: true,
          projectMemberships: { select: { projectId: true, role: true } },
        },
      },
    },
  });

  if (link === null) {
    return { kind: "unlinked" };
  }

  const projectRoles = new Map<ProjectId, ProjectRole>(
    link.member.projectMemberships.map((pm) => [projectIdSchema.parse(pm.projectId), pm.role]),
  );
  const role: MemberScope["role"] = link.member.role === "admin" ? "admin" : "member";
  const scope = scopeForMembership(
    {
      organizationId: organizationIdSchema.parse(link.member.organizationId),
      memberId: memberIdSchema.parse(link.member.id),
      role,
      state: link.member.state,
    },
    projectRoles,
  );
  if (scope === null) {
    return { kind: "unlinked" };
  }

  return {
    kind: "linked",
    linkId: slackLinkIdSchema.parse(link.id),
    memberId: scope.memberId,
    scope,
  };
};

// ---------- F-057 one-way DM recipient resolution (verified link first, confirmed-email fallback) ----------

export type MatchSlackIdentityForDmInput = {
  readonly organizationId: OrganizationId;
  readonly installationId: SlackInstallationId;
  readonly installationTeamId: string;
  readonly memberId: MemberId;
  /** The member's email address (never logged). */
  readonly email: string | null;
  /** Bot token from the secret store, used only if an uncached email lookup is needed. Never logged. */
  readonly botToken: string;
};

export type MatchSlackIdentityForDmResult =
  | { readonly ok: true; readonly slackUserId: string; readonly source: "link" | "cached-email" | "email-lookup" }
  | { readonly ok: false; readonly reason: "no-slack-account" | "refused" | "unreachable"; readonly code?: string };

/**
 * Resolves the target Slack user ID for a one-way F-057 notification DM (F-057/c5, Q398):
 * 1. Checks verified `SlackLink` first.
 * 2. Falls back to cached confirmed-email `SlackIdentity` matching the same installation, team and email.
 * 3. Falls back to `users.lookupByEmail`, accepting ONLY when `isEmailConfirmed === true`,
 *    `!isRestricted`, `!isUltraRestricted`, `!isBot`, `!deleted`, `!isStranger`, and `teamId === installationTeamId`.
 * Unmatched members return `no-slack-account` (skipped, never failing other members).
 */
export const matchSlackIdentityForDm = async (
  deps: { readonly db: Pick<Db, "slackLink" | "slackIdentity">; readonly slack: Pick<SlackConnectKit, "lookupUserByEmail">; readonly clock: Ports["clock"] },
  input: MatchSlackIdentityForDmInput,
): Promise<MatchSlackIdentityForDmResult> => {
  // 1. Verified Slack link takes precedence.
  const link = await deps.db.slackLink.findFirst({
    where: {
      organizationId: input.organizationId,
      installationId: input.installationId,
      memberId: input.memberId,
    },
    select: { slackUserId: true },
  });
  if (link !== null) {
    return { ok: true, slackUserId: link.slackUserId, source: "link" };
  }

  const email = input.email?.trim().toLowerCase() ?? "";
  if (email === "") {
    return { ok: false, reason: "no-slack-account" };
  }

  // 2. Cached confirmed-email identity for this installation & workspace.
  const cached = await deps.db.slackIdentity.findFirst({
    where: {
      organizationId: input.organizationId,
      installationId: input.installationId,
      memberId: input.memberId,
      slackTeamId: input.installationTeamId,
      emailConfirmed: true,
    },
    select: { slackUserId: true, matchedEmail: true },
  });
  if (cached !== null && cached.matchedEmail.toLowerCase() === email) {
    return { ok: true, slackUserId: cached.slackUserId, source: "cached-email" };
  }

  // 3. Live `users.lookupByEmail` with strict Q398 guardrails.
  const lookedUp = await deps.slack.lookupUserByEmail({ botToken: input.botToken, email });
  switch (lookedUp.kind) {
    case "not-found":
      return { ok: false, reason: "no-slack-account" };
    case "refused":
      return { ok: false, reason: "refused", code: lookedUp.code };
    case "unreachable":
      return { ok: false, reason: "unreachable" };
    case "found": {
      const user = lookedUp.user;
      const eligible =
        user.isEmailConfirmed &&
        !user.isRestricted &&
        !user.isUltraRestricted &&
        !user.isBot &&
        !user.deleted &&
        !user.isStranger &&
        user.teamId === input.installationTeamId;
      if (!eligible) {
        return { ok: false, reason: "no-slack-account" };
      }

      const now = new Date(deps.clock.now());
      const existing = await deps.db.slackIdentity.findFirst({
        where: {
          organizationId: input.organizationId,
          installationId: input.installationId,
          memberId: input.memberId,
        },
        select: { id: true },
      });
      if (existing === null) {
        await deps.db.slackIdentity.create({
          data: {
            organizationId: input.organizationId,
            installationId: input.installationId,
            memberId: input.memberId,
            slackUserId: user.slackUserId,
            slackTeamId: user.teamId,
            matchedEmail: email,
            emailConfirmed: true,
            checkedAt: now,
          },
        });
      } else {
        await deps.db.slackIdentity.update({
          where: { id: existing.id },
          data: {
            slackUserId: user.slackUserId,
            slackTeamId: user.teamId,
            matchedEmail: email,
            emailConfirmed: true,
            checkedAt: now,
          },
        });
      }
      return { ok: true, slackUserId: user.slackUserId, source: "email-lookup" };
    }
    default:
      return lookedUp satisfies never;
  }
};
