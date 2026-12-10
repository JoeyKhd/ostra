// F-155 (2026-12-10, `brand/app-targets/task-review-simpler/`): a seeded code task's pull request
// as the targets' main screen draws it once its checks pass (`pr-bar-waiting`): Alex Kim asked and
// not yet reviewed, Priya Shah approved, and a branch rule asking for two approvals, as GitHub's
// review summary reads it. The scenes' members (`seed-thread-world.ts`) are found by their
// usernames. The CI verdict is `seed-thread-ci.ts`'s; this writes the reviewers and the summary, and
// the task's change notice tells the page to read `tasks.get` again. Run as
// `node e2e/seed-pr-bar.ts '<json>'` with the stack's database, the task and the scenes' username;
// prints one JSON line. With `state`, it only moves the task to that state instead (`running` for a
// turn under way, so a member who isn't the driver gets the watcher's bar; `in_review` back to the
// scene's checks running), the way the agent's turn and its push would.

import { createDb } from "@ostra/db";
import { postgresChangeNotices } from "@ostra/domain";
import { organizationIdSchema, projectIdSchema, taskIdSchema } from "@ostra/protocol";
import { z } from "zod";

const args = z
  .strictObject({ databaseUrl: z.string(), taskId: z.string(), username: z.string(), state: z.enum(["running", "in_review"]).optional() })
  .parse(JSON.parse(process.argv[2] ?? "{}"));
const db = createDb(args.databaseUrl);

const task = await db.task.findUniqueOrThrow({ where: { id: args.taskId }, select: { id: true, organizationId: true, projectId: true } });
const notice = async (): Promise<void> => {
  await db.$transaction((tx) =>
    postgresChangeNotices.emitInTx(tx, { organizationId: organizationIdSchema.parse(task.organizationId), projectId: projectIdSchema.parse(task.projectId), entity: "task", entityId: taskIdSchema.parse(task.id) }),
  );
};
if (args.state !== undefined) {
  // A task in review is at a stage of the loop (`task_sub_state_only_in_review`); a running one isn't.
  await db.task.update({ where: { id: task.id }, data: args.state === "running" ? { state: "running", subState: null } : { state: "in_review", subState: "ci_running" } });
  await notice();
  console.log(JSON.stringify({ state: args.state }));
  await db.$disconnect();
  process.exit(0);
}
const memberOf = async (username: string): Promise<string> =>
  (await db.member.findFirstOrThrow({ where: { organizationId: task.organizationId, user: { username } }, select: { id: true } })).id;
const people = [
  { memberId: await memberOf(`${args.username}-alex`), login: "alex-kim", githubUserId: "48301", lastReviewState: null },
  { memberId: await memberOf(`${args.username}-priya`), login: "priya-shah", githubUserId: "48302", lastReviewState: "approved" },
];
const repos = await db.taskRepo.findMany({ where: { taskId: task.id, prNumber: { not: null } }, select: { id: true, prNumber: true } });
for (const repo of repos) {
  for (const person of people) {
    await db.taskReviewer.upsert({
      where: { taskRepoId_githubUserId: { taskRepoId: repo.id, githubUserId: person.githubUserId } },
      create: { organizationId: task.organizationId, projectId: task.projectId, taskRepoId: repo.id, source: "requested", ...person },
      update: { memberId: person.memberId, lastReviewState: person.lastReviewState },
    });
  }
  await db.taskPullRequest.updateMany({
    where: { taskRepoId: repo.id, number: repo.prNumber ?? -1 },
    data: { reviewDecision: "review_required", mergeState: "blocked", requiredApprovals: 2, unresolvedThreads: 0, summaryReadAt: new Date() },
  });
}
await notice();
console.log(JSON.stringify({ reviewers: people.length * repos.length }));
await db.$disconnect();
