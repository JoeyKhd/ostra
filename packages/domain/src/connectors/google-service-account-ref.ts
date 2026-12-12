import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretRef } from "@ostra/adapter-sdk";
import { z } from "zod";

import { storedServerInputsSchema } from "../library/stored.ts";

// Shared Google Service Account secret-ref extraction for Milestone 16/17 (Google Docs/Drive & Meet).
// Reads both the canonical `storedServerInputsSchema` layout and legacy flat records. Never logs refs or values.

export const GOOGLE_SA_SECRET_VAR = "google_service_account_json";
export const GOOGLE_SA_HEADER_KEY = "X-Ostra-Google-Service-Account";

const legacyFlatEntrySchema = z.union([
  z.string(),
  z.looseObject({ secretRef: z.string() }),
]);

const legacyFlatInputsSchema = z.record(z.string(), z.unknown());

const parseSecretRef = (value: unknown): SecretRef | null => {
  const parsed = secretRefSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/**
 * Extracts a Google Service Account `SecretRef` from `LibraryItemVersion.serverInputs`.
 *
 * Handles:
 * 1. Canonical `storedServerInputsSchema`: `variables["google_service_account_json"]`,
 *    `headers["X-Ostra-Google-Service-Account"]`, or any `{ kind: "secret", ref }` entry in
 *    `variables` or `headers`.
 * 2. Legacy flat `{ [key]: { secretRef: string } }` or `{ [key]: string }` records.
 */
export const extractGoogleServiceAccountSecretRef = (serverInputs: unknown): SecretRef | null => {
  const stored = storedServerInputsSchema.safeParse(serverInputs);
  if (stored.success) {
    const preferredVar = stored.data.variables[GOOGLE_SA_SECRET_VAR];
    if (preferredVar?.kind === "secret") {
      return preferredVar.ref;
    }
    const preferredHeader = stored.data.headers[GOOGLE_SA_HEADER_KEY];
    if (preferredHeader?.kind === "secret") {
      return preferredHeader.ref;
    }
    for (const entry of [...Object.values(stored.data.variables), ...Object.values(stored.data.headers)]) {
      if (entry.kind === "secret") {
        return entry.ref;
      }
    }
    return null;
  }

  const legacy = legacyFlatInputsSchema.safeParse(serverInputs);
  if (!legacy.success) {
    return null;
  }
  const preferredKeys = [GOOGLE_SA_SECRET_VAR, GOOGLE_SA_HEADER_KEY] as const;
  const orderedValues: unknown[] = [
    ...preferredKeys.map((key) => legacy.data[key]),
    ...Object.entries(legacy.data)
      .filter(([key]) => key !== GOOGLE_SA_SECRET_VAR && key !== GOOGLE_SA_HEADER_KEY)
      .map(([, value]) => value),
  ];
  for (const raw of orderedValues) {
    const entry = legacyFlatEntrySchema.safeParse(raw);
    if (!entry.success) {
      continue;
    }
    const ref = parseSecretRef(typeof entry.data === "string" ? entry.data : entry.data.secretRef);
    if (ref !== null) {
      return ref;
    }
  }
  return null;
};
