# 13: Docs: GitHub Issues, complete

Status: done
Builder: core
Blocked by: 09, milestone 13's ticket 14
Features: F-162 (c5)
Packages: `apps/docs`
Spec: `../spec.md`, section 1

## What to build

The GitHub Issues page (`apps/docs/content/install/github-issues.mdx`) grows: statuses or step labels and the fallback; priority and fields, and the optional "Issue Fields" grant; types and the child type; a board's filter and "Paste a GitHub search", with the qualifiers it takes; `/ostra` in an issue, who can use it and what it does; assigning the driver; mentions by linked login; reading Projects and the status sync note; the task's artifact. F-053's page teaches `/ostra` and says why `@ostra` notifies a GitHub user on public repos. Every command in the docs is one the code runs.

## Done when

- [x] The pages build, their links resolve, and `F-162/c5`'s docs part is checked by the docs' own test.
- [x] Committed as `📝 document GitHub Issues, complete`.

## Comments

- 2026-12-11 (core): Grew `apps/docs/content/install/github-issues.mdx` for milestone 14 (GitHub issue statuses vs step labels, automatic fallback, archived labels, GHES notes; issue fields, default `Priority` field mapping, seen fields vs optional "Issue Fields: Read" walk, Restricted fields on public repos; ticket types via Metadata read and refine child type; board filters and "Paste a GitHub search" with all supported qualifiers and 256-char cap evaluated in ostra; `/ostra` commands in an issue, `/ostra refine`, 👀 reaction, steering, reopening, once-per-issue link reply, silence for outsiders; assignees, "Assigned to me", assigning the driver, mentions by linked login with live notification note; reading organization GitHub Projects fields with `organization_projects: read` and ETags, personal accounts excluded, status sync note; `link` artifact and `relates-to` / cross-repo read token). Updated F-053's PR-comment docs (`apps/docs/content/using-ostra/review-loops.mdx`, plus consistent cross-references in `reopening.mdx`, `setup.mdx`, `trackers.mdx`, `tasks.mdx`, `automations.mdx`) to teach `/ostra` while keeping `@ostra` working and explaining why `@ostra` notifies the GitHub user `ostra` on public repos (Q393). Added `apps/docs/src/lib/github-issues-docs.test.ts` (`F-162/c5`) verifying `/ostra` & Q393 coverage, milestone 14 coverage, voice rules, and internal link + heading-anchor resolution. Verified with `@ostra/docs` typecheck, lint, test (6 files, 18 tests), build (62 static pages), `check:export` (5 tests), and `scripts/check-docs-commands.test.ts` (11 tests), all exit 0. Pending lead's rebase and commit.
