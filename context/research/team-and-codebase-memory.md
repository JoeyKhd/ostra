# Team, Project and Codebase Memory — Prior Art Research

**Date:** 2026-12-11
**Method:** Primary-source web research via Tavily (`tavily_search`) across Supermemory, Mem0, Zep / Graphiti, Letta Code, Sentra, Cognee, Claude Code / Cursor / Codex memory analyses, and Exa / Tavily remote MCP documentation.
**Governs:** ADR 0082 (`context/decisions/0082-team-and-codebase-memory.md`), amending ADR 0044 (`context/decisions/0044-project-memory.md`) and ADR 0079 (`context/decisions/0079-connectors-gallery-mcp-oauth-and-docs.md`).

---

## 1. Why ostra's Milestone 4 Memory Needed a Major Upgrade

Milestone 4 (ADR 0044, F-109–F-111) shipped a safe, auditable foundation: approved flat `MemoryNote` rows in Postgres, two scopes (`organization` and `project`), Postgres full-text search, secret & model-control-token scanning, and sidecar MCP tools (`memory_search`, `memory_read`, `memory_propose`).

In real team use across many sessions, projects, and runners, four major gaps show up immediately:
1. **Cold-start codebase amnesia:** When a coding agent spends 25–40 turns mapping a repository's monorepo packages, entrypoints, database boundaries, and test commands, that structural comprehension evaporates as soon as the task ends. The next task on another runner starts blind.
2. **Flat scopes with no routing:** A multi-repo project has no `repo` or file-path scope (`F-129` deferred it), and neither agents nor members get automatic routing guidance for whether a fact belongs at the organization, project, or repository level.
3. **No temporal superseding or stakeholder attribution:** In a team product, many people make decisions and express opinions over time (in tasks, reviews, Slack threads, and meetings). Flat notes without explicit `supersedes` / `supersededBy` lineage, stakeholder attribution, or expiration (`forgetAfter` / `expiresAt`) leave agents guessing which opinion is binding and whether an old decision still holds.
4. **Static session-start injection:** Milestone 4 injects only `always` notes plus a recency-sorted title index. If a critical gotcha or decision is not marked `always`, the agent never sees its body unless it guesses the right `memory_search` query first.

---

## 2. Supermemory (Memory Graph, Spaces, Static + Dynamic Profiles, Auto-Forgetting)

Primary sources:
- [Supermemory Graph Memory Docs](https://supermemory.ai/docs/concepts/graph-memory)
- [Supermemory GitHub Repository](https://github.com/supermemoryai/supermemory)
- [Supermemory MCP Spaces Documentation](https://docs.supermemory.ai/supermemory-mcp/technology)
- [Supermemory Architecture Breakdown](https://zebang.li/blog/supermemory-architecture-en)

Key findings:
1. **Memory is not static RAG — facts update, extend, and derive over time.**
   > "Memory is not RAG. RAG retrieves document chunks — stateless, same results for everyone. Memory extracts and tracks facts about users over time. It understands that 'I just moved to SF' supersedes 'I live in NYC.' Supermemory runs both together by default, so you get knowledge base retrieval and personalized context in every query." — [github.com/supermemoryai/supermemory](https://github.com/supermemoryai/supermemory)
2. **Relational versioning preserves history while serving only the latest truth.**
   > "The version chain uses `parentMemoryId` / `rootMemoryId` to form a linked list. Relationships use `memoryRelations` as an adjacency list. Search results include `context.parents` and `context.children`, letting the LLM see the full evolution history of a memory."
   > "Contradiction resolution. Handled automatically via update relationships. After 'I like green' gets updated by 'my favorite color is blue now,' search only returns the latest version. The old memory isn't deleted, just `isLatest=false`, still traceable when needed." — [zebang.li/blog/supermemory-architecture-en](https://zebang.li/blog/supermemory-architecture-en)
3. **Two-tier automatic forgetting (`forgetAfter` + contradiction supersession).**
   > "Time-based — temporary facts drop after they expire ('exam tomorrow', 'meeting at 3pm today'). Contradiction — updates win for 'what's true now.' Noise filtering — casual, non-meaningful chatter is less likely to become durable memory." — [supermemory.ai/docs/concepts/graph-memory](https://supermemory.ai/docs/concepts/graph-memory)
4. **One-call Static + Dynamic Profile at session start.**
   > "Traditional memory relies on search — you need to know what to ask for. Supermemory automatically maintains a profile for every user: `profile.static` → long-term facts, `profile.dynamic` → recent context, `searchResults` → relevant memories ranked by similarity." — [github.com/supermemoryai/supermemory](https://github.com/supermemoryai/supermemory)
5. **Spaces / `containerTag` prevent cross-project leakage.**
   > "A space keeps a team's documents, memories, and profile context focused, so AI retrieves the right knowledge without mixing unrelated work... Teammates collaborate within the spaces they are allowed to read or write." — [docs.supermemory.ai/supermemory-mcp/technology](https://docs.supermemory.ai/supermemory-mcp/technology)

**Takeaway for ostra:** Adopt all four core ideas natively in Postgres without adding a paid external SaaS or hidden core LLM calls:
- **Static + Dynamic task-start block:** `### Always` (static core rules) + `### Repository architecture` (living repo map digests) + `### Matched for this task` (top task-matched memories dynamically pre-recalled from the ticket/prompt!) + `### Index`.
- **Relational superseding (`supersedesNoteId` / `supersededByNoteId` / `supersededAt`):** Superseded decisions stay auditable in Postgres while disappearing from active agent recall; the new decision carries its `supersedes` link so agents know *why* older code differs.
- **Time-bounded expiry (`expiresAt`):** Temporary operational notices expire automatically out of active recall after their date passes.

---

## 3. Mem0 (Hierarchical Scoping & AUDN Conflict Resolution)

Primary sources:
- [Mem0 Graph Memory Solutions](https://mem0.ai/library/agent-memory/graph-memory-solutions-ai-agents)
- [Mem0 Architecture Guide](https://mem0.ai/library/agent-memory/memory-in-agents-what-why-and-how)
- [Mem0 vs Zep vs Letta Production Comparison](https://www.llms.blog/posts/agent-memory-engines-in-production-comparing-mem0-zep-and-letta-architecture-graph-stores-and-retrieval-latency)

Key findings:
1. **Explicit multi-level hierarchy is essential for team systems.**
   > "Hierarchical memory architecture organizing context at user, session, and agent levels for multi-layered personalization." — [mem0.ai/library/agent-memory/graph-memory-solutions-ai-agents](https://mem0.ai/library/agent-memory/graph-memory-solutions-ai-agents)
2. **Write-time deduplication and conflict resolution (AUDN: ADD / UPDATE / DELETE / NOOP).**
   > "This is also where deduplication and conflict resolution happen: if a new fact contradicts an old one, the write path has to decide whether to update, merge, or keep both." — [mem0.ai/library/agent-memory/memory-in-agents-what-why-and-how](https://mem0.ai/library/agent-memory/memory-in-agents-what-why-and-how)

**Takeaway for ostra:** For an engineering team tool (never per-user siloed!), the right hierarchy is **`organization` → `project` → `repo` (with optional file `paths[]`)**, backed by a deterministic **Scope Router** (`classifyMemoryScope`) that inspects file paths, repo references, memory kind, and org-wide markers to tell both coding agents and members *where* each memory belongs.

---

## 4. Zep & Graphiti (Bi-Temporal Validity for Evolving Team Decisions)

Primary sources:
- [Neo4j / Graphiti: Knowledge Graph Memory for an Agentic World](https://neo4j.com/blog/developer/graphiti-knowledge-graph-memory)
- [DeepWiki: Zep Temporal Knowledge Graph (`getzep/zep`)](https://deepwiki.com/getzep/zep/2.1-temporal-knowledge-graph)
- [Agentic Design: Temporal Knowledge Graph Memory](https://agentic-design.ai/patterns/memory-management/temporal-knowledge-graph-memory)

Key findings:
1. **Separate valid time from transaction time; never erase superseded decisions.**
   > "Every graph edge (or relationship) includes explicit validity intervals (`t_valid`, `t_invalid`). Graphiti uses semantic, keyword, and graph search to determine whether new knowledge conflicts with existing knowledge. When conflicts arise, Graphiti intelligently uses the temporal metadata to update or invalidate, but not discard, outdated information, preserving historical accuracy without large-scale recomputation." — [neo4j.com/blog/developer/graphiti-knowledge-graph-memory](https://neo4j.com/blog/developer/graphiti-knowledge-graph-memory)
2. **Episode provenance links every fact back to the event that created it.**
   > "Graphiti preserves superseded facts through invalidation and links entities and relationships to source episodes." — [cognee.ai/temporal-knowledge-graph-platforms](https://www.cognee.ai/temporal-knowledge-graph-platforms)

**Takeaway for ostra:** Every `MemoryNote` and `MemoryProposal` carries explicit stakeholder/decider attribution (`stakeholder`, `authorMemberId`, `sourceKind`, `sourceTaskId`), optional `expiresAt`, and bi-temporal superseding pointers (`supersedesNoteId`, `supersededByNoteId`, `supersededAt`) so coding agents know *who* decided *what*, *when*, and *what it replaced*.

---

## 5. Persistent Codebase Memory for Stateless Coding Agents

Primary sources:
- [Letta Code (`Principal-Forks/letta-code`)](https://github.com/Principal-Forks/letta-code)
- [Letta Code OS-Inspired Memory Model](https://agentmarketcap.ai/blog/2026/04/10/letta-code-memory-first-coding-agent-terminal-bench)
- [Sentra: Give AI Coding Agents Persistent Codebase Memory](https://www.sentra.app/articles/give-coding-agents-codebase-memory)
- [Maximem: Claude Code, Codex and Cursor Memory Compared](https://www.maximem.ai/blog/claude-code-memory)

Key findings:
1. **Stateless sessions force agents to rediscover the codebase from scratch.**
   > "Coding agents are stateless across sessions. When you open a new task in Cursor or Claude Code, the agent has no memory of the architecture it worked out yesterday. So it starts cold. It reopens the same files, re-reads the same imports, and re-derives the directory layout it already mapped last week." — [sentra.app/articles/give-coding-agents-codebase-memory](https://www.sentra.app/articles/give-coding-agents-codebase-memory)
2. **Editable, bounded in-context blocks for repository architecture beat raw logs.**
   > "Core Memory is the in-context layer, analogous to RAM. It holds memory blocks pinned directly into the model's active context window... A block for 'repository architecture' updates as the agent discovers new patterns." — [agentmarketcap.ai/blog/2026/04/10/letta-code-memory-first-coding-agent-terminal-bench](https://agentmarketcap.ai/blog/2026/04/10/letta-code-memory-first-coding-agent-terminal-bench)
3. **One shared MCP memory server is the only way memory survives across runners, worktrees, and agents.**
   > "All three agents speak the Model Context Protocol, so the shared layer is one MCP memory server that every tool connects to. The data lives in the server, not in `~/.claude`, `~/.codex` or Cursor's settings, so it survives sessions, repositories and a switch of editor." — [maximem.ai/blog/claude-code-memory](https://www.maximem.ai/blog/claude-code-memory)

**Takeaway for ostra:** Introduce **`RepoMemoryMap`** in Postgres (`repo_memory_map`), keyed by `(organizationId, projectId, repoId)` and anchored to `analyzedSha`, with sidecar MCP tools `memory_read_repo_map` and `memory_save_repo_map`. Whenever a coding agent analyzes a repository, it records the repo's mental model (`summary`, `architecture`, `commands`, `keyPaths`, `analyzedSha`) directly into ostra's central Postgres store (passing the secret + model-control-token scan and rendered inside untrusted-data fences). Every subsequent session on every runner (`docker`, `kubernetes`, `host`) receives the repo architecture digest on turn 1, with automatic staleness notice whenever `headSha !== analyzedSha`, and team members can inspect, edit, or mark it verified in `Project › Memory › Repo maps`.

---

## 6. Web & Code Search in Sandboxed Boxes: Exa & Tavily Remote MCP

Primary sources:
- [Exa MCP Reference Documentation](https://docs.exa.ai/reference/exa-mcp.md)
- [Tavily MCP Documentation](https://docs.tavily.com/documentation/mcp.md)
- [Exa vs Tavily vs Brave Search MCP Server](https://mcp-hunter.com/docs/web-search-mcp-servers)

Key findings:
1. **Exa's hosted Streamable HTTP MCP (`https://mcp.exa.ai/mcp`)** supports three modes: keyless (rate-limited), OAuth 2.1 (`?login`), and API key via **`x-api-key` header** (or `Authorization: Bearer`). Tool selection is controlled via `?tools=web_search_exa,get_code_context_exa,crawling_exa`, giving coding agents `get_code_context_exa` for GitHub/docs/StackOverflow lookup without hallucinated APIs.
   > "Connect to `https://mcp.exa.ai/mcp` with the `x-api-key` header set to your API key." — [docs.exa.ai/reference/exa-mcp.md](https://docs.exa.ai/reference/exa-mcp.md)
2. **Tavily's hosted Streamable HTTP MCP (`https://mcp.tavily.com/mcp`)** exposes five read-only agent tools (`tavily_search`, `tavily_extract`, `tavily_crawl`, `tavily_map`, `tavily_research`) and authenticates via `Authorization: Bearer tvly-...` or optional OAuth 2.1 DCR.
   > "OAuth is optional. You can also authenticate with your API key in the URL (`?tavilyApiKey=...`) or the `Authorization` header." — [docs.tavily.com/documentation/mcp.md](https://docs.tavily.com/documentation/mcp.md)
3. **Why ostra's sidecar MCP proxy (`ADR 0030`, `ADR 0069`, `ADR 0079`) is strictly better than in-box API keys or bespoke adapters:**
   - Secrets (`x-api-key` / `Authorization: Bearer`) never enter the agent container (`docker` or `kubernetes`), so untrusted ticket text cannot exfiltrate org keys.
   - Works identically inside network-restricted `docker`/`kubernetes` boxes because the sidecar proxy makes the outbound HTTPS request outside the agent box.
   - Marking `exa` and `tavily` `defaultReadOnly: true` in `CONNECTOR_GALLERY` enables them automatically during `plan`, `refine`, `review`, and `code` modes across every runner and agent adapter (`opencode` and `claude-code`).

---

## 7. What Stays Unverified, and How ostra Handles It

- **Semantic vector recall (`pgvector`) vs stock Postgres hybrid ranking:** Supermemory and Mem0 use dense embeddings alongside lexical search, which requires an external embedding API or local model runtime. Per `ADR 0017` and `project.md`, core makes zero hidden LLM/embedding calls and runs on stock Postgres out of the box. ostra Memory v2 gets high-precision recall with stock Postgres hybrid scoring (code identifiers + file path overlaps + tags + stemmed `english` & exact `simple` `tsvector` proximity + scope specificity + `ln(1 + useCount)` reinforcement), keeping optional `pgvector` cleanly additive later (`F-129`) if large orgs ever configure an embedding provider.
- **Unreviewed agent-written repo maps vs prompt injection:** Automatically sharing an agent's repo architecture map across sessions dramatically cuts cold-start turns, but agent output is untrusted (`AGENTS.md`). ostra mitigates this by running `scanMemoryText` (credential + model-control-token rejection) on every save, fencing repo map content in `fencedNoteText` (`ADR 0049`), explicitly labeling unverified maps as *agent-analyzed data (verify against git)* until a member clicks **Verify**, and anchoring every map to `analyzedSha` so moved commits are flagged immediately.
