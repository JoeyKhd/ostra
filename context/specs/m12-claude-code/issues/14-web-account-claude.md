# 14: Web: Account › Claude, the member's subscriptions

Status: ready-for-agent (the several-subscriptions targets are drawn and approved: `c5379e65`, 2026-12-09)
Builder: web
Blocked by: 12; the targets' update
Features: F-018 (c6, c7, c11, c14, c15, c16)
Packages: `apps/web`
Spec: `../spec.md`, sections 4 and 13; targets `claude-connected`, `claude-connect`, `claude-code`, `claude-states`, `claude-connected-phone`, `claude-code-phone` (each with `-light`), as updated for several subscriptions

## First: ui-taste

1. Load the `ui-taste` skill (the Skill tool) before any of this, and read its craft and polish playbooks: every piece of UI work does (`AGENTS.md`, the maintainer, 2026-12-09).
2. Build 1:1 to the approved targets named in the header in `context/brand/app-targets/m12-claude-code/`, as updated for several subscriptions (choices 1 to 5, 17 and 18). The targets' README wins on size, spacing and contrast (its pictures are HTML, so their sizes are exact CSS px); this spec wins on behaviour.
3. Screenshot each screen at the target's viewport (desktop 1440×956; phone 390×844 where drawn), dark and light, and compare it side by side with the target. List every deliberate difference under `## Comments`.

## What to build

- **The page** `/account/claude`, the Settings panel's third row `Claude`, crumbs `Account › Claude`; the `ClaudeMark({ size, mono })` component from Simple Icons 16.30.0, its source in a comment, as `TrackerMark` holds the trackers' (no new package); Claude's colour only in the header's mark.
- **The list,** from `claude.list`, in the member's order: each subscription's row with its name (editable in place, prefilled from the account's email), the email in mono and the plan as a chip only when known (`pasted token, no account shown` otherwise), its own two meters (`5-hour session`, `This week (all models)`, neutral bars, "As of", no Refresh) with their resets, its status (ready, at its limit until a time, ends soon with `Renew`, expired with `Sign in with Claude`), Use for (all projects, the default, or chosen projects), ostra's share of its weekly window and the tasks that used the most, and Disconnect. The member reorders them (a drag handle and Move up / Move down for the keyboard); the page says the order is the order tasks use them. Extra usage and the lock line as the targets draw them.
- **Connecting, two steps,** for the first and for "Connect another subscription": Sign in with Claude opens claude.ai's sign-in in a new tab (`claude.signIn.start`), then the code field and Connect (`claude.signIn.finish`); Start again; the refused code's words; the duplicate account's words naming the existing subscription; the paste fallback (`claude.paste`).
- **Every state** the targets draw, per row: plan known or not, pasted, just connected (no usage yet), at its limit, ending, ended, turned off by the organization, using extra usage; the Disconnect dialog for one subscription, naming its running tasks and saying where each goes next (the next subscription, or a wait when none is left), with the link to revoke at claude.ai.
- **Phone:** each row in two lines, each meter stacked, the code field and Connect full width at 44px.
- **Copy** under `claude.*`, the words of the targets' README "The copy" as updated; times and dates in the member's time zone.
- No figure, plan, name or email of anyone else ever renders; the token never reaches the browser (the field clears after a send, and nothing stores it).
- A browser spec, `apps/web/e2e/3N-claude-account.spec.ts`, over the seeded stack and the fake sign-in, run at the launch gate's Proof run.

## Done when

- [ ] Tests named for `F-018/c6`: both ways to connect, Connect another subscription, and the duplicate account's words, as component tests in CI.
- [ ] Tests named for `F-018/c7`: each row's name (renamed in place), email, plan only when known, meters, status and Use for; reordering by drag and by keyboard.
- [ ] Tests named for `F-018/c11`: each row's meters render that subscription's figures with their time, and no Refresh.
- [ ] Tests named for `F-018/c14`: ostra's share per subscription.
- [ ] Tests named for `F-018/c15`: the Disconnect dialog names the running tasks and where each goes, and asks first.
- [ ] Tests named for `F-018/c16`: an ending row shows Renew; an ended row makes Sign in with Claude its action.
- [ ] Screenshots against the updated targets, desktop and phone, both themes, under `## Comments`; the keyboard walk and the contrast check pass.
- [ ] `pnpm typecheck`, `pnpm lint` and `pnpm test` for `apps/web` pass; the spec file runs locally once before the push.
- [ ] Committed as `✨ add Account › Claude to the panel`.

## Comments

- 2026-12-10, web builder: built. The page is `apps/web/src/app/(panel)/account/claude/page.tsx`; the parts are in `apps/web/src/components/claude/` (`claude-words.ts` for the pure logic, `claude-account.tsx` for the parts, `claude-account-view.tsx` for the queries and mutations). `ClaudeMark` is the one on main (`d5ff2c57`); the Settings row draws it mono, the header in Claude's colour.
  - Tests: `claude-account.test.tsx` names `F-018/c6`, `c7`, `c11`, `c14`, `c15` and `c16` (14 tests, all pass). The browser spec `apps/web/e2e/33-claude-account.spec.ts` (seed `e2e/seed-claude-world.ts`, the fake sign-in in `e2e/library-fetch.ts`) is written but **not run yet**: the e2e stack's ports (3100–3105) were held by another agent's run, and free memory was under 2 GB, so the side-by-side screenshots wait for that run too.
  - Deliberate differences, so far:
    - The Disconnect dialog names each running task by its ticket key, or its short key when it has no ticket; `claude.disconnect.preview` now returns `key` for that.
    - The code and token fields clear after every send, refused or not (the token never stays in the browser); the target draws the refused code still in the field.
    - "Connect another subscription" and Renew get a Cancel next to Sign in with Claude, so the member can leave the steps without connecting.
    - The duplicate account's words don't bold the name (it's a plain sentence from `@ostra/domain`, shared with the API's error).
    - An ending row shows its note in place of the meters, as the target draws it.
