import { noteIdSchema, repoFullNameSchema, repoIdSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { buildMemoryIndex, compareForIndex, renderMemoryBlock } from "./block.ts";
import type { BlockNote } from "./block.ts";
import { classifyMemoryScope, extractMemoryPaths } from "./router.ts";

const repoA = { repoId: repoIdSchema.parse("repo-a"), fullName: repoFullNameSchema.parse("acme/web-app") };
const repoB = { repoId: repoIdSchema.parse("repo-b"), fullName: repoFullNameSchema.parse("acme/api-service") };

const makeNote = (overrides: Omit<Partial<BlockNote>, "noteId"> & { readonly noteId: string; readonly title: string }): BlockNote => ({
  scope: "project",
  kind: "convention",
  body: "Body text.",
  always: false,
  lastUsedAt: null,
  updatedAt: 1000,
  source: { kind: "member", memberName: "Santi" },
  authorMemberId: null,
  ...overrides,
  noteId: noteIdSchema.parse(overrides.noteId),
});

describe("Memory v2 scope router (F-185, ADR 0082)", () => {
  it("F-185/c1: routes repo-named or single-repo path/architecture notes to repo scope and extracts paths", () => {
    const paths = extractMemoryPaths(
      "Keep schema additive in packages/db/prisma/schema.prisma",
      "Also run pnpm --filter @ostra/db generate before apps/core/src/memory/endpoints.ts tests.",
    );
    expect(paths).toEqual(["packages/db/prisma/schema.prisma", "apps/core/src/memory/endpoints.ts"]);

    const singleRepo = classifyMemoryScope({
      title: "Architecture overview of web-app",
      body: "Entrypoint lives in src/app/layout.tsx.",
      kind: "architecture",
      repos: [repoA],
    });
    expect(singleRepo.recommendedScope).toBe("repo");
    expect(singleRepo.recommendedRepoId).toBe(repoA.repoId);
    expect(singleRepo.extractedPaths).toEqual(["src/app/layout.tsx"]);

    const multiRepoNamed = classifyMemoryScope({
      title: "API service uses sqlc",
      body: "In acme/api-service regenerate internal/db/queries.sql.go.",
      kind: "command",
      repos: [repoA, repoB],
    });
    expect(multiRepoNamed.recommendedScope).toBe("repo");
    expect(multiRepoNamed.recommendedRepoId).toBe(repoB.repoId);
  });

  it("F-185/c2: routes org-wide policies to organization scope and team product decisions to project scope", () => {
    const orgPolicy = classifyMemoryScope({
      title: "Never log bearer tokens",
      body: "Applies across all projects and every repo in the organization.",
      kind: "convention",
      repos: [repoA, repoB],
    });
    expect(orgPolicy.recommendedScope).toBe("organization");
    expect(orgPolicy.recommendedRepoId).toBeNull();

    const projectDecision = classifyMemoryScope({
      title: "Use shared org Claude subscription pool",
      body: "Product decision: subscriptions are shared at the organization level, never per member.",
      kind: "decision",
      repos: [repoA, repoB],
    });
    expect(projectDecision.recommendedScope).toBe("project");
    expect(projectDecision.recommendedRepoId).toBeNull();
  });
});

describe("Memory v2 block rendering: repo maps, matched dynamic recall, attribution & superseding (F-186..F-188)", () => {
  it("F-186/c1, F-187/c1, F-188/c1: orders repo > project > org, renders fenced repo maps with staleness, matched task notes, stakeholder & supersedes metadata", () => {
    const orgNote = makeNote({ noteId: "n-org", scope: "organization", kind: "convention", title: "Strict TS everywhere" });
    const projDecision = makeNote({
      noteId: "n-proj",
      scope: "project",
      kind: "decision",
      title: "Shared org Claude pool",
      body: "Subscriptions belong to the org.",
      stakeholder: "Santi (Maintainer)",
      supersedesTitle: "Personal Claude pool",
    });
    const repoNote = makeNote({
      noteId: "n-repo",
      scope: "repo",
      kind: "gotcha",
      title: "CodeEditor textarea selection",
      body: "Use translucent selection:bg-teal/25.",
      repoId: repoA.repoId,
      repoFullName: repoA.fullName,
      paths: ["apps/web/src/components/ui/code-editor.tsx"],
    });

    expect([orgNote, projDecision, repoNote].sort(compareForIndex).map((n) => n.noteId)).toEqual(["n-repo", "n-proj", "n-org"]);

    const built = buildMemoryIndex([orgNote, projDecision, repoNote]);
    const rendered = renderMemoryBlock(built, true, {
      repoMaps: [
        {
          repoId: repoA.repoId,
          fullName: repoA.fullName,
          summary: "Next.js control panel and tRPC web client.",
          architecture: "apps/web uses App Router with TanStack Query.",
          commands: "pnpm --filter @ostra/web typecheck",
          keyPaths: ["apps/web/src/app/globals.css"],
          analyzedSha: "1111111aaaaaaa",
          currentHeadSha: "2222222bbbbbbb",
          headMoved: true,
          version: 2,
          verified: false,
          updatedAt: 2000,
        },
      ],
      matched: [projDecision],
      unmappedRepos: [repoB.fullName],
    });

    expect(rendered.block).toContain("### Repository architecture");
    expect(rendered.block).toContain("`acme/web-app`");
    expect(rendered.block).toContain("HEAD moved to 2222222");
    expect(rendered.block).toContain("agent-analyzed map (fenced data");
    expect(rendered.block).toContain("### Matched for this task");
    expect(rendered.block).toContain("decided by Santi (Maintainer)");
    expect(rendered.block).toContain("supersedes `Personal Claude pool`");
    expect(rendered.block).toContain("memory_save_repo_map");
    expect(rendered.alwaysNoteIds).toEqual([]);
    expect(rendered.indexNoteIds).toEqual(["n-repo", "n-proj", "n-org"]);
  });
});
