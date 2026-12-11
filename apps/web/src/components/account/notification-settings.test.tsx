import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { defaultChoice, notificationChannels } from "@ostra/domain";

import { t } from "@/lib/messages";

import { MailOffNotice, MomentsFoot, MomentsTable, NotificationPanel, SlackOffNotice, SlackStatusBar } from "./notification-settings";
import type { NotificationFacts, SlackWorkspaceStatus } from "./notification-settings";
import { MOMENTS, choicesOf, defaultGrid, delayText, isOn, lastChangeText, momentName, sameGrid, savedGrid, withBox } from "./notification-words";
import type { ChoiceCell } from "./notification-words";

// F-036, F-057, F-115: a member's notification choices (notification-settings.md, account-slack.md):
// the 4-column grid against saved choices and defaults (Slack off by default, panel always on),
// mail off and Slack off notices, and the member's verified link / email-matched DM status bar.

/** The cells as `notifications.preferences.get` returns them: every kind and channel, with domain defaults. */
const cells = (overrides: readonly { readonly kind: string; readonly channel: string; readonly enabled: boolean }[] = []): readonly ChoiceCell[] =>
  MOMENTS.flatMap((kind) =>
    notificationChannels.map((channel) => {
      const saved = overrides.find((o) => o.kind === kind && o.channel === channel);
      return { kind, channel, enabled: saved?.enabled ?? defaultChoice(kind, channel), defaultEnabled: defaultChoice(kind, channel) };
    }),
  );

const facts: NotificationFacts = {
  mailOn: false,
  slackOn: false,
  slackWorkspaces: [],
  tracker: { name: "Linear" },
  delaySeconds: 120,
  savedAt: null,
  instanceAdmin: false,
  orgAdmin: false,
};
const noop = () => undefined;
const tags = (html: string): readonly string[] => html.match(/<button[^>]*>/g) ?? [];
const box = (html: string, label: string): string => tags(html).find((tag) => tag.includes(`aria-label="${label}"`)) ?? "";

describe("the grid", () => {
  it("F-036: shows ADR 0050's defaults: the ticket for every moment, email for the first six", () => {
    const grid = savedGrid(cells());
    expect(MOMENTS.every((kind) => isOn(grid, kind, "tracker"))).toBe(true);
    expect(MOMENTS.filter((kind) => isOn(grid, kind, "email"))).toEqual(["approval", "question", "plan", "pr_ready", "crashed", "spend_cap"]);
  });

  it("F-057/c3: Slack column is off by default for every moment while Panel stays checked and disabled", () => {
    const grid = savedGrid(cells());
    expect(MOMENTS.every((kind) => !isOn(grid, kind, "slack"))).toBe(true);
    const html = renderToStaticMarkup(<MomentsTable grid={grid} mailOn slackOn onChange={noop} disabled={false} />);
    const panelBoxes = tags(html).filter((tag) => tag.includes('aria-label="Panel for'));
    const slackBoxes = tags(html).filter((tag) => tag.includes('aria-label="Slack for'));
    expect(panelBoxes).toHaveLength(MOMENTS.length);
    expect(panelBoxes.every((tag) => tag.includes('disabled=""') && tag.includes('data-state="checked"'))).toBe(true);
    expect(slackBoxes).toHaveLength(MOMENTS.length);
    expect(slackBoxes.every((tag) => tag.includes('data-state="unchecked"') && !tag.includes('disabled=""'))).toBe(true);
  });

  it("F-036: a change differs from the saved choices, and saving sends every box across ticket, email and slack", () => {
    const saved = savedGrid(cells());
    const edited = withBox(withBox(saved, "plan", "email", false), "approval", "slack", true);
    expect(sameGrid(edited, saved)).toBe(false);
    expect(sameGrid(withBox(withBox(edited, "plan", "email", true), "approval", "slack", false), saved)).toBe(true);
    const sent = choicesOf(edited);
    expect(sent).toHaveLength(MOMENTS.length * 3);
    expect(sent).toContainEqual({ kind: "plan", channel: "email", enabled: false });
    expect(sent).toContainEqual({ kind: "approval", channel: "slack", enabled: true });
    expect(new Set(sent.map((choice) => choice.channel))).toEqual(new Set(["tracker", "email", "slack"]));
  });

  it("F-036: reset goes back to the defaults, not to the saved choices", () => {
    const saved = savedGrid(cells([{ kind: "stalled", channel: "email", enabled: true }, { kind: "approval", channel: "slack", enabled: true }]));
    expect(isOn(saved, "stalled", "email")).toBe(true);
    expect(isOn(saved, "approval", "slack")).toBe(true);
    const reset = defaultGrid(cells([{ kind: "stalled", channel: "email", enabled: true }, { kind: "approval", channel: "slack", enabled: true }]));
    expect(isOn(reset, "stalled", "email")).toBe(false);
    expect(isOn(reset, "approval", "slack")).toBe(false);
    expect(sameGrid(reset, savedGrid(cells()))).toBe(true);
  });

  it("F-036: the table has a row per moment, never the test kind, with the panel checked and disabled", () => {
    const html = renderToStaticMarkup(<MomentsTable grid={savedGrid(cells())} mailOn slackOn onChange={noop} disabled={false} />);
    for (const kind of MOMENTS) expect(html).toContain(momentName(kind));
    expect(html).not.toContain('data-moment="test"');
    const panelBoxes = tags(html).filter((tag) => tag.includes('aria-label="Panel for'));
    expect(panelBoxes).toHaveLength(MOMENTS.length);
    expect(panelBoxes.every((tag) => tag.includes('disabled=""') && tag.includes('data-state="checked"'))).toBe(true);
    expect(html).toContain('aria-label="Email for Plans"');
    expect(html).toContain('aria-label="Slack for Approvals"');
    expect(html).not.toContain(t("notificationSettings.emailOff"));
  });

  it("F-036: the email box of a moment that's off renders unchecked", () => {
    const grid = withBox(savedGrid(cells()), "plan", "email", false);
    const html = renderToStaticMarkup(<MomentsTable grid={grid} mailOn slackOn onChange={noop} disabled={false} />);
    expect(box(html, "Email for Plans")).toContain('data-state="unchecked"');
    expect(box(html, "Email for Approvals")).toContain('data-state="checked"');
  });
});

describe("mail off and Slack off", () => {
  it("F-115: without email the page says mail is off, and the email head reads off", () => {
    expect(renderToStaticMarkup(<MailOffNotice instanceAdmin={false} />)).toContain(t("notificationSettings.mailOff"));
    expect(renderToStaticMarkup(<MailOffNotice instanceAdmin={false} />)).not.toContain("/organization/email");
    expect(renderToStaticMarkup(<MailOffNotice instanceAdmin />)).toContain('href="/organization/email"');
    const table = renderToStaticMarkup(<MomentsTable grid={savedGrid(cells())} mailOn={false} slackOn onChange={noop} disabled={false} />);
    expect(table).toContain(t("notificationSettings.emailOff"));
    // The email boxes stay enabled: the choice is kept for when mail is on.
    expect(box(table, "Email for Plans")).not.toContain('disabled=""');
  });

  it("F-057/c3: without Slack the page shows the neutral Slack-off notice, admin link for org admins, and disables Slack checkboxes", () => {
    const memberNotice = renderToStaticMarkup(<SlackOffNotice orgAdmin={false} />);
    expect(memberNotice).toContain("Slack isn&#x27;t set up.");
    expect(memberNotice).not.toContain("/organization/slack");
    expect(memberNotice).not.toContain("amber");

    const adminNotice = renderToStaticMarkup(<SlackOffNotice orgAdmin />);
    expect(adminNotice).toContain('href="/organization/slack"');
    expect(adminNotice).toContain(t("notificationSettings.setUpSlack"));

    const table = renderToStaticMarkup(<MomentsTable grid={savedGrid(cells())} mailOn slackOn={false} onChange={noop} disabled={false} />);
    expect(table).toContain(t("notificationSettings.slackOff"));
    expect(box(table, "Slack for Approvals")).toContain('disabled=""');
  });

  it("F-057/c5: status bar distinguishes verified Slack link, confirmed-email fallback, and no-slack-account", () => {
    const linkedWs: SlackWorkspaceStatus = {
      installationId: "sl_01",
      teamName: "Acme's Slack",
      linked: true,
      emailMatched: true,
      slackDisplayName: "sam",
    };
    const emailOnlyWs: SlackWorkspaceStatus = {
      installationId: "sl_02",
      teamName: "Globex Client Slack",
      linked: false,
      emailMatched: true,
      slackDisplayName: null,
    };
    const unmatchedWs: SlackWorkspaceStatus = {
      installationId: "sl_03",
      teamName: "Acme's Slack",
      linked: false,
      emailMatched: false,
      slackDisplayName: null,
    };

    const readyHtml = renderToStaticMarkup(<SlackStatusBar workspaces={[linkedWs, emailOnlyWs]} email="sam@acme.dev" />);
    expect(readyHtml).toContain("slack-status-ready");
    expect(readyHtml).toContain(t("notificationSettings.slackReady"));
    expect(readyHtml).toContain("@sam in Acme&#x27;s Slack (linked)");
    expect(readyHtml).toContain("sam@acme.dev in Globex Client Slack (confirmed email)");
    expect(readyHtml).toContain('href="/account/slack"');

    const emailHtml = renderToStaticMarkup(<SlackStatusBar workspaces={[emailOnlyWs]} email="priya@acme.dev" />);
    expect(emailHtml).toContain("slack-status-email-only");
    expect(emailHtml).toContain("priya@acme.dev in Globex Client Slack");

    const noneHtml = renderToStaticMarkup(<SlackStatusBar workspaces={[unmatchedWs]} email="jordan@contractor.dev" />);
    expect(noneHtml).toContain("slack-status-none");
    expect(noneHtml).toContain("No Slack account found for jordan@contractor.dev.");
  });

  it("F-115: the panel says off on this install, or on, and never the provider", () => {
    const off = renderToStaticMarkup(<NotificationPanel email="alex.kim@acme.dev" facts={facts} />);
    expect(off).toContain(t("notificationSettings.mailOffShort"));
    expect(off).toContain(t("notificationSettings.slackOffShort"));
    expect(off).toContain("A notification DM carries only the task&#x27;s title");
    expect(off).toContain("alex.kim@acme.dev");
    expect(off).toContain(t("notificationSettings.addressHintTracker", { tracker: "Linear" }));
    const on = renderToStaticMarkup(
      <NotificationPanel
        email="alex.kim@acme.dev"
        facts={{
          ...facts,
          mailOn: true,
          slackOn: true,
          slackWorkspaces: [{ installationId: "sl_01", teamName: "Acme's Slack", linked: true, emailMatched: true, slackDisplayName: "alex" }],
          tracker: null,
        }}
      />,
    );
    expect(on).toContain(`>${t("notificationSettings.mailOn")}<`);
    expect(on).toContain("On · 1 workspace");
    expect(on).toContain(t("notificationSettings.noTracker"));
    expect(on).not.toMatch(/Resend|SMTP/);
  });
});

describe("the panel's words", () => {
  it("F-115: the delay in minutes, seconds or none", () => {
    expect(delayText(120)).toBe("2 min");
    expect(delayText(30)).toBe("30 s");
    expect(delayText(0)).toBe("none");
  });

  it("F-036: last change: never, or the date it was saved", () => {
    expect(lastChangeText(null)).toBe(t("notificationSettings.neverChanged"));
    expect(lastChangeText(Date.UTC(2026, 10, 12, 12))).toBe("Changed 12 Nov");
  });

  it("F-036: the foot offers reset only when asked, and says saved or the error", () => {
    expect(renderToStaticMarkup(<MomentsFoot showReset={false} onReset={noop} saved={false} error={null} />)).not.toContain(t("notificationSettings.reset"));
    expect(renderToStaticMarkup(<MomentsFoot showReset onReset={noop} saved={false} error={null} />)).toContain(t("notificationSettings.reset"));
    expect(renderToStaticMarkup(<MomentsFoot showReset={false} onReset={noop} saved error={null} />)).toContain('role="status"');
    expect(renderToStaticMarkup(<MomentsFoot showReset={false} onReset={noop} saved={false} error="Nope" />)).toContain('role="alert"');
  });
});
