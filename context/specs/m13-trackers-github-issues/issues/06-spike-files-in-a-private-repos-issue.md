# 06: Spike: files in a private repo's issue

Status: done (steps 2 and 3 ran on a private repo; Q369 settled on 2026-12-10 for images on github.com: see Comments)
Builder: adapters
Blocked by: none
Features: F-154 (c6), F-149
Packages: `spikes/github-issue-files/` (new, throwaway), `context/research/github-issues.md` §12
Spec: `../spec.md`, sections 6 and 11; ADR 0076, section 6; Q369

## What to build

A throwaway spike that answers one question against the test organization `ostra-test`, with the test App's key from `~/.config/ostra-dev/` (never printed, logged or committed): **can ostra fetch an image or a file uploaded into an issue in a private repo, with what the App holds?**

1. In a private test repo (`test1`), an issue with a pasted PNG and an attached `.docx`, and a comment with another PNG. Upload them with `gh` (its media upload, `research/github-issues.md` §12) if the installed version has it; otherwise ask the maintainer to drag them in once (ticket 16).
2. With an installation token narrowed to the repo and `issues: read`: `GET` each `github.com/user-attachments/...` URL with the token in `Authorization`, recording the status, any redirect's host, and whether the redirect's target answers without the token.
3. `GET` the issue and the comment with `application/vnd.github.html+json`: whether `body_html`'s images point at signed URLs, which host, how long they answer, and whether the `.docx` link is signed too.
4. The same on a public test repo, without any token.

Record the finding in `research/github-issues.md` §12 (what was asked, what GitHub answered, the date), and the decision under `## Comments`: `ticketFiles` stays `none`, becomes `images` (signed images only), or `all`. Ticket 13 builds it, or is `wontfix`.

## Done when

- [ ] The four steps ran on `ostra-test`, and the research file's §12 records each answer, marked as a run on 2026-12 rather than documentation.
- [ ] Q369's recorded default is confirmed or changed in `open-questions.md`, and ticket 13's `Status:` set.
- [ ] No token, key or signed URL is in the repo, a log or the finding.
- [ ] Committed as `🧪 spike files in a private GitHub issue`.

## Comments

- 2026-12-09, core: ran in part, as `🧪 spike files in a private GitHub issue`, with `spikes/github-issue-files/spike.ts` (no dependencies: the App's JWT through `node:crypto`, then `fetch`; it prints statuses, hosts and lifetimes, never a token or a signed URL). The finding is in `research/github-issues.md` §12.
  - **Ran:** step 1's images, on `ostra-test/test1` issue #322 (a PNG in the body, another in a comment, uploaded with `gh --attach`); step 2 (the `user-attachments` URL is 404 with the installation token and without it); step 3 (`body_html`'s images are signed `private-user-images.githubusercontent.com` URLs, 5 minutes, 200 without a credential).
  - **Not run, and what it needs:** step 1's `.docx` (`gh` attaches media only: the maintainer drags one into #322, ticket 16), then `node spikes/github-issue-files/spike.ts ostra-test/test1 322` again; step 4 needs a public repo in `ostra-test` (none exists, and making one was refused to this builder: the maintainer's), then `node spikes/github-issue-files/spike.ts ostra-test/<public repo> <n> --public`. GHES has no test host.
  - **The decision isn't taken:** images work on github.com, which Q369's recommendation (b) asks of github.com and GHES, so `ticketFiles` stays `none` and ticket 13 stays `needs-info` until the maintainer settles Q369.
  - **For the maintainer:** `GITHUB_APP_INSTALLATION_ID` in `~/.config/ostra-dev/github.env` names no installation of the test App (GitHub answers 404). The App's installation on `ostra-test` is `183411793`; the spike finds it by the repo's owner.
- 2026-12-10, the lead: **the decision.** Q369 is settled by the lead on its recommendation, 2026-12-10, under the maintainer's standing word ("whatever is best", 2026-12-09), and lives on in ADR 0076, section 6: option (b), for images on github.com. `ticketFiles` becomes `images`: an issue's and its comments' images come from `body_html`'s signed `private-user-images` URLs, read again for a fresh one when a file is fetched and fetched with no credential; nothing in `user-attachments` is fetched. A non-media file stays named in the prompt as a link the agent can't open, so step 1's `.docx` isn't needed for the decision.
  - **Limits recorded, not run:** a public repo and GitHub Enterprise Server. The launch gate's live demo (milestone 7's ticket 32) checks the images live on the test organization; the public-repo and `.docx` runs stay possible with the commands above, whenever the maintainer drags a file in or makes a public test repo (ticket 16).
  - Ticket 13 is `ready-for-agent`, for `images` only.
