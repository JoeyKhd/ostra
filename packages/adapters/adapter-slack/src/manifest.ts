// Slack App Manifest builder (F-167/c1, F-167/c4, F-171/c3, ADR 0078, spec section 5.3).
// Produces an internal Slack app manifest in JSON and YAML for Socket Mode (default) or HTTP mode.
// Explicitly sets `features.agent_view`, `features.user_connections`, `messages_tab_read_only_enabled: false`,
// `agent_tasks_enabled: false`, required bot scopes, `bot_optional` history scopes, and omits
// `code_channels` (excluded from v1 per ADR 0078).

export const SLACK_MANIFEST_BOT_SCOPES = [
  "chat:write",
  "app_mentions:read",
  "im:history",
  "users:read",
  "users:read.email",
  "assistant:write",
  "channels:read",
  "groups:read",
] as const;

export const SLACK_MANIFEST_OPTIONAL_BOT_SCOPES = ["channels:history", "groups:history"] as const;

export const SLACK_MANIFEST_BOT_EVENTS = [
  "app_mention",
  "message.im",
  "message.channels",
  "message.groups",
  "agent_session_stopped",
  "user_connection",
  "app_home_opened",
] as const;

export type SlackManifestTransport = "socket_mode" | "http";

export type BuildSlackManifestOptions = {
  /** Display name for the Slack app and bot user. Default `"ostra"`. */
  readonly appName?: string;
  /** Public base URL of the ostra panel (e.g. `https://ostra.acme.com`). Optional for Socket Mode. */
  readonly publicUrl?: string | null;
  /** Transport mode: `"socket_mode"` (default) or `"http"`. */
  readonly transport?: SlackManifestTransport;
  /** Installation ID embedded in HTTP mode webhook paths when already created. */
  readonly installationId?: string | null;
  /** Whether to request rotating bot tokens (12h TTL). Default `false`. */
  readonly tokenRotationEnabled?: boolean;
  /** Whether to request rotating app-level tokens. Default `false`. */
  readonly appLevelTokenRotationEnabled?: boolean;
};

export type SlackAppManifest = {
  readonly display_information: {
    readonly name: string;
    readonly description: string;
    readonly background_color: string;
  };
  readonly features: {
    readonly app_home: {
      readonly home_tab_enabled: false;
      readonly messages_tab_enabled: true;
      readonly messages_tab_read_only_enabled: false;
      readonly agent_tasks_enabled: false;
    };
    readonly bot_user: {
      readonly display_name: string;
      readonly always_online: true;
    };
    readonly agent_view: {
      readonly is_enabled: true;
    };
    readonly user_connections: {
      readonly is_enabled: true;
      readonly auth_hosts?: readonly string[];
    };
  };
  readonly oauth_config: {
    readonly redirect_urls?: readonly string[];
    readonly scopes: {
      readonly bot: readonly string[];
      readonly bot_optional: readonly string[];
    };
  };
  readonly settings: {
    readonly event_subscriptions: {
      readonly request_url?: string;
      readonly bot_events: readonly string[];
    };
    readonly interactivity: {
      readonly is_enabled: true;
      readonly request_url?: string;
    };
    readonly org_deploy_enabled: false;
    readonly socket_mode_enabled: boolean;
    readonly token_rotation_enabled: boolean;
    readonly app_level_token_rotation_enabled?: true;
  };
};

export type BuiltSlackManifest = {
  readonly manifest: SlackAppManifest;
  readonly json: string;
  readonly yaml: string;
  /** Slack's pre-filled "Create app from manifest" URL. */
  readonly createAppUrl: string;
};

const normalizeBaseUrl = (raw: string | null | undefined): { readonly baseUrl: string; readonly host: string } | null => {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const baseUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
    return { baseUrl, host: parsed.host };
  } catch {
    return null;
  }
};

const formatYamlScalar = (value: string | number | boolean): string => {
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  // Quote strings containing YAML-significant punctuation, leading/trailing spaces, or reserved words.
  if (
    value === "" ||
    /^\s|\s$/.test(value) ||
    /^(true|false|null|~|yes|no|on|off)$/i.test(value) ||
    /[:#[\]{}&*!|>'"%@`?,\\]/.test(value) ||
    value.includes("\n")
  ) {
    return JSON.stringify(value);
  }
  return value;
};

const toYamlLines = (value: unknown, indent: number): string[] => {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    const lines: string[] = [];
    for (const item of value) {
      if (typeof item === "string" || typeof item === "number" || typeof item === "boolean") {
        lines.push(`${pad}- ${formatYamlScalar(item)}`);
      } else {
        const nested = toYamlLines(item, indent + 2);
        const [first, ...rest] = nested;
        if (first !== undefined) {
          lines.push(`${pad}- ${first.trimStart()}`, ...rest);
        }
      }
    }
    return lines;
  }
  if (typeof value === "object" && value !== null) {
    const lines: string[] = [];
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
        lines.push(`${pad}${key}: ${formatYamlScalar(entry)}`);
      } else if (Array.isArray(entry)) {
        if (entry.length === 0) {
          lines.push(`${pad}${key}: []`);
        } else {
          lines.push(`${pad}${key}:`, ...toYamlLines(entry, indent + 2));
        }
      } else if (typeof entry === "object" && entry !== null) {
        lines.push(`${pad}${key}:`, ...toYamlLines(entry, indent + 2));
      }
    }
    return lines;
  }
  return [];
};

const serializeManifestYaml = (manifest: SlackAppManifest): string => `${toYamlLines(manifest, 0).join("\n")}\n`;

/**
 * Builds an internal Slack app manifest for ostra in Socket Mode (default) or HTTP mode,
 * returning the typed manifest object, pretty-printed JSON, YAML, and Slack's create-app URL.
 */
export const buildSlackManifest = (options: BuildSlackManifestOptions = {}): BuiltSlackManifest => {
  const appName = (options.appName?.trim() ?? "") === "" ? "ostra" : (options.appName?.trim() ?? "ostra");
  const transport: SlackManifestTransport = options.transport ?? "socket_mode";
  const parsedUrl = normalizeBaseUrl(options.publicUrl);
  const installationSegment =
    options.installationId !== null && options.installationId !== undefined && options.installationId.trim() !== ""
      ? encodeURIComponent(options.installationId.trim())
      : "<installation-id>";

  const httpBase = parsedUrl?.baseUrl ?? "https://<your-ostra-host>";
  const isHttp = transport === "http";

  const manifest: SlackAppManifest = {
    display_information: {
      name: appName,
      description: "Talk to coding agents and answer needs-you prompts from Slack",
      background_color: "#181A1F",
    },
    features: {
      app_home: {
        home_tab_enabled: false,
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
        agent_tasks_enabled: false,
      },
      bot_user: {
        display_name: appName,
        always_online: true,
      },
      agent_view: {
        is_enabled: true,
      },
      user_connections: {
        is_enabled: true,
        ...(parsedUrl === null ? {} : { auth_hosts: [parsedUrl.host] }),
      },
    },
    oauth_config: {
      ...(parsedUrl === null ? {} : { redirect_urls: [`${parsedUrl.baseUrl}/api/slack/oauth/callback`] }),
      scopes: {
        bot: [...SLACK_MANIFEST_BOT_SCOPES],
        bot_optional: [...SLACK_MANIFEST_OPTIONAL_BOT_SCOPES],
      },
    },
    settings: {
      event_subscriptions: {
        ...(isHttp ? { request_url: `${httpBase}/webhooks/slack/${installationSegment}/events` } : {}),
        bot_events: [...SLACK_MANIFEST_BOT_EVENTS],
      },
      interactivity: {
        is_enabled: true,
        ...(isHttp ? { request_url: `${httpBase}/webhooks/slack/${installationSegment}/interactivity` } : {}),
      },
      org_deploy_enabled: false,
      socket_mode_enabled: !isHttp,
      token_rotation_enabled: options.tokenRotationEnabled ?? false,
      ...(options.appLevelTokenRotationEnabled === true ? { app_level_token_rotation_enabled: true as const } : {}),
    },
  };

  const json = JSON.stringify(manifest, null, 2);
  const yaml = serializeManifestYaml(manifest);
  const compactJson = JSON.stringify(manifest);
  const createAppUrl = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(compactJson)}`;

  return { manifest, json, yaml, createAppUrl };
};
