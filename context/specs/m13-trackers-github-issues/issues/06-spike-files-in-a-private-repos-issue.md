# 06: Spike: files in a private repo's issue

Status: ready-for-agent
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
