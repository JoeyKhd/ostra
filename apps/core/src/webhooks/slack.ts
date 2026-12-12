import type { IncomingMessage, ServerResponse } from "node:http";

import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import { verifySlackSignature } from "@ostra/adapter-slack";
import type { Db } from "@ostra/db";
import type { Clock, JobPayload } from "@ostra/domain";
import type { Jobs } from "@ostra/jobs";
import { organizationIdSchema, parseJson, slackInstallationIdSchema } from "@ostra/protocol";
import type { OrganizationId, SlackInstallationId } from "@ostra/protocol";
import { z } from "zod";

import { readBody, sendJson } from "../http.ts";
import { ingestSlackEnvelope } from "../slack/ingest.ts";
import { readSlackSecret } from "../slack/token-refresh.ts";
import { drain, headerMap, WEBHOOK_BODY_MAX_BYTES } from "./inbox.ts";

// HTTP-mode Slack endpoints (F-167/c4, c5; F-171/c4; ADR 0011, ADR 0078 §1):
//   POST /webhooks/slack/:installationId/events
//   POST /webhooks/slack/:installationId/interactivity
// Reads raw request bytes BEFORE JSON/form parsing, verifies `X-Slack-Signature` and
// `X-Slack-Request-Timestamp` (5-minute replay window, constant-time HMAC-SHA256) against the
// installation's `signingSecretSecretRef`, answers `url_verification`, runs `ingestSlackEnvelope`,
// and returns HTTP 200 within 3 seconds (or 503 on DB failure so Slack retries).
// Never logs signing secrets, tokens, or Slack message bodies.

const pathPattern = /^\/webhooks\/slack\/([^/]+)\/(events|interactivity)\/?$/;

const SECRET_CACHE_MS = 5 * 60_000;

const urlVerificationSchema = z.looseObject({
  type: z.literal("url_verification"),
  challenge: z.string().min(1),
});

export type SlackWebhookDeps = {
  readonly db: Db;
  readonly jobs: Pick<Jobs, "sendInTx">;
  readonly secretStore: SecretStoreAdapter;
  readonly clock: Clock;
  readonly logger: Logger;
  /** Statement & transaction deadline in ms (default 2,000 ms to stay inside Slack's 3s budget). */
  readonly insertDeadlineMs?: number;
  /** Optional post-commit hook for sub-3s interactive fast path (Ticket 06). */
  readonly onAccepted?: (payload: JobPayload<"slack.inbound">) => Promise<void> | void;
};

type CachedSecret = { readonly value: string; readonly until: number };

const parseInteractiveHttpBody = (rawText: string, contentType: string): unknown => {
  if (contentType.includes("application/json")) {
    const parsed = parseJson(rawText);
    return parsed.ok ? parsed.value : null;
  }
  const params = new URLSearchParams(rawText);
  const encoded = params.get("payload");
  if (encoded !== null) {
    const parsed = parseJson(encoded);
    return parsed.ok ? parsed.value : null;
  }
  const fallback = parseJson(rawText);
  return fallback.ok ? fallback.value : null;
};

export const createSlackWebhookHandler = (deps: SlackWebhookDeps) => {
  const secretCache = new Map<string, CachedSecret>();

  const signingSecretOf = async (
    organizationId: OrganizationId,
    installationId: SlackInstallationId,
    secretRef: string | null,
  ): Promise<string | null> => {
    if (secretRef === null) {
      return null;
    }
    const cacheKey = `${installationId}:${secretRef}`;
    const now = deps.clock.now();
    const cached = secretCache.get(cacheKey);
    if (cached !== undefined && cached.until > now) {
      return cached.value;
    }
    const secret = await readSlackSecret(deps.secretStore, organizationId, secretRef);
    if (secret === null) {
      return null;
    }
    if (secretCache.size >= 10_000) {
      secretCache.clear();
    }
    secretCache.set(cacheKey, { value: secret, until: now + SECRET_CACHE_MS });
    return secret;
  };

  /** Route handler matching `/webhooks/slack/:installationId/(events|interactivity)`. */
  const handle = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    const match = pathPattern.exec(url.pathname);
    if (match === null) {
      return false;
    }
    if (request.method !== "POST") {
      sendJson(response, 405, { error: "method-not-allowed" }, { allow: "POST" });
      return true;
    }

    const rawId = match[1];
    const endpoint = match[2] === "interactivity" ? "interactivity" : "events";
    let decodedId: string;
    try {
      decodedId = decodeURIComponent(rawId ?? "");
    } catch {
      request.resume();
      sendJson(response, 404, { error: "not-found" });
      return true;
    }
    const parsedId = slackInstallationIdSchema.safeParse(decodedId);
    if (!parsedId.success) {
      request.resume();
      sendJson(response, 404, { error: "not-found" });
      return true;
    }

    const row = await deps.db.slackInstallation.findUnique({
      where: { id: parsedId.data },
      select: {
        id: true,
        organizationId: true,
        state: true,
        signingSecretSecretRef: true,
      },
    });
    if (row === null) {
      request.resume();
      sendJson(response, 404, { error: "not-found" });
      return true;
    }
    if (row.state === "revoked") {
      request.resume();
      sendJson(response, 410, { error: "gone" });
      return true;
    }

    const organizationId = organizationIdSchema.parse(row.organizationId);
    const installationId = slackInstallationIdSchema.parse(row.id);
    const logger = deps.logger.child({ component: "slack-webhook", organizationId, installationId, endpoint });
    const headers = headerMap(request);

    const declared = Number(headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > WEBHOOK_BODY_MAX_BYTES) {
      logger.warn("slack.webhook.refused", { reason: "too-large", bytes: declared });
      await drain(request, 5_000);
      sendJson(response, 413, { error: "payload-too-large" }, { connection: "close" });
      return true;
    }

    const rawBody = await readBody(request, WEBHOOK_BODY_MAX_BYTES);
    if (rawBody === "too-large") {
      logger.warn("slack.webhook.refused", { reason: "too-large" });
      sendJson(response, 413, { error: "payload-too-large" }, { connection: "close" });
      return true;
    }
    if (rawBody === "timeout") {
      sendJson(response, 400, { error: "incomplete" });
      return true;
    }

    const signingSecret = await signingSecretOf(organizationId, installationId, row.signingSecretSecretRef);
    if (signingSecret === null) {
      logger.warn("slack.webhook.refused", { reason: "no-signing-secret" });
      sendJson(response, 404, { error: "not-found" });
      return true;
    }

    const verified = verifySlackSignature({
      rawBody,
      timestampHeader: headers["x-slack-request-timestamp"],
      signatureHeader: headers["x-slack-signature"],
      signingSecret,
      nowSeconds: Math.floor(deps.clock.now() / 1000),
    });
    if (!verified.ok) {
      logger.warn("slack.webhook.refused", { reason: verified.reason });
      sendJson(response, 401, { error: verified.reason });
      return true;
    }

    const rawText = rawBody.toString("utf8");

    if (endpoint === "events") {
      const parsed = parseJson(rawText);
      if (!parsed.ok) {
        sendJson(response, 400, { error: "malformed" });
        return true;
      }
      const challenge = urlVerificationSchema.safeParse(parsed.value);
      if (challenge.success) {
        logger.info("slack.webhook.url-verified", {});
        sendJson(response, 200, { challenge: challenge.data.challenge });
        return true;
      }

      if (row.state !== "active") {
        sendJson(response, 200, { ok: true, status: "inactive" });
        return true;
      }

      try {
        const ingested = await ingestSlackEnvelope(
          {
            db: deps.db,
            jobs: deps.jobs,
            logger: deps.logger,
            ...(deps.insertDeadlineMs === undefined ? {} : { insertDeadlineMs: deps.insertDeadlineMs }),
            ...(deps.onAccepted === undefined ? {} : { onAccepted: deps.onAccepted }),
          },
          {
            organizationId,
            installationId,
            kind: "events_api",
            payload: parsed.value,
          },
        );
        sendJson(response, 200, { ok: true, status: ingested.outcome });
        return true;
      } catch (error: unknown) {
        logger.warn("slack.webhook.insert-failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        sendJson(response, 503, { error: "unavailable" }, { "retry-after": "5" });
        return true;
      }
    }

    // `/interactivity`
    if (row.state !== "active") {
      sendJson(response, 200, { ok: true, status: "inactive" });
      return true;
    }
    const contentType = headers["content-type"] ?? "";
    const interactivePayload = parseInteractiveHttpBody(rawText, contentType);
    if (interactivePayload === null) {
      sendJson(response, 400, { error: "malformed" });
      return true;
    }

    try {
      const ingested = await ingestSlackEnvelope(
        {
          db: deps.db,
          jobs: deps.jobs,
          logger: deps.logger,
          ...(deps.insertDeadlineMs === undefined ? {} : { insertDeadlineMs: deps.insertDeadlineMs }),
          ...(deps.onAccepted === undefined ? {} : { onAccepted: deps.onAccepted }),
        },
        {
          organizationId,
          installationId,
          kind: "interactive",
          payload: interactivePayload,
        },
      );
      sendJson(response, 200, { ok: true, status: ingested.outcome });
      return true;
    } catch (error: unknown) {
      logger.warn("slack.webhook.insert-failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      sendJson(response, 503, { error: "unavailable" }, { "retry-after": "5" });
      return true;
    }
  };

  return { handle };
};
