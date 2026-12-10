# 13: A private repo's files, if the spike allows

Status: ready-for-agent (ticket 06's finding allows `images` on github.com: Q369, settled 2026-12-10; build the `images` branch only, and non-media files stay links)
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

- [ ] Tests named for `F-154/c6`: the files the capability declares are listed and fetched; a link to another site is never fetched; the credential never leaves `api.github.com`; over `maxBytes` is `invalid-input`.
- [ ] The whole-repo checks pass.
- [ ] Committed as `✨ fetch a GitHub issue's images`.

## Comments
