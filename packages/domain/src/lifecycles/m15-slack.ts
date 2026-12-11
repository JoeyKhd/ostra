import type { DbEnum } from "@ostra/db";

import { moveTo, refuse } from "./transition.ts";
import type { Transition } from "./transition.ts";

// Milestone 15's Slack installation lifecycle (F-057, F-167, ADR 0078; spec section 5.4;
// domain-model.md, "Slack installation"). One installation per `(organizationId, teamId)` over
// Socket Mode (default) or HTTP mode. Every secret is a reference in the secret store, never on
// this lifecycle or in its error words.

export type SlackInstallationLifecycle =
  /** Created (OAuth in progress), holding no bot token yet. */
  | { readonly state: Extract<DbEnum.SlackInstallState, "pending">; readonly transport: DbEnum.SlackTransport }
  /** Connected to a workspace: events arrive and F-057 DMs may go out. */
  | {
      readonly state: Extract<DbEnum.SlackInstallState, "active">;
      readonly transport: DbEnum.SlackTransport;
      readonly teamId: string | null;
      readonly teamName: string | null;
      readonly agentSessionsEnabled: boolean;
    }
  /** Slack refused a token or refresh; words and codes only, never a token. */
  | {
      readonly state: Extract<DbEnum.SlackInstallState, "failed">;
      readonly transport: DbEnum.SlackTransport;
      readonly teamId: string | null;
      readonly teamName: string | null;
      readonly reason: string | null;
    }
  /** Disconnected by an admin: all secrets deleted, workspace name kept for history. */
  | {
      readonly state: Extract<DbEnum.SlackInstallState, "revoked">;
      readonly transport: DbEnum.SlackTransport;
      readonly teamName: string | null;
      readonly revokedAt: number | null;
    };

export type SlackInstallationInput =
  | { readonly type: "activate"; readonly teamId: string; readonly teamName: string | null; readonly agentSessionsEnabled: boolean }
  | { readonly type: "fail"; readonly reason: string }
  | { readonly type: "revoke"; readonly at: number };

/** `pending` → `active` ⇄ `failed` → `revoked` (and `pending` → `revoked`). */
export const transitionSlackInstallation = (
  installation: SlackInstallationLifecycle,
  input: SlackInstallationInput,
): Transition<SlackInstallationLifecycle> => {
  switch (installation.state) {
    case "pending":
      switch (input.type) {
        case "activate":
          return moveTo({
            state: "active",
            transport: installation.transport,
            teamId: input.teamId,
            teamName: input.teamName,
            agentSessionsEnabled: input.agentSessionsEnabled,
          });
        case "revoke":
          return moveTo({
            state: "revoked",
            transport: installation.transport,
            teamName: null,
            revokedAt: input.at,
          });
        case "fail":
          return refuse(input, installation.state);
        default:
          return input satisfies never;
      }
    case "active":
      switch (input.type) {
        case "fail":
          return moveTo({
            state: "failed",
            transport: installation.transport,
            teamId: installation.teamId,
            teamName: installation.teamName,
            reason: input.reason,
          });
        case "revoke":
          return moveTo({
            state: "revoked",
            transport: installation.transport,
            teamName: installation.teamName,
            revokedAt: input.at,
          });
        case "activate":
          return refuse(input, installation.state);
        default:
          return input satisfies never;
      }
    case "failed":
      switch (input.type) {
        case "activate":
          return moveTo({
            state: "active",
            transport: installation.transport,
            teamId: input.teamId,
            teamName: input.teamName,
            agentSessionsEnabled: input.agentSessionsEnabled,
          });
        case "revoke":
          return moveTo({
            state: "revoked",
            transport: installation.transport,
            teamName: installation.teamName,
            revokedAt: input.at,
          });
        case "fail":
          return refuse(input, installation.state);
        default:
          return input satisfies never;
      }
    case "revoked":
      switch (input.type) {
        case "activate":
        case "fail":
        case "revoke":
          return refuse(input, installation.state);
        default:
          return input satisfies never;
      }
    default:
      return installation satisfies never;
  }
};

export type SlackInstallationRowLike = {
  readonly state: DbEnum.SlackInstallState;
  readonly transport: DbEnum.SlackTransport;
  readonly teamId: string | null;
  readonly teamName: string | null;
  readonly agentSessionsEnabled: boolean;
  readonly lastError: string | null;
  readonly revokedAt: Date | null;
};

/** Derives the discriminated-union lifecycle state of a `SlackInstallation` row (F-057, F-167). */
export const slackStateOf = (row: SlackInstallationRowLike): SlackInstallationLifecycle => {
  switch (row.state) {
    case "pending":
      return { state: "pending", transport: row.transport };
    case "active":
      return {
        state: "active",
        transport: row.transport,
        teamId: row.teamId,
        teamName: row.teamName,
        agentSessionsEnabled: row.agentSessionsEnabled,
      };
    case "failed":
      return {
        state: "failed",
        transport: row.transport,
        teamId: row.teamId,
        teamName: row.teamName,
        reason: row.lastError,
      };
    case "revoked":
      return {
        state: "revoked",
        transport: row.transport,
        teamName: row.teamName,
        revokedAt: row.revokedAt?.getTime() ?? null,
      };
    default:
      return row.state satisfies never;
  }
};

/** Whether an installation's granted bot scopes include optional thread history scopes (Q397, F-171). */
export const slackHistoryRepliesEnabled = (scopes: readonly string[]): boolean =>
  scopes.includes("channels:history") || scopes.includes("groups:history");
