// What the admin's Claude screens need (milestone 12, F-018; tickets 17 to 21): three providers, two
// that speak Anthropic's API and one OpenAI's; a Claude Code profile paid by members' own Claude
// subscriptions and one on a key; members, some with subscriptions connected. Rows only: no endpoint
// is called, and no token ref names a stored secret. The throwaway e2e database only.
// Run as `node e2e/seed-claude-admin-world.ts '<json>'`; prints one JSON line: the profiles' IDs.

import { hashPassword } from "better-auth/crypto";

import { createDb } from "@ostra/db";
import { seedMember } from "@ostra/domain";
import { z } from "zod";

const argsSchema = z.strictObject({ databaseUrl: z.string(), password: z.string() });
const args = argsSchema.parse(JSON.parse(process.argv[2] ?? "{}"));
const db = createDb(args.databaseUrl);

const admin = await db.member.findFirstOrThrow({ where: { role: "admin" }, orderBy: { createdAt: "asc" } });
const organizationId = admin.organizationId;
const DAY = 24 * 60 * 60 * 1000;

// Members, three of whom connected a subscription (one of them two).
const memberNames = ["e2e-claude-sam", "e2e-claude-mia", "e2e-claude-raj", "e2e-claude-lee"] as const;
const members = [];
for (const username of memberNames) {
  const seeded = await seedMember({ db, hashPassword, env: { NODE_ENV: "test" } }, { username, email: `${username}@example.com`, password: args.password, role: "member" });
  if (!seeded.ok && seeded.error !== "taken") throw new Error(`seeding ${username} failed: ${seeded.error}`);
  const user = await db.user.findFirstOrThrow({ where: { username }, select: { members: { where: { organizationId }, select: { id: true } } } });
  const [member] = user.members;
  if (member === undefined) throw new Error(`${username} isn't a member`);
  members.push(member);
}
const subscription = async (memberId: string, name: string, position: number): Promise<void> => {
  const existing = await db.claudeSubscription.findFirst({ where: { organizationId, memberId, name } });
  if (existing !== null) return;
  await db.claudeSubscription.create({
    data: { organizationId, memberId, name, position, tokenSecretRef: `builtin:e2e-claude-${name.toLowerCase()}`, method: "sign_in", expiresAt: new Date(Date.now() + 300 * DAY) },
  });
};
const [sam, mia, raj] = members;
if (sam === undefined || mia === undefined || raj === undefined) throw new Error("the members weren't seeded");
await subscription(sam.id, "Work", 0);
await subscription(sam.id, "Personal", 1);
await subscription(mia.id, "Mia's Max", 0);
await subscription(raj.id, "Raj's Pro", 0);

// Providers: Anthropic and a gateway that speak Anthropic's API, and one that speaks OpenAI's.
const provider = (name: string, apiFormat: "anthropic_messages" | "openai_compatible") =>
  db.modelProvider.upsert({
    where: { organizationId_name: { organizationId, name } },
    create: { organizationId, name, baseUrl: "http://127.0.0.1:9/v1", apiFormat, authScheme: apiFormat === "anthropic_messages" ? "x_api_key" : "bearer", tokenSecretRef: `builtin:e2e-${name.toLowerCase().replaceAll(" ", "-")}` },
    update: {},
  });
const anthropic = await provider("Anthropic", "anthropic_messages");
const gateway = await provider("Acme gateway", "anthropic_messages");
const openRouter = await provider("OpenRouter", "openai_compatible");
const model = (providerId: string, endpointModelId: string, displayName: string, catalogId: string) =>
  db.model.upsert({
    where: { providerId_endpointModelId: { providerId, endpointModelId } },
    create: { organizationId, providerId, endpointModelId, displayName, catalogId, contextWindow: 1_000_000, maxOutputTokens: 64_000 },
    update: {},
  });
const sonnet = await model(anthropic.id, "claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic/claude-sonnet-5-5");
await model(anthropic.id, "claude-opus-5-5", "Claude Opus 5.5", "anthropic/claude-opus-5-5");
await model(gateway.id, "claude-sonnet-5-5", "Claude Sonnet 5.5", "anthropic/claude-sonnet-5-5");
await model(openRouter.id, "deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "deepseek/deepseek-v4.1-flash");

// The profiles: Claude Code paid by members' subscriptions, and Claude Code on Anthropic's key.
// A run starts each from the same state, whatever an earlier run saved.
const profile = async (name: string, data: { readonly paidBy: "key" | "member_subscription"; readonly providerId: string | null; readonly modelId: string | null; readonly modelCatalogId: string }) => {
  const existing = await db.agentProfile.findFirst({ where: { organizationId, name } });
  const columns = { adapter: "claude-code", agentOptions: {}, effort: "default" as const, ...data };
  return existing === null
    ? db.agentProfile.create({ data: { organizationId, name, ...columns } })
    : db.agentProfile.update({ where: { id: existing.id }, data: columns });
};
const bySubscription = await profile("Claude Code", { paidBy: "member_subscription", providerId: null, modelId: null, modelCatalogId: "anthropic/claude-opus-5-5" });
const onKey = await profile("Claude Code on a key", { paidBy: "key", providerId: anthropic.id, modelId: sonnet.id, modelCatalogId: "anthropic/claude-sonnet-5-5" });

// A project, for an automation's profile picker.
const project =
  (await db.project.findFirst({ where: { organizationId, slug: "calculator" } })) ??
  (await db.project.create({ data: { organizationId, name: "calculator", slug: "calculator", access: "open" } }));

process.stdout.write(`${JSON.stringify({ subscriptionProfileId: bySubscription.id, keyProfileId: onKey.id, projectId: project.id })}\n`);
await db.$disconnect();
