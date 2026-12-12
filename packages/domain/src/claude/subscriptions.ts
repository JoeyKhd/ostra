import { createHash, randomBytes } from "node:crypto";

import { secretRefSchema } from "@ostra/adapter-sdk";
import type { SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db, Tx } from "@ostra/db";
import { claudeSignInIdSchema, claudeSubscriptionIdSchema, projectIdSchema } from "@ostra/protocol";
import type { ClaudeSignInId, ClaudeSubscriptionId, MemberId, OrganizationId, ProjectId } from "@ostra/protocol";
import { z } from "zod";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import { SUBSCRIPTION_TOKEN_LIFETIME_MS } from "../lifecycles/m12-claude.ts";
import type { AuditLog, ChangeNotices, Clock, CommandOutbox, JobQueue } from "../ports.ts";
import type { UseCaseResult } from "../use-cases/common.ts";
import { ensureBuiltInKindProfilesInTx } from "../use-cases/refine-drafts.ts";
import { CLAUDE_OAUTH_TOKEN_PREFIX } from "./account-kit.ts";
import type { ClaudeAccountKit } from "./account-kit.ts";
import { subscriptionConnectedInTx, subscriptionGoneInTx, subscriptionsUsingInTx } from "./moves.ts";
import { ensureClaudeCodeSubscriptionProfile } from "./setup.ts";
import type { SubscriptionUser } from "./moves.ts";

// A member's Claude subscriptions (milestone 12, F-018, spec section 4; tickets 08 and 09): Sign in
// with Claude (start, then finish with the pasted `code#state`), a pasted `claude setup-token`
// token, Renew (a new token in place, the same account when known), rename, reorder, Use for and
// Disconnect. Each is its member's own: every read and write is scoped to the caller's member ID,
// so another member's, or an admin's, call finds nothing (`not-found`).
//
// A token, a code and a verifier go to the kit and the secret store only: never a column, a
// returned value, an audit entry, an error, or a log line. The audit entries carry IDs and the
// method, never the name (it's its member's own) nor the email.

export type ClaudeSubscriptionDeps = {
  readonly db: Db;
  readonly scope: MemberScope;
  readonly kit: ClaudeAccountKit;
  readonly adapters: { readonly secretStore: SecretStoreAdapter };
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  /** A disconnect moves its tasks on (`credentials.changed`), and a connect continues waiting ones. */
  readonly outbox: CommandOutbox;
  readonly jobs: JobQueue;
};

/** A sign-in is good for ten minutes (spec section 4). */
export const CLAUDE_SIGN_IN_TTL_MS = 10 * 60 * 1000;

/** A subscription's name: 1 to 40 characters, trimmed. */
export const SUBSCRIPTION_NAME_MAX = 40;
export const subscriptionNameSchema = z.string().trim().min(1).max(SUBSCRIPTION_NAME_MAX);

/** The name a new pasted one has until renamed. */
export const PASTED_TOKEN_NAME = "Pasted token";

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The words of each refusal: never a token, a code, or another member's anything. */
export const claudeConnectWords = {
  "not-found": "No such Claude subscription.",
  malformed: "That isn't the code Claude showed: paste the whole code, with its # part.",
  "unknown-state": "That code isn't from a sign-in you started here: start again.",
  used: "That sign-in was used already: start again.",
  expired: "That sign-in expired after 10 minutes: start again.",
  "code-refused": "Claude didn't accept the code: it was used already, or it expired. Sign in with Claude again for a new one.",
  unreachable: "Couldn't reach Claude: try again in a minute.",
  "other-account": "Renew signs in to the same Claude account: this code is for another one.",
  "not-a-token": `That isn't a Claude Code token: it starts ${CLAUDE_OAUTH_TOKEN_PREFIX}.`,
  "token-refused": "Claude refused this token: make a new one with claude setup-token.",
  "secret-store": "The secret store couldn't keep the token: try again.",
} as const;

/** "This Claude account is already connected as Work. To add another, …" (the targets' revised words, 2026-12-10). */
export const duplicateAccountWords = (existingName: string): string =>
  `This Claude account is already connected as ${existingName}. To add another, sign out at claude.ai, then sign in with Claude again.`;

// ---------- the organization's shared rows ----------

const ownWhere = (scope: MemberScope, subscriptionId: ClaudeSubscriptionId) => ({ id: subscriptionId, organizationId: scope.organizationId });

/** Organization notice: Organization › Models reads the shared pool again. */
const noticeInTx = async (deps: Pick<ClaudeSubscriptionDeps, "notices" | "scope">, tx: Tx): Promise<void> => {
  await deps.notices.emitInTx(tx, { organizationId: deps.scope.organizationId, projectId: null, entity: "organization", entityId: deps.scope.organizationId });
  await deps.notices.emitInTx(tx, { organizationId: deps.scope.organizationId, projectId: null, entity: "member", entityId: deps.scope.memberId });
};

const auditInTx = (
  deps: Pick<ClaudeSubscriptionDeps, "audit" | "scope">,
  tx: Tx,
  action: "claude.connected" | "claude.renewed" | "claude.disconnected" | "claude.changed",
  subscriptionId: ClaudeSubscriptionId,
  data: Readonly<Record<string, string | number | boolean | null>>,
): Promise<void> =>
  deps.audit.recordInTx(tx, {
    organizationId: deps.scope.organizationId,
    projectId: null,
    actor: { kind: "member", id: deps.scope.memberId },
    action,
    entity: "claude-subscription",
    entityId: subscriptionId,
    data,
  });

// ---------- connecting ----------

/** What a connect keeps: the token's reference, never its value. */
type NewToken = {
  readonly tokenSecretRef: string;
  readonly method: "sign_in" | "pasted";
  readonly accountId: string | null;
  readonly accountEmail: string | null;
  readonly plan: string | null;
  readonly expiresAt: Date;
};

type ConnectResult = UseCaseResult<{ readonly subscriptionId: ClaudeSubscriptionId; readonly renewed: boolean }, "duplicate-account" | "other-account" | "not-found">;

/** A known account the organization already connected, other than `except`. */
const sameAccountInTx = (tx: Pick<Tx, "claudeSubscription">, scope: MemberScope, accountId: string | null, except: ClaudeSubscriptionId | null) =>
  accountId === null
    ? Promise.resolve(null)
    : tx.claudeSubscription.findFirst({
        where: { organizationId: scope.organizationId, accountId, ...(except === null ? {} : { id: { not: except } }) },
        select: { id: true, name: true },
      });

/**
 * Adds a subscription last in the member's order, used for all projects, named from its email or
 * "Pasted token" (`connectSubscription`, spec section 4); or, for a Renew, replaces one's token in
 * place, keeping its row, name, place and Use for. A known account the member already has is
 * refused, naming that one; unknown ones never collide (Q378: two members may share an account).
 */
const connectSubscriptionInTx = async (
  deps: Pick<ClaudeSubscriptionDeps, "scope" | "audit" | "notices" | "clock" | "outbox" | "jobs">,
  tx: Tx,
  token: NewToken,
  renews: ClaudeSubscriptionId | null,
): Promise<ConnectResult & { readonly oldSecretRef?: string }> => {
  const { scope } = deps;
  const duplicate = await sameAccountInTx(tx, scope, token.accountId, renews);
  if (duplicate !== null) {
    return { ok: false, error: "duplicate-account", message: duplicateAccountWords(duplicate.name) };
  }
  if (renews !== null) {
    const row = await tx.claudeSubscription.findFirst({ where: ownWhere(scope, renews), select: { id: true, accountId: true, tokenSecretRef: true, accountEmail: true, plan: true } });
    if (row === null) {
      return { ok: false, error: "not-found", message: claudeConnectWords["not-found"] };
    }
    if (row.accountId !== null && token.accountId !== null && row.accountId !== token.accountId) {
      return { ok: false, error: "other-account", message: claudeConnectWords["other-account"] };
    }
    await tx.claudeSubscription.update({
      where: { id: row.id },
      data: {
        tokenSecretRef: token.tokenSecretRef,
        method: token.method,
        accountId: row.accountId ?? token.accountId,
        accountEmail: token.accountEmail ?? row.accountEmail,
        plan: token.plan ?? row.plan,
        expiresAt: token.expiresAt,
        endedAt: null,
        endedReason: null,
        expiryNoticeAt: null,
      },
    });
    await auditInTx(deps, tx, "claude.renewed", renews, { method: token.method });
    await noticeInTx(deps, tx);
    await subscriptionConnectedInTx(deps, tx, scope.organizationId);
    return { ok: true, subscriptionId: renews, renewed: true, oldSecretRef: row.tokenSecretRef };
  }
  const last = await tx.claudeSubscription.aggregate({ where: { organizationId: scope.organizationId }, _max: { position: true } });
  const created = await tx.claudeSubscription.create({
    data: {
      organizationId: scope.organizationId,
      memberId: scope.memberId,
      name: token.accountEmail === null ? PASTED_TOKEN_NAME : token.accountEmail.slice(0, SUBSCRIPTION_NAME_MAX),
      position: (last._max.position ?? -1) + 1,
      useFor: "all_projects",
      tokenSecretRef: token.tokenSecretRef,
      method: token.method,
      accountId: token.accountId,
      accountEmail: token.accountEmail,
      plan: token.plan,
      connectedAt: new Date(deps.clock.now()),
      expiresAt: token.expiresAt,
    },
    select: { id: true },
  });
  const subscriptionId = claudeSubscriptionIdSchema.parse(created.id);
  await auditInTx(deps, tx, "claude.connected", subscriptionId, { method: token.method });
  // F-018/c18: the built-in "Claude Code" profile paid by members' subscriptions, once, plus backfill
  // unconfigured built-in Refine/Review profiles so review & draft tasks work without an API key.
  await ensureClaudeCodeSubscriptionProfile(tx, scope.organizationId);
  await ensureBuiltInKindProfilesInTx(tx, scope.organizationId);
  await noticeInTx(deps, tx);
  await subscriptionConnectedInTx(deps, tx, scope.organizationId);
  return { ok: true, subscriptionId, renewed: false };
};

/** Keeps a token in the secret store, under the member's organization. */
const putToken = async (deps: ClaudeSubscriptionDeps, purpose: string, value: string): Promise<string | null> => {
  const put = await deps.adapters.secretStore.put({ organizationId: deps.scope.organizationId, purpose }, value);
  return put.ok ? put.value : null;
};

const deleteSecret = async (deps: ClaudeSubscriptionDeps, ref: string): Promise<void> => {
  const parsed = secretRefSchema.safeParse(ref);
  if (parsed.success) {
    await deps.adapters.secretStore.delete(deps.scope.organizationId, parsed.data);
  }
};

/** Writes a new token's subscription, or the renewed one; a refused write deletes the new secret, and a renew deletes the old one after. */
const keepToken = async (deps: ClaudeSubscriptionDeps, token: NewToken, renews: ClaudeSubscriptionId | null): Promise<ConnectResult> => {
  const result = await deps.db.$transaction((tx) => connectSubscriptionInTx(deps, tx, token, renews));
  if (!result.ok) {
    await deleteSecret(deps, token.tokenSecretRef);
    return result;
  }
  if (result.oldSecretRef !== undefined) {
    await deleteSecret(deps, result.oldSecretRef);
  }
  return { ok: true, subscriptionId: result.subscriptionId, renewed: result.renewed };
};

// ---------- Sign in with Claude ----------

export type StartClaudeSignInResult = UseCaseResult<{ readonly signInId: ClaudeSignInId; readonly url: string; readonly expiresAt: number }, "not-found" | "secret-store">;

/**
 * Starts a sign-in (`claude.signIn.start`, spec section 4): a PKCE verifier kept in the secret
 * store, the `state`'s SHA-256 on a `ClaudeSignIn` row bound to the member's panel session for ten
 * minutes (and to the subscription a Renew renews), and the authorize URL.
 */
export const startClaudeSignIn = async (
  deps: ClaudeSubscriptionDeps,
  input: { readonly authSessionId: string; readonly renews: ClaudeSubscriptionId | null },
): Promise<StartClaudeSignInResult> => {
  const { scope } = deps;
  if (input.renews !== null) {
    const own = await deps.db.claudeSubscription.findFirst({ where: ownWhere(scope, input.renews), select: { id: true } });
    if (own === null) {
      return { ok: false, error: "not-found", message: claudeConnectWords["not-found"] };
    }
  }
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  const verifierRef = await putToken(deps, "claude-sign-in-verifier", verifier);
  if (verifierRef === null) {
    return { ok: false, error: "secret-store", message: claudeConnectWords["secret-store"] };
  }
  const expiresAt = deps.clock.now() + CLAUDE_SIGN_IN_TTL_MS;
  const row = await deps.db.claudeSignIn.create({
    data: {
      organizationId: scope.organizationId,
      memberId: scope.memberId,
      authSessionId: input.authSessionId,
      renewsSubscriptionId: input.renews,
      stateHash: sha256Hex(state),
      codeVerifierSecretRef: verifierRef,
      expiresAt: new Date(expiresAt),
    },
    select: { id: true },
  });
  return { ok: true, signInId: claudeSignInIdSchema.parse(row.id), url: deps.kit.authorizeUrl({ challenge, state }), expiresAt };
};

export type FinishClaudeSignInError = "malformed" | "unknown-state" | "used" | "expired" | "code-refused" | "unreachable" | "duplicate-account" | "other-account" | "not-found" | "secret-store";
export type FinishClaudeSignInResult = UseCaseResult<{ readonly subscriptionId: ClaudeSubscriptionId; readonly renewed: boolean }, FinishClaudeSignInError>;

const refuse = <E extends keyof typeof claudeConnectWords>(error: E) => ({ ok: false, error, message: claudeConnectWords[error] }) as const;

/**
 * Finishes a sign-in (`claude.signIn.finish`): the pasted `code#state` split; the state must be an
 * open sign-in of this member, on this panel session; the row is marked used before the code is
 * exchanged, once; the verifier is deleted; the account checked against the member's others; the
 * token kept; the plan read when Claude names it.
 */
export const finishClaudeSignIn = async (deps: ClaudeSubscriptionDeps, input: { readonly authSessionId: string; readonly pasted: string }): Promise<FinishClaudeSignInResult> => {
  const { scope } = deps;
  const pasted = deps.kit.parsePastedCode(input.pasted.trim());
  if (!pasted.ok) {
    return refuse("malformed");
  }
  const signIn = await deps.db.claudeSignIn.findUnique({
    where: { stateHash: sha256Hex(pasted.state) },
    select: { id: true, organizationId: true, memberId: true, authSessionId: true, renewsSubscriptionId: true, codeVerifierSecretRef: true, expiresAt: true, usedAt: true },
  });
  if (signIn?.organizationId !== scope.organizationId || signIn.memberId !== scope.memberId || signIn.authSessionId !== input.authSessionId) {
    return refuse("unknown-state");
  }
  if (signIn.usedAt !== null) {
    return refuse("used");
  }
  const now = deps.clock.now();
  if (signIn.expiresAt.getTime() <= now) {
    return refuse("expired");
  }
  // Used once: the claim is the update that finds it unused.
  const claimed = await deps.db.claudeSignIn.updateMany({ where: { id: signIn.id, usedAt: null }, data: { usedAt: new Date(now) } });
  if (claimed.count !== 1) {
    return refuse("used");
  }
  const verifierRef = secretRefSchema.safeParse(signIn.codeVerifierSecretRef);
  const verifier = verifierRef.success ? await deps.adapters.secretStore.get(scope.organizationId, verifierRef.data) : null;
  if (verifierRef.success) {
    await deps.adapters.secretStore.delete(scope.organizationId, verifierRef.data);
  }
  if (verifier?.ok !== true) {
    return refuse("secret-store");
  }
  const exchanged = await deps.kit.exchangeCode({ code: pasted.code, verifier: verifier.value, state: pasted.state });
  if (!exchanged.ok) {
    return refuse(exchanged.error === "refused" ? "code-refused" : "unreachable");
  }
  const profile = await deps.kit.readProfile(exchanged.token);
  const plan = profile.kind === "ok" ? profile.plan : null;
  const tokenSecretRef = await putToken(deps, "claude-subscription-token", exchanged.token);
  if (tokenSecretRef === null) {
    return refuse("secret-store");
  }
  const renews = signIn.renewsSubscriptionId === null ? null : claudeSubscriptionIdSchema.parse(signIn.renewsSubscriptionId);
  return keepToken(
    deps,
    {
      tokenSecretRef,
      method: "sign_in",
      accountId: exchanged.accountId ?? (profile.kind === "ok" ? profile.accountId : null),
      accountEmail: exchanged.accountEmail ?? (profile.kind === "ok" ? profile.accountEmail : null),
      plan,
      expiresAt: new Date(exchanged.expiresAt),
    },
    renews,
  );
};

// ---------- a pasted token ----------

export type PasteClaudeTokenResult = UseCaseResult<
  { readonly subscriptionId: ClaudeSubscriptionId; readonly expiresAt: number; readonly planKnown: boolean },
  "not-a-token" | "token-refused" | "unreachable" | "duplicate-account" | "other-account" | "not-found" | "secret-store"
>;

/**
 * Connects a pasted `claude setup-token` token (`claude.paste`, Q376): it starts `sk-ant-oat01-`;
 * the profile read keeps it and names the plan (200), keeps it with the plan unknown (a scope
 * refusal), refuses it (Anthropic's invalid-token 401), or keeps nothing (anything else). It ends
 * a year from the paste; its account is unknown unless the profile read names it.
 */
export const pasteClaudeToken = async (deps: ClaudeSubscriptionDeps, input: { readonly token: string }): Promise<PasteClaudeTokenResult> => {
  const token = input.token.trim();
  if (!token.startsWith(CLAUDE_OAUTH_TOKEN_PREFIX) || token.length <= CLAUDE_OAUTH_TOKEN_PREFIX.length || /\s/.test(token)) {
    return refuse("not-a-token");
  }
  const profile = await deps.kit.readProfile(token);
  switch (profile.kind) {
    case "invalid":
      return refuse("token-refused");
    case "unreachable":
      return refuse("unreachable");
    case "ok":
    case "scope-refused":
      break;
    default:
      return profile satisfies never;
  }
  const tokenSecretRef = await putToken(deps, "claude-subscription-token", token);
  if (tokenSecretRef === null) {
    return refuse("secret-store");
  }
  const expiresAt = deps.clock.now() + SUBSCRIPTION_TOKEN_LIFETIME_MS;
  const known = profile.kind === "ok" ? profile : null;
  const kept = await keepToken(
    deps,
    { tokenSecretRef, method: "pasted", accountId: known?.accountId ?? null, accountEmail: null, plan: known?.plan ?? null, expiresAt: new Date(expiresAt) },
    null,
  );
  return kept.ok ? { ok: true, subscriptionId: kept.subscriptionId, expiresAt, planKnown: known?.plan !== undefined && known.plan !== null } : kept;
};

// ---------- rename, reorder, Use for ----------

export type ChangeSubscriptionResult = UseCaseResult<object, "not-found" | "invalid-input">;

/** Renames one of the member's subscriptions: 1 to 40 characters, trimmed; audited without the name. */
export const renameSubscription = async (deps: Omit<ClaudeSubscriptionDeps, "kit">, input: { readonly subscriptionId: ClaudeSubscriptionId; readonly name: string }): Promise<ChangeSubscriptionResult> => {
  const name = subscriptionNameSchema.safeParse(input.name);
  if (!name.success) {
    return { ok: false, error: "invalid-input", message: `A name is 1 to ${String(SUBSCRIPTION_NAME_MAX)} characters.` };
  }
  return deps.db.$transaction(async (tx): Promise<ChangeSubscriptionResult> => {
    const updated = await tx.claudeSubscription.updateMany({ where: ownWhere(deps.scope, input.subscriptionId), data: { name: name.data } });
    if (updated.count !== 1) {
      return { ok: false, error: "not-found", message: claudeConnectWords["not-found"] };
    }
    await auditInTx(deps, tx, "claude.changed", input.subscriptionId, { field: "name" });
    await noticeInTx(deps, tx);
    return { ok: true };
  });
};

/** Reorders the organization's subscriptions: the whole list, every one once. */
export const reorderSubscriptions = async (deps: Omit<ClaudeSubscriptionDeps, "kit">, input: { readonly subscriptionIds: readonly ClaudeSubscriptionId[] }): Promise<ChangeSubscriptionResult> =>
  deps.db.$transaction(async (tx): Promise<ChangeSubscriptionResult> => {
    const rows = await tx.claudeSubscription.findMany({ where: { organizationId: deps.scope.organizationId }, select: { id: true } });
    const own = new Set(rows.map((row) => row.id));
    const given = new Set(input.subscriptionIds);
    if (given.size !== input.subscriptionIds.length || given.size !== own.size || input.subscriptionIds.some((id) => !own.has(id))) {
      return { ok: false, error: "invalid-input", message: "A reorder lists every one of the organization's Claude subscriptions once." };
    }
    for (const [position, id] of input.subscriptionIds.entries()) {
      await tx.claudeSubscription.update({ where: { id }, data: { position } });
    }
    const first = input.subscriptionIds[0];
    if (first !== undefined) {
      await auditInTx(deps, tx, "claude.changed", first, { field: "order", count: input.subscriptionIds.length });
    }
    await noticeInTx(deps, tx);
    return { ok: true };
  });

export type UseFor = { readonly kind: "all-projects" } | { readonly kind: "chosen-projects"; readonly projectIds: readonly ProjectId[] };

/**
 * Sets one subscription's Use for: all the projects the member can open, or chosen ones, each one
 * the member can open. A project taken out reaches its tasks at their next turn (`subscriptionGone`,
 * descoped): the choice runs before every turn.
 */
export const setSubscriptionUseFor = async (deps: Omit<ClaudeSubscriptionDeps, "kit">, input: { readonly subscriptionId: ClaudeSubscriptionId; readonly useFor: UseFor }): Promise<ChangeSubscriptionResult> =>
  deps.db.$transaction(async (tx): Promise<ChangeSubscriptionResult> => {
    const row = await tx.claudeSubscription.findFirst({ where: ownWhere(deps.scope, input.subscriptionId), select: { id: true } });
    if (row === null) {
      return { ok: false, error: "not-found", message: claudeConnectWords["not-found"] };
    }
    const chosen = input.useFor.kind === "chosen-projects" ? [...new Set(input.useFor.projectIds)] : [];
    if (input.useFor.kind === "chosen-projects") {
      if (chosen.length === 0) {
        return { ok: false, error: "invalid-input", message: "Choose at least one project, or use it for all projects." };
      }
      const projects = await tx.project.findMany({ where: { id: { in: chosen }, organizationId: deps.scope.organizationId }, select: { id: true, access: true } });
      const openable = projects.filter((project) => requireProjectAccess(deps.scope, { id: projectIdSchema.parse(project.id), organizationId: deps.scope.organizationId, access: project.access }, "read").ok);
      if (openable.length !== chosen.length) {
        return { ok: false, error: "invalid-input", message: "Use for names only projects you can open." };
      }
    }
    await tx.claudeSubscription.update({ where: { id: row.id }, data: { useFor: input.useFor.kind === "all-projects" ? "all_projects" : "chosen_projects" } });
    await tx.claudeSubscriptionProject.deleteMany({ where: { subscriptionId: row.id, organizationId: deps.scope.organizationId } });
    if (chosen.length > 0) {
      await tx.claudeSubscriptionProject.createMany({ data: chosen.map((projectId) => ({ organizationId: deps.scope.organizationId, subscriptionId: row.id, projectId })) });
    }
    await auditInTx(deps, tx, "claude.changed", input.subscriptionId, { field: "use-for", projects: chosen.length });
    await noticeInTx(deps, tx);
    // A project taken out: its tasks' pins on this one are cleared now (Q379); their sessions move at the next turn.
    if (input.useFor.kind === "chosen-projects") {
      await subscriptionGoneInTx(deps, tx, { organizationId: deps.scope.organizationId, subscriptionId: input.subscriptionId, reason: "descoped", keptProjects: chosen });
    }
    // Connecting or widening one may let a waiting task continue.
    await subscriptionConnectedInTx(deps, tx, deps.scope.organizationId);
    return { ok: true };
  });

// ---------- Disconnect ----------

export type DisconnectPreview = UseCaseResult<{ readonly tasks: readonly SubscriptionUser[] }, "not-found">;

/** What a disconnect would do, for its dialog: the tasks using it and where each goes next. */
export const previewDisconnect = async (deps: Omit<ClaudeSubscriptionDeps, "kit">, input: { readonly subscriptionId: ClaudeSubscriptionId }): Promise<DisconnectPreview> =>
  deps.db.$transaction(async (tx): Promise<DisconnectPreview> => {
    const row = await tx.claudeSubscription.findFirst({ where: ownWhere(deps.scope, input.subscriptionId), select: { id: true } });
    if (row === null) {
      return { ok: false, error: "not-found", message: claudeConnectWords["not-found"] };
    }
    return { ok: true, tasks: await subscriptionsUsingInTx(tx, deps.scope.organizationId, input.subscriptionId, deps.clock.now()) };
  });

/**
 * Disconnects one: its row and its secret deleted, audited `claude.disconnected`, and
 * `subscriptionGone` (disconnected) moves its tasks on at once.
 */
export const disconnectSubscription = async (deps: Omit<ClaudeSubscriptionDeps, "kit">, input: { readonly subscriptionId: ClaudeSubscriptionId }): Promise<ChangeSubscriptionResult> => {
  const result = await deps.db.$transaction(async (tx): Promise<(ChangeSubscriptionResult & { readonly ref?: string })> => {
    const row = await tx.claudeSubscription.findFirst({ where: ownWhere(deps.scope, input.subscriptionId), select: { id: true, tokenSecretRef: true } });
    if (row === null) {
      return { ok: false, error: "not-found", message: claudeConnectWords["not-found"] };
    }
    await subscriptionGoneInTx(deps, tx, { organizationId: deps.scope.organizationId, subscriptionId: input.subscriptionId, reason: "disconnected" });
    await tx.claudeSubscription.delete({ where: { id: row.id } });
    await auditInTx(deps, tx, "claude.disconnected", input.subscriptionId, {});
    await noticeInTx(deps, tx);
    return { ok: true, ref: row.tokenSecretRef };
  });
  if (result.ok && result.ref !== undefined) {
    const ref = secretRefSchema.safeParse(result.ref);
    if (ref.success) {
      await deps.adapters.secretStore.delete(deps.scope.organizationId, ref.data);
    }
  }
  return result.ok ? { ok: true } : result;
};

/**
 * When a member leaves the organization, reassign any shared org subscriptions they connected to
 * another active org admin so the organization's pool stays intact; only delete them if no active
 * admin remains.
 */
export const removeMemberSubscriptionsInTx = async (
  deps: Pick<ClaudeSubscriptionDeps, "outbox" | "jobs" | "audit" | "notices" | "clock">,
  tx: Tx,
  organizationId: OrganizationId,
  memberId: MemberId,
): Promise<readonly string[]> => {
  await tx.claudeSignIn.deleteMany({ where: { organizationId, memberId } });
  const remainingAdmin = await tx.member.findFirst({
    where: { organizationId, role: "admin", state: "active", id: { not: memberId } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (remainingAdmin !== null) {
    await tx.claudeSubscription.updateMany({
      where: { organizationId, memberId },
      data: { memberId: remainingAdmin.id },
    });
    return [];
  }
  const rows = await tx.claudeSubscription.findMany({ where: { organizationId, memberId }, select: { id: true, tokenSecretRef: true } });
  for (const row of rows) {
    await subscriptionGoneInTx(deps, tx, { organizationId, subscriptionId: claudeSubscriptionIdSchema.parse(row.id), reason: "member-removed" });
  }
  await tx.claudeSubscription.deleteMany({ where: { organizationId, memberId } });
  return rows.map((row) => row.tokenSecretRef);
};
