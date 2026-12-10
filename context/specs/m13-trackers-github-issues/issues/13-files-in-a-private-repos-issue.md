# 13: A private repo's files, if the spike allows

Status: done (the `images` branch, on github.com; non-media files stay links)
Builder: adapters
Blocked by: 04, 06
Features: F-154 (c6), F-149
Packages: `packages/adapters/adapter-github`, `packages/adapter-sdk` (the `downloadFile` doc, if Trello's ticket 03 hasn't amended it)
Spec: `../spec.md`, sections 6 and 11; ADR 0076, section 6; Q369

## What to build

What ticket 06's finding allows, and nothing more:
- **`images`:** `getTicketContext` reads the body and comments with `application/vnd.github.html+json`, lists each image of `body_html` as a file under its stable `user-attachments` URL, and `downloadFile` fetches a fresh signed URL for it (re-reading the body that holds it) and follows it without the credential, at most `maxBytes`.
- **`all`:** the same for files, by whatever route the spike found.
- On a public repo, a `user-attachments` URL is fetched with no credential at all.
- The capability is set to what was built; the fake GitHub gains the route the spike found.

## Done when

- [x] Tests named for `F-154/c6`: the files the capability declares are listed and fetched; a link to another site is never fetched; the credential never leaves `api.github.com`; over `maxBytes` is `invalid-input`.
- [x] The whole-repo checks pass.
- [x] Committed as `✨ fetch a GitHub issue's images`.

## Comments

**2026-12-10, the builder:** built the `images` branch, as ticket 06's finding allows (ADR 0076, section 6, its 2026-12-10 build note).
- `GitHubIssuesAdapter` reads an issue and its comments with `application/vnd.github.full+json` and lists each image of `body_html` on `private-user-images.githubusercontent.com` under its stable `github.com/user-attachments/assets/<id>` URL (`src/issues/issue-images.ts`). `downloadFile` takes only an image it listed, reads its issue or comment again with `html+json` for a fresh signed URL, and fetches that with no credential, no redirect and at most `maxBytes`.
- `ticketFiles` is `images` on github.com's API URL and `none` on any other until GitHub Enterprise Server is checked. On a public repo, an image GitHub doesn't sign stays a link, like a non-media file; `github.com` itself is never fetched.
- The fake GitHub serves the signed host (`src/issues/fake-user-images.ts`): 5-minute signatures on its clock, `body_html` for `full+json` and `html+json`, and a record of each request's credentials.
- The tests are `F-154/c6: ...` in `github-issues-adapter.test.ts`, and the tracker contract suite's files cases now run for GitHub Issues. A comment left out as an outside author's takes its images with it (`filesOfKeptComments`, in core's ticket read; asserted in the domain's milestone 13 test).
- The whole-repo checks (`pnpm typecheck`, `pnpm lint`, `pnpm test`) passed on 2026-12-10 at `b51d8a99`, after ticket 14.
