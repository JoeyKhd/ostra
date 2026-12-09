import { randomBytes, randomUUID } from "node:crypto";

import { organizationIdSchema, runnerIdSchema, runnerLimits } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { createAccessTokens } from "./access-token.ts";

// A runner's access token lives 10 minutes (ADR 0034): core takes it until the moment it expires,
// and refuses it from then on (the security review's gap at `access-token.ts`'s expiry check).

const NOW = 1_800_000_000_000;
const organizationId = organizationIdSchema.parse(randomUUID());
const runnerId = runnerIdSchema.parse(randomUUID());

describe("a runner's access token", () => {
  it("F-091/c2: is taken for its 10 minutes and refused at their end and after", () => {
    const tokens = createAccessTokens(randomBytes(32));
    const { accessToken, expiresAt } = tokens.issue(runnerId, organizationId, NOW);
    expect(expiresAt).toBe(NOW + runnerLimits.accessTokenTtlMs);
    expect(runnerLimits.accessTokenTtlMs).toBe(10 * 60_000);
    expect(tokens.verify(accessToken, NOW)).toEqual({ runnerId, organizationId, expiresAt });
    expect(tokens.verify(accessToken, expiresAt - 1)).not.toBeNull();
    expect(tokens.verify(accessToken, expiresAt)).toBeNull();
    expect(tokens.verify(accessToken, expiresAt + 60 * 60_000)).toBeNull();
  });
});
