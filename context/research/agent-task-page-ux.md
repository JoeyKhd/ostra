# Research: how agent tools show a task, its pull request and its review

**Question:** How do the best hosted coding-agent products lay out a task's page, its pull request and its review? The answer has to help ostra's task page feel clean to product managers as well as developers. The maintainer asked on 2026-12-10, in this order:
- for a simpler task properties panel: it's "very technical and VERY detailed";
- for a clearer review flow: "even when the reviewer is being waited for, it's not clear that it's on GitHub";
- for the panel to feel clean: "PRODUCT PEOPLE WILL USE THIS STUFF AS WELL, SO IT NEEDS TO FEEL CLEAN";
- then for this research: "DO RESEARCH ON THE CLAUDE UI AND CODEX AND SO ON".

**Status:** Research, checked 2026-12-10. It feeds the two designs in progress:
- (a) a pull request box above the composer;
- (b) a properties panel cut to about six plain rows.

It settles nothing. `research/landscape.md` already profiles the same products for features; this note covers only their screens and words.

**Method:**
- **Sources:** Tavily search and page reads of official docs, product pages, changelogs and launch posts, from 2025 to 2026-12.
- **Screenshots:** downloaded from those pages and looked at one by one. They're kept outside the repo, because this repo is public. Each is cited below by its page URL, and by its image URL where the page has several.
- **The Uizze reference MCP** isn't connected here, so public sources only (`ui-taste`'s reference policy).
- **No product was signed into.** A screen described below is one an official image shows, or one the docs describe in words. Where neither exists it says so.
- **Pages that couldn't be read:** [the end](#pages-that-couldnt-be-read).

---

## Summary

1. **The pull request lives in one slim bar just above the composer, with one button.** Three products put it there:

   | Product | The bar |
   |---|---|
   | Claude Code on the web | branch, `+85 −15`, **Create PR** |
   | Claude's desktop app | base → branch, `+23 −12`, a **CI** menu, **View PR** |
   | GitHub's Agents tab | branch, `+52 −12`, a check mark, **Open in VS Code**, **View pull request** |

   This is where ostra's planned box goes. Nobody also shows the pull request as a card in the thread *and* rows in a side panel *and* a tab, as ostra does today.
2. **One primary button changes with the state.** Codex's 2025 task page went **Create PR** → **View PR** → **Update branch**. When the new Codex Cloud lost that, users filed issues and asked for "explicit states" naming which PR a follow-up updates.
3. **GitHub's merge box, distilled.** GitHub shipped a new Overview page on 2026-12-05 that says what is left in one headline and one sentence: "**Approval required** — Request another approving review before this can merge." Under it sit three meters (Checks, Comments, Approvals), and beside it a **Reviewers** list with each person's state. It's "the same information in less than half the space". The AI reviewer (Copilot) is one row in that list, among the people.
4. **Where review happens: three of the five main products bring it into their own app.**
   - **In the product, kept in sync with GitHub:** Linear, Cursor and Codex. Linear's docs: "All review activity stays in sync with GitHub, so teammates can participate from either place."
   - **On GitHub:** Claude and Copilot send people there.

   Every product that sends people elsewhere names the place on the button: "View pull request", "View PR", "Agent Web ↗", "Merge on GitHub" (Lovable), "Publish branch" with the GitHub mark (Jules).
5. **The agent never merges on its own.**
   - Claude's `/ship` is "told never to merge the PR".
   - Linear: "Existing GitHub permissions and review requirements still determine what ships."
   - Auto-merge, where it exists, is a person's switch: Claude's desktop app has it in the CI menu, and GitHub's Agent Merge pairs with auto-merge.
6. **The work collapses to one line, and the result reads like a report.**
   - **Codex:** "Worked for 4m 28s ›" and "Worked for 1h 24m ›".
   - **Claude:** "Edited 2 files, created a file, ran a command +83 −15".
   - **Linear's issue:** the whole session is one card, "Changed 5 files. Done. … opened draft PR #77421".
   - **The final message has fixed headings:** Summary and Testing (Codex); Root cause, Fix, Proof and Commit (Claude).
7. **Lists are grouped by plain lifecycle words.**
   - Cursor: All Agents, Working, Needs Attention, In Review.
   - Claude Projects: working, waiting on you, ready for review.
   - GitHub: "Ready for review".
   - Devin: "PR created", "Awaiting instructions".

   ostra's Needs you, Running, Queued and In review match. ostra's sub-states (CI running, fixing findings, rounds) are the outlier.
8. **No rival shows the machine, the runner, the rounds or the cost on a task's default view.**
   - The model is a small tag beside the agent's name (Linear: "Linear · Opus 4.8"), or sits in the composer (Claude).
   - Tokens appear only in GitHub's session log and Claude's Context card.
   - Cost has its own page (Devin's Cost Breakdown).
   - Cursor puts the environment behind a hover on the repo name.

   Time is the one number everyone shows: "Worked for 32s", "Time: 2 mins", "2h · Ready for review".
9. **Waiting says who it's waiting on and for how long.**
   - Linear's agent header reads "Working 04:35", and its setup reads "Preparing session… Setting up environment… Getting ready…".
   - GitHub's reviewer rows show each person's state as a pending dot, a check or a re-request.
   - Devin's review list uses "Review required", "Changes requested", "CI failing" and "Ready to merge".
10. **A finished task leaves the way.**
    - Claude's desktop app: "When a session's PR merges or closes, it archives itself."
    - Linear's issue moves "In Review → Merged → Done" in plain timeline lines.

**Where the rivals suggest ostra is wrong:** [section 8.3](#83-where-the-rivals-suggest-ostra-is-wrong).

---

## 1. Claude Code on the web, and the Claude apps

**Sources:**
- [code.claude.com/docs/en/claude-code-on-the-web](https://code.claude.com/docs/en/claude-code-on-the-web): the docs.
- [code.claude.com/docs/en/web-quickstart](https://code.claude.com/docs/en/web-quickstart): the quickstart.
- [code.claude.com/docs/en/desktop](https://code.claude.com/docs/en/desktop): the desktop app.
- ["Claude Code in the cloud", claude.dev, 2026-10-06](https://claude.dev/blog/claude-code-in-the-cloud/): the field guide, with screenshots.
- ["The work after you open a PR", claude.dev, 2026-11-24](https://claude.dev/blog/the-work-after-you-open-a-pr/).
- [the desktop redesign](https://claude.com/resources/articles/claude-code-desktop-redesign).
- ["Preview, review and merge"](https://claude.com/resources/articles/preview-review-and-merge-with-claude-code), with screenshots.
- [Projects redesigned](https://claude.com/resources/articles/projects-redesigned), with a screenshot.

The code.claude.com docs have no screenshots. The screens below come from claude.dev and claude.com.

### Layout

- **Header:** only the session's title (with a ▾ menu) and a repo chip. *(screenshot: the field guide's figure B, [image](https://claude.dev/media/6dfaea2721b24b4bcaeb1ecd1888d0b592776c363e69f8563a1db7ea97413659.png))*
- **The thread** is the middle. Tool steps fold into one line each, with a › to open them:
  - "Initialized session ›"
  - "Edited 2 files, created a file, ran a command +83-15"
  - "Ran git checkout… ›"
  - "Failed to run cat… ›", in red

  The final message has bold fixed headings: "Root cause:", "Fix:", "Proof:", "Commit:". *(screenshots: [summary](https://claude.dev/media/a195ee38cd704981526163e2824c10fc9ba813b2dce9045ce2d6ab8651159a70.png), [flaky test](https://claude.dev/media/caa714fdd2f78736773e380b98b2491123ef497120b00760b9bef931c21a29c0.png))*
- **A branch bar above the composer:** one grey line, "tidepool · claude/structured-logging · +85 −15 · **Create PR ▾** · ✕". Under it is the composer ("Type / for commands"), and under that the permission mode ("Accept edits"). *(screenshot: the field guide's figure B)*
- **The side panel** is called the "session rail". It's hidden until opened with "Show session rail" or "Activity panel". After a push, "the Changes card in the panel beside the chat shows the lines added and removed, such as +42 -18", and clicking the counts opens the diff. *([quickstart](https://code.claude.com/docs/en/web-quickstart), [docs](https://code.claude.com/docs/en/claude-code-on-the-web))*
- **The desktop app's "session details panel"** holds cards *([desktop docs](https://code.claude.com/docs/en/desktop))*:
  - **Changes:** the PR with its CI check status, and a ⋮ menu with Auto-fix and Merge when ready.
  - **Environment:** the Remote Control switch, Instructions and Memory.
  - **Context:** the context window, in %.

  Background tasks and the plan are panes of their own.
- **The desktop app's earlier layout** had a status bar above the composer: "main → claude/improve-subagent-rendering-cMd49 | +23 −12 | ◌ CI ▾ | **View PR**". *(screenshot: [image](https://assets.claude.com/470fca7b25e7ebc75147e83b641df5034d9d9be7.png) on ["Preview, review and merge"](https://claude.com/resources/articles/preview-review-and-merge-with-claude-code))*
  - Its CI menu reads "CI monitoring: In progress 12 / Passed 6 / Failed 0 / Skipped 4", with two switches, **Auto fix** and **Auto merge**.
  - The model ("Opus 4.5 ▾") sits in the composer, whose placeholder is "Ready to code".

### The pull request and its review

- **Create PR** writes the title and description itself. Its ▾ (or a right-click) offers **Create draft PR**. The field guide says it "can open a full PR, a draft, or GitHub's compose page". *([quickstart](https://code.claude.com/docs/en/web-quickstart), [field guide](https://claude.dev/blog/claude-code-in-the-cloud/))*
- **After the PR:** "The session stays live after the PR is created. Paste CI failure output or reviewer comments into the chat and ask Claude to address them." *([quickstart](https://code.claude.com/docs/en/web-quickstart))*
- **Auto-fix** subscribes the session to the PR's CI failures and review comments. *([docs](https://code.claude.com/docs/en/claude-code-on-the-web))*
  - "**Clear fixes**: … Claude makes the change, pushes it, and explains what was done in the session."
  - "**Ambiguous requests**: if a reviewer's comment could be interpreted multiple ways or involves something architecturally significant, Claude asks you before acting."
  - It's switched on from the Changes card's ⋮, or "from the CI bar in a session at claude.ai/code". *([field guide](https://claude.dev/blog/claude-code-in-the-cloud/))*
- **Merging is a person's decision.** `/ship` and `/steward` watch a PR until it merges or closes, but "Claude is told never to merge the PR". It escalates big calls, and pushes at most 3 times per issue. *([the work after you open a PR](https://claude.dev/blog/the-work-after-you-open-a-pr/))*
- **A merged or closed PR ends the session:** "When a session's PR merges or closes, it archives itself." *([desktop redesign](https://claude.com/resources/articles/claude-code-desktop-redesign))*
- **Sharing and tracing:** a session can be shared as Private or Team, and commits carry a `Claude-Session` trailer linking back to the transcript. *([field guide](https://claude.dev/blog/claude-code-in-the-cloud/))*

### How detail is kept calm

- **Three view modes:** "Verbose, Normal, and Summary… from full transparency into Claude's tool calls to just the results". The reader picks how much process to see. *([desktop redesign](https://claude.com/resources/articles/claude-code-desktop-redesign))*
- **Usage sits behind a button:** the context and the session's usage. The earlier layout had a usage ring by the model picker. *([desktop redesign](https://claude.com/resources/articles/claude-code-desktop-redesign), [desktop docs](https://code.claude.com/docs/en/desktop))*
- **Projects group threads "by state: working, waiting on you, and ready for review".** *([field guide](https://claude.dev/blog/claude-code-in-the-cloud/))*
- **Not shown by default:** cost, tokens, the VM and its lifetime, the runner.

The claude.ai chat app's own panels (artifacts, files) weren't looked at for this note. The Claude Code surfaces above are the part that matches a task page.

---

## 2. OpenAI Codex

**Sources:**
- [Introducing Codex](https://openai.com/index/introducing-codex), 2025, with screenshots of the task page.
- [openai.com/codex](https://openai.com/codex), with current product images.
- The docs: [cloud](https://learn.chatgpt.com/docs/cloud), [local environment](https://learn.chatgpt.com/docs/environments/local-environment) and [GitHub](https://learn.chatgpt.com/docs/third-party/github). The docs draw their UI as HTML mock components, not screenshots.
- Issues on openai/codex: [#50944](https://github.com/openai/codex/issues/50944), [#30817](https://github.com/openai/codex/issues/30817), [#39164](https://github.com/openai/codex/issues/39164).
- [A community thread on the new Codex Cloud workflow](https://community.openai.com/t/new-codex-cloud-workflow-isolated-work-branch-unexpected-new-prs-and-github-workflow-issues/1403440).
- Two Net Ninja walkthroughs: [aPXvW7uxQio](https://www.youtube.com/watch?v=aPXvW7uxQio) and [t_NcBWq03YI](https://www.youtube.com/watch?v=t_NcBWq03YI), read from their transcripts.

### The 2025 task page

*(screenshots: [01](https://images.ctfassets.net/kftzwdyauwt9/54k0jAjnoskIxjmVLNeYWa/cf4dab9c09773ef6a1c99f5a21b185bf/Codex_Citations_01.png), [02](https://images.ctfassets.net/kftzwdyauwt9/2yhhXNiYjyEYmc9q5bMHkt/b503f2919724d3be8e6863d9a3ec1403/Codex_Citations_02.png), on [Introducing Codex](https://openai.com/index/introducing-codex))*

- **The header:** a back arrow, the title ("Fix /diff error with special characters"), then "May 15 · Codex CLI · +46 −11". One button at the top right.
- **The left column**, in order:
  1. the prompt;
  2. **Summary**, as bullets;
  3. **Testing**, each line a ✅ and the command, with clickable citations into the logs;
  4. a **Files (2)** card with +/− counts and a "New" badge;
  5. "**Worked for 4m 28s ›**", the whole log folded into one line.
- **The right column:** two tabs, **Diff** and **Logs**.
- **The one button changes with the state:**
  - **Create PR**, then **View PR** ("that button should change to a view PR button", from the walkthrough);
  - **Update branch** after a follow-up (#30817 and #39164 name "Update Branch" and "Get PR").

### The new Codex Cloud, and what users missed

- **#50944:** after a PR exists, a follow-up offers **Create draft PR** again instead of updating the branch.
- **The community thread** asks the UI to show its states outright: "Source branch/commit → Cloud workspace only → Uncommitted changes → Ready to publish → GitHub branch created → Draft PR created". It also asks to see which PR the task is tied to, and whether a follow-up will update it.
- **ostra already has a rule for the same failure.** From `landscape.md`: "Verify side effects through the API before reporting 'PR created.' Codex users see this claim when no PR exists."

### Codex in the ChatGPT desktop app

*(screenshots: [Built](https://images.ctfassets.net/kftzwdyauwt9/3VNkIvFSqReRhjyqqBUOjd/d012247d6c18ac7b317a70848576fe9b/Built.png), [Scale](https://images.ctfassets.net/kftzwdyauwt9/53kOFxfeYiUaRBtz2oRitX/860fe29c5779babf929ea1887ab506ff/Scale.png), [Designed](https://images.ctfassets.net/kftzwdyauwt9/DTo3YvyA78TugiPkNTm4K/b718932af081729f6ebd88cfb9a710ad/Designed.png), on [openai.com/codex](https://openai.com/codex))*

- **The task:** "Fix dashboard", then "Worked for 1h 24m ›", a plain summary, and one card: "**Edited 16 files** +824 −317 **[Review]**". The card lists two files and "+14 more".
- **The PR view** *(Scale)*:
  - tabs "Summary | Changes +1,228 −88";
  - an "Open" pill, the title, the author and the date;
  - the sections **Summary** and **Test plan**;
  - a right column with **Comments** (a Codex finding tagged "P2") and **Reviews**;
  - one dark **Merge** button at the top right;
  - a side chat, "Review PR with Codex".

  Codex brings the PR, its review and the merge into its own app.
- **The sidebar** *(Designed)*:
  - each thread with an ↗ or a PR icon;
  - a spinner while running and a blue dot when unread;
  - a thread's one-line state in plain words: "The update to PR #1539494 is blocked because…".
- **Code review:** comment `@codex review` on a PR. Codex reacts with 👀 and posts a normal GitHub review. "Code review rules guide Codex; they don't replace tests, branch protections, or required approvals." *([GitHub docs](https://learn.chatgpt.com/docs/third-party/github))*
- **Shown:** elapsed time, files and +/−. **Not shown on the task:** model, tokens, cost, the container.

---

## 3. Cursor (cloud agents)

**Sources:**
- [cursor.com/docs/cloud-agent](https://cursor.com/docs/cloud-agent)
- the changelog ["Cursor, now on iPad"](https://cursor.com/changelog/page/4), 2026-07-29, with a screenshot
- [the computer-use blog post](https://cursor.com/blog/agent-computer-use), with a screenshot
- [Cursor 3](https://cursor.com/blog/cursor-3)
- search excerpts of `cursor.com/docs/cursor-review/overview`

- **The Inbox** groups agents into tiles: **All Agents**, **Working 0**, **Needs Attention 17**, **In Review 4**. Workspaces with counts follow, and the composer reads "Plan, ask, build…". *(screenshot: [image](https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/changelog/inbox-43-WUi5D4anOQABnh7gqHuJgCky6upWm6.png))*
- **Review is in Cursor:** "the review screen now covers the full PR: comments, checks, and approvals. Add or change reviewers, read comments, and prompt the agent to resolve them." *([changelog](https://cursor.com/changelog/page/4))*
  - Cursor Review has its own PR inbox, PR page and merge queue: "inspect checks, and take PR actions"; "Review changes to approve, request changes, or leave a summary comment" *(search excerpt; the page itself couldn't be read, see the end)*.
- **The result card in Slack** *(screenshot: [image](https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/blog/reproducing-vuln-screenshot) on [the blog post](https://cursor.com/blog/agent-computer-use))*:
  - a summary, "Repository:" and "Branch:";
  - buttons **View PR**, **Open in Web**, **Open in Desktop**;
  - the attached video and files. Agents attach screenshots, videos and logs as artifacts.
- **Detail stays out of sight.** "On the agent page, hover over the repository name at the top of the page to inspect the environment used for that run." Cost belongs to billing: "Cloud Agents are charged at API pricing for the selected model… You'll be asked to set a spend limit." *([docs](https://cursor.com/docs/cloud-agent))*

---

## 4. GitHub: the Copilot coding agent, and the merge box

**Sources:**
- [Reviewing Copilot's PRs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/review-copilot-prs), with a screenshot
- [Managing and tracking agents](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/manage-and-track-agents), with no images
- [What's new with the Copilot coding agent](https://github.blog/ai-and-ml/github-copilot/whats-new-with-github-copilot-coding-agent)
- the changelogs:
  - [the new pull request Overview page](https://github.blog/changelog/2026-12-05-new-pull-request-overview-page-in-public-preview), 2026-12-05, public preview, with screenshots
  - [the improved merge experience](https://github.blog/changelog/2025-03-04-improved-pull-request-merge-experience-is-now-generally-available), 2025-03-04, with a screenshot
  - [Agent Merge](https://github.blog/changelog/2026-10-28-agent-merge-watches-and-fixes-pull-requests-in-the-cloud), 2026-10-28
  - [merge conflicts in three clicks](https://github.blog/changelog/2026-04-13-fix-merge-conflicts-in-three-clicks-with-copilot-cloud-agent), 2026-04-13
- the Agents tab changelog's [image](https://blog.github.com/media/changelog/introducing-the-agents-tab-in-your-repository/2b6d2909-f7dc-4f2b-b498-3e11a69a1b22.png)

### The Agents tab: a session's page

*(screenshot: the Agents tab image)*

- **The list on the left:** rows like "Mona Bug bash webgame", with "2h · Ready for review" and a green ✓ or an amber running icon.
- **The session:** collapsible diffs ("Update 2 files").
- **A bar above the composer:** "› copilot/mona-bugbash-webgame +52 −12 ✓ **[Open in VS Code ▾] [View pull request]**". The composer reads "What would you like to change?". The ▾ offers Continue in Copilot CLI, Open in VS Code Insiders, Checkout with GitHub CLI, Create a codespace and Checkout with GitHub Desktop.
- **Detail lives in the session log.** Clicking a session "open[s] the session log and overview, where you can monitor the agent's progress, token usage, and session length". The log shows "Copilot's internal reasoning and the tools it used". **Stop session** ends it. *([managing agents](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/manage-and-track-agents))*

### The PR timeline

- **Timeline lines** read "Copilot started work on behalf of timrogers … **View session**", then "Copilot finished work on behalf of…". *(screenshot: [image](https://blog.github.com/wp-content/uploads/2026/11/680886779-a0f75522-44d7-4673-b1ce-9d4da01223a5.jpeg))*
- **Commits:** Copilot authors them, with the person who started the task as co-author, and each commit links to its session log. *([managing agents](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/manage-and-track-agents))*
- **Review comes only after the work is done.** Copilot "requests your review" only after it has iterated, and marks the comments it has seen with 👀. *([what's new](https://github.blog/ai-and-ml/github-copilot/whats-new-with-github-copilot-coding-agent))*
- **The approval has to come from someone else.** "your approval of a Copilot PR doesn't count toward the required number, so another reviewer must approve it." *([reviewing Copilot's PRs](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/review-copilot-prs))*
- **Workflows wait too.** By default, workflows don't run on Copilot's pushes until someone clicks **Approve and run workflows** in the merge box. *(same page)*

### The classic merge box: GitHub's words

*(screenshots: [Copilot's docs](https://docs.github.com/assets/images/help/copilot/cloud-agent/approve-and-run-workflows.png), [the 2025 changelog](https://github.com/user-attachments/assets/e0de1817-b3d1-4304-813f-4037002eb195), [the 2026 comparison](https://blog.github.com/media/changelog/new-pull-request-overview-page-in-public-preview/f52c7ce3-3e0e-444d-abf5-49037440e799.png))*

| Part | Wording |
|---|---|
| Reviews | "**Changes approved** — 1 approving review by reviewers with write access." · "**Review required** — At least 2 approving reviews are required by reviewers with write access." · "2 approvals" · "1 pending review" |
| Checks | "**All checks have passed** — 16 skipped, 119 successful checks" · "**Some checks were not successful** — 1 failing, 1 skipped, 6 successful checks" · "1 failing check ▾ … Failing after 53s" · "Successful in 1m" |
| Workflows | "1 workflow awaiting approval — Users without write permissions need approval to run workflows. **[Approve and run workflows]**" |
| Branch | "**No conflicts with base branch** — Merging can be performed automatically." · "This branch is out-of-date with the base branch **[Update branch]**" |
| Merge | "**Merging is blocked**" · "**[Merge when ready ▾]** This repository uses the merge queue…" |

Since 2025 the checks are "grouped by status with failing checks prioritized at the top" *([2025 changelog](https://github.blog/changelog/2025-03-04-improved-pull-request-merge-experience-is-now-generally-available))*.

### The new Overview page: the merge box, distilled

*(screenshots: [readiness](https://blog.github.com/media/changelog/new-pull-request-overview-page-in-public-preview/35becfa5-7fe4-4ab3-8c80-df8348fa41f7.png), [classic vs compact](https://blog.github.com/media/changelog/new-pull-request-overview-page-in-public-preview/f52c7ce3-3e0e-444d-abf5-49037440e799.png), on [the changelog](https://github.blog/changelog/2026-12-05-new-pull-request-overview-page-in-public-preview))*

This is the closest thing to ostra's planned pull request box. It's GitHub's own answer to "what's left before this merges".

- **One headline, with an icon, and one sentence:** "**Approval required** — Request another approving review before this can merge."
- **The actions on the same line:** **[Update branch ▾]** and **[Merge pull request]**, greyed out until it can merge.
- **Three segments, each with a thin progress bar:** **Checks**, **Comments** ("2 unresolved"), **Approvals** ("1 still required"). Comments and Approvals carry an ↗ to their detail.
- **A "Merge status" chip** in the sticky header, to jump back to it.
- **The right sidebar:**
  - **Activity (since you last interacted)**, with counts for commits, approvals, review comments, review requests and Copilot events;
  - **Reviewers**, one row per person with a state icon: an orange dot for pending, a re-request ↻, a comment mark, a green ✓ for approved.

  The AI reviewer is a row of its own: "Copilot · Balanced ▾ ✓".
- **The page body** is the PR's **Summary**, then **What changed**.
- **The size:** "the same information in less than half the space". The classic box measures about 753×469 in the comparison image and the new one about 785×130.
- **The stated reading order:** "Start with the summary, then follow the detail that matters to your next step."

### Agent Merge

**Watch and fix**, in the merge box, has Copilot fix failing workflows and merge conflicts until the PR can merge. It can be combined with auto-merge, which a person turns on. *([Agent Merge](https://github.blog/changelog/2026-10-28-agent-merge-watches-and-fixes-pull-requests-in-the-cloud))* Conflicts also get a **Fix with Copilot** button. *([merge conflicts](https://github.blog/changelog/2026-04-13-fix-merge-conflicts-in-three-clicks-with-copilot-cloud-agent))*

---

## 5. Linear: coding sessions and agents

**Sources:**
- [Coding sessions changelog](https://linear.app/changelog/2026-06-11-coding-sessions), 2026-06-11, with two screenshots
- [the coding sessions docs](https://linear.app/docs/coding-sessions)
- [the diffs docs](https://linear.app/docs/diffs)
- [the agent interaction guidelines](https://linear.app/developers/agent-interaction), with a screenshot

Linear is the most product-manager-friendly design in this space, and the one closest to ostra's audience.

- **On the issue, a whole session is one card** in the Activity: "Linear · 2 min ago · **Changed 5 files** · Done. Cleaned up the rider ETA feature flag and opened draft PR #77421 **[#77421 ›]**". Plain status lines follow: "moved from In Review to Merged", "Merged to Done". *(screenshot: [image](https://webassets.linear.app/images/ornj730p/production/19f7e609de632c335811b8c3ea412ceadf1383af-3600x2275.png))*
- **The diff page** *(screenshot: [image](https://webassets.linear.app/images/ornj730p/production/020e273126f3f486fdc16fdc7b6a8a337fe31aa1-3600x2160.png))*:
  - the breadcrumb "DRV-882 › Dimmed Status Cards +34 −18";
  - the tabs **Activity | Guide | Diff**, and the actions **Submit review** and **Preview**;
  - the session's side panel, headed "**Linear** · Opus 4.8". The model is a small tag beside the agent's name, the only place it shows.
  - the panel's lines: "Conor started this session", "Worked for 32s ▾", "Pushed and opened a draft PR. Changes: …", and a teammate's comment inline;
  - while it starts: "**Working 00:12 ▾** Preparing session… Setting up environment… Getting ready…";
  - the composer: "Tell Linear what to do next…".
- **A third-party agent's session header** reads "Agent · Working 04:35", with an **Agent Web ↗** button. The external-link icon says the work also lives elsewhere. *(screenshot: [image](https://webassets.linear.app/images/ornj730p/production/0c5bc5681df359df62ea9520ff05403eafa4f020-2114x306.png) on [agent interaction](https://linear.app/developers/agent-interaction))*
- **The session states** an agent reports are pending, active, awaiting input, error, complete and stale. Thoughts and actions are ephemeral: the next one replaces them. *([agent interaction](https://linear.app/developers/agent-interaction))*
- **Review is in Linear, synced with GitHub** *([diffs](https://linear.app/docs/diffs))*:
  - "Read diffs, check CI results, and leave comments directly in Linear. All review activity stays in sync with GitHub, so teammates can participate from either place."
  - Approve and request changes sync to GitHub. Merging from Linear is allowed when the rules let it, with a **Bypass & merge** for those who may.
  - Its honest limit: "Linear shows overall check status and basic details, but doesn't currently sync… rich check-run annotations."
  - A **Guide** explains each section's "why", and each change gets a risk score: "Low risk", "Typical risk", "High risk", "Very high risk".
- **What decides shipping:** "Existing GitHub permissions and review requirements still determine what ships." On waiting: "let it run autonomously—you'll be notified when your input is needed." *([coding sessions](https://linear.app/docs/coding-sessions))*
- **The model is an admin's choice per workspace or environment**, not a per-task field. *([coding sessions](https://linear.app/docs/coding-sessions))*

---

## 6. Briefly: Devin, Jules, Factory, Lovable

**Devin** ([release notes](https://docs.devin.ai/release-notes/overview), [Devin Review](https://docs.devin.ai/work-with-devin/devin-review), [first run](https://docs.devin.ai/get-started/first-run)):
- **The session sidebar** shows each session's state in words, with a time and an orange unread dot: "PR created", "Awaiting instructions", "Approve session".
- **The review list's PR states:** "CI failing", "Changes requested", "Review required", "Ready to merge".
- **Stacked PRs get readiness dots:**
  - green: it can actually merge;
  - red: failing checks or conflicts;
  - orange: anything else blocking.
- **Findings are grouped by who acts:** "Needs your attention", "Devin is fixing", "Fixed", "Invalidated".
- **Cost has its own page**, Cost Breakdown, with a CI checks tile, not the session. An org admin can turn off automatic CI follow-up.
- The review page itself is shown only as a video, so no still was checked.

**Google Jules** ([docs](https://jules.google/docs/code), [jules.google](https://jules.google)):
- **The flow:**
  1. a plan to approve ("Approve plan", approved on a timer if you leave);
  2. an activity feed with a small diff per file;
  3. a final summary: files changed, total runtime, lines, the branch name and the commit message.
- **The finished card** reads "**Ready for review** · +25 −1", with the branch name, the commit message, "How'd Jules do? 👍 👎" and "Time: 2 mins". One button sits under it: **Publish branch**, with the GitHub mark. *(screenshot: [image](https://jules.google/docs/_astro/done.TcJfaelI_1Y9nlX.webp))*
- **The button's menu** explains each choice in plain words *(screenshot: [image](https://jules.google/docs/_astro/openapr.B4vE52yX_Z1M4K0M.webp))*:
  - "**Publish branch** · Publish branch with your changes";
  - "**Publish PR** · Publish branch and generate PR".
- **After that:** "Once a PR is created, you can send it for review, or merge the PR into your codebase."

**Factory** ([Linear delegation](https://docs.factory.ai/web/integrations/linear), [Jira](https://docs.factory.ai/docs/remote-delegations/jira), [remote delegations](https://docs.factory.ai/remote-delegations/index.md), [automated code review](https://docs.factory.ai/guides/droid-exec/code-review)):
- **Progress shows inside the tracker's agent session.** In Jira, "it reports when it is preparing the session, working, or waiting for your reply". For code, Droid "is instructed to open a pull request and return its URL", and Factory attaches the link to the issue.
- **The model defaults to "Auto Model"**, set once by the organization.
- **Code review is a GitHub Action** that posts a summary and inline comments on the PR.
- No session screen of Factory's own web app was found in the docs.

**Lovable** ([git sync](https://docs.lovable.dev/integrations/git-sync-overview)), a builder for non-developers:
- When work can't go straight onto a protected branch, it goes to a `lovable-sync` branch, "and Lovable shows a **Merge on GitHub**, Merge on GitLab, or Merge on Bitbucket link to open a pull or merge request for it".
- The link's words name the place the person is sent to.

---

## 7. Patterns across products

| | Default view | Where status lives | PR and review | Detail hidden how | Words |
|---|---|---|---|---|---|
| **Claude Code (web)** | Thread and composer; the side rail starts hidden | Session title; the branch bar's CI | Bar above the composer: branch, +/−, **Create PR** → **View PR**. Review on GitHub; Auto-fix answers comments | Steps fold into one line; Verbose, Normal or Summary view; usage behind a button | "Create PR", "Ready to code", "working / waiting on you / ready for review" |
| **Codex (2025 web)** | Summary, Testing, Files; Diff and Logs on the right | Header line: date, source, +/− | One button: **Create PR** → **View PR** → **Update branch** | "Worked for 4m 28s ›" folds the logs | "Summary", "Testing", "Worked for" |
| **Codex (app, 2026)** | Thread; an "Edited 16 files [Review]" card | Sidebar spinner, unread dot, a one-line state | Its own PR view: Summary or Changes, Comments, Reviews, **Merge** | "Worked for 1h 24m ›" | "The update to PR … is blocked because…" |
| **Cursor** | Inbox tiles by state; the agent page | Working, Needs Attention, In Review | Review in Cursor: comments, checks, approvals, change reviewers; **View PR** | The environment behind a hover on the repo name | "Needs Attention", "In Review", "Open in Web" |
| **GitHub Copilot** | Session list and log; a bar above the composer | List row: "2h · Ready for review"; ✓ or running icon | **View pull request**; review in GitHub, where Copilot is one reviewer row | Token usage and length only in the session log | "Copilot started work on behalf of…", "Approval required" |
| **GitHub merge box (new)** | Headline, three meters, Reviewers | One headline and one sentence | Checks, Comments, Approvals meters; each reviewer's state; Merge greyed out until ready | Each meter opens its detail (›, ↗) | "Approval required — Request another approving review before this can merge." |
| **Linear** | The issue; a session is one Activity card | "Working 04:35"; In Review → Merged → Done | Review in Linear, synced to GitHub; **Agent Web ↗** for outside agents | The model as a small tag; "Worked for 32s ▾" | "Changed 5 files", "Preparing session… Getting ready…" |
| **Devin** | Session and sidebar | "PR created", "Awaiting instructions" | Its own review: CI failing, Changes requested, Review required, Ready to merge | Cost on its own page | "Needs your attention", "Devin is fixing" |
| **Jules** | Plan, then feed, then summary card | "Ready for review" | **Publish branch** or **Publish PR**, with the GitHub mark | Runtime and lines in the summary only | "How'd Jules do?", "Time: 2 mins" |

Taken together:
- **Where:** a bar or box at the bottom, above the composer, holds the PR.
- **What:** one button, whose label changes with the state.
- **Words:** plain lifecycle words lead, and machine facts sit behind a › or a hover.
- **Destination:** when the work happens elsewhere, the button names the place.

---

## 8. What this means for ostra

ostra's task page today *(`brand/app-targets/ai-review-optional/task-review-offer.png`)*:
- **The header:** "In review · waiting for a reviewer", PR #483 and "box idle, stops in 9 min".
- **Four tabs:** Activity, Changes, Checks and Event log.
- **A PR card in the thread:** "#483 Add a history panel +214 −18 / CI on GitHub passed · 4 jobs", then "No AI review of PR #483 yet. [Review with AI]".
- **A 320px panel with five groups:**
  - Status: Driver, Agent, Model, Effort, Runner;
  - Usage: Tokens, Reasoning, Spend, Time;
  - Code: Repo, Branch, PR, Checks, CI;
  - Rounds: CI 0 of 2, Automatic turns 0 of 4;
  - Session: Box, Saved work, Turns.

### 8.1 The pull request box above the composer

The rivals back the placement: Claude, Claude's desktop app and GitHub's Agents tab all put the PR there. The recommendations, each with its source:

1. **One box, the only place the PR lives on the page.** The thread keeps a single line where the PR opened ("Opened PR #483 · Add a history panel"), as Linear's activity card does. The thread's PR card goes, and so do the panel's Code group and the Checks tab as a first-level tab.
   - *Source:* Claude's branch bar; GitHub's Agents tab; Linear's one-card session.
2. **The top line: the PR's number and title, +/−, and the destination button.** For example: "PR #483 · Add a history panel · +214 −18 · **Open on GitHub ↗**". The branch name moves to Details: no rival's PM-facing summary needs it, and Linear's activity card leaves it out.
   - *Source:* Codex's header line; Linear's activity card; Lovable's "Merge on GitHub"; Linear's "Agent Web ↗".
3. **Under it, one headline and one sentence, as GitHub's new Overview has.** The headline says what's left; the sentence says who does it and where. Suggested words for each sub-state of `domain-model.md` (drafts for the target, not settled):

   | Sub-state | Headline | Sentence |
   |---|---|---|
   | CI running | **Checks running on GitHub** | 3 of 4 done. |
   | fixing CI | **Fixing a failing check** | The agent is fixing `test (ubuntu)`. Try 1 of 2. |
   | AI review (only when on, or asked for) | **AI review running** | It reads the changes before people do. |
   | fixing findings | **Fixing what the AI review found** | 2 findings. Try 1 of 2. |
   | waiting for a reviewer | **Waiting for Dana to review on GitHub** | 1 approval needed. Reviews and merging happen on GitHub. |
   | changes requested | **Dana asked for changes on GitHub** | The agent is working on 3 comments. |
   | approved | **Approved, ready to merge on GitHub** | Merge it on GitHub when you're ready. |
   | merged | **Merged into main** | by Dana, 2 min ago. |

   - *Source:* GitHub's "Approval required — Request another approving review before this can merge."; Devin's "Review required", "Changes requested", "Ready to merge"; Jules' "Ready for review".
4. **Steps as meters, the way GitHub shows them: Checks · AI review · Approvals.**
   - Each step is a word with a thin bar or a state icon, and opens its detail. For checks, failing ones come first.
   - AI review appears only when the project has it on, or someone asked for it. When it's off there is no step at all, not a "No AI review yet" line.
   - Merge isn't a meter. It's what the button becomes.
   - *Source:* GitHub's Overview (Checks, Comments, Approvals); its 2025 merge box ("failing checks prioritized at the top").
5. **Name the reviewers, each with their state.** The box lists the requested reviewers by name, with the panel's avatars: requested (amber only if it's the viewer, otherwise grey), approved (green ✓), asked for changes, commented. When the AI review ran, it's one row among them ("AI review · 2 findings fixed").
   - ostra already knows who: the reviewer comes from the PR's requested reviewers or CODEOWNERS, matched to members by their linked GitHub account (`domain-model.md`, Q73).
   - *Source:* GitHub's Reviewers list, with Copilot as a row; Cursor's "Add or change reviewers".
6. **One primary button, whose label changes with the state.**
   - **Open on GitHub ↗** while checks run or a reviewer is awaited.
   - **Review on GitHub ↗** for the viewer who is the reviewer.
   - **Merge on GitHub ↗** once approved.
   - **View merged PR ↗** after the merge.

   Secondary actions go under a ⋮: Review with AI, Copy link, Stop watching. The arrow icon and the word "GitHub" answer the maintainer's "it's not clear that it's on GitHub".
   - *Source:* Codex's Create PR → View PR → Update branch, and the complaint when it broke; Jules' **Publish branch** with the GitHub mark.
7. **Say plainly that people merge, not the agent.** For example, a faint line: "ostra never merges. Your GitHub rules decide when it can." Auto-merge, if ostra ever offers it, is a person's switch.
   - *Source:* Claude's `/ship`, "told never to merge the PR"; Linear's "Existing GitHub permissions and review requirements still determine what ships"; Claude's desktop Auto merge switch.
8. **Tell the person whose message lands where.** While a PR is open, the composer's placeholder says a follow-up goes to it, e.g. "Ask for a change. It goes to PR #483." This answers Codex's most-filed confusion before it happens.
   - *Source:* Codex #50944 and the community thread asking "which PR the task is tied to, and whether a follow-up updates it".
9. **Waiting shows a time.** "Waiting for Dana · 2h", "Checks running · 3 min".
   - *Source:* Linear's "Working 04:35"; GitHub's "2h · Ready for review"; GitHub's "Failing after 53s".
10. **When it's done, the box folds to one line**: "Merged · PR #483 ↗". The task moves to merged. A closed, unmerged PR reads "Closed without merging · PR #483 ↗".
    - *Source:* Claude's desktop app, where a session archives itself on merge; Linear's "In Review → Merged → Done".
11. **Several repos mean one row per PR.** A task with PRs in two repos shows each on its own line with its own headline. Only the first line carries the primary button. Nothing in the rivals covers this: each of them shows one PR per task.

### 8.2 The properties panel: about six plain rows, internals under a closed Details

No rival shows the box, the runner, rounds, saved work, tokens or spend on a task's default view. The facts they do show are status, who started it, the agent (with the model as a small tag), the repo and PR, and the time worked.

A proposal for the visible rows:

| Row | Example | Why |
|---|---|---|
| **Status** | In review · waiting for Dana | The same words as the PR box's headline. Cursor, Claude and Devin lead with a plain state |
| **Ticket** | CALC-161 in Linear ↗ | For a product manager the ticket is the anchor. Linear and Factory keep the session on the issue |
| **Pull request** | acme/web #483 ↗ | One line per PR. The repo goes here, so it needs no row of its own |
| **Driver** | Sam Lee | Linear: "Conor started this session". Copilot: "on behalf of" |
| **Agent** | Claude Code · `Opus 4.5` | The model as a small tag on the agent's row, as Linear does |
| **Time** | Worked 12 min · started 2h ago | Codex: "Worked for 4m 28s". Jules: "Time: 2 mins" |

**Under Details**, closed by default and remembered per member:
- the branch;
- effort;
- the runner and its box, and the box's idle stop;
- tokens, reasoning and spend;
- the rounds (CI 0 of 2, automatic turns 0 of 4);
- saved work and turns.

Their sources:
- GitHub keeps "token usage and session length" in the session log.
- Claude keeps usage behind a button.
- Cursor keeps the environment behind a hover on the repo name.

**Spend is a judgement call.** It's the one internal an admin might want on the default view. The rivals keep it off: Devin's Cost Breakdown is its own page, and Cursor bills it elsewhere. Spend is also on the Spend page, so Details is enough.

### 8.3 Where the rivals suggest ostra is wrong

1. **The PR shows in four places.** It's in the header, a thread card, the panel's Code group and a Checks tab. Every rival shows it in one place, plus one line in the thread.
2. **Review is in GitHub, and ostra says almost nothing about it.** Linear, Cursor and Codex bring approve, request changes and comments into their own app, synced with GitHub. Linear lets people "participate from either place". ostra sends reviewers to GitHub (`en.json`: "The reviewers approve on GitHub."), which is a fair choice for v1. But then it owes the reader a mirror: who was asked, who approved, who asked for changes, and a button that says GitHub. Approving from ostra could be a later question for `open-questions.md`, not this design.
3. **The offer of an AI review reads as a missing step.** "No AI review of PR #483 yet" suggests something is owed, when the review is off by default (decided 2026-12-09). Rivals show the AI review either as one reviewer row or as a button on the diff (Claude's "Review code", Codex's "Review PR with Codex"), never as a "not yet".
4. **Machine life in the header.** "box idle, stops in 9 min" is something no rival puts in a page header. Claude's VM, Cursor's VM and Copilot's runner never show there. Move it to Details.
5. **"CI", "rounds", "automatic turns", "box", "runner", "saved work".** GitHub itself says "checks". The rivals say "Working", "Needs attention", "Ready for review", "Worked for". For the PR box, prefer "checks" and "tries" ("Try 1 of 2").
6. **The Event log as a first-level tab.** Rivals fold process into one line ("Worked for …›") or let the reader pick a view (Claude's Verbose, Normal, Summary). Codex's 2025 page has a Logs tab, but beside the diff, not as a peer of the conversation. The Event log could move under a menu, or into a "Verbose" view of the Activity tab.

**Where the rivals say ostra is right:**
- The "needs you" block above the composer: Claude's "waiting on you", Cursor's "Needs Attention", Devin's "Awaiting instructions".
- Lists grouped by lifecycle state.
- CI → AI review → people as the order. Copilot "requests your review only after it has iterated".
- Not merging for people.

---

## Pages that couldn't be read

| Page | What happened | Used instead |
|---|---|---|
| `cursor.com/docs/cursor-review/pr-page` | Redirects to `docs.grok.com/…`, which returns 404; `prod.cursor.com/…` returns 404 too | Search excerpts of `cursor.com/docs/cursor-review/overview` and the changelog |
| Devin Review's screens | The docs show the review page only as a video | The docs' text |
| code.claude.com docs | Read, but they have no screenshots | claude.dev and claude.com screenshots |
| learn.chatgpt.com docs | Read, but their UI is drawn as HTML mocks, not screenshots | openai.com images |
| GitHub's "manage and track agents" | Read, but it has no images | Changelog images |
| Factory's own web session screen | No docs page or image found | The docs' text on delegation |
