# Team, Project and Codebase Memory v2 (Scope Routing, Repo Maps, Superseding, and Dynamic Recall)

**Status:** accepted (2026-12-11). The maintainer asked on 2026-12-11 for ostra's memory to become a Supermemory-grade shared system for engineering teams and coding agents — understanding where each memory belongs (`organization` vs `project` vs `repo`), capturing stakeholder decisions and opinions with clear provenance, persisting whole-repo architectural analyses across every session and runner, and staying 100% shared centrally in Postgres. Also records the curated Exa and Tavily web/code search connectors through ostra's sidecar MCP proxy.

**Amends:**
- **ADR 0044** (`context/decisions/0044-project-memory.md`): lifts `repo` scope and file `paths[]` from `F-129` into v1, adds `architecture` memory kind, adds deterministic scope routing (`classifyMemoryScope`), adds living `RepoMemoryMap` records shared across all sessions/runners, adds team stakeholder attribution, bi-temporal superseding (`supersedesNoteId` / `supersededByNoteId` / `supersededAt`), time-bounded expiration (`expiresAt`), task-aware dynamic memory pre-recall (`### Matched for this task`), and path/tag/reinforcement hybrid ranking in Postgres.
- **ADR 0079** (`context/decisions/0079-connectors-gallery-mcp-oauth-and-docs.md`): extends the curated Connectors gallery from 24 to 26 verified Streamable HTTP connectors by adding the `"search"` category with **Exa** (`x-api-key` custom header + `get_code_context_exa` coding preset, `defaultReadOnly: true`) and **Tavily** (`Authorization: Bearer` + OAuth, `defaultReadOnly: true`).

**Research:** `context/research/team-and-codebase-memory.md` (read 2026-12-11 via Tavily).
**Ledger:** F-185, F-186, F-187, F-188.

---

## Decision

### 1. Three-tier scope hierarchy and deterministic Scope Router (F-185)
Every memory belongs to exactly one of three scopes, enforced in Postgres (`memory_note_scope_matches_project` and `memory_proposal_scope_matches_project`):
- **`organization`** (`projectId = NULL`, `repoId = NULL`): cross-project engineering standards, security policies, company voice/design rules, and shared infrastructure rules.
- **`project`** (`projectId != NULL`, `repoId = NULL`): domain glossary (`term`), cross-repo product workflows, client constraints, and product/design `decision`s & stakeholder `preference`s/opinions.
- **`repo`** (`projectId != NULL`, `repoId != NULL`, optional `paths[]`): repository-specific `architecture` notes, package/directory invariants, repo-specific `command`s, and path-anchored `gotcha`s.

`classifyMemoryScope` (`packages/domain/src/memory/router.ts`) deterministically inspects `kind`, `title`, `body`, file paths (`packages/...`, `src/...`, `Dockerfile`), repository names, and org-wide cues to compute `{ recommendedScope, recommendedRepoId, extractedPaths, confidence, reason }`. Every agent proposal records its router suggestion (`recommendedScope`, `recommendedRepoId`, `routingReason`) so members can adopt the right scope with one click, and the Note Editor surfaces live routing hints.

### 2. Living Repository Architecture Maps shared across all sessions and runners (F-186)
When an agent analyzes a repository, that comprehension is saved in Postgres (`RepoMemoryMap`, unique per `(organizationId, projectId, repoId)`, up to 16 KiB) with:
- `summary`, `architecture`, `commands`, `keyPaths[]`, `analyzedSha`, `version`, `verified` (`true` when edited/verified by a member, `false` when auto-shared from an agent task), `sourceTaskId`, `readCount`, and `lastReadAt`.
- Sidecar MCP tools `memory_read_repo_map` and `memory_save_repo_map` (exposed over ostra's runner HTTP API under the task token — zero credentials in the agent container, identical on `docker`, `kubernetes`, and `host`).
- Safety: every `memory_save_repo_map` runs `scanMemoryText` (secret + model-control-token refusal), audits `memory.repo-map-saved` with IDs/byte counts only, and renders inside `fencedNoteText` untrusted-data framing (`ADR 0049`). When a task's current repo `headSha` differs from `analyzedSha`, the memory block explicitly notes that commits have landed since analysis so the agent verifies changed areas directly.

### 3. Team decisions, stakeholder opinions, bi-temporal superseding and expiration (F-187)
- `MemoryNote` and `MemoryProposal` gain optional `stakeholder` (whose decision or opinion this captures, e.g. `"Santi (Maintainer)"` or `"Design review"`), `paths[]`, `tags[]`, `verifiedCommitSha`, `expiresAt` (Supermemory `forgetAfter`), and `supersedesNoteId` / `supersededByNoteId` / `supersededAt` (Zep/Graphiti bi-temporal invalidation).
- `ProposalRelation` gains `"supersedes"` alongside `"contradicts"` and `"refines"`. Approving a superseding/contradicting proposal (or saving a superseding note) atomically links `supersedesNoteId` on the new note and marks the prior note `status = 'archived'`, `supersededByNoteId = newNoteId`, `supersededAt = now`.
- Active blocks and searches automatically exclude expired (`expiresAt <= now`) and superseded (`supersededByNoteId IS NOT NULL`) notes while preserving full audit history. Every rendered note explicitly names its epistemic kind, stakeholder/decider, paths, and any note it supersedes so coding agents know what everything is and which rule is authoritative.

### 4. Task-aware dynamic context assembly and upgraded Postgres hybrid search (F-188)
- `buildMemoryBlock` accepts the task's attached repos (`repoId`, `fullName`, `headSha`) and `taskQuery` (ticket title + task title + prompt) and assembles four bounded sections within `runnerLimits.memoryBlockMaxBytes` (36 KiB):
  1. `### Always` (static core rules, up to 8 KiB)
  2. `### Repository architecture` (digests of `RepoMemoryMap`s for the task's attached repos, up to 4 KiB)
  3. `### Matched for this task` (up to 5 top-ranked non-`always` memories pre-recalled dynamically for this task, up to 4 KiB)
  4. `### Index` (remaining active `repo` → `project` → `organization` notes, up to 100 notes / 8 KiB)
- `rankNotes` upgrades stock Postgres ranking with code-identifier hits, file-path overlap (`paths[]`), tag matches (`tags[]`), stemmed `english` + exact `simple` `tsvector` proximity (`ts_rank_cd`), scope specificity (`repo` > `project` > `organization`), epistemic tie-breaking (`decision`/`architecture`/`gotcha`), and `LEAST(0.35, ln(1 + useCount) * 0.08)` usage reinforcement. Zero new dependencies, zero hidden core LLM calls.

### 5. Exa and Tavily via sidecar-proxied curated Connectors (ADR 0079 amended)
- **Exa** (`https://mcp.exa.ai/mcp?tools=web_search_exa,get_code_context_exa,crawling_exa`, `bearerHeader: { name: "x-api-key", prefix: "" }`) and **Tavily** (`https://mcp.tavily.com/mcp`, `Authorization: Bearer`) join `CONNECTOR_GALLERY` under category `"search"` with `defaultReadOnly: true`, bundled local SVGs, and OAuth + API-key auth.
- Credentials stay in core's `SecretStoreAdapter` and are injected outside the box by `apps/runner/src/sidecar/mcp-proxy.ts`, maintaining full `ADR 0030` / `ADR 0031` isolation and runner/agent parity.

---

## Consequences
- Zero new npm dependencies; fresh self-hosted installs work out of the box on stock Postgres.
- Migration `20261212200000_team_and_codebase_memory` is strictly additive (`ALTER TYPE ... ADD VALUE`, new nullable/defaulted columns, updated `CHECK` constraints using `scope::text`, and new `repo_memory_map` table).
- Existing `F-109`, `F-110`, `F-111` protocol payloads and tests remain 100% backward compatible because all new request fields are optional and `memory_read_repo_map` / `memory_save_repo_map` are registered additively when `repoMaps` is enabled.
