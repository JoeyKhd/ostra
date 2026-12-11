# Target: Project › Settings › Slack channels

- **Pictures:** `project-slack-channels.png` / `.webp` (dark, 1440×956), `project-slack-channels-light.png` / `.webp` (light); `project-slack-channels-modal.png` / `.webp` (dark, 1440×956), `project-slack-channels-modal-light.png` / `.webp` (light); `project-slack-channels-phone.png` / `.webp` and `-light` (390×844)
- **HTML source:** `html/project-slack.html` (default and `?view=private-modal`), `html/phone.html?scene=channels`, `html/states.html?sheet=channels-task`
- **Route:** `/projects/[project-id]/settings` (`Slack channels` tab)
- **Features:** F-169 (c1, c3)
- **Ticket:** 10

## What it shows

1. **Bound channels & picker (`project-slack-channels`):**
   - Project Settings underline tabs (`General`, `Repos`, `Access`, `Slack channels` active).
   - Bound channels list with Slack mark, `#channel` name (`#` for public, lock icon for private), `Public` / `Private` badge, workspace + attribution (`Acme's Slack · bound by Alex Kim, 11 Dec` or `restricted access confirmed`), and **Unbind** ghost button for project admins.
   - **Bind a channel** picker: workspace dropdown (`Acme's Slack`), channel dropdown (showing public channels, private channels labelled `Private · asks confirmation`, and already-bound channels disabled), and **Bind channel** primary button.
   - Plain-word guide (`How people talk to ostra here`): `@ostra <prompt>`, `@ostra refine <prompt>`, thread replies (`stop:` to interrupt, reopen after done), DM `@ostra`, plus green status line when optional unmentioned thread replies are active.
   - Right properties panel: `Project access` (`Restricted · 5 members`), `Connected workspaces`, `Who can act from Slack`, and `Privacy` (non-task messages dropped before storing text).
2. **Private-channel confirmation modal (`project-slack-channels-modal`):**
   - Centered `AlertDialog` over scrim when binding a private channel (`#sec-reviews`) to a restricted project (`calculator`): explains that tasks started from `#sec-reviews` are visible to all 5 members of `calculator`, requires explicit teal checkbox confirmation (`I confirm that all 5 members of calculator may read tasks started from #sec-reviews.`), with **Cancel** and **Bind private channel**.

## States covered

- Open-project private-channel refusal (`slack-channels-and-task-states.png`): neutral banner + disabled private rows in picker explaining `Private Slack channels can only bind to restricted projects so private messages aren't exposed to people outside the channel.`
- Empty state when no workspace is connected to the organization.
- Optional channel history scopes not granted (`@ostra required in threads`).
- Phone layout (`project-slack-channels-phone.png`).

## Words

- `Channels ostra watches for calculator. Mention @ostra in a bound channel to start a task and follow its progress in the thread.`
- `Bound channels` · `Bind a channel` · `invite @ostra to a private channel in Slack first so it appears here`
- `Bind private channel #sec-reviews?` · `I confirm that all 5 members of calculator may read tasks started from #sec-reviews.` · `Bind private channel`
- `Private Slack channels can only bind to restricted projects so private messages aren't exposed to people outside the channel.`
- `Unmentioned thread replies are active on Acme's Slack — members don't need to repeat @ostra inside a task thread.`
