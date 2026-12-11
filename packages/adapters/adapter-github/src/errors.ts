import { adapterError, parseRetryAfter } from "@ostra/adapter-sdk";
import type { AdapterError, Err, RetryDecision } from "@ostra/adapter-sdk";
import { z } from "zod";

// Octokit throws a `RequestError` with a numeric `status` and the response's headers. It is read
// by shape, so no transitive package is imported. Ported from
// spikes/github-app-and-git-proxy/src/github/errors.ts.
//
// An error here never holds the vendor's message, a header, a token or a key: the messages are
// ostra's own words, with the operation and the status.

const requestErrorSchema = z.looseObject({
  status: z.number().int(),
  response: z
    .looseObject({ headers: z.record(z.string(), z.unknown()).optional() })
    .nullish(),
});

const headerValue = (headers: Readonly<Record<string, unknown>> | undefined, name: string): string | undefined => {
  const value = headers?.[name];
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
};

export type HttpFailure = { readonly status: number; readonly retryAfterMs: number | undefined; readonly rateLimited: boolean };

/** What an Octokit error says about the HTTP exchange, or `undefined` when it wasn't one. */
export const readHttpFailure = (error: unknown, now: number): HttpFailure | undefined => {
  const parsed = requestErrorSchema.safeParse(error);
  if (!parsed.success) {
    return undefined;
  }
  const headers = parsed.data.response?.headers;
  const status = parsed.data.status;
  const remaining = headerValue(headers, "x-ratelimit-remaining");
  const reset = Number(headerValue(headers, "x-ratelimit-reset"));
  const retryAfter = parseRetryAfter(headerValue(headers, "retry-after"), now);
  const limited = status === 429 || (status === 403 && (remaining === "0" || retryAfter !== undefined));
  const resetMs = Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - now) : undefined;
  return { status, retryAfterMs: retryAfter ?? (limited ? resetMs : undefined), rateLimited: limited };
};

const keyProblem = /private key|PEM|PKCS|asn1|decoder|secretOrPrivateKey|DECODER/i;

/** Maps whatever a call threw to an adapter error, in ostra's own words. */
export const toAdapterError = (operation: string, error: unknown, now: number): Err<AdapterError> => {
  const failure = readHttpFailure(error, now);
  if (failure === undefined) {
    if (error instanceof Error && error.name === "AbortError") {
      return adapterError("aborted", `${operation} was cancelled`);
    }
    if (error instanceof Error && keyProblem.test(error.message)) {
      return adapterError("invalid-input", `${operation} failed: the App's private key could not be read`);
    }
    if (error instanceof TypeError) {
      return adapterError("unavailable", `${operation} failed: GitHub could not be reached`);
    }
    return adapterError("unavailable", `${operation} failed unexpectedly`);
  }
  const where = `${operation} failed (HTTP ${String(failure.status)})`;
  if (failure.rateLimited) {
    return adapterError("rate-limited", where, failure.retryAfterMs);
  }
  switch (failure.status) {
    case 401:
      return adapterError("unauthorized", `${where}: GitHub refused the App's credentials`);
    case 403:
      return adapterError("forbidden", `${where}: the App lacks a permission`);
    case 404:
      return adapterError("not-found", `${where}: not found, or not visible to the App`);
    case 409:
    case 422:
      return adapterError("conflict", where);
    default:
      return failure.status >= 500
        ? adapterError("unavailable", `${where}: GitHub is failing`)
        : adapterError("invalid-input", where);
  }
};

/** Retry GitHub's rate limits and failures, and a dropped connection. Never a client error. */
export const retryDecision = (error: unknown, now: number): RetryDecision => {
  const failure = readHttpFailure(error, now);
  if (failure === undefined) {
    return error instanceof TypeError ? { retry: true } : { retry: false };
  }
  if (failure.rateLimited) {
    // A wait longer than a minute is the caller's to schedule, not ours to sleep through.
    return failure.retryAfterMs !== undefined && failure.retryAfterMs > 60_000
      ? { retry: false }
      : { retry: true, ...(failure.retryAfterMs === undefined ? {} : { afterMs: failure.retryAfterMs }) };
  }
  return failure.status >= 500 ? { retry: true } : { retry: false };
};

const messageErrorSchema = z.looseObject({
  message: z.string().optional(),
  response: z.looseObject({ data: z.looseObject({ message: z.string().optional() }).nullish() }).nullish(),
});

/**
 * Whether GitHub refused because the repo's plan doesn't offer the feature: a private repo in a free
 * organization gets a 403 "Upgrade to GitHub Pro or make this repository public" for rulesets and
 * rules. The vendor's words are matched here and never leave: not in an error, not in a log line.
 */
export const isPlanLimit = (error: unknown): boolean => {
  const status: unknown = Reflect.get(Object(error), "status");
  if (status !== 403) {
    return false;
  }
  const parsed = messageErrorSchema.safeParse(error);
  const text = parsed.success ? (parsed.data.response?.data?.message ?? parsed.data.message ?? "") : "";
  return /upgrade to github pro|make this repository public/i.test(text);
};

/**
 * The vendor's message of a thrown error, for matching here only: it never leaves this package,
 * not in an error, not in a log line.
 */
export const vendorMessage = (error: unknown): string => {
  const parsed = messageErrorSchema.safeParse(error);
  return parsed.success ? (parsed.data.response?.data?.message ?? parsed.data.message ?? "") : "";
};

/** GitHub's 422 when a token asks for a permission its installation never granted. */
export const PERMISSIONS_NOT_GRANTED = /permissions requested are not granted/i;

/**
 * Milestone 13 (ADR 0076): whether GitHub refused because the App's token lacks a permission:
 * a 403 "Resource not accessible by integration", or a token asked for one the installation never
 * granted (which the client turns into a 403).
 */
export const isMissingPermission = (error: unknown): boolean => {
  const status: unknown = Reflect.get(Object(error), "status");
  const text = vendorMessage(error);
  return status === 403 && (/not accessible by integration/i.test(text) || PERMISSIONS_NOT_GRANTED.test(text));
};

/** The HTTP status of a thrown Octokit error, or `undefined` when it wasn't one. */
export const statusOf = (error: unknown): number | undefined => {
  const status: unknown = Reflect.get(Object(error), "status");
  return typeof status === "number" ? status : undefined;
};

const validationErrorSchema = z.looseObject({
  message: z.string().optional(),
  response: z
    .looseObject({
      data: z
        .looseObject({
          message: z.string().optional(),
          errors: z
            .array(
              z.union([
                z.string(),
                z.looseObject({
                  field: z.string().optional(),
                  message: z.string().optional(),
                  code: z.string().optional(),
                }),
              ]),
            )
            .optional(),
        })
        .nullish(),
    })
    .nullish(),
});

/**
 * Milestone 14 (F-158/c5): whether a 422 from GitHub names the `status` field, meaning issue
 * statuses aren't available or accepted on this repo. Vendor words stay here and never leave.
 */
export const isStatusFieldValidationError = (error: unknown): boolean => {
  if (statusOf(error) !== 422) {
    return false;
  }
  const parsed = validationErrorSchema.safeParse(error);
  if (!parsed.success) {
    return false;
  }
  const data = parsed.data.response?.data;
  const top = data?.message ?? parsed.data.message ?? "";
  if (/\bstatus\b/i.test(top)) {
    return true;
  }
  for (const entry of data?.errors ?? []) {
    if (typeof entry === "string") {
      if (/\bstatus\b/i.test(entry)) {
        return true;
      }
    } else if (entry.field?.toLowerCase() === "status" || /\bstatus\b/i.test(entry.message ?? "")) {
      return true;
    }
  }
  return false;
};

/**
 * Milestone 14 (F-158/c6): whether a 422 from GitHub refuses an archived label.
 * Vendor words stay here and never leave.
 */
export const isArchivedLabelError = (error: unknown): boolean => {
  if (statusOf(error) !== 422) {
    return false;
  }
  const parsed = validationErrorSchema.safeParse(error);
  if (!parsed.success) {
    return false;
  }
  const data = parsed.data.response?.data;
  const top = data?.message ?? parsed.data.message ?? "";
  if (/archived/i.test(top)) {
    return true;
  }
  for (const entry of data?.errors ?? []) {
    if (typeof entry === "string") {
      if (/archived/i.test(entry)) {
        return true;
      }
    } else if (/archived/i.test(entry.message ?? "") || /archived/i.test(entry.code ?? "")) {
      return true;
    }
  }
  return false;
};

/**
 * Milestone 14 (F-166, research §9): whether GitHub refused a write with 403 because the issue is
 * locked. Vendor words stay here and never leave.
 */
export const isLockedIssueError = (error: unknown): boolean => {
  if (statusOf(error) !== 403 || isMissingPermission(error)) {
    return false;
  }
  return /\blocked\b|lock conversation/i.test(vendorMessage(error));
};
