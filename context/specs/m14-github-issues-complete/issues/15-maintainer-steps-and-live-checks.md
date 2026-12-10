# 15: The maintainer's steps and the live checks

Status: ready-for-human
Builder: maintainer
Blocked by: none
Features: F-163 (c3); evidence for F-158, F-159, F-162
Packages: none (GitHub settings, the design targets)
Spec: `../spec.md`, sections 3 and 11

## What to build

| What | Needed for | Notes |
|---|---|---|
| Approve the design targets in `context/brand/app-targets/m14-github-issues-complete/` | Tickets 11 and 12 | Drawn by ticket 10 |
| Answer Q389 to Q394, or let the defaults stand | The spec builds the defaults | `context/open-questions.md` |
| In `ostra-test`: give `test1` an issue type and a Priority value on one issue; check whether its issues show GitHub's statuses | The live checks | Statuses roll out gradually; if `test1` has none, the live check covers step labels and the status check waits |
| Optionally grant the test App "Issue Fields: read" and `organization_projects: read` | F-159/c3's and F-165's live evidence | The App's settings, then the owner's approval, as milestone 13's walk |
| Read the live checks' findings | Milestone 7's ticket 32 | An `/ostra` comment to a PR, a status move, whether the mention notified (F-163/c3), a Restricted field's visibility, assignee and type writes kept |

No new credential is needed.

## Done when

- [ ] The targets are approved, and tickets 11 and 12 released.
- [ ] The live checks ran in the launch gate's demo, and their findings are in `research/github-issues-complete.md` and the docs.

## Comments
