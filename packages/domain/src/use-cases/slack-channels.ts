import { Prisma } from "@ostra/db";
import type { Db } from "@ostra/db";
import {
  organizationIdSchema,
  projectIdSchema,
  slackInstallationIdSchema,
  slackProjectChannelIdSchema,
} from "@ostra/protocol";
import type { ProjectId, SlackInstallationId, SlackProjectChannelId } from "@ostra/protocol";
import { z } from "zod";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import type { Ports } from "../ports.ts";
import type { UseCaseResult } from "./common.ts";

// Milestone 15, ticket 04 (F-169/c1, c3; ADR 0078, Q399): binding and unbinding Slack channels on a
// project. Private Slack channels (`isPrivate: true`) may be bound ONLY to a restricted project
// (F-087) after the project admin explicitly confirms that every member of the restricted project
// may read tasks started from the channel. Unbinding removes the binding without touching existing
// tasks or task threads.

const slackChannelIdSchema = z
  .string()
  .trim()
  .regex(/^[CG][A-Z0-9_]{2,63}$/, "a Slack channel ID");

const channelNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .transform((value) => value.replace(/^#/, ""));

export type SlackChannelDeps = Pick<Ports, "audit" | "notices" | "clock"> & {
  readonly db: Db;
};

const isUniqueViolation = (error: unknown): boolean => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

// ---------- bind ----------

export const bindSlackChannelInputSchema = z.strictObject({
  projectId: projectIdSchema,
  installationId: slackInstallationIdSchema,
  slackChannelId: slackChannelIdSchema,
  channelName: channelNameSchema,
  isPrivate: z.boolean(),
  /** Required to be `true` when `isPrivate` is `true` on a restricted project (Q399). */
  confirmPrivateAccess: z.boolean().optional(),
});
export type BindSlackChannelInput = z.infer<typeof bindSlackChannelInputSchema>;

export type BindSlackChannelResult = UseCaseResult<
  {
    readonly channelId: SlackProjectChannelId;
    readonly projectId: ProjectId;
    readonly installationId: SlackInstallationId;
    readonly slackChannelId: string;
    readonly channelName: string;
    readonly isPrivate: boolean;
  },
  | "not-found"
  | "forbidden"
  | "installation-not-found"
  | "installation-not-active"
  | "private-channel-requires-restricted-project"
  | "private-access-confirmation-required"
  | "channel-already-bound"
>;

/**
 * Binds a Slack channel from an active organization installation to a project (F-169/c1, c3; Q399).
 * Refuses binding a private channel to an open project, and requires `confirmPrivateAccess: true`
 * on a restricted project. Audited `slack.channel-bound`.
 */
export const bindSlackChannel = async (
  deps: SlackChannelDeps,
  scope: MemberScope,
  input: BindSlackChannelInput,
): Promise<BindSlackChannelResult> => {
  const organizationId = scope.organizationId;
  const project = await deps.db.project.findFirst({
    where: { id: input.projectId, organizationId },
    select: { id: true, organizationId: true, access: true },
  });
  if (project === null) {
    return { ok: false, error: "not-found", message: "No such project." };
  }
  const access = requireProjectAccess(
    scope,
    { id: projectIdSchema.parse(project.id), organizationId: organizationIdSchema.parse(project.organizationId), access: project.access },
    "admin",
  );
  if (!access.ok) {
    return access.code === "not-found"
      ? { ok: false, error: "not-found", message: "No such project." }
      : { ok: false, error: "forbidden", message: "Only a project admin may bind Slack channels." };
  }

  // Q399 / F-169/c3: private channel gate.
  if (input.isPrivate) {
    if (project.access !== "restricted") {
      return {
        ok: false,
        error: "private-channel-requires-restricted-project",
        message: "A private Slack channel can only be bound to a restricted project.",
      };
    }
    if (input.confirmPrivateAccess !== true) {
      return {
        ok: false,
        error: "private-access-confirmation-required",
        message: "Confirm that every member of this restricted project may read tasks started from this private channel.",
      };
    }
  }

  const installation = await deps.db.slackInstallation.findFirst({
    where: { id: input.installationId, organizationId },
    select: { id: true, state: true },
  });
  if (installation === null) {
    return { ok: false, error: "installation-not-found", message: "No such Slack installation." };
  }
  if (installation.state !== "active") {
    return { ok: false, error: "installation-not-active", message: "This Slack installation is not active." };
  }

  const now = new Date(deps.clock.now());
  try {
    return await deps.db.$transaction(async (tx): Promise<BindSlackChannelResult> => {
      const existing = await tx.slackProjectChannel.findUnique({
        where: {
          installationId_slackChannelId: {
            installationId: input.installationId,
            slackChannelId: input.slackChannelId,
          },
        },
        select: { id: true, projectId: true },
      });
      if (existing !== null && existing.projectId !== input.projectId) {
        return {
          ok: false,
          error: "channel-already-bound",
          message: "This Slack channel is already bound to another project.",
        };
      }

      const saved =
        existing === null
          ? await tx.slackProjectChannel.create({
              data: {
                organizationId,
                projectId: input.projectId,
                installationId: input.installationId,
                slackChannelId: input.slackChannelId,
                channelName: input.channelName,
                isPrivate: input.isPrivate,
                privateAccessConfirmedAt: input.isPrivate ? now : null,
                privateAccessConfirmedByMemberId: input.isPrivate ? scope.memberId : null,
                boundByMemberId: scope.memberId,
              },
              select: { id: true, channelName: true, isPrivate: true },
            })
          : await tx.slackProjectChannel.update({
              where: { id: existing.id },
              data: {
                channelName: input.channelName,
                isPrivate: input.isPrivate,
                privateAccessConfirmedAt: input.isPrivate ? now : null,
                privateAccessConfirmedByMemberId: input.isPrivate ? scope.memberId : null,
              },
              select: { id: true, channelName: true, isPrivate: true },
            });

      const channelId = slackProjectChannelIdSchema.parse(saved.id);
      await deps.audit.recordInTx(tx, {
        organizationId,
        projectId: input.projectId,
        actor: { kind: "member", id: scope.memberId },
        action: "slack.channel-bound",
        entity: "project",
        entityId: input.projectId,
        data: {
          installationId: input.installationId,
          slackChannelId: input.slackChannelId,
          isPrivate: saved.isPrivate,
        },
      });
      await deps.notices.emitInTx(tx, {
        organizationId,
        projectId: input.projectId,
        entity: "project",
        entityId: input.projectId,
      });

      return {
        ok: true,
        channelId,
        projectId: input.projectId,
        installationId: input.installationId,
        slackChannelId: input.slackChannelId,
        channelName: saved.channelName,
        isPrivate: saved.isPrivate,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: "channel-already-bound",
        message: "This Slack channel is already bound to another project.",
      };
    }
    throw error;
  }
};

// ---------- unbind ----------

export const unbindSlackChannelInputSchema = z.strictObject({
  projectId: projectIdSchema,
  channelId: slackProjectChannelIdSchema,
});
export type UnbindSlackChannelInput = z.infer<typeof unbindSlackChannelInputSchema>;

export type UnbindSlackChannelResult = UseCaseResult<
  { readonly channelId: SlackProjectChannelId; readonly unbound: true },
  "not-found" | "forbidden"
>;

/**
 * Unbinds a Slack channel from a project (F-169/c1): removes only the `SlackProjectChannel` row
 * without touching any existing tasks or `SlackTaskThread`s. Audited `slack.channel-unbound`.
 */
export const unbindSlackChannel = async (
  deps: SlackChannelDeps,
  scope: MemberScope,
  input: UnbindSlackChannelInput,
): Promise<UnbindSlackChannelResult> => {
  const organizationId = scope.organizationId;
  const project = await deps.db.project.findFirst({
    where: { id: input.projectId, organizationId },
    select: { id: true, organizationId: true, access: true },
  });
  if (project === null) {
    return { ok: false, error: "not-found", message: "No such project." };
  }
  const access = requireProjectAccess(
    scope,
    { id: projectIdSchema.parse(project.id), organizationId: organizationIdSchema.parse(project.organizationId), access: project.access },
    "admin",
  );
  if (!access.ok) {
    return access.code === "not-found"
      ? { ok: false, error: "not-found", message: "No such project." }
      : { ok: false, error: "forbidden", message: "Only a project admin may unbind Slack channels." };
  }

  return deps.db.$transaction(async (tx): Promise<UnbindSlackChannelResult> => {
    const existing = await tx.slackProjectChannel.findFirst({
      where: { id: input.channelId, organizationId, projectId: input.projectId },
      select: { id: true, installationId: true, slackChannelId: true },
    });
    if (existing === null) {
      return { ok: false, error: "not-found", message: "No such bound Slack channel." };
    }
    await tx.slackProjectChannel.delete({ where: { id: existing.id } });
    await deps.audit.recordInTx(tx, {
      organizationId,
      projectId: input.projectId,
      actor: { kind: "member", id: scope.memberId },
      action: "slack.channel-unbound",
      entity: "project",
      entityId: input.projectId,
      data: {
        installationId: existing.installationId,
        slackChannelId: existing.slackChannelId,
      },
    });
    await deps.notices.emitInTx(tx, {
      organizationId,
      projectId: input.projectId,
      entity: "project",
      entityId: input.projectId,
    });
    return { ok: true, channelId: input.channelId, unbound: true };
  });
};

// ---------- list ----------

export type ProjectSlackChannelSummary = {
  readonly channelId: SlackProjectChannelId;
  readonly installationId: SlackInstallationId;
  readonly workspaceName: string | null;
  readonly slackChannelId: string;
  readonly channelName: string;
  readonly isPrivate: boolean;
  readonly privateAccessConfirmedAt: number | null;
  readonly createdAt: number;
};

/** Lists bound Slack channels for a project visible to `scope` (`read` access). */
export const listProjectSlackChannels = async (
  db: Pick<Db, "project" | "slackProjectChannel">,
  scope: MemberScope,
  projectId: ProjectId,
): Promise<UseCaseResult<{ readonly channels: readonly ProjectSlackChannelSummary[] }, "not-found">> => {
  const project = await db.project.findFirst({
    where: { id: projectId, organizationId: scope.organizationId },
    select: { id: true, organizationId: true, access: true },
  });
  if (project === null) {
    return { ok: false, error: "not-found", message: "No such project." };
  }
  const access = requireProjectAccess(
    scope,
    { id: projectIdSchema.parse(project.id), organizationId: organizationIdSchema.parse(project.organizationId), access: project.access },
    "read",
  );
  if (!access.ok) {
    return { ok: false, error: "not-found", message: "No such project." };
  }

  const rows = await db.slackProjectChannel.findMany({
    where: { organizationId: scope.organizationId, projectId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { installation: { select: { teamName: true } } },
  });

  return {
    ok: true,
    channels: rows.map((row) => ({
      channelId: slackProjectChannelIdSchema.parse(row.id),
      installationId: slackInstallationIdSchema.parse(row.installationId),
      workspaceName: row.installation.teamName,
      slackChannelId: row.slackChannelId,
      channelName: row.channelName,
      isPrivate: row.isPrivate,
      privateAccessConfirmedAt: row.privateAccessConfirmedAt?.getTime() ?? null,
      createdAt: row.createdAt.getTime(),
    })),
  };
};
