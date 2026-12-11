import { Buffer } from "node:buffer";

import { hexDigestsEqual, hmacSha256Hex } from "@ostra/adapter-sdk";

// HTTP-mode Slack request verification (F-167/c4, ADR 0078 §1, research §10).
// Validates `X-Slack-Signature` (`v0=<hex>`) and `X-Slack-Request-Timestamp` over the raw request
// bytes before JSON parsing, using constant-time HMAC-SHA256 (`timingSafeEqual`) over
// `v0:<timestamp>:<rawBody>` and rejecting timestamps outside the 5-minute replay window.
// Never returns or logs the signing secret, the computed MAC or the request body.

export const SLACK_SIGNATURE_VERSION = "v0";
export const SLACK_REPLAY_WINDOW_SECONDS = 300;

export type VerifySlackSignatureInput = {
  /** Raw HTTP request body bytes or UTF-8 string before JSON deserialization. */
  readonly rawBody: string | Uint8Array;
  /** Value of the `X-Slack-Request-Timestamp` HTTP header. */
  readonly timestampHeader: string | null | undefined;
  /** Value of the `X-Slack-Signature` HTTP header. */
  readonly signatureHeader: string | null | undefined;
  /** The Slack app's signing secret from the secret store. Never logged. */
  readonly signingSecret: string;
  /** Current Unix timestamp in seconds (default: `Math.floor(Date.now() / 1000)`). */
  readonly nowSeconds?: number;
  /** Allowed replay window in seconds (default: `300`, i.e. 5 minutes). */
  readonly maxSkewSeconds?: number;
};

export type VerifySlackSignatureReason =
  | "missing-secret"
  | "missing-headers"
  | "invalid-timestamp"
  | "stale-timestamp"
  | "invalid-signature";

export type VerifySlackSignatureResult =
  | { readonly ok: true; readonly timestampSeconds: number }
  | { readonly ok: false; readonly reason: VerifySlackSignatureReason };

const SIGNATURE_PREFIX = `${SLACK_SIGNATURE_VERSION}=`;

/**
 * Verifies Slack's HTTP request signature (`X-Slack-Signature` and `X-Slack-Request-Timestamp`)
 * with timing-safe HMAC-SHA256 and a 5-minute replay guard.
 */
export const verifySlackSignature = (input: VerifySlackSignatureInput): VerifySlackSignatureResult => {
  if (input.signingSecret === "") {
    return { ok: false, reason: "missing-secret" };
  }
  const rawTimestamp = input.timestampHeader?.trim() ?? "";
  const rawSignature = input.signatureHeader?.trim() ?? "";
  if (rawTimestamp === "" || rawSignature === "") {
    return { ok: false, reason: "missing-headers" };
  }
  if (!/^\d+$/.test(rawTimestamp)) {
    return { ok: false, reason: "invalid-timestamp" };
  }
  const timestampSeconds = Number.parseInt(rawTimestamp, 10);
  if (!Number.isSafeInteger(timestampSeconds)) {
    return { ok: false, reason: "invalid-timestamp" };
  }
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkewSeconds = input.maxSkewSeconds ?? SLACK_REPLAY_WINDOW_SECONDS;
  if (Math.abs(nowSeconds - timestampSeconds) > maxSkewSeconds) {
    return { ok: false, reason: "stale-timestamp" };
  }
  if (!rawSignature.startsWith(SIGNATURE_PREFIX)) {
    return { ok: false, reason: "invalid-signature" };
  }
  const actualHex = rawSignature.slice(SIGNATURE_PREFIX.length);
  if (actualHex.length !== 64) {
    return { ok: false, reason: "invalid-signature" };
  }
  const bodyBytes = typeof input.rawBody === "string" ? Buffer.from(input.rawBody, "utf8") : Buffer.from(input.rawBody);
  const baseBytes = Buffer.concat([Buffer.from(`${SLACK_SIGNATURE_VERSION}:${rawTimestamp}:`, "utf8"), bodyBytes]);
  const expectedHex = hmacSha256Hex(input.signingSecret, baseBytes);
  if (!hexDigestsEqual(expectedHex, actualHex)) {
    return { ok: false, reason: "invalid-signature" };
  }
  return { ok: true, timestampSeconds };
};
