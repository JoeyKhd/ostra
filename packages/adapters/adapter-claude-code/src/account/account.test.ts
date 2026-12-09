import { describe, expect, it } from "vitest";

import { createFakeClaudeSignIn, FAKE_CLAUDE_ACCOUNTS } from "../testing/fake-claude-account.ts";
import type { AccountFetch } from "./index.ts";
import {
  authorizeUrl,
  CLAUDE_AUTHORIZE_URL,
  CLAUDE_CODE_CLIENT_ID,
  CLAUDE_MANUAL_REDIRECT_URL,
  CLAUDE_SCOPE,
  CLAUDE_TOKEN_EXPIRES_IN,
  createPkceVerifier,
  exchangeCode,
  parsePastedCode,
  pkceChallengeOf,
  readProfile,
} from "./index.ts";

// The account kit against the fake sign-in (F-018/c6): the authorize URL, the paste, the one
// exchange and the profile read's outcomes.

/** A sign-in begun: its verifier, state and URL. */
const begin = (): { readonly verifier: string; readonly state: string; readonly url: string } => {
  const verifier = createPkceVerifier();
  const state = createPkceVerifier();
  return { verifier, state, url: authorizeUrl({ challenge: pkceChallengeOf(verifier), state }) };
};

/** The pasted code split, or the test fails. */
const pasted = (text: string): { readonly code: string; readonly state: string } => {
  const parsed = parsePastedCode(text);
  if (!parsed.ok) {
    throw new Error(`the paste was refused: ${parsed.refusal}`);
  }
  return parsed.value;
};

describe("the Claude account kit (F-018)", () => {
  it("F-018/c6: the authorize URL carries the PKCE challenge, S256, the state, code=true, the manual redirect and the single scope", () => {
    const verifier = createPkceVerifier();
    const challenge = pkceChallengeOf(verifier);
    const url = new URL(authorizeUrl({ challenge, state: "the-state-123" }));

    expect(`${url.origin}${url.pathname}`).toBe(CLAUDE_AUTHORIZE_URL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      code: "true",
      client_id: CLAUDE_CODE_CLIENT_ID,
      response_type: "code",
      redirect_uri: CLAUDE_MANUAL_REDIRECT_URL,
      scope: CLAUDE_SCOPE,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "the-state-123",
    });
    expect(CLAUDE_SCOPE).toBe("user:inference");
    // The verifier is 32 random bytes, and the challenge its SHA-256, both base64url.
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).not.toBe(verifier);
    expect(createPkceVerifier()).not.toBe(verifier);
    // The fake's page takes it as Claude's would.
    expect(() => createFakeClaudeSignIn().authorize(url.toString())).not.toThrow();
  });

  it("F-018/c6: a pasted code#state splits, and a URL, a localhost address, a short code or anything else is refused", () => {
    const code = "AbCdEfGhIjKlMnOpQrStUv-_12";
    expect(parsePastedCode(`  ${code}#state-1  `)).toEqual({ ok: true, value: { code, state: "state-1" } });

    const refusals: readonly (readonly [string, "url" | "too-short" | "malformed"])[] = [
      [`https://platform.claude.com/oauth/code/callback?code=${code}#state-1`, "url"],
      [`http://localhost:54545/callback?code=${code}#state-1`, "url"],
      [`localhost:54545/callback#state-1`, "url"],
      [`127.0.0.1:8080#state-1`, "url"],
      [`www.example.com#state-1`, "url"],
      ["short123#state-1", "too-short"],
      [code, "malformed"],
      [`${code}#state#more`, "malformed"],
      [`${code}#`, "malformed"],
      [`#state-1`, "malformed"],
      [`${code} spaced#state-1`, "malformed"],
      ["", "malformed"],
    ];
    for (const [text, refusal] of refusals) {
      expect(parsePastedCode(text), text).toEqual({ ok: false, refusal });
    }
  });

  it("F-018/c6: the exchange sends the verifier once and reads the token, the account's UUID and email, and the expiry", async () => {
    const signIn = createFakeClaudeSignIn();
    const started = begin();
    const { code, state } = pasted(signIn.authorize(started.url, FAKE_CLAUDE_ACCOUNTS.second));
    expect(state).toBe(started.state);

    const bodies: unknown[] = [];
    const recording: AccountFetch = (url, init) => {
      bodies.push(JSON.parse(init.body ?? "null"));
      return signIn.fetch(url, init);
    };
    const exchanged = await exchangeCode(recording, { code, verifier: started.verifier, state });
    if (!exchanged.ok) {
      throw new Error(exchanged.error.message);
    }
    expect(exchanged.value.token).toMatch(/^fake-claude-oauth-/);
    expect(exchanged.value.accountUuid).toBe(FAKE_CLAUDE_ACCOUNTS.second.uuid);
    expect(exchanged.value.accountEmail).toBe(FAKE_CLAUDE_ACCOUNTS.second.email);
    expect(exchanged.value.expiresInSeconds).toBe(CLAUDE_TOKEN_EXPIRES_IN);
    // One request, carrying the verifier, the state and the one-year life.
    expect(bodies).toEqual([
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: CLAUDE_MANUAL_REDIRECT_URL,
        client_id: CLAUDE_CODE_CLIENT_ID,
        code_verifier: started.verifier,
        state,
        expires_in: 31_536_000,
      },
    ]);
    expect(signIn.exchanges()).toEqual({ asked: 1, granted: 1 });

    // The code is spent: a second exchange is refused, in words that hold neither code nor token.
    const again = await exchangeCode(signIn.fetch, { code, verifier: started.verifier, state });
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.error.code).toBe("unauthorized");
      expect(again.error.message).not.toContain(code);
      expect(again.error.message).not.toContain(exchanged.value.token);
    }
    expect(signIn.exchanges()).toEqual({ asked: 2, granted: 1 });
  });

  it("F-018/c6: a wrong verifier, a wrong state or an expired code gets no token, and a refused code is spent", async () => {
    const signIn = createFakeClaudeSignIn();

    const wrongVerifier = begin();
    const first = pasted(signIn.authorize(wrongVerifier.url));
    const refused = await exchangeCode(signIn.fetch, { ...first, verifier: createPkceVerifier() });
    expect(refused.ok ? "granted" : refused.error.code).toBe("unauthorized");
    // The right verifier afterwards finds the code spent.
    const late = await exchangeCode(signIn.fetch, { ...first, verifier: wrongVerifier.verifier });
    expect(late.ok ? "granted" : late.error.code).toBe("unauthorized");

    const wrongState = begin();
    const second = pasted(signIn.authorize(wrongState.url));
    const stateRefused = await exchangeCode(signIn.fetch, { code: second.code, state: "another-state", verifier: wrongState.verifier });
    expect(stateRefused.ok ? "granted" : stateRefused.error.code).toBe("unauthorized");

    const expired = begin();
    const text = signIn.authorize(expired.url);
    signIn.expire(text);
    const expiredRefused = await exchangeCode(signIn.fetch, { ...pasted(text), verifier: expired.verifier });
    expect(expiredRefused.ok ? "granted" : expiredRefused.error.code).toBe("unauthorized");

    expect(signIn.exchanges()).toEqual({ asked: 4, granted: 0 });
  });

  it("F-018/c6: the exchange's other answers: limited, unreachable, a server error, and an answer without a token", async () => {
    const input = { code: "AbCdEfGhIjKlMnOpQrSt", verifier: createPkceVerifier(), state: "s" };
    const answering =
      (status: number, body: unknown): AccountFetch =>
      () =>
        Promise.resolve(new Response(JSON.stringify(body), { status }));

    const limited = await exchangeCode(answering(429, { error: "rate_limited" }), input);
    expect(limited.ok ? "granted" : limited.error.code).toBe("rate-limited");
    const broken = await exchangeCode(answering(502, {}), input);
    expect(broken.ok ? "granted" : broken.error.code).toBe("unavailable");
    const empty = await exchangeCode(answering(200, { token_type: "Bearer" }), input);
    expect(empty.ok ? "granted" : empty.error.code).toBe("invalid-response");
    const unreachable = await exchangeCode(() => Promise.reject(new Error("ECONNREFUSED")), input);
    expect(unreachable.ok ? "granted" : unreachable.error.code).toBe("unavailable");
    // An answer without the account or the expiry still gives the token, the rest unknown.
    const bare = await exchangeCode(answering(200, { access_token: "a-token" }), input);
    expect(bare).toEqual({ ok: true, value: { token: "a-token", accountUuid: null, accountEmail: null, expiresInSeconds: CLAUDE_TOKEN_EXPIRES_IN } });
  });

  it("F-018/c6: the profile read's three outcomes, with the account's UUID when it answers", async () => {
    const signIn = createFakeClaudeSignIn();
    const token = signIn.mintToken(FAKE_CLAUDE_ACCOUNTS.first);

    expect(await readProfile(signIn.fetch, token)).toEqual({ kind: "known", plan: "max", accountUuid: FAKE_CLAUDE_ACCOUNTS.first.uuid });
    expect(await readProfile(signIn.fetch, signIn.mintToken(FAKE_CLAUDE_ACCOUNTS.second))).toEqual({
      kind: "known",
      plan: "pro",
      accountUuid: FAKE_CLAUDE_ACCOUNTS.second.uuid,
    });

    signIn.answerProfileWith(403);
    expect(await readProfile(signIn.fetch, token)).toEqual({ kind: "no-profile" });
    signIn.answerProfileWith(401);
    expect(await readProfile(signIn.fetch, token)).toEqual({ kind: "refused" });
    signIn.answerProfileWith(200);
    expect(await readProfile(signIn.fetch, "not-a-token-it-issued")).toEqual({ kind: "refused" });
    expect(await readProfile(() => Promise.reject(new Error("offline")), token)).toEqual({ kind: "unreachable" });

    // A plan Claude names that this build doesn't know reads as unknown, never guessed.
    const unknownPlan: AccountFetch = () => Promise.resolve(new Response(JSON.stringify({ account: { uuid: "u-1" }, organization: { organization_type: "claude_galaxy" } }), { status: 200 }));
    expect(await readProfile(unknownPlan, token)).toEqual({ kind: "known", plan: null, accountUuid: "u-1" });

    // The token went as the bearer, and only header names were recorded.
    const profileReads = signIn.requests.filter((request) => request.endpoint === "profile");
    expect(profileReads.length).toBeGreaterThan(0);
    expect(profileReads.every((request) => request.headerNames.includes("authorization"))).toBe(true);
    expect(JSON.stringify(signIn.requests)).not.toContain(token);
  });
});
