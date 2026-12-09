import { createHash } from "node:crypto";

import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "@octokit/rest";
import { adapterError, idempotencyKey } from "@ostra/adapter-sdk";
import type { AdapterResult, CodeHostAppCredentials, PermissionLevel, Plumbing, RepoAccess, RepoPermission, RepoToken } from "@ostra/adapter-sdk";

import { readHttpFailure, retryDecision, toAdapterError } from "./errors.ts";

// The GitHub App's client (ADR 0076, section 7): the App's JWT, its installations, the narrowed
// tokens minted for one repo at a time (ADR 0030), the Octokit clients with GitHub's rate headers
// recorded under one budget per installation, the retries and the error mapping. Composed by
// `GitHubAdapter` (the code host) and `GitHubIssuesAdapter` (the tracker), never inherited (ADR 0025).
//
// Never in a log line or an error message: a token, the App's private key or a vendor payload.

/** What a narrowed token may do, per permission. */
export type GitHubTokenPermissions = Readonly<Partial<Record<RepoPermission, PermissionLevel>>>;

export type GitHubAppClientOptions = {
  /** The REST API, without a trailing slash. */
  readonly apiUrl: string;
  /** Sent with every request: GitHub refuses a request with no `User-Agent`. */
  readonly userAgent: string;
  /**
   * The composing adapter's plumbing. A getter, read at each call, since an adapter's base class
   * builds its plumbing once the adapter's name is known.
   */
  readonly plumbing: () => Plumbing;
};

export type GitHubAppClient = {
  /** A client with GitHub's rate headers recorded under `budgetKey`, when given. */
  readonly newOctokit: (options?: ConstructorParameters<typeof Octokit>[0], budgetKey?: string) => Octokit;
  /** No credentials: the manifest exchange (the code is the credential) and public reads. */
  readonly anonymous: () => Octokit;
  /** Authenticated as the App itself, with a JWT: `GET /app` and the installations. */
  readonly asApp: (app: CodeHostAppCredentials) => Octokit;
  /** Authenticated as one installation, with every permission it was granted. */
  readonly asInstallation: (app: CodeHostAppCredentials, installationId: string) => Octokit;
  /** A client holding a token narrowed to this one repo and these permissions (ADR 0030). */
  readonly asRepo: (access: RepoAccess, permissions: GitHubTokenPermissions) => Promise<Octokit>;
  /**
   * A token for one repo with these permissions: the cached one while it has over five minutes left,
   * unless `fresh`. Cached per App, private key, installation, repo and permissions, so a token is
   * never handed out for another repo or other permissions.
   */
  readonly mint: (access: RepoAccess, permissions: GitHubTokenPermissions, fresh: boolean) => Promise<RepoToken>;
  /** Runs a call with the rate budget checked first and failures retried, and maps what it throws. */
  readonly guarded: <T>(operation: string, budgetKey: string, call: () => Promise<AdapterResult<T>>) => Promise<AdapterResult<T>>;
};

/** Re-mint a cached token when it has less than this left. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
export const GITHUB_RETRY = { attempts: 3, baseMs: 250, maxMs: 4000 } as const;

/** Octokit's own log, silenced: it would print request paths, and a path can carry a one-time code. */
export const quietLog = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** The one rate budget of an installation, which every client and adapter on it shares. */
export const installationBudgetKey = (appId: string, installationId: string): string => `inst:${appId}:${installationId}`;

/** The installation's budget for a repo's calls. */
export const repoBudgetKey = (access: RepoAccess): string => installationBudgetKey(access.app.appId, access.installationId);

/** The App's own budget, for the calls made with its JWT. */
export const appBudgetKey = (app: CodeHostAppCredentials): string => `app:${app.appId}`;

export const splitRepo = (repo: string): { readonly owner: string; readonly name: string } => {
  const [owner = "", name = ""] = repo.split("/");
  return { owner, name };
};

const stringifyPermissions = (permissions: GitHubTokenPermissions): string =>
  Object.entries(permissions)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, level]) => `${name}=${level}`)
    .join(",");

export const createGitHubAppClient = (options: GitHubAppClientOptions): GitHubAppClient => {
  /** Minted tokens, in memory only, until they near their expiry. */
  const tokens = new Map<string, RepoToken>();

  const newOctokit: GitHubAppClient["newOctokit"] = (octokitOptions = {}, budgetKey) => {
    const octokit = new Octokit({ baseUrl: options.apiUrl, userAgent: options.userAgent, log: quietLog, ...octokitOptions });
    const guard = options.plumbing().rateBudget;
    if (guard !== undefined && budgetKey !== undefined) {
      octokit.hook.after("request", async (response) => {
        const header = (name: string): string | null => {
          const value: unknown = response.headers[name];
          return typeof value === "string" || typeof value === "number" ? String(value) : null;
        };
        await guard.record(budgetKey, {
          remaining: header("x-ratelimit-remaining"),
          limit: header("x-ratelimit-limit"),
          reset: header("x-ratelimit-reset"),
        });
      });
    }
    return octokit;
  };

  const anonymous = (): Octokit => newOctokit();

  const asApp = (app: CodeHostAppCredentials): Octokit =>
    newOctokit({ authStrategy: createAppAuth, auth: { appId: app.appId, privateKey: app.privateKey, log: quietLog } }, appBudgetKey(app));

  const asInstallation = (app: CodeHostAppCredentials, installationId: string): Octokit =>
    newOctokit(
      { authStrategy: createAppAuth, auth: { appId: app.appId, privateKey: app.privateKey, installationId, log: quietLog } },
      installationBudgetKey(app.appId, installationId),
    );

  const mint: GitHubAppClient["mint"] = async (access, permissions, fresh) => {
    const plumbing = options.plumbing();
    // The key hash keeps a token minted with one private key from answering for another's.
    const keyHash = createHash("sha256").update(access.app.privateKey).digest("hex").slice(0, 16);
    const cacheKey = idempotencyKey(access.app.appId, keyHash, access.installationId, access.repo, stringifyPermissions(permissions));
    const cached = tokens.get(cacheKey);
    if (!fresh && cached !== undefined && cached.expiresAt - plumbing.clock.now() > TOKEN_REFRESH_MARGIN_MS) {
      return cached;
    }
    const auth = createAppAuth({
      appId: access.app.appId,
      privateKey: access.app.privateKey,
      request: anonymous().request,
      log: quietLog,
    });
    const granted: Record<string, PermissionLevel> = {};
    for (const [permission, level] of Object.entries(permissions)) {
      granted[permission] = level;
    }
    const result = await auth({
      type: "installation",
      installationId: access.installationId,
      repositoryNames: [splitRepo(access.repo).name],
      permissions: granted,
      refresh: true,
    }).catch((error: unknown): never => {
      // GitHub answers 422 when the repo isn't one of the installation's: to a caller, not found.
      if (readHttpFailure(error, plumbing.clock.now())?.status === 422) {
        throw Object.assign(new Error("the repo is not part of the installation"), { status: 404 });
      }
      throw error;
    });
    const token: RepoToken = { token: result.token, expiresAt: Date.parse(result.expiresAt) };
    tokens.set(cacheKey, token);
    return token;
  };

  const asRepo: GitHubAppClient["asRepo"] = async (access, permissions) => {
    const token = await mint(access, permissions, false);
    return newOctokit({ auth: token.token }, repoBudgetKey(access));
  };

  const guarded: GitHubAppClient["guarded"] = async (operation, budgetKey, call) => {
    const plumbing = options.plumbing();
    const budget = plumbing.rateBudget;
    if (budget !== undefined) {
      const decision = await budget.check(budgetKey);
      if (!decision.go) {
        return adapterError("rate-limited", `${operation} waits for GitHub's rate limit to reset`, decision.waitMs);
      }
    }
    try {
      return await plumbing.retry(call, {
        ...GITHUB_RETRY,
        retryError: (error) => retryDecision(error, plumbing.clock.now()),
      });
    } catch (error) {
      plumbing.logger.warn("github.call.failed", { operation });
      return toAdapterError(operation, error, plumbing.clock.now());
    }
  };

  return { newOctokit, anonymous, asApp, asInstallation, asRepo, mint, guarded };
};
