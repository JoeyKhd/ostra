# 11: Docs: talking to ostra in Slack and configuration reference

Status: done
Builder: core
Blocked by: 07
Features: F-057, F-167, F-168, F-169, F-170, F-171, F-172
Packages: `apps/docs`
Spec: `../spec.md`, sections 1, 5.7 and 11; ADR 0078

## What to build

- Add a **Slack** page in `apps/docs` under integrations covering:
  - Creating the organization's own internal Slack app from ostra's generated manifest (Socket Mode default with zero public URL needed, plus optional HTTP mode over HTTPS and OAuth v2);
  - Multi-workspace support for agencies serving clients in separate Slack workspaces;
  - Linking accounts (standardized app authentication in Slack and Account › Slack hand-off for private installs), why verified links are required for acting while confirmed email is used only as an F-057 DM fallback, and how bots and Slack Connect outsiders are handled;
  - Binding project channels, the private-channel restricted-project rule, `@ostra` / `@ostra refine`, DM project picker, steering (`stop:`/`interrupt:`), optional `channels:history`/`groups:history` unmentioned replies (with non-task messages dropped immediately), reopening and native Stop;
  - Milestone status cards, free-workspace fallback when agent sessions aren't enabled, Block Kit needs-you buttons/modals vs F-057 metadata-only DMs, token rotation and disconnect;
  - Explicit note that Slack Code (`agents.conversations.*` / PR tabs) is not used in v1.
- Add `OSTRA_SLACK_API_URL`, `OSTRA_SLACK_TOKEN_REFRESH_MINUTES` and `OSTRA_SLACK_SOCKET_MAX_PER_REPLICA` (with their defaults) to the configuration reference.
- Add a cross-link line on the Email notifications doc page noting Slack is a separate channel.

## Done when

- [x] Docs build and link checks in `apps/docs` pass.
- [x] Every setting in spec section 5.7 appears with its exact name and default in the configuration reference.
- [x] Committed as `📝 document talking to ostra in Slack`.

## Comments

- 2026-12-11 (docs): Added `apps/docs/content/install/slack.mdx` and wired it into `apps/docs/content/install/meta.json` covering Socket Mode default (no public URL), optional HTTP mode & OAuth v2, multi-workspace support, standardized app auth & Account › Slack private-URL hand-off, verified links vs confirmed-email F-057 DM fallback, bot/Slack Connect outsider handling, project channel bindings & private-channel restricted-project confirmation, `@ostra` / `@ostra refine`, DM project picker, steering (`stop:`/`interrupt:`), optional `channels:history`/`groups:history` immediate drop, reopening, native Stop, single milestone-edited status card, free-workspace agent-session fallback, Block Kit needs-you buttons/modals vs metadata-only F-057 DMs, token rotation, disconnect, and explicit Slack Code (`agents.conversations.*`) exclusion in v1. Cross-linked Slack as a separate channel in `apps/docs/content/using-ostra/approvals.mdx`, `apps/docs/content/using-ostra/members.mdx`, and `apps/docs/content/contributing/adapters.mdx`. Added `apps/docs/src/lib/slack-docs.test.ts` verifying all Milestone 15 Slack docs requirements, all three `OSTRA_SLACK_*` settings & defaults in `docs/configuration.md`, cross-links, internal link/anchor resolution, and voice rules. Verified: `@ostra/docs` typecheck, lint, tests (2 files, 9 tests), build (63 static pages), `check:export` (5 tests), and `scripts/check-docs-commands.test.ts`.
