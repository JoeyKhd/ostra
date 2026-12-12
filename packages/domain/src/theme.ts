import { z } from "zod";

// A member's theme (F-082; milestone 7, ticket 36; spec sections 4 and 12, item 13): dark (the
// default), light, or the system's choice. Pure and client-safe (`@ostra/domain/theme`).

/** The three themes, as the database's `ThemePreference` enum spells them. */
export const themePreferences = ["dark", "light", "system"] as const;
export type ThemePreference = (typeof themePreferences)[number];

/** A new account's theme, and what an unreadable cookie falls back to. */
export const DEFAULT_THEME: ThemePreference = "dark";

/** The cookie the panel reads before first paint. Not a secret: it holds one of the three words. */
export const THEME_COOKIE = "ostra-theme";

/** A theme from outside (a form, a cookie, the API): one of the three, nothing else. */
export const themePreferenceSchema = z.enum(themePreferences);

export const setThemeInputSchema = z.strictObject({ theme: themePreferenceSchema });
export type SetThemeInput = z.infer<typeof setThemeInputSchema>;

/** The theme a cookie's value names, or the default for a missing or unknown one. */
export const themeFromCookie = (value: string | undefined): ThemePreference => {
  const parsed = themePreferenceSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_THEME;
};

/** The `data-theme` the root layout sets: none for `system`, so `prefers-color-scheme` decides. */
export const dataThemeFor = (theme: ThemePreference): "dark" | "light" | null => {
  switch (theme) {
    case "dark":
    case "light":
      return theme;
    case "system":
      return null;
    default:
      return theme satisfies never;
  }
};

/** Refuses anything but the three themes, before any write. */
export const parseSetThemeInput = (
  input: unknown,
): { readonly ok: true; readonly value: SetThemeInput } | { readonly ok: false; readonly error: "invalid-input"; readonly message: string } => {
  const parsed = setThemeInputSchema.safeParse(input);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: "invalid-input", message: "The theme is dark, light or system." };
};

/** The cookie a theme is set in: the whole `Set-Cookie` value, for a year, readable by the panel's server only. */
export const themeCookie = (theme: ThemePreference, secure: boolean): string =>
  `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure ? "; Secure" : ""}`;
