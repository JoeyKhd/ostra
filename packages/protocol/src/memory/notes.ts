import { z } from "zod";

import { repoFullNameSchema } from "../common.ts";
import { noteIdSchema, proposalIdSchema, repoIdSchema, taskIdSchema } from "../ids.ts";
import { utf8ByteLength } from "../json.ts";
import { runnerLimits } from "../runner/limits.ts";

// Project memory's shapes (F-109, F-110, F-111, ADR 0044; extended ADR 0082, F-185..F-188):
// what a note is, what a living repository architecture map is, what the index lists, and what an
// agent proposes. ostra owns these, so every object refuses unknown fields. A note's text, a
// repo map's text, a query and a proposal's text are never logged.

/** What a note records (ADR 0044; extended ADR 0082 with `architecture`). */
export const memoryKindSchema = z.enum(["convention", "command", "gotcha", "decision", "preference", "term", "architecture"]);
export type MemoryKind = z.infer<typeof memoryKindSchema>;

/** Whose a note is: the whole organization's, one project's, or one repository's (ADR 0082). */
export const memoryScopeSchema = z.enum(["organization", "project", "repo"]);
export type MemoryScope = z.infer<typeof memoryScopeSchema>;

/**
 * How a session saw a note (ADR 0044, Q91): listed in the index, carried as an "always" note,
 * returned by a search and then read, or read. Only `search` and `read` move a note's last use.
 */
export const memoryUseViaSchema = z.enum(["index", "always", "search", "read"]);
export type MemoryUseVia = z.infer<typeof memoryUseViaSchema>;

/** What a proposal says about the note it relates to (ADR 0044, Q204; extended ADR 0082 with `supersedes`). */
export const proposalRelationSchema = z.enum(["contradicts", "refines", "supersedes"]);
export type ProposalRelation = z.infer<typeof proposalRelationSchema>;

/** A repo-relative file or folder path attached to a memory note or repo map (ADR 0082). */
export const memoryPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(runnerLimits.memoryPathMaxChars)
  .regex(/^[^\r\n\0]+$/, "one line path");

/** A topic/entity tag attached to a memory note (ADR 0082). */
export const memoryTagSchema = z
  .string()
  .trim()
  .min(1)
  .max(runnerLimits.memoryTagMaxChars)
  .regex(/^[^\r\n\0]+$/, "one line tag");

/** A stakeholder or decider label, e.g. `"Santi (Maintainer)"` or `"Design review"` (ADR 0082). */
export const memoryStakeholderSchema = z
  .string()
  .trim()
  .min(1)
  .max(runnerLimits.memoryStakeholderMaxChars)
  .regex(/^[^\r\n]+$/, "one line");

/** A note's title: one line, at most 120 characters. Never logged. */
export const memoryNoteTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(runnerLimits.memoryNoteTitleMaxChars)
  .regex(/^[^\r\n]+$/, "one line")
  .describe("A memory note's title. Never logged.");

/** A note's body: at most 4 KiB of UTF-8. Never logged. */
export const memoryNoteBodySchema = z
  .string()
  .trim()
  .min(1)
  .refine((body) => utf8ByteLength(body) <= runnerLimits.memoryNoteBodyMaxBytes, "at most 4 KiB")
  .describe("A memory note's body. Never logged.");

/** A note's version: 1 when saved, raised by every edit and merge (ADR 0044, Q91). */
export const memoryNoteVersionSchema = z.number().int().positive();

/** A note as an agent reads it with `memory_read`. Its text is never logged. */
export const memoryNoteSchema = z
  .strictObject({
    noteId: noteIdSchema,
    title: memoryNoteTitleSchema,
    body: memoryNoteBodySchema,
    kind: memoryKindSchema,
    scope: memoryScopeSchema,
    version: memoryNoteVersionSchema,
    /** ADR 0082: optional repository full name (`owner/name`) when `scope === "repo"`. */
    repo: repoFullNameSchema.optional(),
    /** ADR 0082: optional repo-relative paths governed by this note. */
    paths: z.array(memoryPathSchema).max(runnerLimits.memoryPathsMax).optional(),
    /** ADR 0082: optional topic/entity tags. */
    tags: z.array(memoryTagSchema).max(runnerLimits.memoryTagsMax).optional(),
    /** ADR 0082: optional stakeholder/decider attribution. */
    stakeholder: memoryStakeholderSchema.optional(),
    /** ADR 0082: note ID this note superseded, if any. */
    supersedesNoteId: noteIdSchema.optional(),
    /** ADR 0082: title of the superseded note, if any. */
    supersedesTitle: memoryNoteTitleSchema.optional(),
    /** ADR 0082: optional expiration epoch ms. */
    expiresAt: z.number().int().positive().optional(),
  })
  .describe("A memory note. Its title and body are never logged.");
export type MemoryNote = z.infer<typeof memoryNoteSchema>;

/** One line of the index: a note's ID, title, kind and scope, never its body. */
export const memoryIndexEntrySchema = z
  .strictObject({
    noteId: noteIdSchema,
    title: memoryNoteTitleSchema,
    kind: memoryKindSchema,
    scope: memoryScopeSchema,
  })
  .describe("One line of the memory index. Its title is never logged.");
export type MemoryIndexEntry = z.infer<typeof memoryIndexEntrySchema>;

/**
 * What an agent proposes with `memory_propose` (F-111; extended ADR 0082). `relatesTo` and
 * `relation` go together: a proposal that contradicts, refines, or supersedes a note names it.
 * All ADR 0082 metadata fields stay optional so callers that omit them keep the original wire shape.
 * Its text is never logged.
 */
export const memoryProposalInputSchema = z
  .strictObject({
    title: memoryNoteTitleSchema,
    body: memoryNoteBodySchema,
    kind: memoryKindSchema,
    scope: memoryScopeSchema,
    relatesTo: noteIdSchema.nullable(),
    relation: proposalRelationSchema.nullable(),
    /** ADR 0082: repository full name (`owner/name`) when `scope === "repo"` or targeting a specific repo. */
    repo: repoFullNameSchema.optional(),
    /** ADR 0082: repo-relative paths governed by this memory. */
    paths: z.array(memoryPathSchema).max(runnerLimits.memoryPathsMax).optional(),
    /** ADR 0082: topic/entity tags. */
    tags: z.array(memoryTagSchema).max(runnerLimits.memoryTagsMax).optional(),
    /** ADR 0082: who made the decision or holds the opinion. */
    stakeholder: memoryStakeholderSchema.optional(),
    /** ADR 0082: ISO-8601 timestamp or epoch ms when a temporary operational fact expires. */
    expiresAt: z.number().int().positive().optional(),
  })
  .refine((input) => (input.relatesTo === null) === (input.relation === null), {
    error: "a relation names the note it relates to",
    path: ["relation"],
  })
  .describe("A proposed memory note. Its title and body are never logged.");
export type MemoryProposalInput = z.infer<typeof memoryProposalInputSchema>;

/** The proposal core recorded: its ID, for the agent's answer and the thread. */
export const memoryProposalRefSchema = z.strictObject({
  proposalId: proposalIdSchema,
  /** ADR 0082: optional scope router hint when ostra suggests a different scope. */
  recommendedScope: memoryScopeSchema.optional(),
  routingReason: z.string().max(240).optional(),
});
export type MemoryProposalRef = z.infer<typeof memoryProposalRefSchema>;

// ---------- Living repository architecture maps (F-186, ADR 0082) ----------

/** A living, shared repository architecture map returned by `memory_read_repo_map`. Text is never logged. */
export const repoMemoryMapSchema = z
  .strictObject({
    repoId: repoIdSchema,
    repo: repoFullNameSchema,
    summary: z.string().trim().min(1).max(2000),
    architecture: z.string().trim().min(1).max(runnerLimits.memoryRepoMapMaxBytes),
    commands: z.string().max(4096),
    keyPaths: z.array(memoryPathSchema).max(runnerLimits.memoryPathsMax),
    analyzedSha: z.string().min(7).max(64).nullable(),
    version: memoryNoteVersionSchema,
    verified: z.boolean(),
    sourceTaskId: taskIdSchema.nullable(),
    updatedAt: z.number().int().positive(),
  })
  .describe("A repository architecture map. Its text is never logged.");
export type RepoMemoryMapView = z.infer<typeof repoMemoryMapSchema>;

/** What an agent sends to `memory_save_repo_map` (F-186, ADR 0082). Combined text capped at 16 KiB. */
export const repoMemoryMapSaveInputSchema = z
  .strictObject({
    repo: repoFullNameSchema,
    summary: z.string().trim().min(1).max(2000),
    architecture: z.string().trim().min(1).max(runnerLimits.memoryRepoMapMaxBytes),
    commands: z.string().max(4096).optional(),
    keyPaths: z.array(memoryPathSchema).max(runnerLimits.memoryPathsMax).optional(),
    analyzedSha: z.string().trim().min(7).max(64).regex(/^[0-9a-fA-F]+$/, "hex git sha").optional(),
  })
  .refine(
    (input) => utf8ByteLength(input.summary) + utf8ByteLength(input.architecture) + utf8ByteLength(input.commands ?? "") <= runnerLimits.memoryRepoMapMaxBytes,
    "repo map exceeds 16 KiB",
  )
  .describe("A repository architecture map save request. Its text is never logged.");
export type RepoMemoryMapSaveInput = z.infer<typeof repoMemoryMapSaveInputSchema>;
