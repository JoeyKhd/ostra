import { createHash, randomBytes } from "node:crypto";

import { adapterError, ok } from "@ostra/adapter-sdk";
import type { AdapterResult } from "@ostra/adapter-sdk";
import { z } from "zod";

// The Claude account kit (F-018, spec section 5.4): a member's sign-in with Claude, and a pasted
// token's check, as pure functions with an injected `fetch`. Core and the API call it; it holds no
// state. Every answer is parsed by a loose schema (Anthropic owns the format), and no token, code
// or verifier is ever put in an error or a log line.
//
// Source of every constant below: `context/research/claude-code-acp.md` §8.6 (the authorize page,
// the token endpoint, the manual redirect, Claude Code's public client ID, the scope and the
// one-year expiry a setup token asks for, read from the Claude Code 2.1.337 binary [B1]-[B6]) and
// §8.7 (the profile read [B8]).

/** The page a member signs in on. */
export const CLAUDE_AUTHORIZE_URL = "https://claude.com/cai/oauth/authorize";
/** The token endpoint the code is exchanged at. */
export const CLAUDE_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
/** The manual redirect: the page that shows the member the code to paste, shaped `code#state`. */
export const CLAUDE_MANUAL_REDIRECT_URL = "https://platform.claude.com/oauth/code/callback";
/** Claude Code's public OAuth client ID. */
export const CLAUDE_CODE_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
/** The one scope a task needs: inference. */
export const CLAUDE_SCOPE = "user:inference";
/** A token's life asked for, in seconds: a year, as `claude setup-token` asks. */
export const CLAUDE_TOKEN_EXPIRES_IN = 31_536_000;
/** The account's profile: its plan, and its UUID when it answers. */
export const CLAUDE_PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";

/** The `fetch` the kit calls: the platform's, or a test's. */
export type AccountFetch = (url: string, init: { readonly method: string; readonly headers: Readonly<Record<string, string>>; readonly body?: string; readonly signal?: AbortSignal }) => Promise<Response>;

/** How long one call may take. */
const TIMEOUT_MS = 15_000;

/** A PKCE verifier: 32 random bytes, base64url. Kept in the secret store until the exchange. */
export const createPkceVerifier = (): string => randomBytes(32).toString("base64url");

/** A verifier's S256 challenge, as the authorize URL carries it. */
export const pkceChallengeOf = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");

/** The sign-in page's address: PKCE's challenge with `S256`, the state, `code=true`, the manual redirect and the one scope. */
export const authorizeUrl = (input: { readonly challenge: string; readonly state: string }): string => {
  const url = new URL(CLAUDE_AUTHORIZE_URL);
  url.searchParams.set("code", "true");
  url.searchParams.set("client_id", CLAUDE_CODE_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", CLAUDE_MANUAL_REDIRECT_URL);
  url.searchParams.set("scope", CLAUDE_SCOPE);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", input.state);
  return url.toString();
};

/** The code and state of a pasted `code#state`. */
export type PastedCode = { readonly code: string; readonly state: string };

/** Why a paste isn't a code: a web address (a localhost one included), a code too short, or not `code#state`. */
export type PastedCodeRefusal = "url" | "too-short" | "malformed";

/** The shortest code the callback page shows: anything shorter is a verification code, not this one. */
const MIN_CODE_LENGTH = 16;
/** The characters a code and a state are made of. */
const CODE_PART = /^[A-Za-z0-9._~-]+$/;

/**
 * A pasted `code#state`, split as Claude Code splits it (§8.6 [B5]). A web address, a localhost
 * address, a short code or anything else is refused; the paste itself is never echoed.
 */
export const parsePastedCode = (text: string): { readonly ok: true; readonly value: PastedCode } | { readonly ok: false; readonly refusal: PastedCodeRefusal } => {
  const pasted = text.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(pasted) || /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(pasted) || /^www\./i.test(pasted)) {
    return { ok: false, refusal: "url" };
  }
  const parts = pasted.split("#");
  const [code, state] = parts;
  if (parts.length !== 2 || code === undefined || state === undefined || !CODE_PART.test(code) || !CODE_PART.test(state)) {
    return { ok: false, refusal: "malformed" };
  }
  if (code.length < MIN_CODE_LENGTH) {
    return { ok: false, refusal: "too-short" };
  }
  return { ok: true, value: { code, state } };
};

/** What the exchange gives: the token, its account when named, and when it ends. The token is a secret. */
export type ExchangedToken = {
  readonly token: string;
  readonly accountUuid: string | null;
  readonly accountEmail: string | null;
  /** Seconds from the exchange until it ends. */
  readonly expiresInSeconds: number;
};

const tokenAnswerSchema = z.looseObject({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
  account: z.looseObject({ uuid: z.string().min(1).optional(), email_address: z.string().min(1).optional() }).optional(),
});

/** A response's JSON, or `undefined` when it has none. */
const jsonOf = async (response: Response): Promise<unknown> => {
  try {
    const body: unknown = await response.json();
    return body;
  } catch {
    return undefined;
  }
};

/**
 * The code exchanged for a token, once, with the verifier (§8.6 [B4]): the token, the account's
 * UUID and email, and its life. Anything but a token is refused, in words that hold none of it.
 */
export const exchangeCode = async (fetcher: AccountFetch, input: { readonly code: string; readonly verifier: string; readonly state: string }): Promise<AdapterResult<ExchangedToken>> => {
  let response: Response;
  try {
    response = await fetcher(CLAUDE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: CLAUDE_MANUAL_REDIRECT_URL,
        client_id: CLAUDE_CODE_CLIENT_ID,
        code_verifier: input.verifier,
        state: input.state,
        expires_in: CLAUDE_TOKEN_EXPIRES_IN,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return adapterError("unavailable", "couldn't reach Claude to finish the sign-in");
  }
  if (response.status === 429) {
    return adapterError("rate-limited", "Claude is refusing sign-ins for now: try again in a minute");
  }
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    return adapterError("unauthorized", "Claude didn't accept the code: it may be used or expired");
  }
  if (!response.ok) {
    return adapterError("unavailable", `Claude's sign-in answered ${String(response.status)}`);
  }
  const answer = tokenAnswerSchema.safeParse(await jsonOf(response));
  if (!answer.success) {
    return adapterError("invalid-response", "Claude's sign-in answer held no token");
  }
  return ok({
    token: answer.data.access_token,
    accountUuid: answer.data.account?.uuid ?? null,
    accountEmail: answer.data.account?.email_address ?? null,
    expiresInSeconds: answer.data.expires_in ?? CLAUDE_TOKEN_EXPIRES_IN,
  });
};

/** The plans Claude names, as ostra keeps them. */
export const claudePlans = ["max", "pro", "team", "enterprise"] as const;
export type ClaudePlan = (typeof claudePlans)[number];

const ORGANIZATION_TYPES: Readonly<Record<string, ClaudePlan>> = {
  claude_max: "max",
  claude_pro: "pro",
  claude_team: "team",
  claude_enterprise: "enterprise",
};

const profileSchema = z.looseObject({
  account: z.looseObject({ uuid: z.string().min(1).optional() }).optional(),
  organization: z.looseObject({ organization_type: z.string().optional() }).optional(),
});

/**
 * What the profile read says of a token (spec section 11, Q376): Claude knows it and named its plan
 * (`known`, the plan `null` when it's one this build doesn't know); it knows the token but won't
 * show the profile to its scope (`no-profile`: kept, its plan unknown); it refused the token
 * (`refused`); or Claude couldn't be asked (`unreachable`: nothing is kept).
 */
export type ProfileReading =
  | { readonly kind: "known"; readonly plan: ClaudePlan | null; readonly accountUuid: string | null }
  | { readonly kind: "no-profile" }
  | { readonly kind: "refused" }
  | { readonly kind: "unreachable" };

/** The account's profile with the token as its bearer (§8.7 [B8]). The token is never in what comes back. */
export const readProfile = async (fetcher: AccountFetch, token: string): Promise<ProfileReading> => {
  let response: Response;
  try {
    response = await fetcher(CLAUDE_PROFILE_URL, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { kind: "unreachable" };
  }
  if (response.status === 401) {
    return { kind: "refused" };
  }
  if (response.status === 403) {
    // A token whose scope doesn't reach the profile: a setup token's `user:inference` alone.
    return { kind: "no-profile" };
  }
  if (!response.ok) {
    return { kind: "unreachable" };
  }
  const profile = profileSchema.safeParse(await jsonOf(response));
  if (!profile.success) {
    return { kind: "unreachable" };
  }
  const type = profile.data.organization?.organization_type;
  return { kind: "known", plan: type === undefined ? null : (ORGANIZATION_TYPES[type] ?? null), accountUuid: profile.data.account?.uuid ?? null };
};
