import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { memberIdSchema } from "@ostra/protocol";

import { NotInSpend, SubscriptionUseSection, subscriptionFigureNote, subscriptionTotals } from "./subscription-use";
import type { SubscriptionUse } from "./subscription-use";

/** The markup with apostrophes as typed, so a message reads as it is in `en.json`. */
const renderToStaticMarkup = (node: ReactElement): string => renderMarkup(node).replaceAll("&#x27;", "'");
/** The words a reader sees, tags left out. */
const textOf = (html: string): string => html.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");

// Milestone 12 (F-018/c11, c14; target `insights-subscriptions`): Insights' `Subscription use, by
// member`, from `insights.subscriptions`: one row per member, summed across their subscriptions,
// with the totals; the Tokens and spend figure and the spend panel name the tokens spend leaves out.

const sam = memberIdSchema.parse("0193f0a4-0000-7000-8000-000000000001");
const priya = memberIdSchema.parse("0193f0a4-0000-7000-8000-000000000002");
const dana = memberIdSchema.parse("0193f0a4-0000-7000-8000-000000000003");

const use: SubscriptionUse = {
  period: { start: Date.UTC(2026, 10, 10), end: Date.UTC(2026, 11, 10) },
  members: [
    { memberId: sam, name: "Sam Rivera", tasks: 38, turns: 152, tokens: 11_800_000, shareOfTokens: 0.5 },
    { memberId: priya, name: "Priya Shah", tasks: 21, turns: 88, tokens: 7_400_000, shareOfTokens: 0.31 },
    { memberId: dana, name: "Dana Wu", tasks: 14, turns: 61, tokens: 4_600_000, shareOfTokens: 0.19 },
  ],
  tokens: 23_800_000,
};

describe("Insights, subscription use by member", () => {
  it("F-018/c14: the section's rows sum turns and tokens per member, and the figure's note reads the subscription tokens apart from spend", () => {
    const html = renderToStaticMarkup(<SubscriptionUseSection use={use} />);
    const rows = html.split('data-testid="subscription-use-row"').slice(1).map(textOf);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Sam Rivera3815211.8M");
    expect(rows[1]).toContain("Priya Shah21887.4M");
    expect(textOf(html.split('data-testid="subscription-use-total"')[1] ?? "")).toContain("3 members7330123.8M");
    expect(subscriptionTotals(use)).toEqual({ members: 3, tasks: 73, turns: 301, tokens: 23_800_000 });
    expect(textOf(html)).toContain("What Claude Code tasks used on members' own Claude plans. Not counted in spend or budgets.");

    expect(subscriptionFigureNote(use)).toBe("and 23.8M on subscriptions");
    expect(subscriptionFigureNote({ ...use, members: [], tokens: 0 })).toBeNull();
    expect(textOf(renderToStaticMarkup(<NotInSpend tokens={use.tokens} organization="Acme Corp" />))).toBe(
      "Not in spend: 23.8M tokens paid by members' own Claude plans, not Acme Corp's keys.",
    );
    // No section when no subscription turn falls in the period.
    expect(renderToStaticMarkup(<SubscriptionUseSection use={{ ...use, members: [], tokens: 0 }} />)).toBe("");
  });

  it("F-018/c11: a member with two subscriptions is one row; no percentage, limit, reset or subscription name on the page", () => {
    // The API sums a member's subscriptions into one row (`subscriptionUseByMember`); a row carries
    // no subscription's name, count, limit or reset to show.
    expect(Object.keys(use.members[0] ?? {}).sort()).toEqual(["memberId", "name", "shareOfTokens", "tasks", "tokens", "turns"]);
    const text = textOf(renderToStaticMarkup(<SubscriptionUseSection use={{ ...use, members: [{ memberId: sam, name: "Sam Rivera", tasks: 2, turns: 2, tokens: 770_000, shareOfTokens: 1 }], tokens: 770_000 }} />));
    expect(text.match(/Sam Rivera/g)).toHaveLength(1);
    expect(text).toContain("1 member22770.0k");
    expect(text).not.toMatch(/\d\s*%/);
    expect(text).not.toMatch(/\bresets?\b|\blimits?\b/i);
    expect(text).not.toMatch(/\d+\s+subscriptions\b/i);
  });
});
