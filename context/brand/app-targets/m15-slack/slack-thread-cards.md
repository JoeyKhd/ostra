# Target: Slack Block Kit thread cards (visual spec)

- **Pictures:** `slack-thread-cards.png` / `.webp` (dark, 1440×1317), `slack-thread-cards-light.png` / `.webp` (light)
- **HTML source:** `html/slack-cards.html`
- **Features:** F-057 (c4, c6), F-168 (c5), F-169 (c4), F-170 (c1–c6), F-172 (c1–c5)
- **Tickets:** 03 (`packages/adapters/adapter-slack/src/blocks.ts`), 06 (`apps/core/src/slack/`)

## What it shows

Visual and copy specification for every Slack-side Block Kit message rendered by `adapter-slack` and `apps/core`, in ostra's calm voice and density (dark and light):

1. **Milestone status card (single message edited in place via `chat.update`):**
   - `Working` (teal rule): task title, `Working` badge, `Open in ostra ↗`, project, driver, branch, concise latest step, plain-text mobile `text` fallback, and native Slack agent session indicator (`Processing | Stop`) where supported.
   - `Needs you` (amber rule): points to the new needs-you card posted below in the thread.
   - `PR opened` (teal rule): checks summary (`4/4 passed`) and clickable PR link (`acme/calculator#108 ↗`, `unfurl_links: false`).
   - `Merged` (green rule): PR merged confirmation plus `Reply in this thread to reopen this task on its branch.`
2. **Needs-you approval card (new message in thread):**
   - Amber rule, `Needs you · Approval`, tool kind & target only (`pnpm db:seed:test`, never secrets), opaque-ID Block Kit buttons (`Approve`, `Deny`, `Open full diff in ostra ↗`), documenting `{"item":"ny_8k2p","act":"approve"}` verified via `SlackLink` + `authorized_users`.
3. **Needs-you question card & free-text Answer modal (`views.open`):**
   - Option buttons (`Return 401`, `Return 403`) plus amber **Answer…** button opening the `Answer in ostra` Block Kit modal within Slack's 3-second `trigger_id` budget, plus hint that replying directly in the thread also answers.
4. **Edited answered state (both surfaces):**
   - Thread card edited in place with green check (`Approved by Sam Rivera at 14:07`), buttons removed.
   - One-way F-057 per-member notification DM (`mrkdwn: false`, `unfurl_links: false`, strict ADR 0050 metadata-only plain text) shown before and after in-place edit (`Answered by Sam Rivera at 14:07`).
5. **DM project picker:**
   - Shown on `message.im` when the member can open multiple projects, placing the last-used project first (`calculator · last used`) and noting `[slug]` / `in <project>:` shortcut.
6. **One-time Connect prompt:**
   - Ephemeral / once-per-thread prompt for an unlinked workspace member with **Connect ostra account** triggering `user_connection` → `apps.user.connection.requestAuth`.

## Words

- `Open in ostra ↗` · `Reply in this thread to reopen this task on its branch.`
- `Needs you · Approval` · `Approve` · `Deny` · `Open full diff in ostra ↗`
- `Needs you · Question` · `Answer…` · `Answer in ostra` · `Send answer`
- `Approved by Sam Rivera at 14:07`
- `Which project is this for?` · `calculator · last used`
- `Link your Slack account to use ostra` · `Connect ostra account`
