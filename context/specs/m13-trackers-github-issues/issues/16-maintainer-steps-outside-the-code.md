# 16: The maintainer's steps outside the code

Status: ready-for-human
Builder: maintainer
Blocked by: none
Features: F-154 (c13)
Packages: none (GitHub settings, the design targets)
Spec: `../spec.md`, sections 3 and 13; ADR 0076, section 1

## What to build

| What | Needed for | Notes |
|---|---|---|
| Approve the design targets in `context/brand/app-targets/m13-github-issues/` | Tickets 10 and 12 | Drawn by a separate agent from the spec's section 13 |
| On the test App in `ostra-test`: Permissions & events → Issues "Read and write", subscribe to Issues and Sub issues, Save | The live check (c13) | The App's owner does it in its settings; GitHub has no API for it. An agent may do it in the maintainer's signed-in browser with the maintainer's OK |
| Approve the request on `ostra-test`'s installation | The live check | GitHub emails the organization's owner; until then the installation keeps `issues: read` |
| If ticket 06 can't upload with `gh`: drag a PNG and a `.docx` into one issue in `test1` | Ticket 06 | Test content only |
| Read the live check's findings (a 304's cost, labels kept, the bot PR's keyword close) | Milestone 7's ticket 32 | Folded into the research file and the docs, or noted as open |

No new credential is needed: the test App's key is already in `~/.config/ostra-dev/`.

## Done when

- [ ] The targets are approved, and tickets 10 and 12 released.
- [ ] The test App has Issues write on `ostra-test`'s installation, with the two events, and a GitHub Issues connection there reads as ready.
- [ ] The live check's findings are reviewed.

## Comments
