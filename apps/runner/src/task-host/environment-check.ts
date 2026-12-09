import { secretHeaderValues } from "@ostra/protocol";
import type { TaskCredentials } from "@ostra/protocol";

// The environment check (ticket 21, ADR 0030): before the agent starts, the task host looks at the
// environment its launch will get, and refuses to start it if any value holds a real credential:
// the model token, a git token, the runner's MCP token, one of the environment's secrets, or the
// link's own token (the box's task token in a sidecar, the runner's on `host`; F7). The
// agent gets the fake key and the proxy URLs; those are the only secrets-shaped values allowed.

/** Shorter secrets aren't searched for: a value like "1" would match half the environment. */
const MIN_SEARCHED_LENGTH = 8;

export type EnvironmentCheck = { readonly ok: true } | { readonly ok: false; readonly variable: string; readonly holds: string };

/** A value the check searches for, labelled by what it is (never by its value). */
export type SearchedValue = { readonly label: string; readonly value: string };

/**
 * The link's own token as a searched value (security review 2026-12-09, F7): the box's task token in
 * a sidecar, which gets every credential of the task from core, or the runner's token on `host`.
 */
export const ownTokenValues = (token: string | null): readonly SearchedValue[] =>
  token === null || token === "" ? [] : [{ label: "the task's own token for the server", value: token }];

/** Every real credential value of the task, labelled by what it is (never by its value). */
export const credentialValues = (credentials: TaskCredentials): readonly { readonly label: string; readonly value: string }[] => [
  { label: "the model provider's token", value: credentials.model.token },
  { label: "the runner's MCP token", value: credentials.mcpToken },
  ...credentials.repos.map((repo) => ({ label: "a repo's git token", value: repo.gitToken })),
  // Ticket 29: an MCP server's headers stay in the sidecar's proxy. Minor 7 (F-145): a library
  // server's plain headers (a registry's fixed version or tenant header) are no secret, so only the
  // secret ones are searched for; with no `plainHeaders`, every header is.
  ...(credentials.mcpServers ?? []).flatMap((server) => secretHeaderValues(server).map((value) => ({ label: "an MCP server's header", value }))),
  ...credentials.secrets.flatMap((repo) =>
    repo.entries.flatMap((entry) =>
      entry.kind === "variable" ? [{ label: "an environment secret", value: entry.value }] : [{ label: "an environment secret file", value: entry.content }],
    ),
  ),
];

/** The values searched for: the task's credentials, and `also` (the link's own token), long enough to search. */
const searched = (credentials: TaskCredentials, also: readonly SearchedValue[]): readonly SearchedValue[] =>
  [...credentialValues(credentials), ...also].filter((secret) => secret.value.length >= MIN_SEARCHED_LENGTH);

export const checkLaunchEnvironment = (env: Readonly<Record<string, string>>, credentials: TaskCredentials, also: readonly SearchedValue[] = []): EnvironmentCheck => {
  const secrets = searched(credentials, also);
  for (const [name, value] of Object.entries(env)) {
    for (const secret of secrets) {
      if (value === secret.value || value.includes(secret.value)) {
        return { ok: false, variable: name, holds: secret.label };
      }
    }
  }
  return { ok: true };
};

/** The same check over the files the launch writes (the agent's config): none may hold a credential (ADR 0030). */
export const checkLaunchFiles = (
  files: readonly { readonly path: string; readonly content: string }[],
  credentials: TaskCredentials,
  also: readonly SearchedValue[] = [],
): EnvironmentCheck => {
  const secrets = searched(credentials, also);
  for (const file of files) {
    for (const secret of secrets) {
      if (file.content.includes(secret.value)) {
        return { ok: false, variable: file.path, holds: secret.label };
      }
    }
  }
  return { ok: true };
};
