import { randomUUID } from "node:crypto";

import { CodeHostAdapter, ModelProviderAdapter, SecretStoreAdapter, adapterError, ok, secretRefSchema } from "@ostra/adapter-sdk";
import type {
  AdapterResult,
  CodeHostCapabilities,
  CommentReviewInput,
  CompareResult,
  ConnectionTest,
  CreatedApp,
  CreatedReview,
  DiffFileLines,
  EndpointModel,
  HealthReport,
  HostRepo,
  Installation,
  OpenPullRequestInput,
  PullRequest,
  ReadFilesResult,
  SecretRef,
  SecretScope,
} from "@ostra/adapter-sdk";
import { gitShaSchema } from "@ostra/protocol";
import type { GitPerson, OrganizationId } from "@ostra/protocol";

// Fake adapters for the domain's tests (milestone 11, ticket 06): small, in memory, never shipped.
// Each is a real subclass of its kind's base class (ADR 0025), as the API's are, so a use case that
// works with these works through the shared interface.

type StoredSecret = { readonly organizationId: OrganizationId; readonly purpose: string; readonly value: string };

/**
 * A secret store that keeps values in memory, scoped by organization like the real one. `onPut`
 * hears each put's purpose (so a test can order it against other calls), and `refuseNextPut`
 * makes the next put answer `unavailable`.
 */
export class FakeSecretStore extends SecretStoreAdapter {
  readonly name = "fake-secret-store";
  readonly capabilities = { rotation: false };
  readonly entries = new Map<string, StoredSecret>();
  refuseNextPut = false;
  readonly #onPut: (purpose: string) => void;

  constructor(options: { readonly onPut?: (purpose: string) => void } = {}) {
    super();
    this.#onPut = options.onPut ?? (() => undefined);
  }

  health(): Promise<HealthReport> {
    return Promise.resolve({ status: "ok" });
  }

  put(scope: SecretScope, value: string): Promise<AdapterResult<SecretRef>> {
    this.#onPut(scope.purpose);
    if (this.refuseNextPut) {
      this.refuseNextPut = false;
      return Promise.resolve(adapterError("unavailable", "the store is down"));
    }
    const ref = secretRefSchema.parse(`fake:${randomUUID()}`);
    this.entries.set(ref, { organizationId: scope.organizationId, purpose: scope.purpose, value });
    return Promise.resolve(ok(ref));
  }

  get(organizationId: OrganizationId, ref: SecretRef): Promise<AdapterResult<string>> {
    const found = this.entries.get(ref);
    return Promise.resolve(found?.organizationId === organizationId ? ok(found.value) : adapterError("not-found", "no such secret"));
  }

  delete(organizationId: OrganizationId, ref: SecretRef): Promise<AdapterResult<void>> {
    const found = this.entries.get(ref);
    if (found?.organizationId !== organizationId) {
      return Promise.resolve(adapterError("not-found", "no such secret"));
    }
    this.entries.delete(ref);
    return Promise.resolve(ok(undefined));
  }

  /** Every value held, for a test that searches an output for them. */
  values(): readonly string[] {
    return [...this.entries.values()].map((entry) => entry.value);
  }

  /** Whether a reference column still names a value. */
  has(ref: string | null): boolean {
    return ref !== null && this.entries.has(ref);
  }
}

/** Fake code host adapter for domain review-pipeline integration tests. */
export class FakeReviewCodeHost extends CodeHostAdapter {
  readonly name = "fake-github";
  capabilities: CodeHostCapabilities = {
    checkRuns: true,
    prTemplates: false,
    lfsActionHosts: [],
    branchRules: false,
    compare: true,
    draftPullRequests: true,
    prComments: true,
    userLink: false,
    reviews: true,
    installableByOtherAccounts: false,
    ciResults: false,
    ciLogs: false,
    reviewComments: false,
    requestedReviewers: false,
    codeOwners: false,
    readTree: false,
    reconcileReads: false,
    requestReviewers: false,
    reviewSummary: false,
  };
  readonly mergeBase = gitShaSchema.parse("a".repeat(40));
  readonly createdReviews: CommentReviewInput[] = [];
  readonly repos: readonly HostRepo[] = [
    { hostRepoId: "101", fullName: "acme/web", defaultBranch: "main", private: true, cloneUrl: "https://github.com/acme/web.git" },
  ];

  health(): Promise<HealthReport> {
    return Promise.resolve({ status: "ok" });
  }
  appManifest(): ReturnType<CodeHostAdapter["appManifest"]> {
    return { manifest: {}, createUrl: "https://example.invalid/create" };
  }
  convertManifestCode(): Promise<AdapterResult<CreatedApp>> {
    return Promise.resolve(adapterError("unsupported", "unused"));
  }
  readApp(): Promise<AdapterResult<Awaited<ReturnType<CodeHostAdapter["readApp"]>> extends AdapterResult<infer T> ? T : never>> {
    return Promise.resolve(ok({ appId: "1", slug: "fake", name: "Fake", permissions: {}, events: [] }));
  }
  listInstallations(): Promise<AdapterResult<readonly Installation[]>> {
    return Promise.resolve(ok([{ installationId: "7", accountLogin: "acme", accountId: "1", accountKind: "organization", repositorySelection: "all" }]));
  }
  listRepos(): Promise<AdapterResult<readonly HostRepo[]>> {
    return Promise.resolve(ok(this.repos));
  }
  mintRepoToken(): Promise<AdapterResult<{ readonly token: string; readonly expiresAt: number }>> {
    return Promise.resolve(ok({ token: "tok", expiresAt: Date.now() + 60_000 }));
  }
  readFiles(): Promise<AdapterResult<ReadFilesResult>> {
    return Promise.resolve(ok({ files: [], missing: [] }));
  }
  getDefaultBranch(): Promise<AdapterResult<string>> {
    return Promise.resolve(ok("main"));
  }
  getPullRequestTemplate(): Promise<AdapterResult<string | null>> {
    return Promise.resolve(ok(null));
  }
  getBotIdentity(): Promise<AdapterResult<GitPerson>> {
    return Promise.resolve(ok({ name: "ostra-bot", email: "bot@example.invalid" }));
  }
  findPullRequest(): Promise<AdapterResult<PullRequest | null>> {
    return Promise.resolve(ok(null));
  }
  openPullRequest(input: OpenPullRequestInput): Promise<AdapterResult<PullRequest>> {
    return Promise.resolve(ok({ number: 1, url: `https://example.invalid/${input.access.repo}/pull/1`, headBranch: input.head, baseBranch: input.base, title: input.title, draft: input.draft, state: "open" }));
  }
  verifyWebhook(): boolean {
    return true;
  }
  override compare(): Promise<AdapterResult<CompareResult>> {
    return Promise.resolve(ok({
      mergeBase: this.mergeBase,
      aheadBy: 1,
      behindBy: 0,
      files: [{ path: "src/app.ts", previousPath: null, additions: 8, deletions: 2, status: "modified", patch: null, truncated: false }],
      filesTruncated: false,
      limits: { maxFiles: 300, maxPatchBytes: 65_536 },
    }));
  }
  override diffLines(): Promise<AdapterResult<readonly DiffFileLines[]>> {
    return Promise.resolve(ok([{ path: "src/app.ts", new: [{ start: 1, end: 50 }], old: [{ start: 1, end: 10 }] }]));
  }
  override createReview(_access: Parameters<CodeHostAdapter["createReview"]>[0], _prNumber: number, review: CommentReviewInput): Promise<AdapterResult<CreatedReview>> {
    this.createdReviews.push(review);
    return Promise.resolve(ok({ reviewId: String(this.createdReviews.length), url: "https://example.invalid/acme/web/pull/1#review" }));
  }
}

/** Fake model provider adapter for domain review-pipeline integration tests. */
export class FakeModelProvider extends ModelProviderAdapter {
  readonly name = "fake-model";
  readonly capabilities = { apiFormats: ["openai-compatible"] as const, modelList: false, usageInStream: false };
  health(): Promise<HealthReport> {
    return Promise.resolve({ status: "ok" });
  }
  testConnection(): Promise<AdapterResult<ConnectionTest>> {
    return Promise.resolve(ok({ apiFormat: "openai-compatible", authScheme: "bearer", models: [] }));
  }
  listModels(): Promise<AdapterResult<readonly EndpointModel[]>> {
    return Promise.resolve(ok([]));
  }
  matchCatalog(): ReturnType<ModelProviderAdapter["matchCatalog"]> {
    return [];
  }
}
