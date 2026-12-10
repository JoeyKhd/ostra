# 13: The maintainer's steps and the live checks

Status: ready-for-human
Builder: maintainer
Blocked by: none
Features: F-057 (c9), F-167 (c7), F-172 (c6); live evidence for section 11
Packages: none (Slack workspace, app manifest, design targets)
Spec: `../spec.md`, sections 3, 11 and 13; ADR 0078

## What to build

| What | Needed for | Notes |
|---|---|---|
| Approve the five design targets in `context/brand/app-targets/m15-slack/` | Tickets 09 and 10 | Drawn by ticket 08 |
| Answer Q395 to Q401, or let the defaults stand | Spec builds the defaults | `context/open-questions.md` |
| Create a test Slack workspace (or use `ostra-test.slack.com`) and create an internal Slack app from ostra's generated Socket Mode manifest | Live checks in milestone 7 ticket 32 | Generate one bot token (`xoxb-…`) and one app-level token (`xapp-…`, `connections:write`) and store them outside the repo in `~/.config/ostra-dev/` |
| Run the live checks in milestone 7's ticket 32 | `F-057/c9`, `F-167/c7`, `F-172/c6`, §11 | Verify behind NAT: Socket Mode receives a real event (`F-167/c7`), real F-057 DM + edit on answer (`F-057/c9`), real `@ostra` start → status card → steer → reopen, real needs-you button click + modal + card/DM edit (`F-172/c6`) |
| Record section 11's live Slack platform findings | `research/slack-talk-to-ostra.md` & docs | Confirm which agent features (`agents.sessions.setStatus`, native Stop button) work on the test workspace's plan, and whether standardized app auth `auth_url` works against a private/VPN panel URL |
| Legal review before bundling Slack in a paid commercial license | §8 Commercial Distribution | Only relevant when commercial licenses are sold (ADR 0048); self-hosted internal apps need nothing now |

## Done when

- [ ] The targets are approved, and tickets 09 and 10 released.
- [ ] The live checks ran in the launch gate's demo (`F-057/c9`, `F-167/c7`, `F-172/c6`), and section 11's findings are recorded in `context/research/slack-talk-to-ostra.md` and `apps/docs`.

## Comments
