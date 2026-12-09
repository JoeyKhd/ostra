import type { Db, Tx } from "@ostra/db";
import { deviceSessionIdSchema, runnerRegistrationTokenHash } from "@ostra/domain";
import type { DeviceSessionId, DeviceSessionOwner } from "@ostra/domain";
import { memberIdSchema, organizationIdSchema } from "@ostra/protocol";

// The member's device session, as a personal runner presents it at `POST /runner/v1/register`
// (ADR 0029, Q115). The device flow hands the runner a token, and the panel keeps no login session
// for it: it keeps a registration grant, the token's SHA-256, its account and its organization,
// good for 10 minutes (the pre-launch security review's L-2, `RunnerRegistrationGrant`). Core finds
// the grant by the token's hash and deletes it with the register. Never logged.

export type DeviceSessions = {
  /**
   * Who the grant belongs to, in its organization; `null` when it's unknown or expired, or the
   * account's membership there isn't active (removed, or waiting on its address).
   */
  readonly verify: (token: string) => Promise<DeviceSessionOwner | null>;
  /**
   * Deletes the grant in the caller's transaction, so it goes only if the runner was created.
   * `false` when no grant was left to delete: another register used it first (Q115).
   */
  readonly revokeInTx: (tx: Tx, sessionId: DeviceSessionId) => Promise<boolean>;
};

export const postgresDeviceSessions = (db: Db, now: () => number = Date.now): DeviceSessions => ({
  verify: async (token) => {
    if (token.length < 16 || token.length > 512) {
      return null;
    }
    const grant = await db.runnerRegistrationGrant.findUnique({
      where: { tokenHash: runnerRegistrationTokenHash(token) },
      select: { id: true, userId: true, organizationId: true, expiresAt: true },
    });
    if (grant === null || grant.expiresAt.getTime() <= now()) {
      return null;
    }
    // Only an active membership registers a runner (ADR 0053, the security review's L-1): a removed
    // member, or one whose address isn't verified yet, makes none.
    const member = await db.member.findFirst({
      where: { userId: grant.userId, organizationId: grant.organizationId, state: "active" },
      select: { id: true, organizationId: true },
    });
    if (member === null) {
      return null;
    }
    return {
      sessionId: deviceSessionIdSchema.parse(grant.id),
      memberId: memberIdSchema.parse(member.id),
      organizationId: organizationIdSchema.parse(member.organizationId),
    };
  },
  revokeInTx: async (tx, sessionId) => {
    // A register racing this one waits here on the row, and finds it gone once the first commits.
    const revoked = await tx.runnerRegistrationGrant.deleteMany({ where: { id: sessionId } });
    return revoked.count === 1;
  },
});
