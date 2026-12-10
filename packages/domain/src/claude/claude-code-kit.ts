import { authorizeUrl, exchangeCode, parsePastedCode, readProfile } from "@ostra/adapter-claude-code/account";
import type { AccountFetch } from "@ostra/adapter-claude-code/account";

import type { Clock } from "../ports.ts";
import type { ClaudeAccountKit, CodeExchange, ProfileRead } from "./account-kit.ts";

// The domain's `ClaudeAccountKit` port on the Claude Code adapter's account kit (milestone 12,
// F-018, tickets 09 and 12), for core and the panel's API: Sign in with Claude's authorize page,
// the pasted `code#state`, the code's exchange and a token's profile read, with the platform's
// `fetch`. The kit holds no state; the domain keeps the verifier and the token in the secret store.
// Nothing here logs: a token, a code and a verifier pass through and never reach an error's words.

/** The platform's `fetch`, as the account kit calls it. */
const platformFetch: AccountFetch = (url, init) =>
  fetch(url, {
    method: init.method,
    headers: { ...init.headers },
    ...(init.body === undefined ? {} : { body: init.body }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });

/** The kit, on `fetcher` (the platform's by default) and the clock that dates a token's end. */
export const createClaudeAccountKit = (deps: { readonly clock: Clock; readonly fetcher?: AccountFetch }): ClaudeAccountKit => {
  const fetcher = deps.fetcher ?? platformFetch;
  return {
    authorizeUrl,
    parsePastedCode: (text) => {
      const parsed = parsePastedCode(text);
      return parsed.ok ? { ok: true, code: parsed.value.code, state: parsed.value.state } : { ok: false };
    },
    exchangeCode: async (input): Promise<CodeExchange> => {
      const exchanged = await exchangeCode(fetcher, input);
      if (!exchanged.ok) {
        // Claude refused the code (used, or expired); anything else is "couldn't reach Claude".
        return { ok: false, error: exchanged.error.code === "unauthorized" ? "refused" : "unreachable" };
      }
      return {
        ok: true,
        token: exchanged.value.token,
        accountId: exchanged.value.accountUuid,
        accountEmail: exchanged.value.accountEmail,
        expiresAt: deps.clock.now() + exchanged.value.expiresInSeconds * 1000,
      };
    },
    readProfile: async (token): Promise<ProfileRead> => {
      const reading = await readProfile(fetcher, token);
      switch (reading.kind) {
        case "known":
          // The profile names the plan and the account's UUID; its email comes only from a sign-in.
          return { kind: "ok", plan: reading.plan, accountId: reading.accountUuid, accountEmail: null };
        case "no-profile":
          return { kind: "scope-refused" };
        case "refused":
          return { kind: "invalid" };
        case "unreachable":
          return { kind: "unreachable" };
        default:
          return reading satisfies never;
      }
    },
  };
};
