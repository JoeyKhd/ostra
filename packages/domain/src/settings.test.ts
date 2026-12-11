import { readFile } from "node:fs/promises";
import path from "node:path";

import { createLogger } from "@ostra/adapter-sdk";
import type { LogRecord } from "@ostra/adapter-sdk";
import { devDatabaseUrl, DEV_PG_PORT_DEFAULT, repoRoot } from "@ostra/db/dev";
import { runnerEnvNames } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import {
  devOnlyEnvNames,
  parseServerSettings,
  retiredSettingFields,
  retiredSettingNames,
  settingFields,
  settingNames,
  warnIgnoredSettings,
} from "./settings.ts";

describe("the server's settings", () => {
  it("list exactly the names their fields hold", () => {
    expect([...settingNames].sort()).toEqual(Object.keys(settingFields).sort());
    expect([...retiredSettingNames].sort()).toEqual(Object.keys(retiredSettingFields).sort());
    // A retired name is never read again under the same name.
    const live = new Set<string>([...settingNames, ...runnerEnvNames, ...devOnlyEnvNames]);
    expect(retiredSettingNames.filter((name) => live.has(name))).toEqual([]);
  });

  it("parse an empty environment in development, with every default", () => {
    const result = parseServerSettings({});
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.settings).toMatchObject({
      mode: "development",
      databaseUrl: devDatabaseUrl(DEV_PG_PORT_DEFAULT),
      webPort: 3000,
      corePort: 8787,
      publicUrl: "http://localhost:3000",
      corePublicUrl: "http://localhost:8787",
      coreInternalUrl: "http://127.0.0.1:8787",
      githubApiUrl: "https://api.github.com",
      secretsKey: null,
      catalogFetch: true,
      modelEndpointAllowPrivate: false,
      ignoredSettings: [],
      betterAuthSecret: null,
      firstAdmin: { email: "demo@demo.com", username: "demo", password: null, organizationName: "Demo" },
      allowDefaultPassword: false,
    });
    expect(result.settings.dataDir).toBe(path.join(repoRoot, ".ostra-dev", "server"));
  });

  it("keeps model provider URLs off private networks unless OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE says otherwise", () => {
    const on = parseServerSettings({ OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE: "true" });
    expect(on.ok && on.settings.modelEndpointAllowPrivate).toBe(true);
    const off = parseServerSettings({});
    expect(off.ok && off.settings.modelEndpointAllowPrivate).toBe(false);
  });

  it("keeps the registry's check and the library off private networks unless their hosts are listed", () => {
    const none = parseServerSettings({});
    expect(none.ok && [none.settings.registryPrivateHosts, none.settings.libraryPrivateHosts]).toEqual([[], []]);
    const listed = parseServerSettings({ OSTRA_REGISTRY_PRIVATE_HOSTS: " Harbor.Corp.Example:5000, 10.0.0.5 ,[fd00::1]", OSTRA_LIBRARY_PRIVATE_HOSTS: "*" });
    expect(listed.ok && [listed.settings.registryPrivateHosts, listed.settings.libraryPrivateHosts]).toEqual([["harbor.corp.example:5000", "10.0.0.5", "[fd00::1]"], ["*"]]);
    for (const bad of ["http://harbor.corp.example", "*.corp.example", "harbor/v2", "fd00::1"]) {
      expect(parseServerSettings({ OSTRA_REGISTRY_PRIVATE_HOSTS: bad }).ok, bad).toBe(false);
      expect(parseServerSettings({ OSTRA_LIBRARY_PRIVATE_HOSTS: bad }).ok, bad).toBe(false);
    }
  });

  it("points GitHub at OSTRA_GITHUB_API_URL, without a trailing slash, and refuses a URL that isn't http(s)", () => {
    const custom = parseServerSettings({ OSTRA_GITHUB_API_URL: "https://ghe.example.com/api/v3/" });
    expect(custom.ok && custom.settings.githubApiUrl).toBe("https://ghe.example.com/api/v3");
    const refused = parseServerSettings({ OSTRA_GITHUB_API_URL: "ftp://ghe.example.com" });
    expect(refused.ok).toBe(false);
  });

  it("points Linear at OSTRA_LINEAR_API_URL, Linear's own by default, and refuses a URL that isn't http(s)", () => {
    const fallback = parseServerSettings({});
    expect(fallback.ok && fallback.settings.linearApiUrl).toBe("https://api.linear.app/graphql");
    const fake = parseServerSettings({ OSTRA_LINEAR_API_URL: "http://127.0.0.1:4100/graphql" });
    expect(fake.ok && fake.settings.linearApiUrl).toBe("http://127.0.0.1:4100/graphql");
    expect(parseServerSettings({ OSTRA_LINEAR_API_URL: "ftp://linear.example" }).ok).toBe(false);
  });

  it("F-008: points Jira at OSTRA_JIRA_API_URL only when set, without a trailing slash; unset or empty is Jira's own", () => {
    const fallback = parseServerSettings({});
    expect(fallback.ok && fallback.settings.jiraApiUrl).toBeNull();
    const empty = parseServerSettings({ OSTRA_JIRA_API_URL: "" });
    expect(empty.ok && empty.settings.jiraApiUrl).toBeNull();
    const fake = parseServerSettings({ OSTRA_JIRA_API_URL: "http://127.0.0.1:4300/" });
    expect(fake.ok && fake.settings.jiraApiUrl).toBe("http://127.0.0.1:4300");
    expect(parseServerSettings({ OSTRA_JIRA_API_URL: "ftp://jira.example" }).ok).toBe(false);
  });

  it("F-178: reads OSTRA_LINKED_DOCS_MAX, OSTRA_LINKED_DOCS_MAX_KIB, OSTRA_NOTION_API_URL and OSTRA_GOOGLE_API_URL with working defaults", () => {
    const defaults = parseServerSettings({});
    expect(defaults.ok && defaults.settings.connectors).toEqual({
      linkedDocsMax: 3,
      linkedDocsMaxBytes: 256 * 1024,
      notionApiUrl: null,
      googleApiUrl: null,
    });

    const custom = parseServerSettings({
      OSTRA_LINKED_DOCS_MAX: "5",
      OSTRA_LINKED_DOCS_MAX_KIB: "512",
      OSTRA_NOTION_API_URL: "http://127.0.0.1:4401/",
      OSTRA_GOOGLE_API_URL: "http://127.0.0.1:4402/",
    });
    expect(custom.ok && custom.settings.connectors).toEqual({
      linkedDocsMax: 5,
      linkedDocsMaxBytes: 512 * 1024,
      notionApiUrl: "http://127.0.0.1:4401",
      googleApiUrl: "http://127.0.0.1:4402",
    });

    const disabled = parseServerSettings({ OSTRA_LINKED_DOCS_MAX: "0" });
    expect(disabled.ok && disabled.settings.connectors.linkedDocsMax).toBe(0);

    expect(parseServerSettings({ OSTRA_LINKED_DOCS_MAX: "-1" }).ok).toBe(false);
    expect(parseServerSettings({ OSTRA_LINKED_DOCS_MAX: "21" }).ok).toBe(false);
    expect(parseServerSettings({ OSTRA_LINKED_DOCS_MAX_KIB: "0" }).ok).toBe(false);
    expect(parseServerSettings({ OSTRA_NOTION_API_URL: "ftp://notion.example" }).ok).toBe(false);
    expect(parseServerSettings({ OSTRA_GOOGLE_API_URL: "ftp://google.example" }).ok).toBe(false);
  });

  it("F-180: reads OSTRA_MEETINGS_POLL_MINUTES with default 5 and range 1..60", () => {
    const defaults = parseServerSettings({});
    expect(defaults.ok && defaults.settings.meetings).toEqual({ pollMinutes: 5 });

    const custom = parseServerSettings({ OSTRA_MEETINGS_POLL_MINUTES: "15" });
    expect(custom.ok && custom.settings.meetings).toEqual({ pollMinutes: 15 });

    expect(parseServerSettings({ OSTRA_MEETINGS_POLL_MINUTES: "1" }).ok).toBe(true);
    expect(parseServerSettings({ OSTRA_MEETINGS_POLL_MINUTES: "60" }).ok).toBe(true);
    expect(parseServerSettings({ OSTRA_MEETINGS_POLL_MINUTES: "0" }).ok).toBe(false);
    expect(parseServerSettings({ OSTRA_MEETINGS_POLL_MINUTES: "61" }).ok).toBe(false);
    expect(parseServerSettings({ OSTRA_MEETINGS_POLL_MINUTES: "abc" }).ok).toBe(false);
  });

  it("F-115: points Resend at OSTRA_RESEND_API_URL, Resend's own by default, and refuses a URL that isn't http(s)", () => {
    const fallback = parseServerSettings({});
    expect(fallback.ok && fallback.settings.resendApiUrl).toBe("https://api.resend.com");
    const fake = parseServerSettings({ OSTRA_RESEND_API_URL: "http://127.0.0.1:4200/" });
    expect(fake.ok && fake.settings.resendApiUrl).toBe("http://127.0.0.1:4200");
    expect(parseServerSettings({ OSTRA_RESEND_API_URL: "ftp://resend.example" }).ok).toBe(false);
  });

  it("F-090/c7: takes the LFS storage hosts from OSTRA_GITHUB_LFS_HOSTS, GitHub.com's by default, and refuses what isn't a host name", () => {
    const fallback = parseServerSettings({});
    expect(fallback.ok && fallback.settings.githubLfsHosts).toEqual(["github-cloud.githubusercontent.com", "github-cloud.s3.amazonaws.com", "lfs.github.com"]);
    const ghes = parseServerSettings({ OSTRA_GITHUB_LFS_HOSTS: " LFS.ghes.example.com, *.storage.example.com " });
    expect(ghes.ok && ghes.settings.githubLfsHosts).toEqual(["lfs.ghes.example.com", "*.storage.example.com"]);
    for (const bad of ["https://lfs.example.com", "127.0.0.1:443", "lfs example.com", ","]) {
      const refused = parseServerSettings({ OSTRA_GITHUB_LFS_HOSTS: bad });
      expect(refused.ok, bad).toBe(false);
    }
  });

  it("refuses an unknown OSTRA_ variable, listing the known ones", () => {
    const result = parseServerSettings({ OSTRA_WEB_PROT: "3001" });
    expect(result.ok).toBe(false);
    const errors = result.ok ? "" : result.errors.join("\n");
    expect(errors).toContain("OSTRA_WEB_PROT");
    expect(errors).toContain("OSTRA_WEB_PORT");
  });

  it("lets the runner's and the dev setup's variables through, and ignores others", () => {
    expect(
      parseServerSettings({
        OSTRA_SERVER_URL: "http://localhost:8787",
        OSTRA_DEV_MODEL_ID: "test-model",
        // The dev env files hold these too (github-test.env, tunnel.env, model.env's spike prices).
        OSTRA_DEV_GITHUB_ORG: "ostra-test",
        OSTRA_DEV_PUBLIC_URL: "https://tunnel.example",
        OSTRA_SPIKE_PRICE_INPUT: "0.1",
        // The containment marker the runner gives a task's processes (ticket 42).
        OSTRA_TASK_UNIT: "ostra-unit-0123456789abcdef01234567",
        PATH: "/usr/bin",
        HOME: "/home/dev",
      }).ok,
    ).toBe(true);
  });

  it("requires DATABASE_URL in production", () => {
    expect(parseServerSettings({ NODE_ENV: "production" })).toEqual({
      ok: false,
      errors: ["DATABASE_URL is required in production"],
    });
    const result = parseServerSettings({ NODE_ENV: "production", DATABASE_URL: "postgresql://db/ostra" });
    expect(result.ok && result.settings.dataDir).toBe("/var/lib/ostra");
  });

  it("reads booleans, ports and URLs, and names a bad one without its value", () => {
    const result = parseServerSettings({ OSTRA_CATALOG_FETCH: "off", OSTRA_CORE_PORT: "9000", OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE: "yes" });
    expect(result.ok && [result.settings.catalogFetch, result.settings.corePort, result.settings.modelEndpointAllowPrivate]).toEqual([
      false,
      9000,
      true,
    ]);
    const bad = parseServerSettings({ BETTER_AUTH_SECRET: "too-short-secret-value", OSTRA_WEB_PORT: "http" });
    expect(bad.ok).toBe(false);
    const errors = bad.ok ? "" : bad.errors.join("\n");
    expect(errors).toContain("BETTER_AUTH_SECRET");
    expect(errors).toContain("OSTRA_WEB_PORT");
    expect(errors).not.toContain("too-short-secret-value");
  });
});

describe("the retired open sign-up settings (removed 2026-11-19)", () => {
  const retired = { OSTRA_OPEN_SIGNUP_ACCOUNTS: "true", OSTRA_OPEN_SIGNUP_ORGANIZATIONS: "yes" } as const;

  it("F-002/c3: an install upgraded with OSTRA_OPEN_SIGNUP_* still set starts, and the settings it gets are the defaults: nothing opens sign-up", () => {
    const fresh = parseServerSettings({});
    expect(fresh.ok).toBe(true);
    // Whatever an old env file says, also a value no boolean takes, the server starts.
    for (const value of ["true", "1", "on", "false", "not-a-flag"]) {
      const upgraded = parseServerSettings({ OSTRA_OPEN_SIGNUP_ACCOUNTS: value, OSTRA_OPEN_SIGNUP_ORGANIZATIONS: value });
      expect(upgraded.ok, value).toBe(true);
      if (!upgraded.ok || !fresh.ok) {
        return;
      }
      expect(upgraded.settings.ignoredSettings).toEqual(["OSTRA_OPEN_SIGNUP_ACCOUNTS", "OSTRA_OPEN_SIGNUP_ORGANIZATIONS"]);
      // Apart from naming them, the settings are a fresh install's, and none of them is about sign-up.
      expect({ ...upgraded.settings, ignoredSettings: [] }).toEqual(fresh.settings);
      expect(Object.keys(upgraded.settings).filter((key) => /sign-?up/i.test(key))).toEqual([]);
    }
    // Empty is unset, as for every other setting.
    const empty = parseServerSettings({ OSTRA_OPEN_SIGNUP_ACCOUNTS: "" });
    expect(empty.ok && empty.settings.ignoredSettings).toEqual([]);
  });

  it("still refuses a misspelt name, and doesn't offer a retired one among the known", () => {
    const typo = parseServerSettings({ OSTRA_OPEN_SIGNUP_ACCOUNT: "true" });
    expect(typo.ok).toBe(false);
    const errors = typo.ok ? "" : typo.errors.join("\n");
    expect(errors).toContain("unknown setting OSTRA_OPEN_SIGNUP_ACCOUNT;");
    expect(errors).not.toContain("OSTRA_OPEN_SIGNUP_ACCOUNTS");
  });

  it("logs one warning per retired setting still set, with its name, when it went and why, never its value", () => {
    const records: LogRecord[] = [];
    const logger = createLogger((record) => {
      records.push(record);
    });
    const parsed = parseServerSettings({ ...retired, OSTRA_OPEN_SIGNUP_ACCOUNTS: "on-for-strangers" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    warnIgnoredSettings(logger, parsed.settings);
    expect(records).toEqual([
      {
        level: "warn",
        message: "settings.retired_ignored",
        fields: { setting: "OSTRA_OPEN_SIGNUP_ACCOUNTS", removedOn: "2026-11-19", reason: retiredSettingFields.OSTRA_OPEN_SIGNUP_ACCOUNTS.reason },
      },
      {
        level: "warn",
        message: "settings.retired_ignored",
        fields: {
          setting: "OSTRA_OPEN_SIGNUP_ORGANIZATIONS",
          removedOn: "2026-11-19",
          reason: retiredSettingFields.OSTRA_OPEN_SIGNUP_ORGANIZATIONS.reason,
        },
      },
    ]);
    expect(retiredSettingFields.OSTRA_OPEN_SIGNUP_ACCOUNTS.reason).toContain("sign-up is closed");
    expect(JSON.stringify(records)).not.toContain("on-for-strangers");

    // An install that sets neither hears nothing.
    const quiet: LogRecord[] = [];
    const fresh = parseServerSettings({});
    if (fresh.ok) {
      warnIgnoredSettings(
        createLogger((record) => {
          quiet.push(record);
        }),
        fresh.settings,
      );
    }
    expect(quiet).toEqual([]);
  });
});

describe("the first admin's settings (F-001)", () => {
  it("default to demo@demo.com, demo, the default password and Demo", () => {
    const result = parseServerSettings({});
    expect(result.ok && result.settings.firstAdmin).toEqual({ email: "demo@demo.com", username: "demo", password: null, organizationName: "Demo" });
    expect(result.ok && result.settings.allowDefaultPassword).toBe(false);
  });

  it("take each variable over its default", () => {
    const result = parseServerSettings({
      OSTRA_ADMIN_EMAIL: "Ada@Example.com",
      OSTRA_ADMIN_USERNAME: "ada",
      OSTRA_ADMIN_PASSWORD: "a-long-enough-password",
      OSTRA_ORGANIZATION_NAME: "  Calculator Co  ",
      OSTRA_ALLOW_DEFAULT_PASSWORD: "true",
    });
    expect(result.ok && result.settings.firstAdmin).toEqual({
      email: "ada@example.com",
      username: "ada",
      password: "a-long-enough-password",
      organizationName: "Calculator Co",
    });
    expect(result.ok && result.settings.allowDefaultPassword).toBe(true);
  });

  it("refuse a bad email, username or short password, naming the variable but never the value", () => {
    for (const [name, value] of [
      ["OSTRA_ADMIN_EMAIL", "not-an-email"],
      ["OSTRA_ADMIN_USERNAME", "Not Valid!"],
      ["OSTRA_ADMIN_PASSWORD", "short-pass1"],
      ["OSTRA_ORGANIZATION_NAME", "   "],
    ] as const) {
      const result = parseServerSettings({ [name]: value });
      expect(result.ok, name).toBe(false);
      const errors = result.ok ? "" : result.errors.join("\n");
      expect(errors).toContain(name);
      if (value.trim() !== "") {
        expect(errors).not.toContain(value);
      }
    }
  });

  // The security review's L-9: compose.yaml publishes the panel on OSTRA_PANEL_BIND_ADDRESS, read
  // from the `.env` the server gets too, so the server must start with it set, and refuse a value
  // Docker wouldn't take.
  it("F-001: take OSTRA_PANEL_BIND_ADDRESS, the compose file's address for the panel, as an IP address only", () => {
    for (const value of ["127.0.0.1", "0.0.0.0", "192.168.1.20", "::1", "::"]) {
      expect(parseServerSettings({ OSTRA_PANEL_BIND_ADDRESS: value }).ok, value).toBe(true);
    }
    for (const value of ["localhost", "0.0.0.0:3000", "ostra.example.com"]) {
      const result = parseServerSettings({ OSTRA_PANEL_BIND_ADDRESS: value });
      expect(result.ok, value).toBe(false);
      expect(result.ok ? "" : result.errors.join("\n")).toContain("OSTRA_PANEL_BIND_ADDRESS");
    }
    expect(settingFields.OSTRA_PANEL_BIND_ADDRESS.default).toBe("127.0.0.1");
  });

  // The security review's M-2: no proxy is believed unless it's listed.
  it("take OSTRA_TRUSTED_PROXIES as IP addresses and CIDR ranges, none by default", () => {
    const none = parseServerSettings({});
    expect(none.ok && none.settings.trustedProxies).toEqual([]);
    const listed = parseServerSettings({ OSTRA_TRUSTED_PROXIES: " 10.0.0.0/8, 192.168.1.20 ,FD00::/8, ::1" });
    expect(listed.ok && listed.settings.trustedProxies).toEqual(["10.0.0.0/8", "192.168.1.20", "fd00::/8", "::1"]);
    for (const bad of ["proxy.internal", "10.0.0.0/33", "*", "10.0.0.1:443"]) {
      const result = parseServerSettings({ OSTRA_TRUSTED_PROXIES: bad });
      expect(result.ok, bad).toBe(false);
      expect(result.ok ? "" : result.errors.join("\n"), bad).toContain("OSTRA_TRUSTED_PROXIES");
    }
  });

  it("refuse the old setup token: Q117 is superseded", () => {
    expect(parseServerSettings({ OSTRA_SETUP_TOKEN: "ostra-setup-0123456789abcdef" }).ok).toBe(false);
  });
});

describe("docs/configuration.md", () => {
  const REMOVED_HEADING = "\n## Removed settings\n";
  const namesIn = (text: string): ReadonlySet<string> =>
    new Set([...text.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].flatMap((match) => (match[1] === undefined ? [] : [match[1]])));
  /** The settings' tables, then the "Removed settings" section's, which comes last. */
  const sections = async (): Promise<{ readonly read: string; readonly removed: string }> => {
    const text = (await readFile(path.join(repoRoot, "docs", "configuration.md"), "utf8")).replace(/\r\n/g, "\n");
    const at = text.indexOf(REMOVED_HEADING);
    return at === -1 ? { read: text, removed: "" } : { read: text.slice(0, at), removed: text.slice(at) };
  };
  const documented = async (): Promise<ReadonlySet<string>> => namesIn((await sections()).read);

  it("lists every retired setting under Removed settings, and nothing else there", async () => {
    expect([...namesIn((await sections()).removed)].sort()).toEqual([...retiredSettingNames].sort());
  });

  it("lists every setting the server, the runner and the dev setup know", async () => {
    const names = await documented();
    for (const name of [...settingNames, ...runnerEnvNames, ...devOnlyEnvNames]) {
      expect(names.has(name), `${name} is missing from docs/configuration.md`).toBe(true);
    }
  });

  it("lists no setting the code doesn't know", async () => {
    const known = new Set<string>([...settingNames, ...runnerEnvNames, ...devOnlyEnvNames]);
    for (const name of await documented()) {
      expect(known.has(name), `${name} is in docs/configuration.md but no schema reads it`).toBe(true);
    }
  });
});
