import type { Logger, SecretStoreAdapter } from "@ostra/adapter-sdk";
import type { Db } from "@ostra/db";
import { organizationSecretValues, scanMemoryText } from "@ostra/domain";
import type { AuditLog, ChangeNotices, Clock } from "@ostra/domain";
import { proposalIdSchema, runnerLimits } from "@ostra/protocol";
import type { MeetingNoteId, MemberId, OrganizationId, ProjectId, ProposalId } from "@ostra/protocol";
import { z } from "zod";

// Milestone 17 (F-181/c4, F-111, Q414, ADR 0044, ADR 0080, ticket 08):
// Turns an `Aligned` decision on a `MeetingNote` into a project-scoped `MemoryProposal`
// (`kind: "decision"`) after running ADR 0044's secret & model-control-token scan.
// Never writes directly to `MemoryNote`: the proposal waits for member approval on the Memory page.
// Never logs decision text, meeting titles, or secrets.

export type ProposeMeetingDecisionDeps = {
  readonly db: Db;
  readonly secretStore: Pick<SecretStoreAdapter, "get">;
  readonly audit: AuditLog;
  readonly notices: ChangeNotices;
  readonly clock: Clock;
  readonly logger?: Logger;
};

export type ProposeMeetingDecisionInput = {
  readonly organizationId: OrganizationId;
  readonly projectId: ProjectId;
  readonly meetingNoteId: MeetingNoteId;
  readonly decisionIndex: number;
  readonly memberId: MemberId;
  readonly title?: string;
};

export type ProposeMeetingDecisionResult =
  | { readonly ok: true; readonly proposalId: ProposalId }
  | { readonly ok: false; readonly error: "not-found" | "not-aligned" | "invalid"; readonly message: string }
  | { readonly ok: false; readonly error: "secret-found"; readonly message: string; readonly found: readonly string[] };

const storedDecisionsSchema = z.array(
  z.object({
    text: z.string(),
    status: z.enum(["aligned", "needs_further_discussion", "disagreed", "shelved", "unknown"]),
  }),
);

const cleanOneLineTitle = (raw: string): string =>
  raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, runnerLimits.memoryNoteTitleMaxChars);

/**
 * Creates a `MemoryProposal` (`kind: "decision"`, `scope: "project"`, `state: "proposed"`) from
 * an explicitly `Aligned` decision on a `MeetingNote`. Passes ADR 0044's `scanMemoryText`
 * (org secrets, credential patterns, model-control tokens) and never touches `MemoryNote`.
 */
export const proposeMeetingDecisionMemory = async (
  deps: ProposeMeetingDecisionDeps,
  input: ProposeMeetingDecisionInput,
): Promise<ProposeMeetingDecisionResult> => {
  if (!Number.isInteger(input.decisionIndex) || input.decisionIndex < 0) {
    return { ok: false, error: "invalid", message: "Decision index must be a non-negative integer" };
  }

  const note = await deps.db.meetingNote.findFirst({
    where: {
      id: input.meetingNoteId,
      organizationId: input.organizationId,
      projectId: input.projectId,
    },
    select: { id: true, title: true, meetingStartedAt: true, decisions: true },
  });
  if (note === null) {
    return { ok: false, error: "not-found", message: "No such meeting note" };
  }

  const parsed = storedDecisionsSchema.safeParse(note.decisions);
  const decision = parsed.success ? parsed.data[input.decisionIndex] : undefined;
  if (decision === undefined) {
    return { ok: false, error: "not-found", message: "No decision at that index" };
  }
  if (decision.status !== "aligned") {
    return { ok: false, error: "not-aligned", message: "Only Aligned decisions can be proposed as project memory" };
  }

  const decisionText = decision.text.trim();
  if (decisionText === "") {
    return { ok: false, error: "invalid", message: "The decision text is empty" };
  }

  const title = cleanOneLineTitle(input.title ?? decisionText);
  if (title === "") {
    return { ok: false, error: "invalid", message: "A proposal needs a non-empty title" };
  }

  const dateStr = note.meetingStartedAt === null ? "date unknown" : note.meetingStartedAt.toISOString().slice(0, 10);
  const body = `${decisionText}\n\nSource meeting (${dateStr}): ${note.title.trim() || "Untitled meeting"}`.slice(0, 4096);

  const secrets = await organizationSecretValues(deps.db, deps.secretStore, input.organizationId);
  const scan = scanMemoryText([title, body], secrets);
  if (!scan.ok) {
    deps.logger?.info("meetings.decision-proposal-refused", {
      meetingNoteId: input.meetingNoteId,
      decisionIndex: input.decisionIndex,
      code: "secret-found",
      foundCount: scan.found.length,
    });
    return {
      ok: false,
      error: "secret-found",
      message: `The proposal holds ${scan.found.join(", ")}.`,
      found: scan.found,
    };
  }

  const now = deps.clock.now();
  const proposalId = await deps.db.$transaction(async (tx) => {
    const created = await tx.memoryProposal.create({
      data: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        scope: "project",
        title,
        body,
        kind: "decision",
        state: "proposed",
        sourceKind: "agent",
        sourceRef: `meeting:${input.meetingNoteId}:${String(input.decisionIndex)}`,
        proposedByMemberId: input.memberId,
        createdAt: new Date(now),
      },
      select: { id: true },
    });
    const id = proposalIdSchema.parse(created.id);
    await deps.audit.recordInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      actor: { kind: "member", id: input.memberId },
      action: "memory.proposal-created",
      entity: "memory-proposal",
      entityId: id,
      data: { source: "meeting_decision", meetingNoteId: input.meetingNoteId, scope: "project" },
    });
    await deps.notices.emitInTx(tx, {
      organizationId: input.organizationId,
      projectId: input.projectId,
      entity: "project",
      entityId: input.projectId,
    });
    return id;
  });

  deps.logger?.info("meetings.decision-proposed", {
    meetingNoteId: input.meetingNoteId,
    decisionIndex: input.decisionIndex,
    proposalId,
  });

  return { ok: true, proposalId };
};
