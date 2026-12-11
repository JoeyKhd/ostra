import { slackInstallationIdSchema } from "@ostra/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import {
  ConnectWorkspaceForm,
  SlackEmptyState,
  SlackReadOnlyNotice,
  WorkspaceDetail,
  WorkspacePropertiesPanel,
  WorkspacesTable,
} from "./slack-settings";
import { isHttpsPublicUrl, scopeCategory, validateSocketModeDraft, workspaceHealth } from "./slack-words";
import type { SlackInstallationView, SlackManifestView } from "./slack-words";

// Milestone 15, ticket 09 (organization-slack.md): F-057/c1, c2 and F-167/c2 component tests.

const noop = () => undefined;
const NOW = Date.UTC(2026, 11, 11, 14, 15, 0);

const makeAdmin = () => ({
  clientId: null,
  botUserId: "U07BOT01",
  appId: "A07OSTRA",
  scopes: ["chat:write", "app_mentions:read", "im:history", "users:read", "users:read.email", "assistant:write", "channels:history", "groups:history"],
  hasBotToken: true,
  hasAppToken: true,
  hasRefreshToken: true,
  hasAppTokenRefresh: true,
  hasClientSecret: false,
  hasSigningSecret: false,
  tokenExpiresAt: Date.UTC(2026, 11, 12, 0, 0, 0),
  appTokenExpiresAt: null,
  socketConnectedAt: NOW - 14_000,
  socketLastError: null,
  lastCheckedAt: NOW - 60_000,
  lastError: null,
});

const makeWorkspace = (overrides: Partial<SlackInstallationView> = {}): SlackInstallationView => ({
  id: slackInstallationIdSchema.parse("sl_01"),
  state: "active",
  transport: "socket_mode",
  teamId: "T04ACME88",
  teamName: "Acme's Slack",
  agentSessionsEnabled: true,
  historyReplies: true,
  createdAt: Date.UTC(2026, 11, 11, 10, 0, 0),
  revokedAt: null,
  admin: makeAdmin(),
  ...overrides,
});

const manifest: SlackManifestView = {
  transport: "socket_mode",
  redirectUrl: "https://ostra.acme.dev/api/slack/oauth/callback",
  yaml: 'display_information:\n  name: "ostra"\nsettings:\n  socket_mode_enabled: true\n',
  json: '{"display_information":{"name":"ostra"},"settings":{"socket_mode_enabled":true}}',
  createAppUrl: "https://api.slack.com/apps?new_app=1",
};

describe("Organization › Slack (F-057, F-167)", () => {
  it("F-057/c1: connect flow shows Socket Mode default, copyable manifest, token inputs, and read-back verification", () => {
    const html = renderToStaticMarkup(
      <ConnectWorkspaceForm
        transport="socket_mode"
        onTransportChange={noop}
        manifest={manifest}
        connecting={false}
        connectError={null}
        readBack={{
          teamName: "Acme's Slack",
          teamId: "T04ACME88",
          botUserId: "U07BOT01",
          scopes: ["chat:write", "channels:history"],
        }}
        onConnectSocketMode={noop}
        startingOAuth={false}
        oauthError={null}
        onStartOAuth={noop}
      />,
    );
    expect(html).toContain(t("slack.connect.socketTitle"));
    expect(html).toContain(t("slack.connect.recommended"));
    expect(html).toContain(t("slack.connect.httpTitle"));
    expect(html).toContain("socket_mode_enabled: true");
    expect(html).toContain('id="slack-bot-token"');
    expect(html).toContain('id="slack-app-token"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Acme&#x27;s Slack");
    expect(html).toContain("T04ACME88");
    expect(html).toContain(t("slack.connect.saveAndConnect"));
    expect(html).toContain(t("slack.connect.connectOAuth"));

    expect(validateSocketModeDraft({ botToken: "", appToken: "" })).toEqual({
      botToken: t("slack.connect.botTokenRequired"),
      appToken: t("slack.connect.appTokenRequired"),
    });
    expect(validateSocketModeDraft({ botToken: "xoxb-1234567890", appToken: "xapp-1234567890" })).toEqual({});
  });

  it("F-057/c1: plain HTTP install explains that Slack OAuth v2 requires https:// and disables OAuth submit", () => {
    const plainManifest: SlackManifestView = {
      ...manifest,
      transport: "http",
      redirectUrl: "http://localhost:3000/api/slack/oauth/callback",
    };
    expect(isHttpsPublicUrl(manifest.redirectUrl)).toBe(true);
    expect(isHttpsPublicUrl(plainManifest.redirectUrl)).toBe(false);

    const html = renderToStaticMarkup(
      <ConnectWorkspaceForm
        transport="http"
        onTransportChange={noop}
        manifest={plainManifest}
        connecting={false}
        connectError={null}
        readBack={null}
        onConnectSocketMode={noop}
        startingOAuth={false}
        oauthError={null}
        onStartOAuth={noop}
      />,
    );
    expect(html).toContain(t("slack.connect.plainHttpNote"));
    expect(html).toContain('data-action="slack-start-oauth"');
    expect(html).toContain("disabled");
  });

  it("F-057/c2: workspace detail and properties never display secret values and expose Disconnect + secret-store assurance", () => {
    const ws = makeWorkspace();
    const detailHtml = renderToStaticMarkup(
      <WorkspaceDetail
        row={ws}
        manifestYaml={manifest.yaml}
        now={NOW}
        testing={false}
        testOutcome={{ ok: true, words: "Sent a test message to your Slack DMs." }}
        checking={false}
        checkedOk={false}
        checkError={null}
        onTestDm={noop}
        onCheck={noop}
        onRequestDisconnect={noop}
      />,
    );
    expect(detailHtml).toContain("Bot &amp; app tokens in secret store");
    expect(detailHtml).toContain(t("slack.tokenSet"));
    expect(detailHtml).toContain(t("slack.disconnectAction"));
    expect(detailHtml).toContain("Sent a test message to your Slack DMs.");
    expect(detailHtml).not.toContain("xoxb-");
    expect(detailHtml).not.toContain("xapp-");

    const panelHtml = renderToStaticMarkup(<WorkspacePropertiesPanel row={ws} now={NOW} />);
    expect(panelHtml).toContain(t("slack.panel.secretsBody"));
    expect(panelHtml).toContain("chat:write");
    expect(panelHtml).toContain("assistant:write");
    expect(panelHtml).toContain("channels:history");
    expect(scopeCategory("chat:write")).toBe("core");
    expect(scopeCategory("assistant:write")).toBe("sessions");
    expect(scopeCategory("channels:history")).toBe("optional");
  });

  it("F-167/c2: renders multiple workspaces per organization with accurate Connected, Reconnecting, Failed and Revoked states (never amber)", () => {
    const acme = makeWorkspace();
    const globex = makeWorkspace({
      id: slackInstallationIdSchema.parse("sl_02"),
      teamId: "T09GLBX42",
      teamName: "Globex Client Slack",
      agentSessionsEnabled: false,
      historyReplies: false,
      admin: {
        ...makeAdmin(),
        socketLastError: "reconnecting",
      },
    });
    const failed = makeWorkspace({
      id: slackInstallationIdSchema.parse("sl_03"),
      state: "failed",
      teamName: "Legacy Lab",
    });
    const revoked = makeWorkspace({
      id: slackInstallationIdSchema.parse("sl_04"),
      state: "revoked",
      teamName: "Old Client",
      revokedAt: Date.UTC(2026, 11, 8, 12, 0, 0),
    });

    expect(workspaceHealth(acme)).toEqual({ kind: "connected", tone: "green", label: t("slack.statusConnected") });
    expect(workspaceHealth(globex)).toEqual({ kind: "reconnecting", tone: "grey", label: t("slack.statusReconnecting") });
    expect(workspaceHealth(failed)).toEqual({ kind: "failed", tone: "red", label: t("slack.statusFailed") });
    expect(workspaceHealth(revoked)).toEqual({ kind: "revoked", tone: "grey", label: t("slack.statusRevoked") });

    const html = renderToStaticMarkup(
      <WorkspacesTable
        installations={[acme, globex, failed, revoked]}
        selectedId={acme.id}
        onSelect={noop}
        onTestDm={noop}
        onCheck={noop}
        onRequestDisconnect={noop}
        testingId={null}
        checkingId={null}
      />,
    );
    expect(html).toContain("Acme&#x27;s Slack");
    expect(html).toContain("Globex Client Slack");
    expect(html).toContain("Legacy Lab");
    expect(html).toContain("Old Client");
    expect(html).not.toContain("bg-amber");

    const fallbackHtml = renderToStaticMarkup(
      <WorkspaceDetail
        row={globex}
        manifestYaml={null}
        now={NOW}
        testing={false}
        testOutcome={null}
        checking={false}
        checkedOk={false}
        checkError={null}
        onTestDm={noop}
        onCheck={noop}
        onRequestDisconnect={noop}
      />,
    );
    expect(fallbackHtml).toContain("slack-agent-sessions-fallback");
    expect(fallbackHtml).toContain(t("slack.unmentionedOff"));
  });

  it("F-167/c2: empty state and non-admin notice render clean plain-word states", () => {
    const emptyHtml = renderToStaticMarkup(<SlackEmptyState onConnect={noop} />);
    expect(emptyHtml).toContain(t("slack.emptyTitle"));
    expect(emptyHtml).toContain(t("slack.connectWorkspace"));

    const readOnlyHtml = renderToStaticMarkup(<SlackReadOnlyNotice />);
    expect(readOnlyHtml).toContain(t("slack.readOnly"));
  });
});
