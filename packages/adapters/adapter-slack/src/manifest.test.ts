import { describe, expect, it } from "vitest";

import {
  SLACK_MANIFEST_BOT_EVENTS,
  SLACK_MANIFEST_BOT_SCOPES,
  SLACK_MANIFEST_OPTIONAL_BOT_SCOPES,
  buildSlackManifest,
} from "./index.ts";

// Slack App Manifest builder tests (M15 ticket 03; F-167/c1, F-167/c4, F-171/c3).

describe("buildSlackManifest", () => {
  it("F-167/c1, F-171/c3: builds the default Socket Mode manifest with agent_view, user_connections, no code_channels, required scopes and bot_optional history scopes", () => {
    const built = buildSlackManifest({ appName: "ostra" });
    const { manifest, json, yaml, createAppUrl } = built;

    expect(manifest.display_information.name).toBe("ostra");
    expect(manifest.features.agent_view).toEqual({ is_enabled: true });
    expect(manifest.features.user_connections).toEqual({ is_enabled: true });
    expect(manifest.features.app_home).toEqual({
      home_tab_enabled: false,
      messages_tab_enabled: true,
      messages_tab_read_only_enabled: false,
      agent_tasks_enabled: false,
    });
    expect("code_channels" in manifest.features).toBe(false);
    expect(json).not.toContain("code_channels");
    expect(yaml).not.toContain("code_channels");

    expect(manifest.oauth_config.scopes.bot).toEqual([...SLACK_MANIFEST_BOT_SCOPES]);
    expect(manifest.oauth_config.scopes.bot).toEqual(
      expect.arrayContaining([
        "chat:write",
        "app_mentions:read",
        "im:history",
        "users:read",
        "users:read.email",
        "assistant:write",
      ]),
    );
    expect(manifest.oauth_config.scopes.bot_optional).toEqual([...SLACK_MANIFEST_OPTIONAL_BOT_SCOPES]);
    expect(manifest.oauth_config.scopes.bot_optional).toEqual(["channels:history", "groups:history"]);
    expect(manifest.oauth_config.redirect_urls).toBeUndefined();

    expect(manifest.settings.socket_mode_enabled).toBe(true);
    expect(manifest.settings.interactivity).toEqual({ is_enabled: true });
    expect(manifest.settings.event_subscriptions.request_url).toBeUndefined();
    expect(manifest.settings.event_subscriptions.bot_events).toEqual([...SLACK_MANIFEST_BOT_EVENTS]);
    expect(manifest.settings.event_subscriptions.bot_events).toEqual(
      expect.arrayContaining([
        "app_mention",
        "message.im",
        "message.channels",
        "message.groups",
        "agent_session_stopped",
        "user_connection",
        "app_home_opened",
      ]),
    );

    expect(JSON.parse(json)).toEqual(manifest);
    expect(yaml).toContain("socket_mode_enabled: true");
    expect(yaml).toContain("messages_tab_read_only_enabled: false");
    expect(yaml).toContain("agent_tasks_enabled: false");
    expect(yaml).toContain("bot_optional:");
    expect(yaml).toContain('- "channels:history"');
    expect(yaml).toContain('- "groups:history"');
    expect(createAppUrl.startsWith("https://api.slack.com/apps?new_app=1&manifest_json=")).toBe(true);
  });

  it("F-167/c4: builds the HTTP mode manifest with event and interactivity Request URLs, auth_hosts and OAuth redirect URL", () => {
    const built = buildSlackManifest({
      appName: "Acme ostra",
      transport: "http",
      publicUrl: "https://ostra.acme.example/",
      installationId: "inst_42",
      tokenRotationEnabled: true,
      appLevelTokenRotationEnabled: true,
    });
    const { manifest, yaml } = built;

    expect(manifest.settings.socket_mode_enabled).toBe(false);
    expect(manifest.settings.event_subscriptions.request_url).toBe(
      "https://ostra.acme.example/webhooks/slack/inst_42/events",
    );
    expect(manifest.settings.interactivity.request_url).toBe(
      "https://ostra.acme.example/webhooks/slack/inst_42/interactivity",
    );
    expect(manifest.settings.token_rotation_enabled).toBe(true);
    expect(manifest.settings.app_level_token_rotation_enabled).toBe(true);
    expect(manifest.features.user_connections).toEqual({
      is_enabled: true,
      auth_hosts: ["ostra.acme.example"],
    });
    expect(manifest.oauth_config.redirect_urls).toEqual(["https://ostra.acme.example/api/slack/oauth/callback"]);
    expect("code_channels" in manifest.features).toBe(false);
    expect(yaml).toContain("socket_mode_enabled: false");
    expect(yaml).toContain("https://ostra.acme.example/webhooks/slack/inst_42/events");
    expect(yaml).toContain("https://ostra.acme.example/webhooks/slack/inst_42/interactivity");
  });
});
