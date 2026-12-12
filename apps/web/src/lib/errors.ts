import { t } from "./messages";

// A router's failure, in words (ticket 37: "each form shows the router's typed failures in
// words"). tRPC carries a code and a message the server wrote for people; a Zod refusal carries
// its issues as JSON in the message, which this turns into one line.

type ErrorLike = { readonly message: string; readonly data?: { readonly code?: string } | null | undefined } | null;

const issueLine = (message: string): string | null => {
  try {
    const parsed: unknown = JSON.parse(message);
    if (!Array.isArray(parsed)) return null;
    const first: unknown = parsed[0];
    if (typeof first !== "object" || first === null) return null;
    const text: unknown = Reflect.get(first, "message");
    const path: unknown = Reflect.get(first, "path");
    const field = Array.isArray(path) && path.length > 0 ? path.join(".") : null;
    if (typeof text !== "string") return null;
    return field === null ? text : `${field}: ${text}`;
  } catch {
    return null;
  }
};

/** One line for a failed request: the server's own message, or a plain one for its code (always for a role refusal). */
export const errorText = (error: ErrorLike): string | null => {
  if (error === null) return null;
  const code = error.data?.code;
  if (code === "BAD_REQUEST") return issueLine(error.message) ?? error.message;
  if (code === "UNAUTHORIZED") return t("errors.signedOut");
  // A role refusal (F-083, ticket 20): the server's FORBIDDEN is a code, worded here, never its English.
  if (code === "FORBIDDEN") return t("errors.forbidden");
  // So is a NOT_FOUND, which by design never says whether the thing exists (ADR 0026).
  if (code === "NOT_FOUND") return t("errors.notFound");
  if (code === "INTERNAL_SERVER_ERROR") return t("errors.server");
  if (error.message.length > 0 && error.message.length < 300) return error.message;
  return t("errors.unknown");
};

/** One line for an unknown caught failure (such as a rejected tRPC mutation), preserving tRPC error codes. */
export const unknownErrorText = (cause: unknown): string => {
  if (typeof cause !== "object" || cause === null) return t("errors.unknown");
  const rawMessage: unknown = Reflect.get(cause, "message");
  const message = typeof rawMessage === "string" ? rawMessage : "";
  const rawData: unknown = Reflect.get(cause, "data");
  const rawCode: unknown = typeof rawData === "object" && rawData !== null ? Reflect.get(rawData, "code") : undefined;
  const data = typeof rawCode === "string" ? { code: rawCode } : null;
  return errorText({ message, data }) ?? t("errors.unknown");
};
