// What the GitHub Issues spec needs (F-154/c8, c10, c11; `33-github-issues.spec.ts`), in the
// throwaway e2e database only. Run as `node e2e/seed-github-issues-world.ts '<json>'`; prints one
// JSON line.
//
// Scenarios:
// - `world`: in the first organization, an organization admin (`gi-<tag>`, Alex Kim) and a project
//   `calculator` with no boards; the organization's GitHub App as the stack's fake App, its key and
//   webhook secret in the server's secret store (02-setup's App when a full run made it first), and
//   its installation on `fake-org` linked. No GitHub Issues connection yet: the spec connects one
//   through the page. One made by an earlier run on this stack is revoked first, so the account is
//   free again.
// - `cached`: the board's issues in the Inbox's cache as core's ingest writes them, with their
//   authors: the spec reads the Inbox without waiting for the backstop poll.

import { readFile } from "node:fs/promises";
import path from "node:path";

import { hashPassword } from "better-auth/crypto";

import { silentLogger, systemClock } from "@ostra/adapter-sdk";
import type { SecretRowStore } from "@ostra/adapter-sdk";
import { BuiltinSecretStore, parseSecretsKey } from "@ostra/adapter-secret-store-builtin";
import { createDb } from "@ostra/db";
import { seedMember } from "@ostra/domain";
import { organizationIdSchema } from "@ostra/protocol";
import { z } from "zod";

const stackShape = z.object({
  databaseUrl: z.string(),
  dataDir: z.string().nullable(),
  github: z.object({ appId: z.string(), privateKey: z.string(), webhookSecret: z.string(), slug: z.string() }),
});

const cachedIssue = z.strictObject({
  id: z.number().int(),
  number: z.number().int(),
  title: z.string(),
  labels: z.array(z.string()),
  author: z.strictObject({ id: z.string(), login: z.string(), outside: z.boolean() }),
});

const argsSchema = z.discriminatedUnion("scenario", [
  z.strictObject({ scenario: z.literal("world"), password: z.string(), tag: z.string().regex(/^[a-z0-9-]{1,24}$/), stack: stackShape }),
  z.strictObject({ scenario: z.literal("cached"), stack: stackShape, boardId: z.string(), repo: z.string(), issues: z.array(cachedIssue) }),
]);
const args = argsSchema.parse(JSON.parse(process.argv[2] ?? "{}"));
const db = createDb(args.stack.databaseUrl);

const first = await db.member.findFirstOrThrow({ where: { role: "admin" }, orderBy: { createdAt: "asc" } });
const organizationId = first.organizationId;

/** The fake App's installation on its organization (`createFakeGitHub`'s `installationId`). */
const FAKE_INSTALLATION_ID = "7";
const FAKE_ORG = "fake-org";

/** The `Secret` table as the built-in store's rows (as the panel's `deps.ts` keeps them). */
const secretRows: SecretRowStore = {
  insert: async (row) => {
    await db.secret.create({
      data: { id: row.id, organizationId: row.organizationId, purpose: row.purpose, ciphertext: Uint8Array.from(row.ciphertext), nonce: Uint8Array.from(row.nonce), keyVersion: row.keyVersion },
    });
  },
  get: async (id) => {
    const row = await db.secret.findUnique({ where: { id } });
    return row === null ? undefined : { id: row.id, organizationId: organizationIdSchema.parse(row.organizationId), purpose: row.purpose, ciphertext: row.ciphertext, nonce: row.nonce, keyVersion: row.keyVersion };
  },
  delete: async (id) => (await db.secret.deleteMany({ where: { id } })).count > 0,
};

const secretStore = async (dataDir: string | null): Promise<BuiltinSecretStore> => {
  if (dataDir === null) throw new Error("the GitHub Issues seed needs the stack's data folder, for its secrets key");
  const key = parseSecretsKey((await readFile(path.join(dataDir, "secrets-key"), "utf8")).trim());
  if (!key.ok) throw new Error("the stack's secrets key didn't parse");
  return new BuiltinSecretStore({ rows: secretRows, key: key.value }, { logger: silentLogger, clock: systemClock });
};

/** The organization's GitHub App as the fake's: 02-setup's when it ran, else made here with its key. */
const appConnection = async (stack: z.infer<typeof stackShape>) =>
  (await db.connection.findFirst({ where: { organizationId, kind: "github", appId: stack.github.appId, state: { not: "revoked" }, privateKeySecretRef: { not: null } } })) ??
  (await (async () => {
    const store = await secretStore(stack.dataDir);
    const key = await store.put({ organizationId: organizationIdSchema.parse(organizationId), purpose: "github-app.private-key" }, stack.github.privateKey);
    const secret = await store.put({ organizationId: organizationIdSchema.parse(organizationId), purpose: "github-app.webhook-secret" }, stack.github.webhookSecret);
    if (!key.ok || !secret.ok) throw new Error("the secret store refused the App's key");
    return db.connection.create({
      data: { organizationId, kind: "github", appId: stack.github.appId, slug: stack.github.slug, ownerLogin: FAKE_ORG, state: "active", privateKeySecretRef: key.value, webhookSecretSecretRef: secret.value },
    });
  })());

const world = async (input: Extract<z.infer<typeof argsSchema>, { readonly scenario: "world" }>) => {
  const username = `gi-${input.tag}`;
  const seeded = await seedMember({ db, hashPassword, env: { NODE_ENV: "test" } }, { username, email: `${username}@example.com`, password: input.password, role: "admin" });
  if (!seeded.ok && seeded.error !== "taken") throw new Error(`seeding ${username} failed: ${seeded.error}`);
  await db.user.update({ where: { username }, data: { name: "Alex Kim" } });

  const app = await appConnection(input.stack);
  const installation =
    (await db.codeHostInstallation.findFirst({ where: { organizationId, connectionId: app.id, installationId: FAKE_INSTALLATION_ID } })) ??
    (await db.codeHostInstallation.create({ data: { organizationId, connectionId: app.id, installationId: FAKE_INSTALLATION_ID, accountLogin: FAKE_ORG, accountKind: "organization" } }));
  // One GitHub Issues connection per account: an earlier run's is revoked, as Disconnect leaves it
  // (`appId` becomes `revoked:<id>`, so the installation's ID is free again).
  const earlier = await db.connection.findMany({ where: { organizationId, kind: "github_issues", NOT: { appId: { startsWith: "revoked:" } } }, select: { id: true, appId: true } });
  for (const row of earlier) await db.connection.update({ where: { id: row.id }, data: { state: "revoked", appId: `revoked:${row.id}:${row.appId}` } });

  const project = await db.project.create({ data: { organizationId, name: "calculator", slug: `calculator-${input.tag}`, access: "open" } });
  return { username, projectId: project.id, installationId: installation.id, appConnectionId: app.id, appSlug: app.slug ?? input.stack.github.slug, account: FAKE_ORG };
};

/** The board's issues as ingest caches them: key `owner/repo#N`, the step label as status, and the author's access. */
const cached = async (input: Extract<z.infer<typeof argsSchema>, { readonly scenario: "cached" }>) => {
  const board = await db.board.findFirstOrThrow({ where: { id: input.boardId, organizationId } });
  const now = Date.now();
  for (const [index, issue] of input.issues.entries()) {
    const key = `${input.repo}#${String(issue.number)}`;
    await db.ticket.upsert({
      where: { boardId_externalId: { boardId: board.id, externalId: String(issue.id) } },
      update: {},
      create: {
        organizationId,
        projectId: board.projectId,
        boardId: board.id,
        connectionId: board.connectionId,
        externalId: String(issue.id),
        key,
        title: issue.title,
        description: null,
        statusId: "open",
        statusName: "Open",
        statusCategory: "open",
        priority: null,
        labels: issue.labels,
        url: `https://github.com/${key.replace("#", "/issues/")}`,
        trackerUpdatedAt: new Date(now - (index + 1) * 11 * 60_000),
        authorExternalId: issue.author.id,
        authorName: issue.author.login,
        authorOutside: issue.author.outside,
      },
    });
  }
  return { cached: input.issues.length };
};

const result = args.scenario === "world" ? await world(args) : await cached(args);
console.log(JSON.stringify(result));
await db.$disconnect();
