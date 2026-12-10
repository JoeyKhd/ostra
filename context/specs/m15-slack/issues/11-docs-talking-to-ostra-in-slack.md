# 11: Docs: talking to ostra in Slack and configuration reference

Status: ready-for-agent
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

- [ ] Docs build and link checks in `apps/docs` pass.
- [ ] Every setting in spec section 5.7 appears with its exact name and default in the configuration reference.
- [ ] Committed as `📝 document two-way Slack integration and settings`.

## Comments
