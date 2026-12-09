/** An origin no request is ever served from: `next` is resolved against it, and must stay on it. */
const PANEL_BASE = "https://panel.invalid";

/** A control character (a tab, a newline, DEL…), which a URL parser drops, or a backslash, which it reads as a slash. */
const unsafeCharacter = (text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || code === 0x7f || code === 0x5c) {
      return true;
    }
  }
  return false;
};

/**
 * A same-origin path to return to after sign-in; anything else goes Home. A plain module, not the
 * client form's, so the server pages can call it too.
 *
 * `next` is resolved against a fixed origin, as the browser will resolve it, and kept only when it
 * stays on that origin as a path that can't be read as another host (`//host`). What comes back is
 * the resolved path, query and fragment, never the raw text: `/\t/evil.example` resolves to
 * `https://evil.example/`, so it's refused (the security review's L-3).
 */
export const safeNext = (next: string | null): string => {
  if (next === null || !next.startsWith("/") || next.startsWith("//") || unsafeCharacter(next)) {
    return "/";
  }
  let resolved: URL;
  try {
    resolved = new URL(next, PANEL_BASE);
  } catch {
    return "/";
  }
  const path = `${resolved.pathname}${resolved.search}${resolved.hash}`;
  return resolved.origin === PANEL_BASE && path.startsWith("/") && !path.startsWith("//") ? path : "/";
};
