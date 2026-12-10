// What the Account › Claude spec needs (milestone 12, F-018; ticket 14): the signed-in admin's own
// Claude subscriptions, as the targets draw them: Northwind (kept to billing-platform), Work and
// Personal, each with its own figures from "a reply" a few minutes ago, in that order. `scene`
// picks the state: `three` (the default), `none` (nothing connected), `ending` (Work's sign-in ends
// in thirteen days), `ended` (Work's ended yesterday); for New task's line (ticket 15), `near` (Work
// at 94% of its session), `one-near` (Work alone, at 94%) and `all-ended` (every sign-in ended).
// `profile` also makes the organization's built-in "Claude Code" profile paid by subscriptions, as a
// first connect does. The token refs name no stored secret, so a Disconnect deletes nothing from the
// store. The throwaway e2e database only.
// Run as `node e2e/seed-claude-world.ts '<json>'`; prints one JSON line with the IDs the spec opens.

import { createDb } from "@ostra/db";
import { ensureClaudeCodeSubscriptionProfile } from "@ostra/domain";
import { organizationIdSchema } from "@ostra/protocol";
import { z } from "zod";

const argsSchema = z.strictObject({
  databaseUrl: z.string(),
  scene: z.enum(["three", "none", "ending", "ended", "near", "one-near", "all-ended"]).optional(),
  profile: z.boolean().optional(),
});
const args = argsSchema.parse(JSON.parse(process.argv[2] ?? "{}"));
const scene = args.scene ?? "three";
const db = createDb(args.databaseUrl);

const admin = await db.member.findFirstOrThrow({ where: { role: "admin" }, orderBy: { createdAt: "asc" } });
const organizationId = admin.organizationId;
const memberId = admin.id;
const now = Date.now();
const minutes = (n: number): Date => new Date(now + n * 60_000);
const days = (n: number): Date => new Date(now + n * 24 * 60 * 60_000);

/** A project of the targets' demo, found or made (other specs may share the stack). */
const project = async (slug: string): Promise<string> => {
  const found = await db.project.findFirst({ where: { organizationId, slug } });
  if (found !== null) return found.id;
  return (await db.project.create({ data: { organizationId, name: slug, slug, access: "open" } })).id;
};
const billing = await project("billing-platform");
await project("calculator");

await db.claudeSubscription.deleteMany({ where: { organizationId, memberId } });

type Seed = {
  readonly name: string;
  readonly email: string;
  readonly session: number;
  readonly sessionResetIn: number;
  readonly week: number;
  readonly weekResetIn: number;
  readonly asOfAgo: number;
  readonly projects?: readonly string[];
  readonly expiresAt?: Date;
  readonly endedAt?: Date;
};

const ended = { expiresAt: days(-1), endedAt: days(-1) };
const all: readonly Seed[] =
  scene === "none"
    ? []
    : [
        { name: "Northwind", email: "sam@northwind.example", session: 0.24, sessionResetIn: 130, week: 0.51, weekResetIn: 60 * 18, asOfAgo: 52, projects: [billing] },
        {
          name: "Work",
          email: "sam.rivera@acme.dev",
          session: scene === "near" || scene === "one-near" ? 0.94 : 0.62,
          sessionResetIn: 60,
          week: 0.38,
          weekResetIn: 60 * 24 * 4,
          asOfAgo: 8,
          ...(scene === "ending" ? { expiresAt: days(13) } : {}),
          ...(scene === "ended" ? ended : {}),
        },
        { name: "Personal", email: "sam.rivera@mail.example", session: 0.18, sessionResetIn: 150, week: 0.22, weekResetIn: 60 * 27, asOfAgo: 120 },
      ];
const seeds: readonly Seed[] = scene === "one-near" ? all.filter((seed) => seed.name === "Work") : scene === "all-ended" ? all.map((seed) => ({ ...seed, ...ended })) : all;

const ids: Record<string, string> = {};
for (const [position, seed] of seeds.entries()) {
  const row = await db.claudeSubscription.create({
    data: {
      organizationId,
      memberId,
      name: seed.name,
      position,
      useFor: seed.projects === undefined ? "all_projects" : "chosen_projects",
      tokenSecretRef: "e2e-not-stored",
      method: "sign_in",
      accountId: `e2e-${seed.name.toLowerCase()}`,
      accountEmail: seed.email,
      connectedAt: days(-1),
      expiresAt: seed.expiresAt ?? days(364),
      ...(seed.endedAt === undefined ? {} : { endedAt: seed.endedAt, endedReason: "expired" as const }),
      fiveHourUsed: seed.session,
      sevenDayUsed: seed.week,
      fiveHourResetAt: minutes(seed.sessionResetIn),
      sevenDayResetAt: minutes(seed.weekResetIn),
      usageStatus: "allowed",
      overageInUse: false,
      usageAt: minutes(-seed.asOfAgo),
    },
  });
  for (const projectId of seed.projects ?? []) {
    await db.claudeSubscriptionProject.create({ data: { organizationId, subscriptionId: row.id, projectId } });
  }
  ids[seed.name] = row.id;
}

const profileId = args.profile === true ? await ensureClaudeCodeSubscriptionProfile(db, organizationIdSchema.parse(organizationId)) : null;

process.stdout.write(`${JSON.stringify({ subscriptions: ids, billing, profileId })}\n`);
await db.$disconnect();
