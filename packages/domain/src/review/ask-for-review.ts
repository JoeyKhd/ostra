import type { Logger, ReviewerRefusal } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { memberIdSchema, organizationIdSchema, projectIdSchema, repoIdSchema, taskIdSchema } from "@ostra/protocol";
import type { MemberId, TaskId } from "@ostra/protocol";

import { requireProjectAccess } from "../access.ts";
import type { MemberScope } from "../access.ts";
import type { Ports, ServerAdapters } from "../ports.ts";
import { enqueueReviewersRefreshInTx } from "../review-loop/reviewers.ts";
import { repoAccessFor } from "../use-cases/repo-access.ts";

// F-156 (2026-12-10, `brand/app-targets/task-review-simpler/` rule 9): Ask for a review. A member
// who can open a code task's project asks another member of it, one with a verified GitHub link
// (F-119) who isn't the task's driver, to review one of its open PRs. ostra asks on GitHub through
// the App's `pull_requests: write` (no new permission), through the code host's optional
// `requestReviewers` capability, and keeps them as a requested reviewer at once, so the bar names
// them before the `review_requested` webhook's refresh. A refusal says why in ostra's words. Logs
// carry IDs and codes, never a login.

/** Who the Ask menu lists: the project's members with a verified GitHub link, the driver left out. */
export type ReviewerChoice = {
  readonly memberId: MemberId;
  readonly name: string;
  readonly login: string;
  /** Already asked or reviewing on the PR. */
  readonly asked: boolean;
};

export type AskForReviewRefusal = "not-found" | "unsupported" | "not-open" | "not-eligible" | "is-driver" | "refused" | "host-failed";

export type AskForReviewResult =
  | { readonly ok: true; readonly memberId: MemberId }
  | {
      readonly ok: false;
      readonly error: AskForReviewRefusal;
      readonly message: string;
      /** With `refused`: why the code host wouldn't ask them. */
      readonly refusal: ReviewerRefusal | null;
    };

export type AskForReviewDeps = Pick<Ports, "jobs" | "notices"> & {
  readonly db: Db;
  readonly adapters: Pick<ServerAdapters, "codeHost" | "secretStore">;
  readonly logger?: Logger;
};

type CodeTaskPr = {
  readonly taskId: TaskId;
  readonly projectId: string;
  readonly driverMemberId: string | null;
  readonly access: "open" | "restricted";
  readonly taskRepo: { readonly id: string; readonly repoId: string; readonly connectionId: string; readonly prNumber: number } | null;
};

/** The code task, if the member can open its project, and its repo's open PR, if `taskRepoId` names one. */
const codeTaskPrOf = async (db: Db, scope: MemberScope, taskId: TaskId, taskRepoId: string | null): Promise<CodeTaskPr | null> => {
  const task = await db.task.findFirst({
    where: { id: taskId, organizationId: scope.organizationId },
    select: { id: true, kind: true, projectId: true, driverMemberId: true, project: { select: { access: true } } },
  });
  if (task?.kind !== "code" || !requireProjectAccess(scope, { id: projectIdSchema.parse(task.projectId), organizationId: scope.organizationId, access: task.project.access }, "read").ok) {
    return null;
  }
  const repo =
    taskRepoId === null
      ? null
      : await db.taskRepo.findFirst({ where: { id: taskRepoId, taskId: task.id }, select: { id: true, repoId: true, state: true, prNumber: true, repo: { select: { connectionId: true } } } });
  return {
    taskId: taskIdSchema.parse(task.id),
    projectId: task.projectId,
    driverMemberId: task.driverMemberId,
    access: task.project.access,
    taskRepo: repo?.state === "pr_open" && repo.prNumber !== null ? { id: repo.id, repoId: repo.repoId, connectionId: repo.repo.connectionId, prNumber: repo.prNumber } : null,
  };
};

/** The active members who can open the project and linked GitHub, with their login, by name. */
const linkedProjectMembers = async (db: Db, scope: MemberScope, task: CodeTaskPr) => {
  const members = await db.member.findMany({
    where: { organizationId: scope.organizationId, state: "active", user: { githubUserId: { not: null }, githubLogin: { not: null } } },
    select: { id: true, role: true, user: { select: { name: true, githubUserId: true, githubLogin: true } } },
    orderBy: { id: "asc" },
  });
  const listed =
    task.access === "open"
      ? null
      : new Set((await db.projectMember.findMany({ where: { projectId: task.projectId, organizationId: scope.organizationId }, select: { memberId: true } })).map((row) => row.memberId));
  return members
    .filter((member) => listed === null || member.role === "admin" || listed.has(member.id))
    .flatMap((member) =>
      member.user.githubUserId === null || member.user.githubLogin === null
        ? []
        : [{ memberId: memberIdSchema.parse(member.id), name: member.user.name, githubUserId: member.user.githubUserId, login: member.user.githubLogin }],
    )
    .sort((a, b) => a.name.localeCompare(b.name));
};

/** Who the Ask menu lists for one of the task's PRs; `null` when the member can't open the task. */
export const reviewerChoices = async (db: Db, scope: MemberScope, input: { readonly taskId: TaskId; readonly taskRepoId: string }): Promise<readonly ReviewerChoice[] | null> => {
  const task = await codeTaskPrOf(db, scope, input.taskId, input.taskRepoId);
  if (task === null) return null;
  const asked = new Set(
    task.taskRepo === null
      ? []
      : (await db.taskReviewer.findMany({ where: { taskRepoId: task.taskRepo.id, githubUserId: { not: null } }, select: { githubUserId: true } })).flatMap((row) =>
          row.githubUserId === null ? [] : [row.githubUserId],
        ),
  );
  return (await linkedProjectMembers(db, scope, task))
    .filter((member) => member.memberId !== task.driverMemberId)
    .map((member) => ({ memberId: member.memberId, name: member.name, login: member.login, asked: asked.has(member.githubUserId) }));
};

const refused = (error: AskForReviewRefusal, message: string, refusal: ReviewerRefusal | null = null): AskForReviewResult => ({ ok: false, error, message, refusal });

/** Asks one member for a review on one of the task's open PRs, on the code host (F-156). */
export const askForReview = async (
  deps: AskForReviewDeps,
  scope: MemberScope,
  input: { readonly taskId: TaskId; readonly taskRepoId: string; readonly memberId: MemberId },
): Promise<AskForReviewResult> => {
  const { db } = deps;
  const { codeHost } = deps.adapters;
  const task = await codeTaskPrOf(db, scope, input.taskId, input.taskRepoId);
  if (task === null) {
    return refused("not-found", "No such task");
  }
  if (!codeHost.capabilities.requestReviewers) {
    return refused("unsupported", "This code host can't ask for a review from ostra");
  }
  if (task.taskRepo === null) {
    return refused("not-open", "Only an open pull request takes reviewers");
  }
  if (input.memberId === task.driverMemberId) {
    return refused("is-driver", "The member who drives the task can't be its reviewer");
  }
  const member = (await linkedProjectMembers(db, scope, task)).find((candidate) => candidate.memberId === input.memberId);
  if (member === undefined) {
    return refused("not-eligible", "Only a member of the project who linked GitHub can be asked");
  }
  const organizationId = organizationIdSchema.parse(scope.organizationId);
  const access = await repoAccessFor(db, deps.adapters.secretStore, organizationId, repoIdSchema.parse(task.taskRepo.repoId));
  if (!access.ok) {
    return refused("host-failed", "ostra can't reach the repo on GitHub now");
  }
  const asked = await codeHost.requestReviewers(access.access, task.taskRepo.prNumber, { logins: [member.login] });
  if (!asked.ok) {
    const error = asked.error;
    deps.logger?.warn("review.ask-refused", { taskId: task.taskId, taskRepoId: task.taskRepo.id, prNumber: task.taskRepo.prNumber, memberId: member.memberId, code: error.code });
    return error.code === "reviewer-refused" ? refused("refused", "GitHub didn't accept them as a reviewer", error.refusal) : refused("host-failed", "GitHub didn't answer; try again");
  }
  const taskRepo = task.taskRepo;
  const projectId = projectIdSchema.parse(task.projectId);
  await db.$transaction(async (tx) => {
    await tx.taskReviewer.upsert({
      where: { taskRepoId_githubUserId: { taskRepoId: taskRepo.id, githubUserId: member.githubUserId } },
      create: { organizationId, projectId, taskRepoId: taskRepo.id, githubUserId: member.githubUserId, login: member.login.slice(0, 100), memberId: member.memberId, source: "requested" },
      update: { memberId: member.memberId, login: member.login.slice(0, 100), source: "requested" },
    });
    // The refresh reads GitHub's list back, and tells a task waiting for a reviewer's new one (F-036).
    await enqueueReviewersRefreshInTx(deps.jobs, tx, { organizationId, taskRepoId: taskRepo.id, connectionId: taskRepo.connectionId });
    await deps.notices.emitInTx(tx, { organizationId, projectId, entity: "task", entityId: task.taskId });
  });
  deps.logger?.info("review.asked", { taskId: task.taskId, taskRepoId: taskRepo.id, prNumber: taskRepo.prNumber, memberId: member.memberId, byMemberId: scope.memberId });
  return { ok: true, memberId: member.memberId };
};
