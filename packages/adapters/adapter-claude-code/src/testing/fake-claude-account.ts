import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import {
  CLAUDE_AUTHORIZE_URL,
  CLAUDE_CODE_CLIENT_ID,
  CLAUDE_MANUAL_REDIRECT_URL,
  CLAUDE_PROFILE_URL,
  CLAUDE_SCOPE,
  CLAUDE_TOKEN_EXPIRES_IN,
  CLAUDE_TOKEN_URL,
} from "../account/index.ts";
import type { AccountFetch } from "../account/index.ts";

// The fake sign-in with Claude (spec section 8): it checks the authorize URL's parameters, issues
// a code once, exchanges it for a token with the account's UUID and email and `expires_in`, refuses
// a used, expired or unknown code and a wrong verifier, and answers the profile read with 200, 401
// or 403. A `fetch` the account kit takes in place of the platform's: nothing leaves the process.

/** An account the fake signs in as. */
export type FakeClaudeAccountProfile = {
  readonly uuid: string;
  readonly email: string;
  /** `organization.organization_type`, as Claude names the plan. */
  readonly organizationType: string;
};

export const FAKE_CLAUDE_ACCOUNTS = {
  first: { uuid: "0b6f3d36-6a0e-4d55-9a3f-6f4f1f9f0001", email: "first-member@example.test", organizationType: "claude_max" },
  second: { uuid: "0b6f3d36-6a0e-4d55-9a3f-6f4f1f9f0002", email: "second-member@example.test", organizationType: "claude_pro" },
} as const satisfies Readonly<Record<string, FakeClaudeAccountProfile>>;

/** How the profile read answers a token the fake issued. */
export type FakeProfileAnswer = 200 | 401 | 403;

/** One request the fake got: its method, its endpoint and its header names. Never a value or a body. */
export type FakeAccountRequest = { readonly method: string; readonly endpoint: "token" | "profile" | "other"; readonly headerNames: readonly string[] };

type Issued = { readonly challenge: string; readonly state: string; readonly account: FakeClaudeAccountProfile; used: boolean; expired: boolean };

export type FakeClaudeSignIn = {
  /** Checks an authorize URL as Claude's page would, and issues a code for the account: the text the page shows, `code#state`. */
  readonly authorize: (url: string, account?: FakeClaudeAccountProfile) => string;
  /** Ends a code issued before, as ten minutes would. */
  readonly expire: (pasted: string) => void;
  /** The kit's `fetch`. */
  readonly fetch: AccountFetch;
  /** How the profile read answers from now on. */
  readonly answerProfileWith: (status: FakeProfileAnswer) => void;
  /** Mints a token for an account directly, as `claude setup-token` would, for the paste. */
  readonly mintToken: (account?: FakeClaudeAccountProfile) => string;
  /** How many exchanges were asked for, and how many succeeded. */
  readonly exchanges: () => { readonly asked: number; readonly granted: number };
  readonly requests: readonly FakeAccountRequest[];
};

const challengeOf = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");

const exchangeSchema = z.strictObject({
  grant_type: z.literal("authorization_code"),
  code: z.string(),
  redirect_uri: z.literal(CLAUDE_MANUAL_REDIRECT_URL),
  client_id: z.literal(CLAUDE_CODE_CLIENT_ID),
  code_verifier: z.string(),
  state: z.string(),
  expires_in: z.literal(CLAUDE_TOKEN_EXPIRES_IN),
});

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const createFakeClaudeSignIn = (): FakeClaudeSignIn => {
  const codes = new Map<string, Issued>();
  const tokens = new Map<string, FakeClaudeAccountProfile>();
  const requests: FakeAccountRequest[] = [];
  let profileStatus: FakeProfileAnswer = 200;
  let asked = 0;
  let granted = 0;

  const mintToken = (account: FakeClaudeAccountProfile = FAKE_CLAUDE_ACCOUNTS.first): string => {
    const token = `fake-claude-oauth-${randomBytes(24).toString("base64url")}`;
    tokens.set(token, account);
    return token;
  };

  const authorize = (url: string, account: FakeClaudeAccountProfile = FAKE_CLAUDE_ACCOUNTS.first): string => {
    const parsed = new URL(url);
    if (`${parsed.origin}${parsed.pathname}` !== CLAUDE_AUTHORIZE_URL) {
      throw new Error("not Claude's authorize page");
    }
    const params = parsed.searchParams;
    const expected: Readonly<Record<string, string>> = {
      code: "true",
      client_id: CLAUDE_CODE_CLIENT_ID,
      response_type: "code",
      redirect_uri: CLAUDE_MANUAL_REDIRECT_URL,
      scope: CLAUDE_SCOPE,
      code_challenge_method: "S256",
    };
    for (const [name, value] of Object.entries(expected)) {
      if (params.get(name) !== value) {
        throw new Error(`the authorize URL's ${name} isn't what Claude takes`);
      }
    }
    const challenge = params.get("code_challenge") ?? "";
    const state = params.get("state") ?? "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge) || state === "") {
      throw new Error("the authorize URL has no S256 challenge or no state");
    }
    const code = randomBytes(24).toString("base64url");
    codes.set(code, { challenge, state, account, used: false, expired: false });
    return `${code}#${state}`;
  };

  const expire = (pasted: string): void => {
    const issued = codes.get(pasted.split("#")[0] ?? "");
    if (issued !== undefined) {
      issued.expired = true;
    }
  };

  const fetcher: AccountFetch = (url, init) => {
    const endpoint = url === CLAUDE_TOKEN_URL ? "token" : url === CLAUDE_PROFILE_URL ? "profile" : "other";
    requests.push({ method: init.method, endpoint, headerNames: Object.keys(init.headers).map((name) => name.toLowerCase()).sort() });
    if (endpoint === "token" && init.method === "POST") {
      asked += 1;
      let body: unknown;
      try {
        body = JSON.parse(init.body ?? "");
      } catch {
        return Promise.resolve(json(400, { error: "invalid_request" }));
      }
      const exchange = exchangeSchema.safeParse(body);
      const issued = exchange.success ? codes.get(exchange.data.code) : undefined;
      if (!exchange.success || issued === undefined || issued.used || issued.expired || issued.state !== exchange.data.state || challengeOf(exchange.data.code_verifier) !== issued.challenge) {
        // A code is spent by its first exchange, granted or not.
        if (issued !== undefined) issued.used = true;
        return Promise.resolve(json(400, { error: "invalid_grant", error_description: "Invalid code" }));
      }
      issued.used = true;
      granted += 1;
      const token = mintToken(issued.account);
      return Promise.resolve(
        json(200, {
          access_token: token,
          token_type: "Bearer",
          expires_in: CLAUDE_TOKEN_EXPIRES_IN,
          scope: CLAUDE_SCOPE,
          account: { uuid: issued.account.uuid, email_address: issued.account.email },
          organization: { uuid: "0b6f3d36-6a0e-4d55-9a3f-6f4f1f9f0f00", name: "A member's own" },
        }),
      );
    }
    if (endpoint === "profile" && init.method === "GET") {
      const bearer = /^Bearer (.+)$/.exec(init.headers["authorization"] ?? "")?.[1];
      const account = bearer === undefined ? undefined : tokens.get(bearer);
      if (account === undefined || profileStatus === 401) {
        return Promise.resolve(json(401, { type: "error", error: { type: "authentication_error", message: "Invalid bearer token" } }));
      }
      if (profileStatus === 403) {
        return Promise.resolve(json(403, { type: "error", error: { type: "permission_error", message: "OAuth token does not meet scope requirement user:profile" } }));
      }
      return Promise.resolve(json(200, { account: { uuid: account.uuid, email: account.email }, organization: { organization_type: account.organizationType } }));
    }
    return Promise.resolve(json(404, { error: "not_found" }));
  };

  return {
    authorize,
    expire,
    fetch: fetcher,
    answerProfileWith: (status) => {
      profileStatus = status;
    },
    mintToken,
    exchanges: () => ({ asked, granted }),
    requests,
  };
};
