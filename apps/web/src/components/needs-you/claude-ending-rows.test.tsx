import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { agentProfileIdSchema, claudeSubscriptionIdSchema } from "@ostra/protocol";

import type { ClaudeList, Subscription } from "@/components/claude/claude-words";
import { NeedsYouSection } from "@/components/home/home-sections";
import { SetupSteps } from "@/components/home/setup-steps";
import type { SetupStep } from "@/components/home/setup-steps";

import { ClaudeEndingRows, claudeEndingRows } from "./claude-ending-rows";

/** The markup with apostrophes as typed, so a message reads as it is in `en.json`. */
const renderToStaticMarkup = (node: ReactElement): string => renderMarkup(node).replaceAll("&#x27;", "'");
/** The words a reader sees, tags left out. */
const textOf = (html: string): string => html.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");

// Milestone 12 (F-018/c16, c18; ticket 20; targets `setup-checklist-claude` and
// `admin-claude-states`): Home's model step offers a member's own Claude subscription beside a
// provider, and when a subscription settled it, names the profile ostra made; a member's needs-you
// row per subscription whose sign-in ends within two weeks, derived from `claude.list`.

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 9, 12);
const zone = "UTC";

const subscription = (id: string, name: string, overrides: Partial<Subscription> = {}): Subscription => ({
  id: claudeSubscriptionIdSchema.parse(id),
  name,
  method: "sign-in",
  email: null,
  plan: null,
  connectedAt: now - 300 * DAY,
  expiresAt: now + 60 * DAY,
  state: { kind: "ready" },
  useFor: { kind: "all-projects" },
  figures: null,
  limit: null,
  share: null,
  ...overrides,
});

const listOf = (subscriptions: readonly Subscription[]): ClaudeList => ({ subscriptions: [...subscriptions], switchOn: true, organizationName: "Acme Corp" });

const work = subscription("0193f0a4-0000-7000-8000-0000000000a1", "Work", { expiresAt: now + 14 * DAY, state: { kind: "ending", endsAt: now + 14 * DAY } });
const personal = subscription("0193f0a4-0000-7000-8000-0000000000a2", "Personal", { expiresAt: now + 15 * DAY });
const client = subscription("0193f0a4-0000-7000-8000-0000000000a3", "Client B", { expiresAt: now + 3 * DAY, state: { kind: "limited", until: now + DAY, window: "five_hour" } });

const docs = (page: string): string => `https://docs.example.com/ostra/docs/${page}`;
const modelStep = (step: Partial<SetupStep>): readonly SetupStep[] => [
  { id: "admin", state: "done", docs: docs("install/first-sign-in/") },
  { id: "model-provider", state: "open", docs: docs("agents-and-models/model-providers/"), claude: null, ...step },
  { id: "github", state: "open", docs: docs("install/setup/#3-connect-github") },
];
const modelRow = (html: string): string => {
  const start = html.indexOf('data-step="model-provider"');
  return html.slice(start, html.indexOf("</li>", start));
};
const skip = { run: () => undefined, pending: false };
/** The opening tag of the row's link to `href`. */
const anchor = (html: string, href: string): string => new RegExp(`<a [^>]*href="${href}"[^>]*>`).exec(html)?.[0] ?? "";

describe("Home's model step and the Claude needs-you", () => {
  it("F-018/c18: the step's two ways, and its done state by a subscription", () => {
    const open = modelRow(renderToStaticMarkup(<SetupSteps steps={modelStep({})} next="model-provider" admin skip={skip} />));
    expect(textOf(open)).toContain(
      "Add a key from Anthropic, OpenRouter or another provider, and ostra checks it. Or connect your own Claude subscription to run Claude Code now, and add a provider later.",
    );
    // `Add a provider →` stays the one primary; the subscription's way beside it opens Account › Claude.
    expect(anchor(open, "/organization/models")).toContain("bg-primary");
    expect(anchor(open, "/account/claude")).toContain('data-testid="setup-claude-way"');
    expect(anchor(open, "/account/claude")).not.toContain("bg-primary");
    expect(textOf(open)).toContain("Connect your Claude subscription");
    expect(open).toContain('data-mark="claude"');
    // A member who isn't an admin connects their own subscription too, though only an admin adds a provider.
    const member = modelRow(renderToStaticMarkup(<SetupSteps steps={modelStep({})} next="model-provider" admin={false} skip={skip} />));
    expect(member).toContain("/account/claude");
    expect(member).not.toContain('href="/organization/models"');

    const done = modelRow(
      renderToStaticMarkup(
        <SetupSteps steps={modelStep({ state: "done", claude: { profileId: agentProfileIdSchema.parse("0193f0a4-0000-7000-8000-0000000000b1"), profileName: "Claude Code" } })} next="github" admin skip={skip} />,
      ),
    );
    expect(textOf(done)).toContain(
      "Your Claude subscription is connected. New projects start on the profile Claude Code, paid by each member's own plan. A provider can come later, for OpenCode and other models.",
    );
    expect(done).toContain('data-tick="done"');
    expect(done).not.toContain("setup-claude-way");
    // Done by a provider, it reads as before, with no subscription's words.
    const byKey = modelRow(renderToStaticMarkup(<SetupSteps steps={modelStep({ state: "done" })} next="github" admin skip={skip} />));
    expect(byKey).not.toContain("Your Claude subscription is connected");
  });

  it("F-018/c16: a row per ending subscription, naming it, from two weeks before its end, gone after its renewal", () => {
    const rows = claudeEndingRows(listOf([personal, work, client]), now);
    // Work ends in exactly two weeks and Client B in three days (at a limit now, ending all the same); Personal in fifteen.
    expect(rows.map((row) => row.name)).toEqual(["Client B", "Work"]);
    const html = renderToStaticMarkup(<ClaudeEndingRows rows={rows} now={now} timeZone={zone} />);
    const lines = html.split("<li ").slice(1).map((line) => textOf(`<li ${line}`));
    expect(lines).toEqual(["Sign in to Claude again for Client BAccount › Claude · ends 12 Dec", "Sign in to Claude again for WorkAccount › Claude · ends 23 Dec"]);
    expect(html).toContain('href="/account/claude"');
    expect(html).toContain("text-amber-text");
    // On Home, in Needs you with the member's other rows, counted: nothing else waits, and the section isn't empty.
    const home = textOf(renderToStaticMarkup(<NeedsYouSection load={{ kind: "ready", data: { total: 0, rows: [] } }} now={now} claude={rows} />));
    expect(home).toContain("Needs you2");
    expect(home).toContain("Sign in to Claude again for Client B");
    expect(home).not.toContain("Nothing waits on you.");

    // Renewed: a new end a year on, and its row goes. Disconnected: gone from the list, and its row with it.
    const renewed = subscription(work.id, "Work", { expiresAt: now + 365 * DAY });
    expect(claudeEndingRows(listOf([personal, renewed, client]), now).map((row) => row.name)).toEqual(["Client B"]);
    expect(claudeEndingRows(listOf([personal]), now)).toEqual([]);
    // Ended, it stays until the member signs in again.
    const ended = subscription(work.id, "Work", { expiresAt: now - DAY, state: { kind: "ended", reason: "expired", endedAt: now - DAY } });
    expect(textOf(renderToStaticMarkup(<ClaudeEndingRows rows={claudeEndingRows(listOf([ended]), now)} now={now} timeZone={zone} />))).toBe(
      "Sign in to Claude again for WorkAccount › Claude · ended 8 Dec",
    );
    expect(renderToStaticMarkup(<ClaudeEndingRows rows={[]} now={now} />)).toBe("");
  });
});
