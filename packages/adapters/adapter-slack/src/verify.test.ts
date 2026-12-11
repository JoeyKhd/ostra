import { Buffer } from "node:buffer";

import { signSlackRequest } from "@ostra/adapter-sdk/testing";
import { describe, expect, it } from "vitest";

import { SLACK_REPLAY_WINDOW_SECONDS, verifySlackSignature } from "./index.ts";

// HTTP-mode Slack request signature verification tests (M15 ticket 03; F-167/c4).

describe("verifySlackSignature", () => {
  const secret = "8f742231b10e8888abcd99yyyzzz85a5";
  const nowSeconds = 1_700_000_500;
  const rawBody = JSON.stringify({ type: "url_verification", challenge: "challenge-xyz" });

  it("F-167/c4: accepts valid X-Slack-Signature and X-Slack-Request-Timestamp for string and raw bytes within 5-minute window", () => {
    const headers = signSlackRequest(rawBody, secret, nowSeconds);
    expect(
      verifySlackSignature({
        rawBody,
        timestampHeader: headers["X-Slack-Request-Timestamp"],
        signatureHeader: headers["X-Slack-Signature"],
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: true, timestampSeconds: nowSeconds });

    const bytes = Buffer.from(rawBody, "utf8");
    const edgePast = signSlackRequest(bytes, secret, nowSeconds - SLACK_REPLAY_WINDOW_SECONDS);
    expect(
      verifySlackSignature({
        rawBody: bytes,
        timestampHeader: edgePast["X-Slack-Request-Timestamp"],
        signatureHeader: edgePast["X-Slack-Signature"],
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: true, timestampSeconds: nowSeconds - SLACK_REPLAY_WINDOW_SECONDS });

    const edgeFuture = signSlackRequest(bytes, secret, nowSeconds + SLACK_REPLAY_WINDOW_SECONDS);
    expect(
      verifySlackSignature({
        rawBody: bytes,
        timestampHeader: edgeFuture["X-Slack-Request-Timestamp"],
        signatureHeader: edgeFuture["X-Slack-Signature"],
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: true, timestampSeconds: nowSeconds + SLACK_REPLAY_WINDOW_SECONDS });
  });

  it("F-167/c4: rejects missing headers, non-integer timestamps, stale >5-minute replays, wrong secrets and tampered bodies without leaking secret", () => {
    const valid = signSlackRequest(rawBody, secret, nowSeconds);

    expect(
      verifySlackSignature({
        rawBody,
        timestampHeader: undefined,
        signatureHeader: valid["X-Slack-Signature"],
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: false, reason: "missing-headers" });

    expect(
      verifySlackSignature({
        rawBody,
        timestampHeader: valid["X-Slack-Request-Timestamp"],
        signatureHeader: null,
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: false, reason: "missing-headers" });

    expect(
      verifySlackSignature({
        rawBody,
        timestampHeader: valid["X-Slack-Request-Timestamp"],
        signatureHeader: valid["X-Slack-Signature"],
        signingSecret: "",
        nowSeconds,
      }),
    ).toEqual({ ok: false, reason: "missing-secret" });

    for (const badTs of ["1700000500.5", "1700000500abc", "-1", "not-a-number"]) {
      expect(
        verifySlackSignature({
          rawBody,
          timestampHeader: badTs,
          signatureHeader: valid["X-Slack-Signature"],
          signingSecret: secret,
          nowSeconds,
        }),
      ).toEqual({ ok: false, reason: "invalid-timestamp" });
    }

    const oldHeaders = signSlackRequest(rawBody, secret, nowSeconds - SLACK_REPLAY_WINDOW_SECONDS - 1);
    expect(
      verifySlackSignature({
        rawBody,
        timestampHeader: oldHeaders["X-Slack-Request-Timestamp"],
        signatureHeader: oldHeaders["X-Slack-Signature"],
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: false, reason: "stale-timestamp" });

    const futureHeaders = signSlackRequest(rawBody, secret, nowSeconds + SLACK_REPLAY_WINDOW_SECONDS + 1);
    expect(
      verifySlackSignature({
        rawBody,
        timestampHeader: futureHeaders["X-Slack-Request-Timestamp"],
        signatureHeader: futureHeaders["X-Slack-Signature"],
        signingSecret: secret,
        nowSeconds,
      }),
    ).toEqual({ ok: false, reason: "stale-timestamp" });

    const tampered = verifySlackSignature({
      rawBody: `${rawBody} `,
      timestampHeader: valid["X-Slack-Request-Timestamp"],
      signatureHeader: valid["X-Slack-Signature"],
      signingSecret: secret,
      nowSeconds,
    });
    expect(tampered).toEqual({ ok: false, reason: "invalid-signature" });

    const wrongSecret = verifySlackSignature({
      rawBody,
      timestampHeader: valid["X-Slack-Request-Timestamp"],
      signatureHeader: valid["X-Slack-Signature"],
      signingSecret: "different-signing-secret",
      nowSeconds,
    });
    expect(wrongSecret).toEqual({ ok: false, reason: "invalid-signature" });

    const wrongPrefix = verifySlackSignature({
      rawBody,
      timestampHeader: valid["X-Slack-Request-Timestamp"],
      signatureHeader: valid["X-Slack-Signature"].replace(/^v0=/, "v1="),
      signingSecret: secret,
      nowSeconds,
    });
    expect(wrongPrefix).toEqual({ ok: false, reason: "invalid-signature" });

    const surface = JSON.stringify({ tampered, wrongSecret, wrongPrefix });
    expect(surface).not.toContain(secret);
    expect(surface).not.toContain("different-signing-secret");
  });
});
