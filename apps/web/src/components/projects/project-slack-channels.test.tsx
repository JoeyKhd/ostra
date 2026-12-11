import { slackInstallationIdSchema, slackProjectChannelIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import {
  BindChannelPicker,
  BoundChannelsList,
  NoWorkspaceEmptyState,
  ProjectSlackGuide,
  ProjectSlackPropertiesPanel,
} from "./project-slack-channels";
import type { ActiveSlackWorkspaceSummary, AvailableSlackChannelView, BoundSlackChannelView } from "./project-slack-channels";

// Milestone 15, ticket 10 (project-slack-channels.md): F-169/c1 and F-169/c3 component tests.

const noop = () => undefined;
const installationId = slackInstallationIdSchema.parse("sl_01");

const activeWorkspace: ActiveSlackWorkspaceSummary = {
  id: installationId,
  teamName: "Acme's Slack",
  state: "active",
  historyReplies: true,
};

const publicChannel: BoundSlackChannelView = {
  channelId: slackProjectChannelIdSchema.parse("spc_01"),
  installationId,
  workspaceName: "Acme's Slack",
  slackChannelId: "C01BACK",
  channelName: "backend",
  isPrivate: false,
  privateAccessConfirmedAt: null,
  createdAt: Date.UTC(2026, 11, 11, 10, 0, 0),
};

const privateChannel: BoundSlackChannelView = {
  channelId: slackProjectChannelIdSchema.parse("spc_02"),
  installationId,
  workspaceName: "Acme's Slack",
  slackChannelId: "G02PAY",
  channelName: "payments-core",
  isPrivate: true,
  privateAccessConfirmedAt: Date.UTC(2026, 11, 11, 10, 5, 0),
  createdAt: Date.UTC(2026, 11, 11, 10, 5, 0),
};

const availableChannels: readonly AvailableSlackChannelView[] = [
  { id: "C03OPS", name: "calculator-ops", isPrivate: false, isExtShared: false, isMember: true, boundToThisProject: false, boundToOtherProject: false },
  { id: "G04SEC", name: "sec-reviews", isPrivate: true, isExtShared: false, isMember: true, boundToThisProject: false, boundToOtherProject: false },
  { id: "C01BACK", name: "backend", isPrivate: false, isExtShared: false, isMember: true, boundToThisProject: true, boundToOtherProject: false },
];

describe("Project › Settings › Slack channels (F-169)", () => {
  it("F-169/c1: lists bound public and private channels with Unbind for project admins and hides Unbind for members", () => {
    const adminHtml = renderToStaticMarkup(
      <BoundChannelsList
        projectName="calculator"
        channels={[publicChannel, privateChannel]}
        projectAdmin
        unbindingId={null}
        onUnbind={noop}
      />,
    );
    expect(adminHtml).toContain("backend");
    expect(adminHtml).toContain("payments-core");
    expect(adminHtml).toContain(t("projectSlack.badgePublic"));
    expect(adminHtml).toContain(t("projectSlack.badgePrivate"));
    expect(adminHtml).toContain("restricted access confirmed");
    expect(adminHtml).toContain('data-action="unbind-channel"');

    const memberHtml = renderToStaticMarkup(
      <BoundChannelsList
        projectName="calculator"
        channels={[publicChannel]}
        projectAdmin={false}
        unbindingId={null}
        onUnbind={noop}
      />,
    );
    expect(memberHtml).toContain("backend");
    expect(memberHtml).not.toContain('data-action="unbind-channel"');
  });

  it("F-169/c1: shows clean empty state when no Slack workspace is connected and plain-word @ostra guide with history scope state", () => {
    const noWsAdmin = renderToStaticMarkup(<NoWorkspaceEmptyState organization="Acme Corp" orgAdmin />);
    expect(noWsAdmin).toContain("No Slack workspace is connected to Acme Corp yet.");
    expect(noWsAdmin).toContain('href="/organization/slack"');

    const noWsMember = renderToStaticMarkup(<NoWorkspaceEmptyState organization="Acme Corp" orgAdmin={false} />);
    expect(noWsMember).not.toContain('href="/organization/slack"');

    const activeGuide = renderToStaticMarkup(<ProjectSlackGuide projectName="calculator" workspace={activeWorkspace} />);
    expect(activeGuide).toContain("@ostra &lt;prompt&gt;");
    expect(activeGuide).toContain("@ostra refine &lt;prompt&gt;");
    expect(activeGuide).toContain("slack-history-active");
    expect(activeGuide).toContain("Unmentioned thread replies are active on Acme&#x27;s Slack");

    const inactiveGuide = renderToStaticMarkup(
      <ProjectSlackGuide projectName="calculator" workspace={{ ...activeWorkspace, historyReplies: false }} />,
    );
    expect(inactiveGuide).toContain("slack-history-inactive");
    expect(inactiveGuide).toContain("@ostra required in threads:");
  });

  it("F-169/c3: open project refuses private channels with plain-word explanation and blocks binding a private selection", () => {
    const html = renderToStaticMarkup(
      <BindChannelPicker
        projectName="web-storefront"
        projectId="proj_open"
        projectAccess="open"
        workspaces={[activeWorkspace]}
        selectedWorkspaceId={installationId}
        onSelectWorkspace={noop}
        available={availableChannels}
        loadingAvailable={false}
        availableError={null}
        selectedChannelId="G04SEC"
        onSelectChannel={noop}
        binding={false}
        bindError={null}
        onBind={noop}
      />,
    );
    expect(html).toContain("open-project-private-notice");
    expect(html).toContain("web-storefront is an open project.");
    expect(html).toContain("Private Slack channels can only bind to restricted projects so private messages aren&#x27;t exposed to people outside the channel.");
    expect(html).toContain('href="/projects/proj_open/settings/access"');
    // Bind button stays disabled because a private channel is selected on an open project
    expect(html).toMatch(/disabled=""[^>]*data-action="bind-slack-channel"/);
  });

  it("F-169/c3: restricted project allows selecting a private channel for confirmation and shows Restricted access in properties", () => {
    const pickerHtml = renderToStaticMarkup(
      <BindChannelPicker
        projectName="calculator"
        projectId="proj_restricted"
        projectAccess="restricted"
        workspaces={[activeWorkspace]}
        selectedWorkspaceId={installationId}
        onSelectWorkspace={noop}
        available={availableChannels}
        loadingAvailable={false}
        availableError={null}
        selectedChannelId="G04SEC"
        onSelectChannel={noop}
        binding={false}
        bindError={null}
        onBind={noop}
      />,
    );
    expect(pickerHtml).not.toContain("open-project-private-notice");
    // Bind button is enabled on a restricted project so clicking it opens the confirmation modal
    expect(pickerHtml).not.toMatch(/disabled=""[^>]*data-action="bind-slack-channel"/);

    const panelHtml = renderToStaticMarkup(
      <ProjectSlackPropertiesPanel
        projectName="calculator"
        projectAccess="restricted"
        memberCount={5}
        workspaces={[activeWorkspace]}
      />,
    );
    expect(panelHtml).toContain(t("projectSlack.panel.restricted"));
    expect(panelHtml).toContain("5 members");
    expect(panelHtml).toContain(t("projectSlack.panel.privacyBody"));
  });
});
