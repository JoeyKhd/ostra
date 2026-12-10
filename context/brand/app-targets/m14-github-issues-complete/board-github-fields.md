# Target: Board settings — Priority and fields

- **Pictures:** `board-github-fields.png` / `.webp` (dark, 1440×956), `board-github-fields-light.png` / `.webp` (light)
- **Features:** F-159, F-160
- **Ticket:** 11

## What it shows

The `Priority and fields` tab of `acme/calculator` under project **Boards**:

- **Priority:** `Priority field` single-select picker (`Priority`, noting `on 18 of the 23 open issues`), and `Its options` mapping each GitHub option (8 px colour dot + name) to one of ostra's four priority levels (`Urgent`, `High`, `Medium`, `Low`).
- **Fields the Inbox shows:** toggle chips with teal checkboxes (`Effort`, `Target date`, `Customer` on; `Start date` off) controlling what appears under an issue's `Details`, with the note `The agent reads every field, shown here or not.`
- **Child type:** bordered dropdown (`Task`) setting the issue type (and plan Priority) for sub-issues created by refine tasks.
- **Optional full field list note:** neutral grey box explaining that these are fields seen on the repo's issues and offering `Issue fields: Read-only` on GitHub (`Nothing needs it. Show me how`).
- **Right panel:** `Fields seen on acme/calculator` (5 fields with kinds/option counts) and `Types on acme/calculator` (4 types with open counts).

## States covered

- Seen fields by default (no extra organization permission required).
- Optional `Issue fields: Read-only` granted state and walk (`board-github-states.png`).

## Words

- `Priority` · `orders the Inbox and matches automations, as a Linear ticket's does`
- `Fields the Inbox shows` · `The agent reads every field, shown here or not.`
- `Child type` · `Each new sub-issue gets this type, and the Priority its plan gives it.`
- `These are the fields seen on acme/calculator's issues. To pick from all of acme's fields and their options, allow Issue fields: Read-only for ostra-acme on GitHub. Nothing needs it.`
