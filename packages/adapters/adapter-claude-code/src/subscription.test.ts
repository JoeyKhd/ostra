import { subscriptionUsageSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { readClaudeSubscriptionReply } from "./subscription.ts";

// A reply's unified rate-limit headers, read as Claude Code's own client reads them
// (`research/claude-code-acp.md` §8.8, the spike): fractions of each window, resets in Unix
// seconds, and the 429's representative claim naming the window at its limit.

const RESET_5H = 1_765_400_000;
const RESET_7D = 1_765_900_000;

const unified = (fields: Readonly<Record<string, string>>): Headers =>
  new Headers(Object.fromEntries(Object.entries(fields).map(([name, value]) => [`anthropic-ratelimit-unified-${name}`, value])));

describe("a Claude subscription's reply headers (F-018)", () => {
  it("F-018/c11: a reply's headers become the 5-hour and weekly figures, with their resets and extra usage", () => {
    const reading = readClaudeSubscriptionReply(
      200,
      unified({
        status: "allowed_warning",
        "5h-utilization": "0.42",
        "5h-reset": String(RESET_5H),
        "7d-utilization": "0.91",
        "7d-reset": String(RESET_7D),
        "overage-status": "allowed",
        "representative-claim": "seven_day",
      }),
    );
    expect(reading).toEqual({
      usage: {
        fiveHour: { used: 0.42, resetAt: RESET_5H * 1000 },
        sevenDay: { used: 0.91, resetAt: RESET_7D * 1000 },
        status: "allowed_warning",
        overageInUse: true,
      },
      limit: null,
    });
    // What comes out fits the protocol's figures, which reject anything else.
    expect(subscriptionUsageSchema.safeParse(reading?.usage).success).toBe(true);
  });

  it("F-018/c11: a reply without the headers says nothing; a missing status reads allowed; a bad value is dropped, never passed on", () => {
    expect(readClaudeSubscriptionReply(200, new Headers({ "content-type": "application/json", "anthropic-ratelimit-tokens-remaining": "10" }))).toBeNull();

    const partial = readClaudeSubscriptionReply(200, unified({ "5h-utilization": "0.1" }));
    expect(partial).toEqual({ usage: { fiveHour: { used: 0.1, resetAt: null }, sevenDay: null, status: "allowed", overageInUse: false }, limit: null });

    const odd = readClaudeSubscriptionReply(
      200,
      unified({ status: "a-status-from-next-year", "5h-utilization": "1.7", "5h-reset": "soon", "7d-utilization": "NaN", "overage-status": "rejected" }),
    );
    expect(odd).toEqual({ usage: { fiveHour: null, sevenDay: null, status: "allowed", overageInUse: false }, limit: null });
    expect(JSON.stringify(odd)).not.toContain("a-status-from-next-year");
  });

  it("F-018/c12: a 429's limit takes its window from the representative claim and its reset from that window", () => {
    const fiveHour = readClaudeSubscriptionReply(
      429,
      unified({ status: "rejected", "5h-utilization": "1", "5h-reset": String(RESET_5H), "7d-utilization": "0.6", "7d-reset": String(RESET_7D), "representative-claim": "five_hour", reset: String(RESET_7D) }),
    );
    expect(fiveHour?.limit).toEqual({ window: "five_hour", resetAt: RESET_5H * 1000 });
    expect(fiveHour?.usage?.status).toBe("rejected");

    const weekly = readClaudeSubscriptionReply(429, unified({ status: "rejected", "7d-utilization": "1", "7d-reset": String(RESET_7D), "representative-claim": "seven_day" }));
    expect(weekly?.limit).toEqual({ window: "seven_day", resetAt: RESET_7D * 1000 });

    // A model's own weekly window has no utilization header of its own: the reply's overall reset.
    const opus = readClaudeSubscriptionReply(429, unified({ status: "rejected", "representative-claim": "seven_day_opus", reset: String(RESET_7D) }));
    expect(opus?.limit).toEqual({ window: "seven_day_opus", resetAt: RESET_7D * 1000 });

    // A claim this build doesn't know is `other`; no reset at all is `null`, for core to decide.
    const unknown = readClaudeSubscriptionReply(429, unified({ status: "rejected", "representative-claim": "lunar_cycle" }));
    expect(unknown?.limit).toEqual({ window: "other", resetAt: null });

    // A 429 that isn't the subscription's (no unified header) isn't a limit.
    expect(readClaudeSubscriptionReply(429, new Headers({ "retry-after": "30" }))).toBeNull();
  });
});
