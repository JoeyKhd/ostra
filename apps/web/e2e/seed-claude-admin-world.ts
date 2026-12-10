// What the admin's Claude screens need (milestone 12, F-018; tickets 17 to 21): three providers, two
// that speak Anthropic's API and one OpenAI's; a Claude Code profile paid by members' own Claude
// subscriptions and one on a key; members, some with subscriptions connected. Rows only: no endpoint
// is called, and no token ref names a stored secret. The throwaway e2e database only.
// Run as `node e2e/seed-claude-admin-world.ts '<json>'`; prints one JSON line: the profiles' IDs.

import { hashPassword } from "better-auth/crypto";

import { createDb } from "@ostra/db";
import { seedMember } from "@ostra/domain";
import { z } from "zod";

// `samPersonalEndsInDays`: when Sam's Personal subscription's sign-in ends (Home's needs-you row
// shows from 14 days before; a later end is a renewal).
const argsSchema = z.strictObject({ databaseUrl: z.string(), password: z.string(), samPersonalEndsInDays: z.number().int().optional() });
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
// Sam's Personal ends in ten days unless the run says otherwise: one needs-you row for Sam.
await db.claudeSubscription.updateMany({
  where: { organizationId, memberId: sam.id, name: "Personal" },
  data: { expiresAt: new Date(Date.now() + (args.samPersonalEndsInDays ?? 10) * DAY), endedAt: null, endedReason: null },
});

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

// Members' subscriptions on, as by default (Models › Keys, ticket 18): an earlier run may have turned them off.
await db.organizationSetting.updateMany({ where: { organizationId }, data: { memberClaudeSubscriptions: true } });

// Tasks paid by members' subscriptions, with today's turns: Sam's running now, on both of his
// subscriptions in turn (Insights sums them in one row), and Mia's done. A run starts from these two
// alone.
const BRANCH = "ostra/e2e-claude-sub-";
await db.task.deleteMany({ where: { organizationId, branchName: { startsWith: BRANCH } } });
const subscriptionTask = async (args: { readonly title: string; readonly memberId: string; readonly running: boolean; readonly turns: readonly number[]; readonly index: number }) => {
  const subscriptions = await db.claudeSubscription.findMany({ where: { organizationId, memberId: args.memberId }, orderBy: { position: "asc" } });
  const paidWith = subscriptions.at(-1);
  if (paidWith === undefined) throw new Error("the member has no subscription");
  const task = await db.task.create({
    data: {
      organizationId,
      projectId: project.id,
      kind: "code",
      source: "prompt",
      title: args.title,
      prompt: args.title,
      branchName: `${BRANCH}${String(args.index)}`,
      state: args.running ? "running" : "stopped",
      ...(args.running ? {} : { stoppedReason: "requested" as const }),
      driverMemberId: args.memberId,
      creatorMemberId: args.memberId,
      agentProfileId: bySubscription.id,
    },
  });
  const session = await db.session.create({
    data: {
      organizationId,
      projectId: project.id,
      taskId: task.id,
      origin: "new",
      state: args.running ? "running" : "ended",
      ...(args.running ? {} : { outcome: "without_changes" as const, endedAt: new Date() }),
      paidByMemberId: args.memberId,
      claudeSubscriptionId: paidWith.id,
      subscriptionModel: "claude-opus-5-5",
    },
  });
  for (const [ordinal, tokens] of args.turns.entries()) {
    const turnPaidWith = subscriptions[ordinal % subscriptions.length] ?? paidWith;
    await db.turn.create({
      data: {
        organizationId,
        projectId: project.id,
        taskId: task.id,
        sessionId: session.id,
        ordinal: ordinal + 1,
        startSeq: ordinal,
        startedAt: new Date(Date.now() - (args.turns.length - ordinal) * 60_000),
        endedAt: new Date(Date.now() - (args.turns.length - ordinal) * 60_000 + 30_000),
        inputTokens: tokens,
        outputTokens: Math.round(tokens / 10),
        claudeSubscriptionId: turnPaidWith.id,
        claudeSubscriptionName: turnPaidWith.name,
      },
    });
  }
};
await subscriptionTask({ title: "Fix the login redirect", memberId: sam.id, running: true, turns: [400_000, 300_000], index: 1 });
await subscriptionTask({ title: "Add CSV export to reports", memberId: mia.id, running: false, turns: [500_000, 200_000, 100_000], index: 2 });

process.stdout.write(`${JSON.stringify({ subscriptionProfileId: bySubscription.id, keyProfileId: onKey.id, projectId: project.id })}\n`);
await db.$disconnect();
