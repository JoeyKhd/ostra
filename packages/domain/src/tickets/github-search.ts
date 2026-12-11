import { ticketConditionsSchema } from "./ticket-conditions.ts";
import type { AssigneeCondition, FieldCondition, MilestoneCondition, TicketConditions } from "./ticket-conditions.ts";

// "Paste a GitHub search" (milestone 14, F-161/c3, ADR 0077 section 4): parses GitHub's own issue
// search qualifiers into ostra's `TicketConditions`. Pure: never calls GitHub's search API, never
// guesses an unknown qualifier, and refuses any input over 256 characters.

/** Maximum length of a GitHub search pasted into a board filter (F-161/c3). */
export const GITHUB_SEARCH_MAX_CHARS = 256;

export type GitHubSearchFailureReason = "too-long" | "unclosed-quote" | "refused";

export type GitHubSearchResult =
  | { readonly ok: true; readonly conditions: TicketConditions }
  | { readonly ok: false; readonly reason: GitHubSearchFailureReason; readonly refused: readonly string[] };

type ParsedValue = { readonly text: string; readonly quoted: boolean };

type Token = {
  readonly raw: string;
  /** Index of the first `:` outside quotes, or `-1` for a bare word. */
  readonly colonAt: number;
};

/** Splits the search text on whitespace outside double quotes. Rejects an unclosed quote. */
const tokenize = (input: string): { readonly ok: true; readonly tokens: readonly Token[] } | { readonly ok: false } => {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;
  while (i < len) {
    while (i < len && /\s/.test(input[i] ?? "")) {
      i += 1;
    }
    if (i >= len) {
      break;
    }
    const start = i;
    let inQuotes = false;
    let colonAt = -1;
    while (i < len) {
      const ch = input[i] ?? "";
      if (inQuotes) {
        if (ch === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (ch === '"') {
          inQuotes = false;
        }
        i += 1;
        continue;
      }
      if (/\s/.test(ch)) {
        break;
      }
      if (ch === '"') {
        inQuotes = true;
        i += 1;
        continue;
      }
      if (ch === ":" && colonAt === -1) {
        colonAt = i - start;
      }
      i += 1;
    }
    if (inQuotes) {
      return { ok: false };
    }
    tokens.push({ raw: input.slice(start, i), colonAt });
  }
  return { ok: true, tokens };
};

/** Unquotes a single segment (`"good first issue"` → `good first issue`), handling `\"` and `\\`. */
const unquoteSegment = (segment: string): ParsedValue | null => {
  if (segment === "") {
    return null;
  }
  if (segment.startsWith('"') && segment.endsWith('"') && segment.length >= 2) {
    let out = "";
    for (let i = 1; i < segment.length - 1; i += 1) {
      const ch = segment[i] ?? "";
      if (ch === "\\" && i + 1 < segment.length - 1) {
        const next = segment[i + 1] ?? "";
        if (next === '"' || next === "\\") {
          out += next;
          i += 1;
          continue;
        }
      }
      out += ch;
    }
    return out.trim() === "" ? null : { text: out, quoted: true };
  }
  // A stray quote inside an unquoted segment is malformed.
  if (segment.includes('"')) {
    return null;
  }
  return segment.trim() === "" ? null : { text: segment, quoted: false };
};

/** Splits a qualifier's value on commas outside quotes (e.g. `bug,"good first issue"`). */
const parseValueList = (rawValue: string): readonly ParsedValue[] | null => {
  if (rawValue === "") {
    return null;
  }
  const parts: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < rawValue.length; i += 1) {
    const ch = rawValue[i] ?? "";
    if (inQuotes) {
      if (ch === "\\" && i + 1 < rawValue.length) {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      parts.push(rawValue.slice(start, i));
      start = i + 1;
    }
  }
  if (inQuotes) {
    return null;
  }
  parts.push(rawValue.slice(start));
  const values: ParsedValue[] = [];
  for (const part of parts) {
    const parsed = unquoteSegment(part);
    if (parsed === null) {
      return null;
    }
    values.push(parsed);
  }
  return values;
};

/** Parses `field.<name>` or `field."<name with spaces>"` into `<name>`, or `null`. */
const parseFieldKey = (rawKey: string): string | null => {
  if (!rawKey.toLowerCase().startsWith("field.")) {
    return null;
  }
  const suffix = rawKey.slice("field.".length);
  const parsed = unquoteSegment(suffix);
  return parsed === null ? null : parsed.text.trim();
};

/** Unquoted range/comparison syntax (`>5`, `>=2026-03-01`, `1..5`) that `TicketConditions` doesn't support. */
const hasComparisonOp = (value: ParsedValue): boolean =>
  !value.quoted && (/^[<>]=?/.test(value.text) || value.text.includes(".."));

const addUnique = (list: string[], value: string): void => {
  const folded = value.trim().toLowerCase();
  if (!list.some((existing) => existing.trim().toLowerCase() === folded)) {
    list.push(value);
  }
};

/**
 * Parses a GitHub issue search string into `TicketConditions` (F-161/c3, ADR 0077 section 4).
 * Supported qualifiers:
 * - `label:`, `-label:` (comma-separated for OR, repeated `label:` for AND)
 * - `type:`, `-type:`
 * - `milestone:`, `no:milestone`
 * - `assignee:`, `no:assignee`
 * - `field.<name>:` (quoted field names and values supported, comma-separated for any-of)
 * - `author:`
 * - `is:issue`, `is:open`, `state:open` (accepted no-ops)
 *
 * Refuses any input over 256 characters, any unclosed quote, and any other qualifier or bare word,
 * naming each refused item without guessing.
 */
export const parseGitHubSearch = (text: string): GitHubSearchResult => {
  if (text.length > GITHUB_SEARCH_MAX_CHARS) {
    return { ok: false, reason: "too-long", refused: [] };
  }
  const tokenized = tokenize(text);
  if (!tokenized.ok) {
    return { ok: false, reason: "unclosed-quote", refused: [] };
  }

  const refused: string[] = [];
  const refuse = (name: string): void => {
    if (!refused.includes(name)) {
      refused.push(name);
    }
  };

  let labelMode: "any" | "all" | null = null;
  const labels: string[] = [];
  let labelQualifierCount = 0;
  const excludeLabels: string[] = [];
  const types: string[] = [];
  const excludeTypes: string[] = [];
  let milestoneKind: "any" | "none" | null = null;
  const milestoneNames: string[] = [];
  let hasAssignedUser = false;
  let hasNoAssignee = false;
  const assignees: AssigneeCondition[] = [];
  const fields: FieldCondition[] = [];
  const authorLogins: string[] = [];

  for (const token of tokenized.tokens) {
    if (token.colonAt <= 0) {
      refuse(token.raw);
      continue;
    }
    const rawKey = token.raw.slice(0, token.colonAt);
    const rawValue = token.raw.slice(token.colonAt + 1);
    const negated = rawKey.startsWith("-");
    const bareKey = negated ? rawKey.slice(1) : rawKey;
    const keyLower = bareKey.toLowerCase();

    // `field.<name>:<value>` (negation is not supported on field filters in ADR 0077 section 4).
    if (keyLower.startsWith("field.")) {
      if (negated) {
        refuse(rawKey);
        continue;
      }
      const fieldName = parseFieldKey(bareKey);
      const values = parseValueList(rawValue);
      if (fieldName === null || values === null || values.some(hasComparisonOp)) {
        refuse(token.raw);
        continue;
      }
      const texts = values.map((entry) => entry.text);
      fields.push({
        name: fieldName,
        op: texts.length === 1 ? "is" : "any-of",
        values: texts,
      });
      continue;
    }

    const values = parseValueList(rawValue);
    if (values === null) {
      refuse(rawKey);
      continue;
    }

    switch (keyLower) {
      case "is": {
        const single = values.length === 1 ? values[0]?.text.toLowerCase() : undefined;
        if (negated) {
          refuse(rawKey);
        } else if (single !== "issue" && single !== "open") {
          refuse(token.raw);
        }
        break;
      }
      case "state": {
        const single = values.length === 1 ? values[0]?.text.toLowerCase() : undefined;
        if (negated) {
          refuse(rawKey);
        } else if (single !== "open") {
          refuse(token.raw);
        }
        break;
      }
      case "label": {
        if (negated) {
          for (const entry of values) {
            addUnique(excludeLabels, entry.text);
          }
          break;
        }
        labelQualifierCount += 1;
        if (values.length > 1) {
          // Comma-separated labels mean OR (`any`), which cannot be mixed with another `label:` AND.
          if (labelQualifierCount > 1) {
            refuse("label");
            break;
          }
          labelMode = "any";
          for (const entry of values) {
            addUnique(labels, entry.text);
          }
        } else {
          if (labelMode === "any") {
            refuse("label");
            break;
          }
          labelMode = "all";
          const entry = values[0];
          if (entry !== undefined) {
            addUnique(labels, entry.text);
          }
        }
        break;
      }
      case "type": {
        for (const entry of values) {
          addUnique(negated ? excludeTypes : types, entry.text);
        }
        break;
      }
      case "milestone": {
        if (negated) {
          refuse(rawKey);
          break;
        }
        if (milestoneKind === "none") {
          refuse("milestone");
          break;
        }
        milestoneKind = "any";
        for (const entry of values) {
          addUnique(milestoneNames, entry.text);
        }
        break;
      }
      case "assignee": {
        if (negated) {
          refuse(rawKey);
          break;
        }
        if (values.some((entry) => entry.text.toLowerCase() === "@me")) {
          refuse("assignee:@me");
          break;
        }
        if (hasNoAssignee) {
          refuse("assignee");
          break;
        }
        hasAssignedUser = true;
        for (const entry of values) {
          const exists = assignees.some(
            (existing) => existing.kind === "user" && existing.userId.toLowerCase() === entry.text.toLowerCase(),
          );
          if (!exists) {
            assignees.push({ kind: "user", userId: entry.text });
          }
        }
        break;
      }
      case "no": {
        if (negated || values.length !== 1) {
          refuse(token.raw);
          break;
        }
        const target = values[0]?.text.toLowerCase();
        if (target === "milestone") {
          if (milestoneKind === "any") {
            refuse("milestone");
          } else {
            milestoneKind = "none";
          }
        } else if (target === "assignee") {
          if (hasAssignedUser) {
            refuse("assignee");
          } else if (!hasNoAssignee) {
            hasNoAssignee = true;
            assignees.push({ kind: "unassigned" });
          }
        } else {
          refuse(token.raw);
        }
        break;
      }
      case "author": {
        if (negated) {
          refuse(rawKey);
          break;
        }
        if (values.some((entry) => entry.text.toLowerCase() === "@me")) {
          refuse("author:@me");
          break;
        }
        for (const entry of values) {
          addUnique(authorLogins, entry.text);
        }
        break;
      }
      default:
        refuse(rawKey);
        break;
    }
  }

  if (refused.length > 0) {
    return { ok: false, reason: "refused", refused };
  }

  const milestones: MilestoneCondition | undefined =
    milestoneKind === "none"
      ? { kind: "none" }
      : milestoneKind === "any" && milestoneNames.length > 0
        ? { kind: "any", names: milestoneNames }
        : undefined;

  const candidate = {
    labels: labelMode !== null && labels.length > 0 ? { mode: labelMode, names: labels } : null,
    excludeLabels,
    status: null,
    assignees,
    ...(types.length > 0 ? { types } : {}),
    ...(excludeTypes.length > 0 ? { excludeTypes } : {}),
    ...(milestones !== undefined ? { milestones } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(authorLogins.length > 0 ? { authorLogins } : {}),
  };

  const parsed = ticketConditionsSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, reason: "refused", refused: ["search"] };
  }
  return { ok: true, conditions: parsed.data };
};
