import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { ClaudeSubscriptionsPanel, SubscriptionsSetting } from "./claude-subscriptions";
import type { SubscriptionsView } from "./claude-subscriptions";
import { profilesLine, switchMove, turnOffBody } from "./claude-subscriptions-words";

/** The markup with apostrophes as typed, so a message reads as it is in `en.json`. */
const renderToStaticMarkup = (node: ReactElement): string => renderMarkup(node).replaceAll("&#x27;", "'");
/** The words a reader sees, tags left out. */
const textOf = (html: string): string => html.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&");

// Milestone 12 (F-018/c10, c11; target `models-subscriptions`): Models › Keys' `Claude
// subscriptions`, from `models.subscriptions.get`. On by default; turning it off asks first and
// names the running tasks; turning it on doesn't ask. The section and the panel carry members'
// turns and tokens on ostra, never a member's percentage, limit, reset, subscription name or count.

const view: SubscriptionsView = {
  on: true,
  membersConnected: 5,
  members: 24,
  profilesPaid: 2,
  runningTasks: 3,
  week: { start: Date.UTC(2026, 11, 4), end: Date.UTC(2026, 11, 11), turns: 186, tokens: 14_200_000 },
};

const noop = () => undefined;

describe("Models › Keys, Claude subscriptions", () => {
  it("F-018/c10: on by default; off asks first with the running tasks named; on again doesn't ask", () => {
    const setting = renderToStaticMarkup(<SubscriptionsSetting view={view} on={view.on} pending={false} onCheckedChange={noop} />);
    expect(setting).toContain('role="switch"');
    expect(setting).toContain('aria-checked="true"');
    expect(setting).toContain("Use organization Claude subscriptions");
    const panel = textOf(renderToStaticMarkup(<ClaudeSubscriptionsPanel view={view} profileNames={["Claude Code", "Claude Code for reviews"]} />));
    expect(panel).toContain("SettingOn· the default");

    expect(switchMove(false)).toBe("ask");
    expect(turnOffBody(2, 3)).toBe(
      "2 profiles are paid by them. New tasks on them can't start, and the 3 running now finish their current step, then wait. Connected subscriptions stay saved until you turn this back on.",
    );
    expect(turnOffBody(1, 1)).toBe(
      "1 profile is paid by them. New tasks on them can't start, and the 1 running now finishes its current step, then waits. Connected subscriptions stay saved until you turn this back on.",
    );
    expect(turnOffBody(1, 0)).toBe("1 profile is paid by them. New tasks on them can't start. Connected subscriptions stay saved until you turn this back on.");
    expect(turnOffBody(0, 0)).toBe("No profile is paid by them. Connected subscriptions stay saved until you turn this back on.");

    expect(switchMove(true)).toBe("save");
    const off = textOf(renderToStaticMarkup(<ClaudeSubscriptionsPanel view={{ ...view, on: false }} profileNames={[]} />));
    expect(off).toContain("SettingOff");
    expect(off).not.toContain("the default");
  });

  it("F-018/c11: the section and the panel carry turns and tokens and no percentage, limit, reset, subscription name or count", () => {
    const section = textOf(renderToStaticMarkup(<SubscriptionsSetting view={view} on pending={false} onCheckedChange={noop} />));
    const panel = textOf(renderToStaticMarkup(<ClaudeSubscriptionsPanel view={view} profileNames={["Claude Code", "Claude Code for reviews"]} />));
    expect(section).toContain("5 connected (for 24 members)");
    expect(section).toContain("2 profiles paid by them");
    expect(panel).toContain("186 turns · 14.2M tokens");
    expect(panel).toContain("Connected5 subscriptions (24 members)");
    expect(panel).toContain("ProfilesClaude Code· and 1 more");
    expect(panel).toContain("Who used them, in Insights →");

    expect(Object.keys(view).sort()).toEqual(["members", "membersConnected", "on", "profilesPaid", "runningTasks", "week"]);
    expect(Object.keys(view.week).sort()).toEqual(["end", "start", "tokens", "turns"]);
    expect(panel).toContain("At a 5-hour or weekly limit, ostra moves the next turn to the next subscription in order.");
    expect(textOf(renderToStaticMarkup(<ClaudeSubscriptionsPanel view={view} profileNames={[]} />))).toContain("Profilesnone yet");
    expect(profilesLine(["b", "a"])).toEqual({ first: "a", more: 1 });
  });
});
