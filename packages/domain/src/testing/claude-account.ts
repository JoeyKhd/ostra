import { createHash, randomUUID } from "node:crypto";

import { CLAUDE_OAUTH_TOKEN_PREFIX } from "../claude/account-kit.ts";
import type { ClaudeAccountKit, CodeExchange, ProfileRead } from "../claude/account-kit.ts";

// The Claude account kit in memory (milestone 12, F-018, ticket 08): Sign in with Claude's authorize
// page and code exchange, and the profile read, with every outcome and two accounts. A test starts a
// sign-in, approves it here as one account (or makes Claude refuse it, or be unreachable), and
// pastes the `code#state` this returns; a pasted token's profile read answers what `profile` set.

export type FakeClaudeAccount = { readonly accountId: string; readonly email: string; readonly plan: string | null };

/** The two accounts every test can sign in as. */
export const FAKE_CLAUDE_ACCOUNTS = {
  work: { accountId: "acc-work-0001", email: "sam.rivera@acme.dev", plan: "max" },
  personal: { accountId: "acc-personal-0002", email: "sam@rivera.family", plan: "pro" },
} as const satisfies Readonly<Record<string, FakeClaudeAccount>>;

type Approval = FakeClaudeAccount | "refused" | "unreachable";

export type FakeClaudeAccountKit = {
  readonly kit: ClaudeAccountKit;
  /** Approves the sign-in whose authorize URL this is, as `account` (or an outcome): the `code#state` claude.ai would show. */
  readonly approve: (authorizeUrl: string, outcome: Approval) => string;
  /** What the profile read answers for a token (a pasted one, or one this kit issued). */
  readonly profile: (token: string, read: ProfileRead) => void;
  /** Every token this kit issued, to search rows, events and logs for. */
  readonly issued: readonly string[];
  /** A fresh pasteable token of the right shape. */
  readonly newToken: () => string;
};

const s256 = (verifier: string): string => createHash("sha256").update(verifier, "utf8").digest("base64url");

export const createFakeClaudeAccountKit = (options: { readonly now?: () => number } = {}): FakeClaudeAccountKit => {
  const now = options.now ?? (() => Date.now());
  const challenges = new Map<string, string>();
  const codes = new Map<string, { readonly state: string; readonly outcome: Approval; used: boolean }>();
  const profiles = new Map<string, ProfileRead>();
  const issued: string[] = [];
  const newToken = (): string => `${CLAUDE_OAUTH_TOKEN_PREFIX}fake-${randomUUID()}`;

  const kit: ClaudeAccountKit = {
    authorizeUrl: ({ challenge, state }) => {
      challenges.set(state, challenge);
      return `https://claude.invalid/oauth/authorize?code=true&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&state=${encodeURIComponent(state)}`;
    },
    parsePastedCode: (text) => {
      const parts = text.split("#");
      const [code, state] = parts;
      if (parts.length !== 2 || code === undefined || state === undefined || code.length < 8 || state.length < 8 || /[\s/:]/.test(text)) {
        return { ok: false };
      }
      return { ok: true, code, state };
    },
    exchangeCode: ({ code, verifier, state }): Promise<CodeExchange> => {
      const entry = codes.get(code);
      if (entry === undefined || entry.used || entry.state !== state || challenges.get(state) !== s256(verifier)) {
        return Promise.resolve({ ok: false, error: "refused" });
      }
      entry.used = true;
      if (entry.outcome === "refused") {
        return Promise.resolve({ ok: false, error: "refused" });
      }
      if (entry.outcome === "unreachable") {
        return Promise.resolve({ ok: false, error: "unreachable" });
      }
      const token = newToken();
      issued.push(token);
      profiles.set(token, { kind: "ok", plan: entry.outcome.plan, accountId: entry.outcome.accountId, accountEmail: entry.outcome.email });
      return Promise.resolve({ ok: true, token, accountId: entry.outcome.accountId, accountEmail: entry.outcome.email, expiresAt: now() + 365 * 24 * 3_600_000 });
    },
    readProfile: (token) => Promise.resolve(profiles.get(token) ?? { kind: "invalid" }),
  };

  return {
    kit,
    approve: (authorizeUrl, outcome) => {
      const state = new URL(authorizeUrl).searchParams.get("state") ?? "";
      const code = `code-${randomUUID()}`;
      codes.set(code, { state, outcome, used: false });
      return `${code}#${state}`;
    },
    profile: (token, read) => {
      profiles.set(token, read);
    },
    issued,
    newToken,
  };
};
