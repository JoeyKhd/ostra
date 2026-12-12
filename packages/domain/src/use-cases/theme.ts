import type { Tx } from "@ostra/db";
import type { UserId } from "@ostra/protocol";

import type { MemberScope } from "../access.ts";
import type { Ports } from "../ports.ts";
import { parseSetThemeInput } from "../theme.ts";
import type { ThemePreference } from "../theme.ts";
import type { UseCaseResult } from "./common.ts";

export {
  dataThemeFor,
  DEFAULT_THEME,
  parseSetThemeInput,
  setThemeInputSchema,
  THEME_COOKIE,
  themeCookie,
  themeFromCookie,
  themePreferences,
  themePreferenceSchema,
} from "../theme.ts";
export type { SetThemeInput, ThemePreference } from "../theme.ts";

// A member's theme (F-082; milestone 7, ticket 36; spec sections 4 and 12, item 13): dark (the
// default), light, or the system's choice. Saved on the account and in a cookie; the root layout
// reads the cookie on the server and sets `data-theme` before first paint, and `system` sets none
// so the CSS media query decides. The account's column is ticket 04's migration; the procedure,
// `account.setTheme`, is ticket 11's.

export type SetThemeResult = UseCaseResult<{ readonly theme: ThemePreference; readonly changed: boolean }, "invalid-input">;

/**
 * Saves the asking member's own theme on their account, with `account.theme_changed` in the audit
 * log when it changed. There is no way to name another account: the user is the session's.
 */
export type SetTheme = (
  deps: Pick<Ports, "audit"> & { readonly tx: Tx; readonly scope: MemberScope; readonly userId: UserId },
  input: unknown,
) => Promise<SetThemeResult>;

/** Ticket 04's body: the account's own row, and an audit entry when the theme changed. */
export const setTheme: SetTheme = async (deps, input) => {
  const parsed = parseSetThemeInput(input);
  if (!parsed.ok) {
    return parsed;
  }
  const { theme } = parsed.value;
  const before = await deps.tx.user.findUniqueOrThrow({ where: { id: deps.userId }, select: { theme: true } });
  if (before.theme === theme) {
    return { ok: true, theme, changed: false };
  }
  await deps.tx.user.update({ where: { id: deps.userId }, data: { theme } });
  await deps.audit.recordInTx(deps.tx, {
    organizationId: deps.scope.organizationId,
    projectId: null,
    actor: { kind: "member", id: deps.scope.memberId },
    action: "account.theme_changed",
    entity: "user",
    entityId: deps.userId,
    data: { from: before.theme, to: theme },
  });
  return { ok: true, theme, changed: true };
};
