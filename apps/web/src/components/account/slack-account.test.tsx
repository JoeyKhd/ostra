import { slackInstallationIdSchema, slackLinkIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import { AccountSlackPanel, AccountSlackWorkspaces, SlackLinkConfirmCard, formatCountdown, slackHandleOf } from "./slack-account";
import type { SlackWorkspaceLinkView } from "./slack-account";

// Milestone 15, ticket 09 (account-slack.md): F-168/c2, F-168/c3 and F-057/c5 component tests.

const noop = () => undefined;
const NOW = Date.UTC(2026, 11, 11, 14, 0, 0);

const sampleLink = {
  linkId: slackLinkIdSchema.parse("slink_01"),
  slackUserId: "U04SAM12",
  slackDisplayName: "sam",
  linkedAt: Date.UTC(2026, 11, 11, 10, 0, 0),
};

const linkedWorkspace: SlackWorkspaceLinkView = {
  installationId: slackInstallationIdSchema.parse("sl_01"),
  teamId: "T04ACME88",
  teamName: "Acme's Slack",
  transport: "socket_mode",
  link: sampleLink,
  emailMatch: { slackUserId: "U04SAM12", checkedAt: NOW },
  dmReachable: true,
};

const unlinkedEmailMatchedWorkspace: SlackWorkspaceLinkView = {
  installationId: slackInstallationIdSchema.parse("sl_02"),
  teamId: "T09GLBX42",
  teamName: "Globex Client Slack",
  transport: "socket_mode",
  link: null,
  emailMatch: { slackUserId: "U09SAM99", checkedAt: NOW },
  dmReachable: true,
};

describe("Account › Slack (F-168, F-057)", () => {
  it("F-168/c3: lists per-workspace linked status, email DM fallback note, Unlink, Link Slack account, and private-URL hand-off code", () => {
    const html = renderToStaticMarkup(
      <AccountSlackWorkspaces
        workspaces={[linkedWorkspace, unlinkedEmailMatchedWorkspace]}
        email="sam@acme.dev"
        admin={false}
        handOff={{
          installationId: unlinkedEmailMatchedWorkspace.installationId,
          workspaceName: "Globex Client Slack",
          state: "7f3a-92c1-4d8e-abcdef123456",
          confirmUrl: "http://localhost:3000/account/slack/link?state=7f3a-92c1-4d8e-abcdef123456",
          expiresAt: NOW + 9 * 60_000 + 42_000,
        }}
        now={NOW}
        creatingForId={null}
        unlinkedWorkspace={null}
        error={null}
        onCreateHandOff={noop}
        onRequestUnlink={noop}
      />,
    );

    expect(html).toContain("Acme&#x27;s Slack");
    expect(html).toContain("Linked as @sam");
    expect(html).toContain("U04SAM12");
    expect(html).toContain(t("accountSlack.unlink"));

    expect(html).toContain("Globex Client Slack");
    expect(html).toContain(t("accountSlack.notLinked"));
    expect(html).toContain("DMs still match sam@acme.dev");
    expect(html).toContain(t("accountSlack.linkAccount"));

    expect(html).toContain("Finish linking Globex Client Slack");
    expect(html).toContain("Expires in 09:42");
    expect(html).toContain("link 7f3a-92c1-4d8e-abcdef123456");
    expect(html).toContain(t("accountSlack.footnote"));
    expect(formatCountdown(NOW + 9 * 60_000 + 42_000, NOW)).toBe("09:42");
    expect(formatCountdown(NOW - 1000, NOW)).toBeNull();
    expect(slackHandleOf(sampleLink)).toBe("@sam");
  });

  it("F-168/c2: /account/slack/link renders signed-in confirmation card, expired/missing state error, and confirmed success state", () => {
    const cardHtml = renderToStaticMarkup(
      <SlackLinkConfirmCard
        stateParam="valid-single-use-state-nonce-123456"
        memberName="Sam Rivera"
        memberEmail="sam@acme.dev"
        confirming={false}
        confirmed={null}
        error={null}
        onConfirm={noop}
      />,
    );
    expect(cardHtml).toContain(t("accountSlack.confirm.title"));
    expect(cardHtml).toContain("Sam Rivera");
    expect(cardHtml).toContain("sam@acme.dev");
    expect(cardHtml).toContain(t("accountSlack.confirm.confirmAction"));
    expect(cardHtml).toContain('data-action="confirm-slack-link"');

    const missingHtml = renderToStaticMarkup(
      <SlackLinkConfirmCard
        stateParam={null}
        memberName="Sam Rivera"
        memberEmail="sam@acme.dev"
        confirming={false}
        confirmed={null}
        error={null}
        onConfirm={noop}
      />,
    );
    expect(missingHtml).toContain("slack-link-expired");
    expect(missingHtml).toContain(t("accountSlack.confirm.missingState"));

    const successHtml = renderToStaticMarkup(
      <SlackLinkConfirmCard
        stateParam="valid-single-use-state-nonce-123456"
        memberName="Sam Rivera"
        memberEmail="sam@acme.dev"
        confirming={false}
        confirmed={{ slackUserId: "U04SAM12" }}
        error={null}
        onConfirm={noop}
      />,
    );
    expect(successHtml).toContain("slack-link-confirmed");
    expect(successHtml).toContain(t("accountSlack.confirm.successTitle"));
    expect(successHtml).toContain("U04SAM12");
  });

  it("F-057/c5: properties panel summarizes verified Slack access and confirmed-email DM fallback", () => {
    const html = renderToStaticMarkup(
      <AccountSlackPanel
        me={{ name: "Sam Rivera", email: "sam@acme.dev", role: "member", organization: "Acme Corp" }}
        workspaces={[linkedWorkspace, unlinkedEmailMatchedWorkspace]}
      />,
    );
    expect(html).toContain("Sam Rivera");
    expect(html).toContain("Acme&#x27;s Slack");
    expect(html).toContain("@sam");
    expect(html).toContain(t("accountSlack.panel.confirmedEmail"));
    expect(html).toContain('href="/account/notifications"');
  });
});
