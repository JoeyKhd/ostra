// The Claude account kit port (milestone 12, F-018, spec sections 4 and 8; ticket 08): what the
// domain needs of Claude's sign-in and profile read, implemented on `@ostra/adapter-claude-code`'s
// account kit (`src/account/`, pure functions with an injected `fetch`) by core and the API, and in
// memory by `domain/testing`'s fake. No method ever puts a token, a code or a verifier in an error
// or a log line; the results carry words and IDs only.

/** A pasted `code#state` from claude.ai's page, split; or why it isn't one (a URL, a localhost address, a short code). */
export type PastedCode = { readonly ok: true; readonly code: string; readonly state: string } | { readonly ok: false };

/** The answer to a code's exchange at Claude's token endpoint. */
export type CodeExchange =
  | {
      readonly ok: true;
      /** Claude Code's one-year token. A secret: straight into the secret store. */
      readonly token: string;
      /** `account.uuid`, when the answer named it. */
      readonly accountId: string | null;
      /** `account.email_address`, when the answer named it. */
      readonly accountEmail: string | null;
      /** When the token ends, ms since the epoch (`expires_in` from now). */
      readonly expiresAt: number;
    }
  /** Claude refused the code: used already, or expired. */
  | { readonly ok: false; readonly error: "refused" }
  /** Claude couldn't be reached, or answered with something that isn't a token. */
  | { readonly ok: false; readonly error: "unreachable" };

/**
 * The profile read (`GET /api/oauth/profile`, research §8.7, Q376): `ok` names the plan and the
 * account when it answers; `scope-refused` (a token with `user:inference` only) keeps the token with
 * the plan unknown; `invalid` (Anthropic's invalid-token 401) refuses it; `unreachable` keeps nothing.
 */
export type ProfileRead =
  | { readonly kind: "ok"; readonly plan: string | null; readonly accountId: string | null; readonly accountEmail: string | null }
  | { readonly kind: "scope-refused" }
  | { readonly kind: "invalid" }
  | { readonly kind: "unreachable" };

export type ClaudeAccountKit = {
  /** The authorize page's address for a PKCE challenge (S256) and a state: Claude Code's public client, `user:inference`, the manual redirect. */
  readonly authorizeUrl: (input: { readonly challenge: string; readonly state: string }) => string;
  /** Splits a pasted `code#state`, refusing what can't be one. */
  readonly parsePastedCode: (text: string) => PastedCode;
  /** Exchanges a code once, with its verifier and state. */
  readonly exchangeCode: (input: { readonly code: string; readonly verifier: string; readonly state: string }) => Promise<CodeExchange>;
  /** Reads a token's profile: its plan and account, when Claude answers. */
  readonly readProfile: (token: string) => Promise<ProfileRead>;
};

/** The prefix of a Claude Code OAuth token (`claude setup-token`, Sign in with Claude). */
export const CLAUDE_OAUTH_TOKEN_PREFIX = "sk-ant-oat01-";
