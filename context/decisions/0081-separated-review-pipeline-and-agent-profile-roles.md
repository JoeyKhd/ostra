# Separated review pipeline and agent profile roles

**Status:** accepted (2026-12-11, on the maintainer's request). Covers F-184. Builds on ADR 0025 (adapters and contract suites), ADR 0028 (refine and review task kinds), ADR 0034 (the runner protocol and minor window), ADR 0040 (the `ostra/independent-review` check), ADR 0041 (the review loops and their caps), ADR 0044 (project memory and proposals), ADR 0058 (one review task per code task, CI, AI review rounds and reviewers), ADR 0062 (Claude Code over ACP and member subscriptions) and ADR 0070 (`.ostra/` task files). Amends ADR 0041 (manual human–AI fix cycles do not hit automatic round caps), ADR 0058 (AI review lands inside ostra's human–AI review pipeline rather than auto-posting to GitHub or blocking on `waiting_for_reviewer`) and ADR 0062 (Claude Code `member_subscription` applies cleanly to `review` tasks as well as `code` and `refine` tasks).

## Context

Three limitations in the milestone 6 review loop and profile setup made code review slow and inflexible in practice:

1. **GitHub-first coupling and blocking.** `submitReview` immediately enqueued `review.post` to push comments to GitHub PRs and moved the code task to `in_review / waiting_for_reviewer` (or started automatic `fixing_findings` rounds before a human reviewed the findings). Teams had to wait on GitHub round-trips and GitHub reviewer approvals even when iterating internally with the AI reviewer, and tasks without an open PR (`branch_pushed`) or on code hosts without `reviewComments` could not run an AI review at all.
2. **No dedicated human–AI review loop.** Members had no place to converse back and forth with the review AI about its findings, ask follow-up questions, let the AI revise its findings, triage which findings to fix or dismiss, and dispatch curated fixes + instructions back to the coding agent across multiple rounds inside one dedicated `Review` workspace.
3. **Implicit agent profile roles.** `AgentProfile` only distinguished `builtInKind: refine | review` on the two seeded built-in profiles while leaving every custom profile untyped (`builtInKind = null`). Any user-created profile appeared in every coding, review, and refine picker, could be assigned as any project default, and lacked adapter-level role enforcement.

## Decision

### 1. First-class agent profile roles (`AgentProfileRole`) with adapter parity

- **Explicit `role` across every layer.** `AgentProfile` carries `role: "coding" | "review" | "refine"` (default `"coding"`). Built-in profiles keep immutable roles (`builtIn` OpenCode / Claude Code -> `coding`, `builtInKind: refine` -> `refine`, `builtInKind: review` -> `review`); custom profiles choose their role on creation/edit and are filtered by matching role in start pickers, project defaults, and review settings.
- **Deterministic upgrade backfill.** Additive migration backfills `role` for existing profiles: `builtInKind = 'review'` -> `review`, `builtInKind = 'refine'` -> `refine`, custom profiles referenced solely as `defaultReviewProfileId` -> `review`, custom profiles referenced solely as `defaultRefineProfileId` -> `refine`, and remaining profiles -> `coding`. Pre-upgrade projects whose stored `defaultRefineProfileId` or `defaultReviewProfileId` still points at a `coding` profile fall back safely to the organization's built-in profile of the target role.
- **Adapter capability & launch parity (ADR 0025).** `AgentCapabilities` declares `roles: readonly AgentProfileRole[]` (`["coding", "review", "refine"]` on both `OpenCodeAdapter` and `ClaudeCodeAdapter`). `PrepareLaunchInput` receives `profileRole` (falling back to `profileRoleOfTaskKind(kind)` for older specs):
  - `review` role enforces read-only workspace boundaries (`editsAllowed === false`, write/edit tools denied) and exposes `review` + `memory` MCP tool sets while denying `submit_draft` and `propose_environment`;
  - `coding` role permits workspace edits per approval rules and strictly denies `submit_review` and `submit_draft`;
  - `refine` role permits edits only when `allowPrototyping === true` and denies `submit_review`.
- **Subscription parity for review tasks (ADR 0062).** When a `review` task runs on a `member_subscription` Claude Code profile, core resolves the paying member (requester for manual runs, else code task driver/creator) and supplies `paidByMemberId`, `claudeSubscriptionId`, and `subscriptionModel` cleanly on the `Session`.

### 2. Separated review pipeline inside ostra (`ReviewPipelineState`)

- **Dedicated pipeline state on `Task`.** A code task tracks `reviewPipelineState` (`none | ai_reviewing | awaiting_human | fixing | completed`), `reviewCompletedAt`, and `reviewCompletedByMemberId`, paired with `Task.state` / `TaskSubState`:
  - `ai_reviewing` -> `in_review / ai_review`
  - `awaiting_human` -> `in_review / awaiting_human` (new `TaskSubState` value; avoids voiding runs via `leavesAiReview` and avoids creating premature GitHub `waiting_for_reviewer` needs-you items)
  - `fixing` -> `in_review / fixing_findings` (warm steer) or `queued` / `preparing` / `running` with `subState: null` (fresh-box reopen, preserving the lifecycle invariant that `subState` is non-null iff `state === "in_review"`)
  - `completed` -> `in_review / waiting_for_reviewer` only when GitHub reviewers exist, otherwise `in_review / awaiting_human` (never blocking ostra's review state on GitHub approvals).
- **PR-backed and PR-less review targets.** `reviewableTaskReposInTx` selects `TaskRepo` rows in `pr_open` or `branch_pushed` (`ahead === true`) with a `headSha`. `TaskSpecReviewRepo.prNumber` is nullable (`minor >= 14`), `readReviewHeads` compares `baseBranch` and `headSha` without requiring `codeHost.capabilities.reviewComments`, and `HostExecutor` (`host`, `docker`, `kubernetes`) fetches branch refs directly when `prNumber == null`.
- **AI-first landing in `ready` state (never auto-posting to GitHub).** `submitReview` moves `ReviewRun.state` to `"ready"`, creates `Finding` rows (`blocking` defaults `disposition = "fix"`, `nit` defaults `disposition = "open"`), appends an initial `ReviewMessage` (`authorKind: "review_ai"`), moves `codeTask` to `in_review / awaiting_human`, rests `reviewTask` as `done`, and immediately releases the review box/runner slot. It never auto-enqueues `review.post` and never auto-dispatches `round.start` before the human sees the review.

### 3. Human–AI back-and-forth loop, finding triage, and multi-round fix dispatch

- **Persisted `ReviewMessage` conversation.** A dedicated `review_message` table stores the human–AI review thread separately from the coding task's `Event` stream, idempotent by `(codeTaskId, clientMessageId)`, with optional `findingId` and `reviewRunId` links.
- **Conversational turns (`review.sendMessage`).** Project members converse with `reviewTask` (reopened on a fresh box or steered on a warm box, using the `review` profile in read-only mode) without interrupting `codeTask` or its branch. Fresh-box dispatch reads `ReviewRun` in `("running", "ready", "submitted")` so the exact `baseSha`/`headSha` is checked out. Prose replies are settled cleanly via `lastAgentMessageInTx` into `ReviewMessage` without failing with `nothing_to_hand_in`, and the review box releases immediately after each turn.
- **Finding revisions (`submit_review(revision: true)`).** During a conversational follow-up, the review AI may optionally invoke `submit_review({ ..., revision: true })` (protocol minor 14) to update findings; matching findings preserve human `disposition` and `addressedInRound`, omitted findings become `resolved`/`outdated`, and new findings are added cleanly.
- **Triage and manual fix rounds (`review.setFindingDisposition`, `review.fixThis`, `review.sendFixes`).** Members toggle findings between `open`, `fix`, and `dismissed`, add optional instructions and draft `DiffComment`s, and send fixes to the coding agent (`codeTask` on its `coding` profile). `sendFixes` acquires row locks in order (`codeTask` then `reviewTask`), stops any active `reviewTask` session before leaving `awaiting_human`, resets automatic round counters (`recordPersonActionInTx`), records `TaskRound(kind: "findings", automatic: false)` (bypassing `OSTRA_REVIEW_ROUNDS`), sets `reviewPipelineState = "fixing"`, and transitions back to `ai_reviewing` (if `Project.aiReview` is on) or `awaiting_human` once new commits are pushed. Stale heads are flagged (`headsStale`) when `TaskRepo.headSha` advances during `awaiting_human`.

### 4. Independent completion, optional GitHub handoff, and dedicated `Review` tab

- **`review.complete` & optional GitHub actions.** `review.complete` marks `reviewPipelineState = "completed"` with zero GitHub reviewers, zero PRs, or zero GitHub approvals. `review.publishToGithub` (explicit `review.post` on a `ready` run) and `tasks.askForReview` remain optional downstream actions that never gate ostra's review state.
- **Dedicated `Review` tab (`TaskView`, `?tab=review`).** Replaces the standalone `/tasks/[task-id]/review` route (which redirects to `/tasks/[task-id]?tab=review` preserving `?pr=` and `?round=`). `ReviewTab` composes pure diff primitives (`ChangesBody` / `DiffBrowser` without `ChangesTab`'s competing action bars) alongside `ReviewThread`, triage actions, and any pending `reviewTask` interventions, while `Changes` remains focused on raw diffs + manual diff comments. Designed and verified with `ui-taste` against `context/brand/brief.md` and `context/brand/app-design.md`.

## Considered options

- **Keep `builtInKind`-only role inference and filter profiles by adapter/name heuristics.** Rejected: user-created profiles could not be dedicated exclusively to coding, review, or refine, and pickers/defaults could not enforce role separation across adapters.
- **Embed the human–AI review conversation inside `codeTask`'s main `Event` thread.** Rejected: interleaves review critique and exploratory questions into the coding agent's turn history and blurs coding vs. review context.
- **Auto-post `ready` findings to GitHub PRs immediately and sync GitHub PR comments back as the primary thread.** Rejected: preserves the GitHub-first latency and prevents PR-less branch reviews or private in-ostra iteration before publishing to GitHub.
- **Keep `/tasks/[task-id]/review` as a separate page.** Rejected: fragments the task workspace; moving review into a first-class `Review` tab beside `Changes` keeps diff inspection, AI critique, human–AI conversation, and fix dispatch in one place.

## Consequences

- **Schema (`20261212300000_review_pipeline_and_profile_roles`):** Strictly additive migration adding `AgentProfileRole`, `ReviewPipelineState`, `FindingDisposition`, `ReviewMessageAuthor`, `TaskSubState.awaiting_human`, `ReviewRunState.ready`, columns on `agent_profile`, `task`, and `finding`, and the project-scoped `review_message` table.
- **Runner protocol (`PROTOCOL_MINOR = 14`):** Adds `TaskSpec.agent.role`, nullable `TaskSpecReviewRepo.prNumber`, `taskNotOfferableReasonSchema` reasons (`"profile-role"`, `"pr-less-review"`), `submit_review`'s `revision` flag (`REVIEW_REVISION_MINOR = 14`), and `review.submitted`'s `revised` field, with down-encoding for minor 13 peers (`[13, 15]` compatibility window).
- **Adapter and runner parity:** Both `OpenCodeAdapter` and `ClaudeCodeAdapter` pass the shared role-isolation contract suite; `HostExecutor` checks out PR-backed and PR-less review branches identically across `host`, `docker`, and `kubernetes`.

## Amendments

- *2026-12-11:* Initial ADR written for the separated review pipeline, agent profile roles, and dedicated `Review` tab.
