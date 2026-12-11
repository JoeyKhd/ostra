import path from "node:path";

import { PRIVATE_HOST_PATTERN } from "@ostra/adapter-sdk";
import type { Logger } from "@ostra/adapter-sdk";
import { devDatabaseUrl, devDataDir, devPgPort, DEV_PG_PORT_DEFAULT } from "@ostra/db/dev";
import { describeIssues, runnerEnvNames, runnerLimits } from "@ostra/protocol";
import { z } from "zod";

import { defaultFirstAdmin, organizationNameSchema, passwordSchema, usernameSchema } from "./accounts.ts";
import { PREVIEW_DOMAIN_OFF, resolvePreviewDomain } from "./previews/host.ts";

// The server's settings (ticket 08): one strict schema over the environment, with a working
// default for every setting, so a fresh install needs none (the self-hosting rule, AGENTS.md).
// `docs/configuration.md` lists every one, and a test keeps the two in step: a new setting adds
// its line there.

const DEV_ONLY = "development only";

const MiB = 1024 * 1024;

/** OSTRA_TICKET_FILES_TOTAL_MIB's ceiling (ADR 0070): a ticket's files together, a read at a time. */
const TICKET_FILES_TOTAL_MIB_MAX = 200;

/** GitHub.com's LFS storage hosts (Q119, spike 4): the default of OSTRA_GITHUB_LFS_HOSTS. */
export const GITHUB_COM_LFS_HOSTS = ["github-cloud.githubusercontent.com", "github-cloud.s3.amazonaws.com", "lfs.github.com"] as const;

/** skills.sh's search, the `skills` CLI's endpoint (ADR 0069, Q317): the default of OSTRA_SKILLS_SEARCH_URL. */
export const SKILLS_SEARCH_URL = "https://skills.sh/api/search";

/** The published docs site (ADR 0063, ticket 21's `siteUrl`): the default of OSTRA_DOCS_URL. */
export const DOCS_SITE_URL = "https://joeykhd.github.io/ostra/";

const lfsHostPattern =/^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Every setting's variable. `settingFields` must hold exactly these: the compiler refuses a missing or an extra one. */
export const settingNames = [
  "NODE_ENV",
  "DATABASE_URL",
  "OSTRA_WEB_PORT",
  "OSTRA_CORE_PORT",
  "OSTRA_PUBLIC_URL",
  // The pre-launch security review's M-2: whose X-Forwarded-For the panel believes.
  "OSTRA_TRUSTED_PROXIES",
  "OSTRA_CORE_PUBLIC_URL",
  "OSTRA_CORE_INTERNAL_URL",
  "OSTRA_GITHUB_API_URL",
  "OSTRA_GITHUB_LFS_HOSTS",
  "OSTRA_LINEAR_API_URL",
  // Milestone 11 (spec section 5.5): Jira Cloud's gateway and sites, or the fake Jira in tests.
  "OSTRA_JIRA_API_URL",
  "OSTRA_DATA_DIR",
  "OSTRA_SECRETS_KEY",
  "OSTRA_RUNNER_TOKEN_KEY",
  "OSTRA_CATALOG_FETCH",
  "OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE",
  "BETTER_AUTH_SECRET",
  "OSTRA_ADMIN_EMAIL",
  "OSTRA_ADMIN_USERNAME",
  "OSTRA_ADMIN_PASSWORD",
  "OSTRA_ORGANIZATION_NAME",
  "OSTRA_ALLOW_DEFAULT_PASSWORD",
  // The security review's L-9: read by the compose file from the same `.env`, so the server knows it.
  "OSTRA_PANEL_BIND_ADDRESS",
  "OSTRA_DEV_PG_PORT",
  // ---- milestone 2 (spec section 5.4) ----
  "OSTRA_BOX_IDLE_MINUTES",
  "OSTRA_SESSION_MAX_MINUTES",
  "OSTRA_SESSION_STALL_MINUTES",
  "OSTRA_TASK_SPEND_CAP_USD",
  "OSTRA_TASK_TOKEN_CAP",
  "OSTRA_TRACKER_POLL_SECONDS",
  "OSTRA_RECONCILE_MINUTES",
  "OSTRA_WEBHOOK_INSERT_DEADLINE_MS",
  "OSTRA_BOX_RELEASE_IDLE_DAYS",
  "OSTRA_RETENTION_DAYS",
  "OSTRA_BLOB_STORE",
  "OSTRA_BLOB_MAX_MIB",
  "OSTRA_S3_ENDPOINT",
  "OSTRA_S3_BUCKET",
  "OSTRA_S3_REGION",
  "OSTRA_S3_ACCESS_KEY_ID",
  "OSTRA_S3_SECRET_ACCESS_KEY",
  // ---- milestone 3 (spec section 5.4) ----
  "OSTRA_EMAIL_PROVIDER",
  "OSTRA_EMAIL_FROM",
  "OSTRA_EMAIL_FROM_NAME",
  "OSTRA_RESEND_API_KEY",
  "OSTRA_RESEND_API_URL",
  "OSTRA_SMTP_HOST",
  "OSTRA_SMTP_PORT",
  "OSTRA_SMTP_SECURE",
  "OSTRA_SMTP_USER",
  "OSTRA_SMTP_PASSWORD",
  "OSTRA_EMAIL_DELAY_SECONDS",
  "OSTRA_TRACKER_NOTIFY_COALESCE_MINUTES",
  "OSTRA_CHECK_TIMEOUT_SECONDS",
  "OSTRA_CHECKS_TOTAL_MINUTES",
  "OSTRA_CLI_SESSION_DAYS",
  "OSTRA_SNAPSHOT_NIGHTLY_HOUR",
  "OSTRA_DIFF_MAX_FILES",
  "OSTRA_DIFF_MAX_PATCH_KIB",
  // Milestone 4.
  "OSTRA_INVITATION_DAYS",
  "OSTRA_RESET_LINK_HOURS",
  "OSTRA_BUDGET_WARN_PERCENT",
  "OSTRA_INSIGHTS_INTERVAL_MINUTES",
  "OSTRA_MEMORY_INDEX_MAX_NOTES",
  "OSTRA_MEMORY_INDEX_MAX_KIB",
  "OSTRA_MEMORY_ALWAYS_MAX_KIB",
  "OSTRA_MEMORY_PROPOSALS_PER_TASK",
  "OSTRA_PROJECT_MAX_REPOS",
  "OSTRA_SEARCH_ENTRY_MAX_KIB",
  // Milestone 5 (spec section 5.4).
  "OSTRA_JOIN_TOKEN_DAYS",
  "OSTRA_BOOTSTRAP_JOIN_TOKEN",
  "OSTRA_PERSONAL_RUNNER_CAPACITY",
  "OSTRA_QUEUE_SWEEP_SECONDS",
  "OSTRA_DEV_HOST_POOL_SAME_USER",
  // The pre-launch security review (M-4): the snapshot registry's check on a private network.
  "OSTRA_REGISTRY_PRIVATE_HOSTS",
  // Milestone 7 (spec section 5.4).
  "OSTRA_DOCS_URL",
  // Milestone 6 (spec section 5.4).
  "OSTRA_SCHEDULE_MIN_INTERVAL_MINUTES",
  "OSTRA_SCHEDULE_MISSED_HOURS",
  "OSTRA_INTAKE_STARTS_PER_HOUR",
  "OSTRA_WEBHOOK_STARTS_PER_HOUR",
  "OSTRA_WEBHOOK_REQUESTS_PER_MINUTE",
  "OSTRA_WEBHOOK_BODY_MAX_KIB",
  "OSTRA_BULK_START_MAX",
  "OSTRA_SUB_ISSUES_MAX",
  "OSTRA_SUB_ISSUES_DEPTH",
  "OSTRA_LINEAR_HEARTBEAT_MINUTES",
  "OSTRA_LINEAR_HEARTBEAT_KIND",
  "OSTRA_CI_NONE_SECONDS",
  "OSTRA_CI_WAIT_MINUTES",
  "OSTRA_CI_LOG_TAIL_KIB",
  "OSTRA_CI_LOG_CHECKS",
  "OSTRA_CI_ROUNDS",
  "OSTRA_REVIEW_ROUNDS",
  "OSTRA_AUTOMATIC_TURNS",
  "OSTRA_REVIEW_FINDINGS_MAX",
  "OSTRA_DRAFT_IMAGES_MAX",
  // Milestone 8 (spec section 5.4, ADR 0069): the library.
  "OSTRA_LIBRARY_UPDATE_HOURS",
  "OSTRA_MARKETPLACE_SEARCH",
  "OSTRA_SKILLS_SEARCH_URL",
  // The pre-launch security review (L-7): the library's sources on a private network.
  "OSTRA_LIBRARY_PRIVATE_HOSTS",
  // Milestone 8 (spec section 5.4, ADR 0068): previews.
  "OSTRA_PREVIEW_DOMAIN",
  "OSTRA_PREVIEW_WARM_MINUTES",
  "OSTRA_PREVIEW_LINK_MAX_DAYS",
  "OSTRA_CORE_REPLICA_URL",
  // Milestone 9 (spec section 5.6, ADR 0070): files for the agent.
  "OSTRA_MESSAGE_FILES_MAX",
  "OSTRA_MESSAGE_FILE_MAX_MIB",
  "OSTRA_MESSAGE_FILES_TOTAL_MIB",
  "OSTRA_TICKET_FILES_MAX",
  "OSTRA_TICKET_FILE_MAX_MIB",
  "OSTRA_TICKET_FILES_TOTAL_MIB",
  "OSTRA_FILE_TEXT_EXTRACTION",
  // Milestone 15 (spec section 5.7, ADR 0078): talking to ostra in Slack.
  "OSTRA_SLACK_API_URL",
  "OSTRA_SLACK_TOKEN_REFRESH_MINUTES",
  "OSTRA_SLACK_SOCKET_MAX_PER_REPLICA",
  // Milestone 16 (spec section 5.8, ADR 0079): connectors gallery, linked docs and Notion/Google test overrides.
  "OSTRA_LINKED_DOCS_MAX",
  "OSTRA_LINKED_DOCS_MAX_KIB",
  "OSTRA_NOTION_API_URL",
  "OSTRA_GOOGLE_API_URL",
  // Milestone 17 (spec section 5.7, ADR 0080): Google Meet meeting notes polling interval.
  "OSTRA_MEETINGS_POLL_MINUTES",
] as const;

export type SettingName = (typeof settingNames)[number];

/** Every setting: its variable, its default as the docs write it, and what it does. */
export const settingFields = {
  NODE_ENV: {
    default: "development",
    description: "development, production or test. Production requires DATABASE_URL.",
  },
  DATABASE_URL: {
    default: "the dev database (development); required in production",
    description: "The Postgres server ostra keeps everything in. Unset in development: the embedded one `pnpm db:dev` starts.",
  },
  OSTRA_WEB_PORT: { default: "3000", description: "The port the panel (apps/web) listens on." },
  OSTRA_CORE_PORT: { default: "8787", description: "The port core (apps/core) listens on: runners connect here." },
  OSTRA_PUBLIC_URL: {
    default: "http://localhost:3000",
    description: "The panel's address as browsers reach it. Runners are sent here to approve a device code.",
  },
  OSTRA_TRUSTED_PROXIES: {
    default: "none: the address that connects to the panel is the client's",
    description:
      "The reverse proxies in front of the panel whose X-Forwarded-For it believes: comma-separated IP addresses or CIDR ranges, such as 10.0.0.0/8 or the ingress's address. The panel's rate limits, sign-in's included, count each client by its address: the connection's own, or, when that connection comes from a listed proxy, the address the proxy appended to X-Forwarded-For (the nearest one that isn't a listed proxy). Unset, the header is ignored, so a client can't name a fresh address on each try. Behind a proxy, list it, or every client shares the proxy's address and its limits.",
  },
  OSTRA_CORE_PUBLIC_URL: {
    default: "http://localhost:8787",
    description: "Core's address as runners and webhooks reach it.",
  },
  OSTRA_CORE_INTERNAL_URL: {
    default: "http://127.0.0.1:<OSTRA_CORE_PORT>",
    description: "Core's address as the panel reaches it, to hand it the files a member uploads (a skill's files) and to read the blobs a member downloads (a check's output, a screenshot, a library file), from whichever blob store keeps them. Set it only when the panel and core run apart.",
  },
  OSTRA_GITHUB_API_URL: {
    default: "https://api.github.com",
    description: "The GitHub REST API the panel and core talk to: a GitHub Enterprise Server's, or a fake GitHub in tests.",
  },
  OSTRA_LINEAR_API_URL: {
    default: "https://api.linear.app/graphql",
    description: "Linear's GraphQL API the panel and core read and write tickets through: a fake Linear in tests, whose origin then serves Connect Linear's new-app form, consent and token endpoints too.",
  },
  OSTRA_JIRA_API_URL: {
    default: "unset: Jira's own (https://api.atlassian.com, and each site's https://<site>.atlassian.net)",
    description:
      "Where the panel and core reach Jira Cloud: unset, Atlassian's gateway for every call and each site's own address for step 1's lookup. Set it only to a fake Jira in tests: the gateway and the site lookup then both go to it.",
  },
  OSTRA_GITHUB_LFS_HOSTS: {
    default: GITHUB_COM_LFS_HOSTS.join(","),
    description:
      "The hosts a task's git proxy may send Git LFS uploads and downloads to, besides the code host's own address: comma-separated host names, `*.` for a subdomain. A GitHub Enterprise Server install lists its own storage host.",
  },
  OSTRA_DATA_DIR: {
    default: ".ostra-dev/server (development), /var/lib/ostra (production)",
    description: "Where the server keeps its generated keys. Back it up: it holds the secrets key when OSTRA_SECRETS_KEY is unset.",
  },
  OSTRA_SECRETS_KEY: {
    default: "generated on first start, kept in OSTRA_DATA_DIR",
    description:
      "The key the built-in secret store encrypts with (32 bytes, base64). Back it up: without it, stored secrets can't be read. A key that can't read the database's secrets stops the server at start.",
  },
  OSTRA_RUNNER_TOKEN_KEY: {
    default: "generated on first start, kept in OSTRA_DATA_DIR",
    description:
      "The key core signs runners' access tokens and tasks' MCP tokens with (32 bytes, base64 or 64 hex characters). Set the same one on every core replica that doesn't share the data folder. Changing it makes every runner get a new token.",
  },
  OSTRA_CATALOG_FETCH: {
    default: "true",
    description: "Fetch the models.dev catalog daily. false: use the copy bundled with ostra only.",
  },
  OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE: {
    default: "false",
    description:
      "Let a model provider's base URL point at a private, loopback or link-local address, such as a model server on your own network. Off: those addresses and cloud metadata hosts are refused.",
  },
  BETTER_AUTH_SECRET: {
    default: "generated on first start, kept in OSTRA_DATA_DIR",
    description: "Signs sessions and tokens (at least 32 characters). Changing it signs everyone out.",
  },
  OSTRA_ADMIN_EMAIL: {
    default: defaultFirstAdmin.email,
    description: "The first admin's email. Read once: when the server starts with no account, it creates the first admin and the first organization (F-001).",
  },
  OSTRA_ADMIN_USERNAME: {
    default: defaultFirstAdmin.username,
    description: "The first admin's username (lowercase letters, digits and inner hyphens). Read once, like OSTRA_ADMIN_EMAIL.",
  },
  OSTRA_ADMIN_PASSWORD: {
    default: defaultFirstAdmin.password,
    description: "The first admin's password, 12 characters or more. Unset: the default password, which the admin must change at the first sign-in. Read once, like OSTRA_ADMIN_EMAIL.",
  },
  OSTRA_ORGANIZATION_NAME: {
    default: defaultFirstAdmin.organizationName,
    description: "The first organization's name. Read once, like OSTRA_ADMIN_EMAIL.",
  },
  OSTRA_ALLOW_DEFAULT_PASSWORD: {
    default: "false",
    description: "Let the seeded admin keep the default password (for demos): no forced change at sign-in, but the panel's warning stays until it changes.",
  },
  OSTRA_PANEL_BIND_ADDRESS: {
    default: "127.0.0.1",
    description:
      "Docker Compose only: the host address compose.yaml publishes the panel's port 3000 on. 127.0.0.1 keeps it on this machine; 0.0.0.0 serves it on every address, once the default password is changed. The server checks its form and doesn't otherwise read it.",
  },
  OSTRA_DEV_PG_PORT: {
    default: String(DEV_PG_PORT_DEFAULT),
    description: `The embedded dev database's port (${DEV_ONLY}).`,
  },
  OSTRA_BOX_IDLE_MINUTES: {
    default: "15",
    description: "After this many minutes with no turn, a box stops its agent and its session ends (F-096). The next message reopens the task.",
  },
  OSTRA_SESSION_MAX_MINUTES: {
    default: "120",
    description: "A session's longest life: past it, core stops the session and the task needs you (runaway protection, F-068).",
  },
  OSTRA_SESSION_STALL_MINUTES: {
    default: "10",
    description: "This long with no agent event, and core stops the session as stalled (F-068).",
  },
  OSTRA_TASK_SPEND_CAP_USD: {
    default: "25",
    description: "A task's spend cap in US dollars, on the four token kinds at the model's prices (F-068). At the cap the session stops and the task needs you. At most 2000.",
  },
  OSTRA_TASK_TOKEN_CAP: {
    default: "10000000",
    description: "A task's cap in tokens, used instead of the dollar cap when the model has no known price.",
  },
  OSTRA_TRACKER_POLL_SECONDS: {
    default: "60",
    description: "How often a board is polled when its tracker can't reach ostra's webhooks (F-042).",
  },
  OSTRA_RECONCILE_MINUTES: {
    default: "5",
    description: "How often core checks GitHub for what a missed webhook would have brought: PR states, comments, reviews and reopens (F-044).",
  },
  OSTRA_WEBHOOK_INSERT_DEADLINE_MS: {
    default: "2000",
    description: "How long saving a webhook may take before core answers 503, so the sender retries (spec section 4).",
  },
  OSTRA_BOX_RELEASE_IDLE_DAYS: {
    default: "14",
    description: "A stopped box is released after this many idle days, and its task's hidden ref deleted (F-079).",
  },
  OSTRA_RETENTION_DAYS: {
    default: "unset: keep while the task exists",
    description: "Delete a finished task's histories, archives and blobs this many days after it ends (F-079). A retention an admin saves in the panel wins over it.",
  },
  OSTRA_BLOB_STORE: {
    default: "postgres",
    description: "Where blobs (session archives, a ticket's images and files, message files and the text extracted from them) are kept: postgres, in the database's own tables, or s3, any S3-compatible store (F-114).",
  },
  OSTRA_BLOB_MAX_MIB: {
    default: "64",
    description: "The largest blob, in MiB, and so the largest session archive; over it, the next reopen uses the rebuild template. At most 64.",
  },
  OSTRA_S3_ENDPOINT: {
    default: "unset: AWS S3",
    description: "The S3-compatible store's endpoint, such as a MinIO, Garage or R2 URL. Set, the bucket is addressed by path. Read only with OSTRA_BLOB_STORE=s3.",
  },
  OSTRA_S3_BUCKET: {
    default: "unset; required with OSTRA_BLOB_STORE=s3",
    description: "The bucket blobs are kept in. Read only with OSTRA_BLOB_STORE=s3.",
  },
  OSTRA_S3_REGION: {
    default: "unset: us-east-1",
    description: "The store's region, which AWS S3 needs and most other stores ignore. Read only with OSTRA_BLOB_STORE=s3.",
  },
  OSTRA_S3_ACCESS_KEY_ID: {
    default: "unset; required with OSTRA_BLOB_STORE=s3",
    description: "The access key's ID. Read only with OSTRA_BLOB_STORE=s3.",
  },
  OSTRA_S3_SECRET_ACCESS_KEY: {
    default: "unset; required with OSTRA_BLOB_STORE=s3",
    description: "The access key's secret. Never logged. Read only with OSTRA_BLOB_STORE=s3.",
  },
  // ---- milestone 3 ----
  OSTRA_EMAIL_PROVIDER: {
    default: "unset: the panel decides, and mail is off until an admin sets it",
    description: "The install's email (F-115): resend, smtp or off. Set, it locks the panel's email settings to it; unset, an instance admin chooses in the panel, and mail stays off until they do. Everything else works without email.",
  },
  OSTRA_EMAIL_FROM: {
    default: "unset; required with OSTRA_EMAIL_PROVIDER=resend or smtp",
    description: "The address mail comes from, such as ostra@example.com. Its domain must be one the provider sends for.",
  },
  OSTRA_EMAIL_FROM_NAME: {
    default: "ostra",
    description: "The name mail comes from.",
  },
  OSTRA_RESEND_API_KEY: {
    default: "unset; required with OSTRA_EMAIL_PROVIDER=resend",
    description: "Resend's API key. Never logged. Read only when the provider is resend.",
  },
  OSTRA_RESEND_API_URL: {
    default: "https://api.resend.com",
    description: "Resend's API the panel and core send mail through: a fake Resend in tests.",
  },
  OSTRA_SMTP_HOST: {
    default: "unset; required with OSTRA_EMAIL_PROVIDER=smtp",
    description: "The SMTP server's host. Read only when the provider is smtp.",
  },
  OSTRA_SMTP_PORT: {
    default: "587",
    description: "The SMTP server's port. Read only when the provider is smtp.",
  },
  OSTRA_SMTP_SECURE: {
    default: "starttls",
    description: "How SMTP is secured: starttls (upgrade a plain connection, port 587), tls (TLS from the start, port 465) or none (a local relay only). Read only when the provider is smtp.",
  },
  OSTRA_SMTP_USER: {
    default: "unset: no sign-in",
    description: "The SMTP user, when the server wants a sign-in. Read only when the provider is smtp.",
  },
  OSTRA_SMTP_PASSWORD: {
    default: "unset",
    description: "The SMTP user's password. Never logged. Read only when the provider is smtp.",
  },
  OSTRA_EMAIL_DELAY_SECONDS: {
    default: "120",
    description: "How long a needs-you mail waits after its moment. It isn't sent if the member read it in the panel meanwhile, or the item closed (ADR 0050).",
  },
  OSTRA_TRACKER_NOTIFY_COALESCE_MINUTES: {
    default: "10",
    description: "Within this many minutes of a task's last notification comment on its ticket, a later moment edits that comment instead of posting a new one (ADR 0050).",
  },
  OSTRA_CHECK_TIMEOUT_SECONDS: {
    default: "600",
    description: "A check's timeout, unless the check sets its own (F-054). At most 3600.",
  },
  OSTRA_CHECKS_TOTAL_MINUTES: {
    default: "30",
    description: "All of a turn's checks together; past it, the rest are timed out (F-054).",
  },
  OSTRA_CLI_SESSION_DAYS: {
    default: "30",
    description: "How long an ostra login session lasts (F-103). A member can revoke one sooner in Account.",
  },
  OSTRA_SNAPSHOT_NIGHTLY_HOUR: {
    default: "3",
    description: "The hour, in UTC (0 to 23), at which projects whose default branch moved get a fresh snapshot (F-051).",
  },
  OSTRA_DIFF_MAX_FILES: {
    default: "300",
    description: "Past this many changed files, the Changes tab links to the code host instead of drawing the diff (F-027).",
  },
  OSTRA_DIFF_MAX_PATCH_KIB: {
    default: "1024",
    description: "A file whose diff is over this many KiB shows \"Too large to show here\", with a link to the code host (F-027).",
  },
  OSTRA_INVITATION_DAYS: {
    default: "7",
    description: "How many days an invitation's link works (F-002). It works once.",
  },
  OSTRA_RESET_LINK_HOURS: {
    default: "24",
    description: "How many hours a password reset link works (F-002). It works once.",
  },
  OSTRA_BUDGET_WARN_PERCENT: {
    default: "80",
    description: "At this share of a monthly budget, its admins are told once, in the panel and by mail (F-037). At 100% new tasks and turns wait.",
  },
  OSTRA_INSIGHTS_INTERVAL_MINUTES: {
    default: "5",
    description: "How often Insights are recomputed (F-108). The page says when they were.",
  },
  OSTRA_MEMORY_INDEX_MAX_NOTES: {
    default: "100",
    description: "The most notes the memory index an agent starts with lists (F-110). The rest are found with search.",
  },
  OSTRA_MEMORY_INDEX_MAX_KIB: {
    default: "8",
    description: "The memory index's size, in KiB (F-110).",
  },
  OSTRA_MEMORY_ALWAYS_MAX_KIB: {
    default: "8",
    description: "The \"always\" notes' size together, in KiB (F-110). An \"always\" note past it is listed in the index instead.",
  },
  OSTRA_MEMORY_PROPOSALS_PER_TASK: {
    default: "20",
    description: "The most memory notes one task's agent may propose (F-111).",
  },
  OSTRA_PROJECT_MAX_REPOS: {
    default: "10",
    description: "The most repos one project holds (F-098). Every task checks them all out side by side.",
  },
  OSTRA_SEARCH_ENTRY_MAX_KIB: {
    default: "8",
    description: "The most text, in KiB, search keeps of one message, tool input or PR (F-080). Longer text is cut.",
  },
  OSTRA_JOIN_TOKEN_DAYS: {
    default: "30",
    description: "A new join token's lifetime in days, for a pool that names none (F-091). 0: tokens never expire.",
  },
  OSTRA_BOOTSTRAP_JOIN_TOKEN: {
    default: "true",
    description:
      "Make the bootstrap join token at first start: one token for the default pool, written to OSTRA_DATA_DIR for the compose file's pool runner (F-013). Made once; one an admin revokes stays revoked. false: make none (the Helm chart sets it).",
  },
  OSTRA_PERSONAL_RUNNER_CAPACITY: {
    default: "2",
    description: "How many tasks a personal runner runs at once, unless its member sets another number on the runner (F-014, F-067).",
  },
  OSTRA_QUEUE_SWEEP_SECONDS: {
    default: "5",
    description: "How often each pool's queue is swept for tasks that now fit, besides the admission every change of room starts (F-067).",
  },
  OSTRA_DEV_HOST_POOL_SAME_USER: {
    default: "false",
    description: "Development and tests only: lets a host pool runner run the agent as its own OS user, labelled \"not isolated, same user (development only)\". Refused as true unless NODE_ENV is development or test.",
  },
  OSTRA_SCHEDULE_MIN_INTERVAL_MINUTES: {
    default: "60",
    description: "The fewest minutes between two occurrences of a schedule (F-106). A schedule that fires more often is refused when it's saved, and one saved under a lower value fires at most once in that many minutes, checked at each tick.",
  },
  OSTRA_SCHEDULE_MISSED_HOURS: {
    default: "6",
    description: "How late an occurrence may be and still fire, after the install was down (F-106). Only the latest due one fires; older ones are skipped and audited.",
  },
  OSTRA_INTAKE_STARTS_PER_HOUR: {
    default: "20",
    description: "The most tasks one intake rule starts in an hour (F-011). The next match pauses the rule and tells the project's admins.",
  },
  OSTRA_WEBHOOK_STARTS_PER_HOUR: {
    default: "20",
    description: "The most tasks one webhook automation starts in an hour (F-139). The next request is answered 429, pauses the automation and tells the project's admins.",
  },
  OSTRA_WEBHOOK_REQUESTS_PER_MINUTE: {
    default: "60",
    description: "The most requests one webhook automation takes in a minute (F-139). More are answered 429 with Retry-After, and leave nothing in its history.",
  },
  OSTRA_WEBHOOK_BODY_MAX_KIB: {
    default: "64",
    description: "The largest body a webhook automation's request may have, in KiB (F-139). A larger one is answered 413 and stores nothing.",
  },
  OSTRA_BULK_START_MAX: {
    default: "50",
    description: "The most tickets a member starts at once, from the Inbox or a dry run's \"Start all\" (F-107).",
  },
  OSTRA_SUB_ISSUES_MAX: {
    default: "50",
    description: "The most sub-issues one start on a parent ticket runs (F-077). More than that starts nothing, and the member is told.",
  },
  OSTRA_SUB_ISSUES_DEPTH: {
    default: "3",
    description: "How many levels of sub-issues below a parent a start reaches (F-077).",
  },
  OSTRA_LINEAR_HEARTBEAT_MINUTES: {
    default: "20",
    description: "How long a Linear agent session may go without a post before ostra posts a heartbeat, so it doesn't look stale (F-012).",
  },
  OSTRA_LINEAR_HEARTBEAT_KIND: {
    default: "ephemeral",
    description: "The heartbeat's kind: `ephemeral` (it replaces itself) or `thought` (it stays in the session).",
  },
  OSTRA_CI_NONE_SECONDS: {
    default: "120",
    description: "How long after a push ostra waits for any check before it decides the repo has no CI (F-035).",
  },
  OSTRA_CI_WAIT_MINUTES: {
    default: "60",
    description: "How long CI may stay pending before the AI review starts anyway, with no fixing round (F-035).",
  },
  OSTRA_CI_LOG_TAIL_KIB: {
    default: "64",
    description: "The most of each failing check's log, in KiB, that reaches the agent as a file (F-035). The tail is kept.",
  },
  OSTRA_CI_LOG_CHECKS: {
    default: "5",
    description: "The most failing checks whose logs reach the agent in one CI round (F-035).",
  },
  OSTRA_CI_ROUNDS: {
    default: "2",
    description: "The most CI rounds a task gets before a person acts (F-035).",
  },
  OSTRA_REVIEW_ROUNDS: {
    default: "2",
    description: "The most findings rounds a task gets before a person acts (F-101).",
  },
  OSTRA_AUTOMATIC_TURNS: {
    default: "4",
    description: "The most automatic turns, CI and findings rounds together, a task gets before a person acts (F-101).",
  },
  OSTRA_REVIEW_FINDINGS_MAX: {
    default: "30",
    description: "The most findings one AI review hands in (F-100).",
  },
  OSTRA_DRAFT_IMAGES_MAX: {
    default: "10",
    description: "The most images a refine draft holds, 10 MiB each (F-099).",
  },
  OSTRA_LIBRARY_UPDATE_HOURS: {
    default: "24",
    description: "How often, in hours, ostra checks each library item's source for a newer pin (F-145). An update waits for an organization admin, with its diff. An organization with no items makes no call.",
  },
  OSTRA_MARKETPLACE_SEARCH: {
    default: "true",
    description: "Whether the library's search of skills.sh and the organization's MCP registries (F-146) may run on this install. It's on in each organization until an organization admin turns it off (since 2026-12-10). false keeps it off on the whole install, whatever an organization chose; installing by reference still works.",
  },
  OSTRA_PREVIEW_DOMAIN: {
    default: "preview.localhost when OSTRA_PUBLIC_URL and OSTRA_CORE_PUBLIC_URL are both on this machine (localhost, 127.0.0.1, ::1); otherwise none: no native preview",
    description:
      "The domain a task's app is served on in the member's own browser, one host per port, such as previews.example.com (F-144). Optional: unset, the browser view, ostra preview and screenshots still work. Set, it needs a wildcard DNS record and a wildcard certificate for *.<domain> pointing at core, and previews serve on <port>-<previewId>.<domain> on OSTRA_CORE_PUBLIC_URL's scheme and port (https for a real domain). A registrable domain of its own is safest; a subdomain of the panel's works, with the panel's cookies kept host-only. Neither the panel's nor core's own host may be under it. Unset on a one-machine install, it's preview.localhost, which needs no record and no certificate, and core checks it at start; off turns it off.",
  },
  OSTRA_PREVIEW_WARM_MINUTES: {
    default: "60",
    description:
      "How long, in minutes after its last turn ended or its app started, a box stays running while someone watches one of its previews (F-141). Past it, the box idles out as OSTRA_BOX_IDLE_MINUTES says, watched or not. The app's own sockets never count as watching.",
  },
  OSTRA_MESSAGE_FILES_MAX: {
    default: "10",
    description:
      "The most files one message carries, in the new-task box and every message after it (F-148), at most 20. The box refuses one more as it arrives; the server leaves out what's over at send, with a note in the thread. It also caps a member's unsent uploads: twice this value per member and project, and the next upload is refused until they send or remove some.",
  },
  OSTRA_MESSAGE_FILE_MAX_MIB: {
    default: "10",
    description: "The largest file a message carries, in MiB (F-148), at most 25, and never more than OSTRA_BLOB_MAX_MIB. A bigger one is refused in the box and left out at send, with a note.",
  },
  OSTRA_MESSAGE_FILES_TOTAL_MIB: {
    default: "25",
    description: "The most MiB one message's files carry together (F-148), at most 64. A file past it is left out with a note.",
  },
  OSTRA_TICKET_FILES_MAX: {
    default: "20",
    description:
      "The most files ostra fetches from a ticket for one read of it, its start's or a later one's (F-149), at most 50. The rest are named in the prompt and the thread as left out; 0 fetches none.",
  },
  OSTRA_TICKET_FILE_MAX_MIB: {
    default: "10",
    description: "The largest file ostra fetches from a ticket, in MiB (F-149), at most 25, and never more than OSTRA_BLOB_MAX_MIB. A bigger one is left out with a note.",
  },
  OSTRA_TICKET_FILES_TOTAL_MIB: {
    default: "50",
    description: "The most MiB of a ticket's files one read of it fetches together (F-149), at most 200. A file past it is left out with a note.",
  },
  OSTRA_FILE_TEXT_EXTRACTION: {
    default: "true",
    description:
      "Whether core reads the text out of a .docx, .xlsx, .pptx or .pdf a member attaches or a ticket holds, and writes it beside the file for the agent (F-150). false reads none: each document goes as a file alone, marked so.",
  },
  OSTRA_LINKED_DOCS_MAX: {
    default: "3",
    description:
      "The most linked Notion pages and Google Docs pre-fetched into .ostra/docs/ per ticket or prompt (F-178). 0 fetches none; live MCP tools still work.",
  },
  OSTRA_LINKED_DOCS_MAX_KIB: {
    default: "256",
    description:
      "The largest Markdown snapshot, in KiB, pre-fetched per linked Notion page or Google Doc (F-178). Longer documents are cut with a note.",
  },
  OSTRA_NOTION_API_URL: {
    default: "unset: Notion's own (https://mcp.notion.com/mcp and https://api.notion.com)",
    description:
      "Test-only override pointing Notion MCP and Notion REST calls at a fake server. Unset in production: Notion's own endpoints.",
  },
  OSTRA_GOOGLE_API_URL: {
    default: "unset: Google's own (OAuth, Docs v1 and Drive v3)",
    description:
      "Test-only override pointing Google OAuth, Docs v1 and Drive v3 calls at a fake server. Unset in production: Google's own endpoints.",
  },
  OSTRA_PREVIEW_LINK_MAX_DAYS: {
    default: "7",
    description: "The longest an expiring preview link may last, in days (F-142). A new link lasts 24 hours unless its member picks less or more, up to this.",
  },
  OSTRA_CORE_REPLICA_URL: {
    default: "this process's first non-loopback address and OSTRA_CORE_PORT, over http",
    description:
      "This core process's address as the other core processes reach it, to forward a preview's stream to the one that holds its box's connection (F-141). Set it when the default address isn't the one the others reach; the Helm chart sets the pod's IP. A one-machine install never forwards.",
  },
  OSTRA_SKILLS_SEARCH_URL: {
    default: "https://skills.sh/api/search",
    description: "Where the library's skill search asks, from core, with the admin's words and nothing else (F-146). It's the skills CLI's search endpoint, not a documented public API: when it fails, the page says search is unavailable.",
  },
  OSTRA_REGISTRY_PRIVATE_HOSTS: {
    default: "none: the registry's check refuses every private address",
    description:
      "The hosts on your own network that core's check of the snapshot registry (F-120) may call: comma-separated host names or IP addresses (IPv6 in brackets), each with an optional :port, or * for every host. A registry, its token service or its upload address at a private, loopback, link-local or cloud metadata address is refused unless its host is listed, so an organization admin can't point core at the internal network. List an internal registry here, and its token service's host when that is another one.",
  },
  OSTRA_LIBRARY_PRIVATE_HOSTS: {
    default: "none: the library calls public addresses only",
    description:
      "The hosts on your own network the library (F-145) may call: an internal MCP server, MCP registry or skills site. Comma-separated host names or IP addresses (IPv6 in brackets), each with an optional :port, or * for every host. Any other source at a private, loopback, link-local or cloud metadata address is refused, and the library says so.",
  },
  OSTRA_DOCS_URL: {
    default: DOCS_SITE_URL,
    description: "The docs site's address, which the panel's help links point at. Set it to a copy you host yourself, such as one for your own version.",
  },
  OSTRA_SLACK_API_URL: {
    default: "https://slack.com/api",
    description: "Slack's Web API root the panel and core call (F-057, F-167). Set it only to a fake Slack in tests.",
  },
  OSTRA_SLACK_TOKEN_REFRESH_MINUTES: {
    default: "10",
    description: "How many minutes before expiry rotating Slack bot or app-level tokens refresh (F-057, ADR 0078).",
  },
  OSTRA_SLACK_SOCKET_MAX_PER_REPLICA: {
    default: "2",
    description: "The most Socket Mode WebSocket connections one core replica opens per Slack installation, staying under Slack's 10-connection cap (F-167).",
  },
  OSTRA_MEETINGS_POLL_MINUTES: {
    default: "5",
    description:
      "How often meetings.poll-sources polls linked Google Drive folders and recurring Meet spaces, in minutes (F-180, ADR 0080; minimum 1, maximum 60).",
  },
} as const satisfies Record<SettingName, { readonly default: string; readonly description: string }>;

/**
 * Settings ostra no longer reads (docs/configuration.md, "Removed settings"). An install upgraded
 * with one still in its environment starts anyway: the variable is ignored, and core and the panel
 * each log one warning for it at start (`warnIgnoredSettings`), so an old env file never stops an
 * upgrade. Unlike an unknown `OSTRA_*` name, which is refused as a typo.
 */
export const retiredSettingNames = ["OSTRA_OPEN_SIGNUP_ACCOUNTS", "OSTRA_OPEN_SIGNUP_ORGANIZATIONS"] as const;

export type RetiredSettingName = (typeof retiredSettingNames)[number];

/** When each retired setting was removed, and why: what its warning says. */
export const retiredSettingFields = {
  OSTRA_OPEN_SIGNUP_ACCOUNTS: {
    removedOn: "2026-11-19",
    reason: "ostra is self-hosted only: sign-up is closed, and accounts join by an admin's invitation (F-002). Remove the variable.",
  },
  OSTRA_OPEN_SIGNUP_ORGANIZATIONS: {
    removedOn: "2026-11-19",
    reason: "ostra is self-hosted only: only the instance admin creates organizations (ADR 0026). Remove the variable.",
  },
} as const satisfies Record<RetiredSettingName, { readonly removedOn: string; readonly reason: string }>;

/** Variables ostra's development setup reads, which the settings don't refuse (docs/development.md). */
export const devOnlyEnvNames = [
  "OSTRA_DEV_MODEL_BASE_URL",
  "OSTRA_DEV_MODEL_API_KEY",
  "OSTRA_DEV_MODEL_ID",
  "OSTRA_DEV_GITHUB_ORG",
  "OSTRA_DEV_GITHUB_REPOS",
  "OSTRA_DEV_PUBLIC_URL",
  "OSTRA_DEV_BLOCK_WEBHOOKS",
  // Milestone 5's dev tools (ticket 36): `pnpm dev`'s core replicas and the fakes' ports.
  "OSTRA_DEV_CORE_REPLICAS",
  "OSTRA_DEV_DATA_DIR",
  "OSTRA_DEV_FAKE_KUBE_PORT",
  "OSTRA_DEV_REGISTRY_PORT",
  "OSTRA_DEV_REGISTRY_AUTH",
  "OSTRA_DEV_NPM_REGISTRY_PORT",
  "OSTRA_DEV_NET_PROXIES_PORT",
  // Milestone 7 (F-083, ticket 20): the panel's pseudo-locale build, for its e2e pass.
  "OSTRA_PSEUDO_LOCALE",
] as const;

/**
 * Variables the runner sets in a task's own processes (ticket 42's containment marker): never read
 * by the server, and not refused, so an agent that runs ostra's own server in its task can start it.
 */
const taskEnvNames = ["OSTRA_TASK_UNIT"] as const;

/** Spikes' own variables (`spikes/`), which share the dev env files: never read, never refused. */
const SPIKE_PREFIX = "OSTRA_SPIKE_";

const describe = (name: SettingName): string => settingFields[name].description;

const flag = z
  .enum(["true", "false", "1", "0", "on", "off", "yes", "no"])
  .transform((value) => value === "true" || value === "1" || value === "on" || value === "yes");

/** 32 bytes from 64 hex characters or base64 (the schema checked the form). */
const decodeKey32 = (text: string): Buffer =>
  /^[0-9a-fA-F]{64}$/.test(text) ? Buffer.from(text, "hex") : Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");

const port = z.coerce.number().pipe(z.number().int().min(1).max(65_535));
const whole = (min: number, max: number) => z.coerce.number().pipe(z.number().int().min(min).max(max));
const url = z.url({ protocol: /^https?$/ });

/**
 * The proxies in front of the panel whose `X-Forwarded-For` it believes (the security review's
 * M-2): IP addresses and CIDR ranges, comma-separated. None by default: the connection's own
 * address is the client's. Exported for the panel's start, which reads it before the rest.
 */
export const trustedProxyList = z
  .string()
  .transform((text) => text.split(",").map((entry) => entry.trim().toLowerCase()).filter((entry) => entry !== ""))
  .pipe(z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()], { error: "IP addresses or CIDR ranges, comma-separated" })).max(100))
  .default([]);

/** An operator's own internal hosts a call out may reach (the security review's M-4 and L-7): `*`, or names and addresses with an optional port. */
const privateHostList = z
  .string()
  .transform((text) => text.split(",").map((host) => host.trim().toLowerCase()).filter((host) => host !== ""))
  .pipe(z.array(z.string().regex(PRIVATE_HOST_PATTERN, "host names or IP addresses (IPv6 in brackets), each with an optional :port, or *, comma-separated")).max(50))
  .default([]);

/** A preview domain: two labels or more, lower-case, no scheme, port or wildcard. `preview.localhost` is one. */
const previewDomainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const rawSettingsSchema = z.strictObject({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development").describe(describe("NODE_ENV")),
  DATABASE_URL: z.string().min(1).optional().describe(describe("DATABASE_URL")),
  OSTRA_WEB_PORT: port.default(3000).describe(describe("OSTRA_WEB_PORT")),
  OSTRA_CORE_PORT: port.default(8787).describe(describe("OSTRA_CORE_PORT")),
  OSTRA_PUBLIC_URL: url.default("http://localhost:3000").describe(describe("OSTRA_PUBLIC_URL")),
  OSTRA_TRUSTED_PROXIES: trustedProxyList.describe(describe("OSTRA_TRUSTED_PROXIES")),
  OSTRA_CORE_PUBLIC_URL: url.default("http://localhost:8787").describe(describe("OSTRA_CORE_PUBLIC_URL")),
  OSTRA_CORE_INTERNAL_URL: url.optional().describe(describe("OSTRA_CORE_INTERNAL_URL")),
  OSTRA_GITHUB_API_URL: url.default("https://api.github.com").describe(describe("OSTRA_GITHUB_API_URL")),
  OSTRA_LINEAR_API_URL: url.default("https://api.linear.app/graphql").describe(describe("OSTRA_LINEAR_API_URL")),
  OSTRA_JIRA_API_URL: url.optional().describe(describe("OSTRA_JIRA_API_URL")),
  OSTRA_GITHUB_LFS_HOSTS: z
    .string()
    .transform((text) => text.split(",").map((host) => host.trim().toLowerCase()).filter((host) => host !== ""))
    .pipe(z.array(z.string().regex(lfsHostPattern, "host names, comma-separated")).min(1).max(20))
    .default([...GITHUB_COM_LFS_HOSTS])
    .describe(describe("OSTRA_GITHUB_LFS_HOSTS")),
  OSTRA_DATA_DIR: z.string().min(1).optional().describe(describe("OSTRA_DATA_DIR")),
  OSTRA_SECRETS_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/_-]{43,}={0,2}$/, "32 bytes or more, base64")
    .optional()
    .describe(describe("OSTRA_SECRETS_KEY")),
  OSTRA_RUNNER_TOKEN_KEY: z
    .string()
    .regex(/^(?:[0-9a-fA-F]{64}|[A-Za-z0-9+/_-]{43}=?)$/, "32 bytes: base64 or 64 hex characters")
    .optional()
    .describe(describe("OSTRA_RUNNER_TOKEN_KEY")),
  OSTRA_CATALOG_FETCH: flag.default(true).describe(describe("OSTRA_CATALOG_FETCH")),
  OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE: flag.default(false).describe(describe("OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE")),
  BETTER_AUTH_SECRET: z.string().min(32).optional().describe(describe("BETTER_AUTH_SECRET")),
  OSTRA_ADMIN_EMAIL: z.email().max(320).default(defaultFirstAdmin.email).describe(describe("OSTRA_ADMIN_EMAIL")),
  OSTRA_ADMIN_USERNAME: usernameSchema.default(defaultFirstAdmin.username).describe(describe("OSTRA_ADMIN_USERNAME")),
  // An operator's own password meets the policy; only the default may be shorter (accounts.ts).
  OSTRA_ADMIN_PASSWORD: passwordSchema.optional().describe(describe("OSTRA_ADMIN_PASSWORD")),
  OSTRA_ORGANIZATION_NAME: organizationNameSchema.default(defaultFirstAdmin.organizationName).describe(describe("OSTRA_ORGANIZATION_NAME")),
  OSTRA_ALLOW_DEFAULT_PASSWORD: flag.default(false).describe(describe("OSTRA_ALLOW_DEFAULT_PASSWORD")),
  // An IP literal, as Docker takes for a published port's host address.
  OSTRA_PANEL_BIND_ADDRESS: z.union([z.ipv4(), z.ipv6()]).default("127.0.0.1").describe(describe("OSTRA_PANEL_BIND_ADDRESS")),
  OSTRA_DEV_PG_PORT: port.default(DEV_PG_PORT_DEFAULT).describe(describe("OSTRA_DEV_PG_PORT")),
  OSTRA_BOX_IDLE_MINUTES: whole(1, 7 * 24 * 60).default(15).describe(describe("OSTRA_BOX_IDLE_MINUTES")),
  OSTRA_SESSION_MAX_MINUTES: whole(1, 7 * 24 * 60).default(120).describe(describe("OSTRA_SESSION_MAX_MINUTES")),
  OSTRA_SESSION_STALL_MINUTES: whole(1, 24 * 60).default(10).describe(describe("OSTRA_SESSION_STALL_MINUTES")),
  OSTRA_TASK_SPEND_CAP_USD: z.coerce
    .number()
    .pipe(z.number().positive().max(2000))
    .default(25)
    .describe(describe("OSTRA_TASK_SPEND_CAP_USD")),
  OSTRA_TASK_TOKEN_CAP: whole(1, 2_000_000_000).default(10_000_000).describe(describe("OSTRA_TASK_TOKEN_CAP")),
  OSTRA_TRACKER_POLL_SECONDS: whole(10, 3600).default(60).describe(describe("OSTRA_TRACKER_POLL_SECONDS")),
  OSTRA_RECONCILE_MINUTES: whole(1, 24 * 60).default(5).describe(describe("OSTRA_RECONCILE_MINUTES")),
  OSTRA_WEBHOOK_INSERT_DEADLINE_MS: whole(100, 4500).default(2000).describe(describe("OSTRA_WEBHOOK_INSERT_DEADLINE_MS")),
  OSTRA_BOX_RELEASE_IDLE_DAYS: whole(1, 365).default(14).describe(describe("OSTRA_BOX_RELEASE_IDLE_DAYS")),
  OSTRA_RETENTION_DAYS: whole(1, 36_500).optional().describe(describe("OSTRA_RETENTION_DAYS")),
  OSTRA_BLOB_STORE: z.enum(["postgres", "s3"]).default("postgres").describe(describe("OSTRA_BLOB_STORE")),
  OSTRA_BLOB_MAX_MIB: whole(1, 64).default(64).describe(describe("OSTRA_BLOB_MAX_MIB")),
  OSTRA_S3_ENDPOINT: url.optional().describe(describe("OSTRA_S3_ENDPOINT")),
  OSTRA_S3_BUCKET: z.string().min(3).max(255).optional().describe(describe("OSTRA_S3_BUCKET")),
  OSTRA_S3_REGION: z.string().min(1).max(64).optional().describe(describe("OSTRA_S3_REGION")),
  OSTRA_S3_ACCESS_KEY_ID: z.string().min(1).max(256).optional().describe(describe("OSTRA_S3_ACCESS_KEY_ID")),
  OSTRA_S3_SECRET_ACCESS_KEY: z.string().min(1).max(512).optional().describe(describe("OSTRA_S3_SECRET_ACCESS_KEY")),
  // ---- milestone 3 ----
  OSTRA_EMAIL_PROVIDER: z.enum(["resend", "smtp", "off"]).optional().describe(describe("OSTRA_EMAIL_PROVIDER")),
  OSTRA_EMAIL_FROM: z.email().max(320).optional().describe(describe("OSTRA_EMAIL_FROM")),
  OSTRA_EMAIL_FROM_NAME: z.string().trim().min(1).max(100).regex(/^[^\r\n<>"]+$/, "one line, no angle brackets or quotes").default("ostra").describe(describe("OSTRA_EMAIL_FROM_NAME")),
  OSTRA_RESEND_API_KEY: z.string().min(1).max(512).optional().describe(describe("OSTRA_RESEND_API_KEY")),
  OSTRA_RESEND_API_URL: url.default("https://api.resend.com").describe(describe("OSTRA_RESEND_API_URL")),
  OSTRA_SMTP_HOST: z.string().min(1).max(253).regex(/^[A-Za-z0-9.-]+$/, "a host name").optional().describe(describe("OSTRA_SMTP_HOST")),
  OSTRA_SMTP_PORT: port.default(587).describe(describe("OSTRA_SMTP_PORT")),
  OSTRA_SMTP_SECURE: z.enum(["starttls", "tls", "none"]).default("starttls").describe(describe("OSTRA_SMTP_SECURE")),
  OSTRA_SMTP_USER: z.string().min(1).max(320).optional().describe(describe("OSTRA_SMTP_USER")),
  OSTRA_SMTP_PASSWORD: z.string().min(1).max(512).optional().describe(describe("OSTRA_SMTP_PASSWORD")),
  OSTRA_EMAIL_DELAY_SECONDS: whole(0, 24 * 3600).default(120).describe(describe("OSTRA_EMAIL_DELAY_SECONDS")),
  OSTRA_TRACKER_NOTIFY_COALESCE_MINUTES: whole(0, 24 * 60).default(10).describe(describe("OSTRA_TRACKER_NOTIFY_COALESCE_MINUTES")),
  OSTRA_CHECK_TIMEOUT_SECONDS: whole(1, 3600).default(600).describe(describe("OSTRA_CHECK_TIMEOUT_SECONDS")),
  OSTRA_CHECKS_TOTAL_MINUTES: whole(1, 24 * 60).default(30).describe(describe("OSTRA_CHECKS_TOTAL_MINUTES")),
  OSTRA_CLI_SESSION_DAYS: whole(1, 365).default(30).describe(describe("OSTRA_CLI_SESSION_DAYS")),
  OSTRA_SNAPSHOT_NIGHTLY_HOUR: whole(0, 23).default(3).describe(describe("OSTRA_SNAPSHOT_NIGHTLY_HOUR")),
  OSTRA_DIFF_MAX_FILES: whole(1, 3000).default(300).describe(describe("OSTRA_DIFF_MAX_FILES")),
  OSTRA_DIFF_MAX_PATCH_KIB: whole(1, 16 * 1024).default(1024).describe(describe("OSTRA_DIFF_MAX_PATCH_KIB")),
  OSTRA_INVITATION_DAYS: whole(1, 90).default(7).describe(describe("OSTRA_INVITATION_DAYS")),
  OSTRA_RESET_LINK_HOURS: whole(1, 168).default(24).describe(describe("OSTRA_RESET_LINK_HOURS")),
  OSTRA_BUDGET_WARN_PERCENT: whole(1, 99).default(80).describe(describe("OSTRA_BUDGET_WARN_PERCENT")),
  OSTRA_INSIGHTS_INTERVAL_MINUTES: whole(1, 1440).default(5).describe(describe("OSTRA_INSIGHTS_INTERVAL_MINUTES")),
  OSTRA_MEMORY_INDEX_MAX_NOTES: whole(0, 1000).default(100).describe(describe("OSTRA_MEMORY_INDEX_MAX_NOTES")),
  OSTRA_MEMORY_INDEX_MAX_KIB: whole(1, 8).default(8).describe(describe("OSTRA_MEMORY_INDEX_MAX_KIB")),
  OSTRA_MEMORY_ALWAYS_MAX_KIB: whole(0, 8).default(8).describe(describe("OSTRA_MEMORY_ALWAYS_MAX_KIB")),
  OSTRA_MEMORY_PROPOSALS_PER_TASK: whole(0, 200).default(20).describe(describe("OSTRA_MEMORY_PROPOSALS_PER_TASK")),
  OSTRA_PROJECT_MAX_REPOS: whole(1, 10).default(10).describe(describe("OSTRA_PROJECT_MAX_REPOS")),
  OSTRA_SEARCH_ENTRY_MAX_KIB: whole(1, 8).default(8).describe(describe("OSTRA_SEARCH_ENTRY_MAX_KIB")),
  // Milestone 5.
  OSTRA_JOIN_TOKEN_DAYS: whole(0, 3650).default(30).describe(describe("OSTRA_JOIN_TOKEN_DAYS")),
  OSTRA_BOOTSTRAP_JOIN_TOKEN: flag.default(true).describe(describe("OSTRA_BOOTSTRAP_JOIN_TOKEN")),
  OSTRA_PERSONAL_RUNNER_CAPACITY: whole(1, 64).default(2).describe(describe("OSTRA_PERSONAL_RUNNER_CAPACITY")),
  OSTRA_QUEUE_SWEEP_SECONDS: whole(1, 3600).default(5).describe(describe("OSTRA_QUEUE_SWEEP_SECONDS")),
  OSTRA_DEV_HOST_POOL_SAME_USER: flag.default(false).describe(describe("OSTRA_DEV_HOST_POOL_SAME_USER")),
  OSTRA_REGISTRY_PRIVATE_HOSTS: privateHostList.describe(describe("OSTRA_REGISTRY_PRIVATE_HOSTS")),
  // Milestone 7.
  OSTRA_DOCS_URL: url.default(DOCS_SITE_URL).describe(describe("OSTRA_DOCS_URL")),
  // Milestone 6.
  OSTRA_SCHEDULE_MIN_INTERVAL_MINUTES: whole(1, 10_080).default(60).describe(describe("OSTRA_SCHEDULE_MIN_INTERVAL_MINUTES")),
  OSTRA_SCHEDULE_MISSED_HOURS: whole(0, 168).default(6).describe(describe("OSTRA_SCHEDULE_MISSED_HOURS")),
  OSTRA_INTAKE_STARTS_PER_HOUR: whole(1, 1000).default(20).describe(describe("OSTRA_INTAKE_STARTS_PER_HOUR")),
  OSTRA_WEBHOOK_STARTS_PER_HOUR: whole(1, 1000).default(20).describe(describe("OSTRA_WEBHOOK_STARTS_PER_HOUR")),
  OSTRA_WEBHOOK_REQUESTS_PER_MINUTE: whole(1, 6000).default(60).describe(describe("OSTRA_WEBHOOK_REQUESTS_PER_MINUTE")),
  OSTRA_WEBHOOK_BODY_MAX_KIB: whole(1, 1024).default(64).describe(describe("OSTRA_WEBHOOK_BODY_MAX_KIB")),
  OSTRA_BULK_START_MAX: whole(1, 500).default(50).describe(describe("OSTRA_BULK_START_MAX")),
  OSTRA_SUB_ISSUES_MAX: whole(1, 500).default(50).describe(describe("OSTRA_SUB_ISSUES_MAX")),
  OSTRA_SUB_ISSUES_DEPTH: whole(1, 10).default(3).describe(describe("OSTRA_SUB_ISSUES_DEPTH")),
  OSTRA_LINEAR_HEARTBEAT_MINUTES: whole(1, 29).default(20).describe(describe("OSTRA_LINEAR_HEARTBEAT_MINUTES")),
  OSTRA_LINEAR_HEARTBEAT_KIND: z.enum(["ephemeral", "thought"]).default("ephemeral").describe(describe("OSTRA_LINEAR_HEARTBEAT_KIND")),
  OSTRA_CI_NONE_SECONDS: whole(10, 3600).default(120).describe(describe("OSTRA_CI_NONE_SECONDS")),
  OSTRA_CI_WAIT_MINUTES: whole(1, 1440).default(60).describe(describe("OSTRA_CI_WAIT_MINUTES")),
  OSTRA_CI_LOG_TAIL_KIB: whole(1, 64).default(64).describe(describe("OSTRA_CI_LOG_TAIL_KIB")),
  OSTRA_CI_LOG_CHECKS: whole(1, 5).default(5).describe(describe("OSTRA_CI_LOG_CHECKS")),
  OSTRA_CI_ROUNDS: whole(0, 10).default(2).describe(describe("OSTRA_CI_ROUNDS")),
  OSTRA_REVIEW_ROUNDS: whole(0, 10).default(2).describe(describe("OSTRA_REVIEW_ROUNDS")),
  OSTRA_AUTOMATIC_TURNS: whole(0, 20).default(4).describe(describe("OSTRA_AUTOMATIC_TURNS")),
  OSTRA_REVIEW_FINDINGS_MAX: whole(1, 30).default(30).describe(describe("OSTRA_REVIEW_FINDINGS_MAX")),
  OSTRA_DRAFT_IMAGES_MAX: whole(0, 50).default(10).describe(describe("OSTRA_DRAFT_IMAGES_MAX")),
  OSTRA_LIBRARY_UPDATE_HOURS: whole(1, 24 * 30).default(24).describe(describe("OSTRA_LIBRARY_UPDATE_HOURS")),
  OSTRA_MARKETPLACE_SEARCH: flag.default(true).describe(describe("OSTRA_MARKETPLACE_SEARCH")),
  OSTRA_SKILLS_SEARCH_URL: url.default(SKILLS_SEARCH_URL).describe(describe("OSTRA_SKILLS_SEARCH_URL")),
  OSTRA_LIBRARY_PRIVATE_HOSTS: privateHostList.describe(describe("OSTRA_LIBRARY_PRIVATE_HOSTS")),
  OSTRA_PREVIEW_DOMAIN: z
    .string()
    .transform((domain) => domain.trim().toLowerCase().replace(/\.$/, ""))
    .pipe(
      z.union([
        // Off: not even a one-machine install's `preview.localhost` (ADR 0068, 2026-11-21).
        z.literal(PREVIEW_DOMAIN_OFF),
        z.string().max(200).regex(previewDomainPattern, "a domain name such as previews.example.com, without a scheme or a port, or off"),
      ]),
    )
    .optional()
    .describe(describe("OSTRA_PREVIEW_DOMAIN")),
  OSTRA_PREVIEW_WARM_MINUTES: whole(1, 24 * 60).default(60).describe(describe("OSTRA_PREVIEW_WARM_MINUTES")),
  OSTRA_PREVIEW_LINK_MAX_DAYS: whole(1, 365).default(7).describe(describe("OSTRA_PREVIEW_LINK_MAX_DAYS")),
  OSTRA_CORE_REPLICA_URL: url.optional().describe(describe("OSTRA_CORE_REPLICA_URL")),
  // Milestone 9: each at most the protocol's ceiling (`runnerLimits`), which fits one blob.
  OSTRA_MESSAGE_FILES_MAX: whole(1, runnerLimits.messageFilesMax).default(10).describe(describe("OSTRA_MESSAGE_FILES_MAX")),
  OSTRA_MESSAGE_FILE_MAX_MIB: whole(1, runnerLimits.messageFileMaxBytes / MiB).default(10).describe(describe("OSTRA_MESSAGE_FILE_MAX_MIB")),
  OSTRA_MESSAGE_FILES_TOTAL_MIB: whole(1, runnerLimits.messageFilesTotalBytes / MiB).default(25).describe(describe("OSTRA_MESSAGE_FILES_TOTAL_MIB")),
  OSTRA_TICKET_FILES_MAX: whole(0, runnerLimits.ticketContextFilesMax).default(20).describe(describe("OSTRA_TICKET_FILES_MAX")),
  OSTRA_TICKET_FILE_MAX_MIB: whole(1, runnerLimits.messageFileMaxBytes / MiB).default(10).describe(describe("OSTRA_TICKET_FILE_MAX_MIB")),
  OSTRA_TICKET_FILES_TOTAL_MIB: whole(1, TICKET_FILES_TOTAL_MIB_MAX).default(50).describe(describe("OSTRA_TICKET_FILES_TOTAL_MIB")),
  OSTRA_FILE_TEXT_EXTRACTION: flag.default(true).describe(describe("OSTRA_FILE_TEXT_EXTRACTION")),
  // Milestone 15 (spec section 5.7, ADR 0078): Slack Web API, token rotation lead time, and Socket Mode cap.
  OSTRA_SLACK_API_URL: url.default("https://slack.com/api").describe(describe("OSTRA_SLACK_API_URL")),
  OSTRA_SLACK_TOKEN_REFRESH_MINUTES: whole(1, 60).default(10).describe(describe("OSTRA_SLACK_TOKEN_REFRESH_MINUTES")),
  OSTRA_SLACK_SOCKET_MAX_PER_REPLICA: whole(1, 10).default(2).describe(describe("OSTRA_SLACK_SOCKET_MAX_PER_REPLICA")),
  // Milestone 16 (F-176, F-177, F-178, ADR 0079): linked-doc pre-fetch bounds and fake server overrides.
  OSTRA_LINKED_DOCS_MAX: whole(0, 20).default(3).describe(describe("OSTRA_LINKED_DOCS_MAX")),
  OSTRA_LINKED_DOCS_MAX_KIB: whole(1, 1024).default(256).describe(describe("OSTRA_LINKED_DOCS_MAX_KIB")),
  OSTRA_NOTION_API_URL: url.optional().describe(describe("OSTRA_NOTION_API_URL")),
  OSTRA_GOOGLE_API_URL: url.optional().describe(describe("OSTRA_GOOGLE_API_URL")),
  // Milestone 17 (F-180, ADR 0080): zero-Pub/Sub Google Meet source polling interval.
  OSTRA_MEETINGS_POLL_MINUTES: whole(1, 60).default(5).describe(describe("OSTRA_MEETINGS_POLL_MINUTES")),
});

/** The server's settings, resolved: every default filled in. Holds secrets: never logged whole. */
export type ServerSettings = {
  readonly mode: "development" | "production" | "test";
  /** The retired settings the environment still sets: ignored, and logged once at start (`warnIgnoredSettings`). */
  readonly ignoredSettings: readonly RetiredSettingName[];
  /** Holds credentials: never log it. */
  readonly databaseUrl: string;
  readonly webPort: number;
  readonly corePort: number;
  readonly publicUrl: string;
  /** OSTRA_TRUSTED_PROXIES: the proxies whose X-Forwarded-For the panel believes, as IP addresses and CIDR ranges. */
  readonly trustedProxies: readonly string[];
  readonly corePublicUrl: string;
  /** OSTRA_CORE_INTERNAL_URL: core as the panel reaches it, without a trailing slash. */
  readonly coreInternalUrl: string;
  /** OSTRA_GITHUB_API_URL: the GitHub REST API, without a trailing slash. */
  readonly githubApiUrl: string;
  /** OSTRA_LINEAR_API_URL: Linear's GraphQL endpoint the trackers use (ticket 34: the e2e stack's fake Linear). */
  readonly linearApiUrl: string;
  /**
   * OSTRA_JIRA_API_URL: the fake Jira in tests, without a trailing slash, standing for Atlassian's
   * gateway and every site; `null` (the default): Jira's own.
   */
  readonly jiraApiUrl: string | null;
  /** OSTRA_RESEND_API_URL: Resend's API, without a trailing slash (ticket 45: the e2e stack's fake Resend). */
  readonly resendApiUrl: string;
  /** OSTRA_SLACK_API_URL: Slack's Web API root, without a trailing slash (F-057, F-167). */
  readonly slackApiUrl: string;
  /** OSTRA_SLACK_TOKEN_REFRESH_MINUTES: how early rotating Slack bot or app-level tokens refresh. */
  readonly slackTokenRefreshMinutes: number;
  /** OSTRA_SLACK_SOCKET_MAX_PER_REPLICA: maximum Socket Mode WebSocket connections per core replica per installation. */
  readonly slackSocketMaxPerReplica: number;
  /** OSTRA_GITHUB_LFS_HOSTS: where a task's git proxy may send LFS transfers, besides the code host itself. */
  readonly githubLfsHosts: readonly string[];
  readonly dataDir: string;
  /** `null`: generate one on first start and keep it in `dataDir`. */
  readonly secretsKey: string | null;
  /** OSTRA_RUNNER_TOKEN_KEY, 32 bytes. `null`: generate one on first start and keep it in `dataDir`. Never logged. */
  readonly runnerTokenKey: Buffer | null;
  readonly catalogFetch: boolean;
  /** OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE: model provider URLs may point at private networks. */
  readonly modelEndpointAllowPrivate: boolean;
  /** `null`: generate one on first start and keep it in `dataDir`. */
  readonly betterAuthSecret: string | null;
  /** The account a server that starts with no account seeds (F-001). Holds a password: never logged. */
  readonly firstAdmin: FirstAdminSettings;
  /** The seeded admin may keep the default password: no forced change (the warning stays). */
  readonly allowDefaultPassword: boolean;
  // ---- milestone 2 ----
  /** OSTRA_BOX_IDLE_MINUTES. */
  readonly boxIdleMinutes: number;
  /** OSTRA_SESSION_MAX_MINUTES. */
  readonly sessionMaxMinutes: number;
  /** OSTRA_SESSION_STALL_MINUTES. */
  readonly sessionStallMinutes: number;
  /** OSTRA_TASK_SPEND_CAP_USD, in micro-USD. */
  readonly taskSpendCapMicroUsd: number;
  /** OSTRA_TASK_TOKEN_CAP. */
  readonly taskTokenCap: number;
  /** OSTRA_TRACKER_POLL_SECONDS. */
  readonly trackerPollSeconds: number;
  /** OSTRA_RECONCILE_MINUTES. */
  readonly reconcileMinutes: number;
  /** OSTRA_WEBHOOK_INSERT_DEADLINE_MS. */
  readonly webhookInsertDeadlineMs: number;
  /** OSTRA_BOX_RELEASE_IDLE_DAYS. */
  readonly boxReleaseIdleDays: number;
  /** OSTRA_RETENTION_DAYS, or `null` (keep). A retention saved in the panel wins: `retentionDaysInEffect`. */
  readonly retentionDays: number | null;
  readonly blobStore: BlobStoreSettings;
  // ---- milestone 3 ----
  /** OSTRA_EMAIL_*: the install's email when settings set it, which locks the panel's; `panel` when they don't. Holds secrets: never logged. */
  readonly email: EmailFromSettings;
  /** OSTRA_EMAIL_DELAY_SECONDS. */
  readonly emailDelaySeconds: number;
  /** OSTRA_TRACKER_NOTIFY_COALESCE_MINUTES. */
  readonly trackerNotifyCoalesceMinutes: number;
  /** OSTRA_CHECK_TIMEOUT_SECONDS. */
  readonly checkTimeoutSeconds: number;
  /** OSTRA_CHECKS_TOTAL_MINUTES. */
  readonly checksTotalMinutes: number;
  /** OSTRA_CLI_SESSION_DAYS. */
  readonly cliSessionDays: number;
  /** OSTRA_SNAPSHOT_NIGHTLY_HOUR, in UTC. */
  readonly snapshotNightlyHour: number;
  /** OSTRA_DIFF_MAX_FILES. */
  readonly diffMaxFiles: number;
  /** OSTRA_DIFF_MAX_PATCH_KIB, in bytes. */
  readonly diffMaxPatchBytes: number;
  /** OSTRA_INVITATION_DAYS. */
  readonly invitationDays: number;
  /** OSTRA_RESET_LINK_HOURS. */
  readonly resetLinkHours: number;
  /** OSTRA_BUDGET_WARN_PERCENT. */
  readonly budgetWarnPercent: number;
  /** OSTRA_INSIGHTS_INTERVAL_MINUTES. */
  readonly insightsIntervalMinutes: number;
  /** OSTRA_MEMORY_INDEX_MAX_NOTES. */
  readonly memoryIndexMaxNotes: number;
  /** OSTRA_MEMORY_INDEX_MAX_KIB, in bytes. */
  readonly memoryIndexMaxBytes: number;
  /** OSTRA_MEMORY_ALWAYS_MAX_KIB, in bytes. */
  readonly memoryAlwaysMaxBytes: number;
  /** OSTRA_MEMORY_PROPOSALS_PER_TASK. */
  readonly memoryProposalsPerTask: number;
  /** OSTRA_PROJECT_MAX_REPOS. */
  readonly projectMaxRepos: number;
  /** OSTRA_SEARCH_ENTRY_MAX_KIB, in bytes. */
  readonly searchEntryMaxBytes: number;
  /** OSTRA_JOIN_TOKEN_DAYS; 0: no expiry. */
  readonly joinTokenDays: number;
  /** OSTRA_BOOTSTRAP_JOIN_TOKEN: whether core makes the bootstrap join token (F-013). */
  readonly bootstrapJoinToken: boolean;
  /** OSTRA_PERSONAL_RUNNER_CAPACITY. */
  readonly personalRunnerCapacity: number;
  /** OSTRA_QUEUE_SWEEP_SECONDS. */
  readonly queueSweepSeconds: number;
  /** OSTRA_DEV_HOST_POOL_SAME_USER: only ever true in development and tests. */
  readonly devHostPoolSameUser: boolean;
  /** OSTRA_REGISTRY_PRIVATE_HOSTS: the internal hosts core's registry check may call; `*` for every host. */
  readonly registryPrivateHosts: readonly string[];
  /** OSTRA_LIBRARY_PRIVATE_HOSTS: the internal hosts the library's calls out may reach; `*` for every host. */
  readonly libraryPrivateHosts: readonly string[];
  /** OSTRA_DOCS_URL: the docs site, always ending in one slash, so a page's path is appended to it. */
  readonly docsUrl: string;
  /** Milestone 6's working values (spec section 5.4): automations, Linear's agent mode and the review loop. */
  readonly team: TeamSettings;
  /** Milestone 8's library (spec section 5.4, ADR 0069). */
  readonly library: LibrarySettings;
  /** Milestone 8's previews (spec section 5.4, ADR 0068). */
  readonly previews: PreviewSettings;
  /** Milestone 9's files for the agent (spec section 5.6, ADR 0070). */
  readonly files: FileSettings;
  /** Milestone 16's connectors and linked-doc pre-fetch settings (spec section 5.8, ADR 0079). */
  readonly connectors: ConnectorSettings;
  /** Milestone 17's Google Meet meeting notes settings (spec section 5.7, ADR 0080). */
  readonly meetings: MeetingSettings;
};

/** Google Meet meeting notes polling settings, resolved (F-180, ADR 0080). */
export type MeetingSettings = {
  /** OSTRA_MEETINGS_POLL_MINUTES (1..60, default 5). */
  readonly pollMinutes: number;
};

/** Connectors and linked-doc pre-fetch settings, resolved (F-176, F-177, F-178, ADR 0079). */
export type ConnectorSettings = {
  /** OSTRA_LINKED_DOCS_MAX. */
  readonly linkedDocsMax: number;
  /** OSTRA_LINKED_DOCS_MAX_KIB, in bytes. */
  readonly linkedDocsMaxBytes: number;
  /** OSTRA_NOTION_API_URL, without a trailing slash, or `null` for Notion's own endpoints. */
  readonly notionApiUrl: string | null;
  /** OSTRA_GOOGLE_API_URL, without a trailing slash, or `null` for Google's own endpoints. */
  readonly googleApiUrl: string | null;
};

/** The previews' settings, resolved (F-141, F-142, F-144). */
export type PreviewSettings = {
  /** OSTRA_PREVIEW_DOMAIN, lower-case, or a one-machine install's `preview.localhost`; `null`: no native preview. */
  readonly domain: string | null;
  /**
   * Whether `domain` is a one-machine install's `preview.localhost`, with OSTRA_PREVIEW_DOMAIN
   * unset (`resolvePreviewDomain`): core checks it at start, so the pane opens previews in the
   * member's own browser with no admin pressing "Check again".
   */
  readonly localDefault: boolean;
  /** OSTRA_PREVIEW_WARM_MINUTES. */
  readonly warmMinutes: number;
  /** OSTRA_PREVIEW_LINK_MAX_DAYS. */
  readonly linkMaxDays: number;
  /** OSTRA_CORE_REPLICA_URL, or `null`: core takes its first non-loopback address and its port. */
  readonly replicaUrl: string | null;
};

/**
 * Files for the agent, resolved (F-148, F-149, F-150, ADR 0070): a message's limits and a ticket's,
 * in bytes, each file's never past the blob cap (`OSTRA_BLOB_MAX_MIB`), and whether core reads a
 * document's text.
 */
export type FileSettings = {
  /** OSTRA_MESSAGE_FILES_MAX. */
  readonly messageFilesMax: number;
  /** OSTRA_MESSAGE_FILE_MAX_MIB, in bytes, at most the blob cap. */
  readonly messageFileMaxBytes: number;
  /** OSTRA_MESSAGE_FILES_TOTAL_MIB, in bytes. */
  readonly messageFilesTotalBytes: number;
  /** OSTRA_TICKET_FILES_MAX. */
  readonly ticketFilesMax: number;
  /** OSTRA_TICKET_FILE_MAX_MIB, in bytes, at most the blob cap. */
  readonly ticketFileMaxBytes: number;
  /** OSTRA_TICKET_FILES_TOTAL_MIB, in bytes. */
  readonly ticketFilesTotalBytes: number;
  /** OSTRA_FILE_TEXT_EXTRACTION. */
  readonly textExtraction: boolean;
};

/** The library's settings, resolved (F-145, F-146). */
export type LibrarySettings = {
  /** OSTRA_LIBRARY_UPDATE_HOURS. */
  readonly updateHours: number;
  /** OSTRA_MARKETPLACE_SEARCH: whether an organization admin may turn search on. */
  readonly marketplaceSearch: boolean;
  /** OSTRA_SKILLS_SEARCH_URL. */
  readonly skillsSearchUrl: string;
};

/** Milestone 6's settings, resolved. The rounds are per install in v1. */
export type TeamSettings = {
  /** OSTRA_SCHEDULE_MIN_INTERVAL_MINUTES. */
  readonly scheduleMinIntervalMinutes: number;
  /** OSTRA_SCHEDULE_MISSED_HOURS. */
  readonly scheduleMissedHours: number;
  /** OSTRA_INTAKE_STARTS_PER_HOUR. */
  readonly intakeStartsPerHour: number;
  /** OSTRA_WEBHOOK_STARTS_PER_HOUR, OSTRA_WEBHOOK_REQUESTS_PER_MINUTE and OSTRA_WEBHOOK_BODY_MAX_KIB, in bytes (F-139). */
  readonly webhookStartsPerHour: number;
  readonly webhookRequestsPerMinute: number;
  readonly webhookBodyMaxBytes: number;
  /** OSTRA_BULK_START_MAX. */
  readonly bulkStartMax: number;
  /** OSTRA_SUB_ISSUES_MAX and OSTRA_SUB_ISSUES_DEPTH. */
  readonly subIssuesMax: number;
  readonly subIssuesDepth: number;
  /** OSTRA_LINEAR_HEARTBEAT_MINUTES, in ms, and OSTRA_LINEAR_HEARTBEAT_KIND. */
  readonly linearHeartbeatMs: number;
  readonly linearHeartbeatKind: "ephemeral" | "thought";
  /** OSTRA_CI_NONE_SECONDS and OSTRA_CI_WAIT_MINUTES, in ms. */
  readonly ciWaits: { readonly noneMs: number; readonly waitMs: number };
  /** OSTRA_CI_LOG_TAIL_KIB, in bytes, and OSTRA_CI_LOG_CHECKS. */
  readonly ciLogTailBytes: number;
  readonly ciLogChecks: number;
  /** OSTRA_CI_ROUNDS, OSTRA_REVIEW_ROUNDS and OSTRA_AUTOMATIC_TURNS. */
  readonly roundLimits: { readonly ciRounds: number; readonly reviewRounds: number; readonly automaticTurns: number };
  /** OSTRA_REVIEW_FINDINGS_MAX. */
  readonly reviewFindingsMax: number;
  /** OSTRA_DRAFT_IMAGES_MAX. */
  readonly draftImagesMax: number;
};

/**
 * The install's email as the settings give it (F-115, ADR 0050). `panel`: no `OSTRA_EMAIL_PROVIDER`,
 * so an instance admin chooses in the panel. The others lock the panel's choice to it.
 */
export type EmailFromSettings =
  | { readonly source: "panel"; readonly fromName: string }
  | { readonly source: "settings"; readonly provider: "off" }
  | {
      readonly source: "settings";
      readonly provider: "resend";
      readonly from: string;
      readonly fromName: string;
      /** Never logged. */
      readonly apiKey: string;
    }
  | {
      readonly source: "settings";
      readonly provider: "smtp";
      readonly from: string;
      readonly fromName: string;
      readonly host: string;
      readonly port: number;
      readonly secure: "starttls" | "tls" | "none";
      readonly user: string | null;
      /** Never logged. */
      readonly password: string | null;
    };

/** OSTRA_BLOB_STORE and its settings. The S3 one holds a secret: never logged. */
export type BlobStoreSettings =
  | { readonly kind: "postgres"; readonly maxBytes: number }
  | {
      readonly kind: "s3";
      readonly maxBytes: number;
      /** `null`: AWS S3's own endpoint. */
      readonly endpoint: string | null;
      readonly bucket: string;
      readonly region: string | null;
      readonly accessKeyId: string;
      /** Never logged. */
      readonly secretAccessKey: string;
    };

export type FirstAdminSettings = {
  readonly email: string;
  readonly username: string;
  /** `null`: the default password (`defaultFirstAdmin.password`), which must be changed at first sign-in. */
  readonly password: string | null;
  readonly organizationName: string;
};

export type SettingsResult =
  | { readonly ok: true; readonly settings: ServerSettings }
  | { readonly ok: false; readonly errors: readonly string[] };

const knownOstraNames: ReadonlySet<string> = new Set<string>([
  ...settingNames,
  ...runnerEnvNames,
  ...devOnlyEnvNames,
  ...taskEnvNames,
]);

const retiredOstraNames: ReadonlySet<string> = new Set<string>(retiredSettingNames);

/** Reads the server's settings from the environment. Never throws; the errors name variables, never values. */
export const parseServerSettings = (env: Readonly<Record<string, string | undefined>>): SettingsResult => {
  const unknown = Object.keys(env).filter(
    (name) => name.startsWith("OSTRA_") && !name.startsWith(SPIKE_PREFIX) && !knownOstraNames.has(name) && !retiredOstraNames.has(name),
  );
  if (unknown.length > 0) {
    const known = [...knownOstraNames].filter((name) => name.startsWith("OSTRA_")).sort();
    return {
      ok: false,
      errors: unknown.map((name) => `unknown setting ${name}; known: ${known.join(", ")}`),
    };
  }
  const raw: Record<string, string> = {};
  for (const name of settingNames) {
    const value = env[name];
    if (value !== undefined && value !== "") {
      raw[name] = value;
    }
  }
  const parsed = rawSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: [describeIssues(parsed.error, 20)] };
  }
  const value = parsed.data;
  const production = value.NODE_ENV === "production";
  if (production && value.DATABASE_URL === undefined) {
    return { ok: false, errors: ["DATABASE_URL is required in production"] };
  }
  if (production && value.OSTRA_DEV_HOST_POOL_SAME_USER) {
    return {
      ok: false,
      errors: ["OSTRA_DEV_HOST_POOL_SAME_USER is for development and tests only: a host pool runs the agent as its own OS user (OSTRA_HOST_POOL_AGENT_USER)"],
    };
  }
  // The preview domain: the setting, `off`, or a one-machine install's `preview.localhost` when it's
  // unset and the panel and core are both on loopback (ADR 0068, the lead, 2026-11-21).
  const previewChoice = resolvePreviewDomain(value.OSTRA_PREVIEW_DOMAIN, { publicUrl: value.OSTRA_PUBLIC_URL, corePublicUrl: value.OSTRA_CORE_PUBLIC_URL });
  const previewDomain = previewChoice.domain;
  // The panel can't sit under the preview domain: its host would be a preview host, framed by and
  // sharing cookies with agent-written code (ADR 0068, the panel's own defences). The default never
  // is (`resolvePreviewDomain` leaves it unset then), so these refuse only a set domain.
  const panelHost = new URL(value.OSTRA_PUBLIC_URL).hostname.toLowerCase();
  if (previewDomain !== null && (panelHost === previewDomain || panelHost.endsWith(`.${previewDomain}`))) {
    return {
      ok: false,
      // The security review's M-3: the words name a registrable domain apart from the panel's, the
      // safe layout, and no longer suggest a subdomain beside it, which shares the panel's site.
      errors: ["OSTRA_PREVIEW_DOMAIN can't hold the panel's own host (OSTRA_PUBLIC_URL): give previews a registrable domain of their own, apart from the panel's"],
    };
  }
  // Nor can core's own: core answers a host under the preview domain with the preview proxy alone,
  // so runners and the CLI would never reach it (ticket 25).
  const coreHost = new URL(value.OSTRA_CORE_PUBLIC_URL).hostname.toLowerCase();
  if (previewDomain !== null && (coreHost === previewDomain || coreHost.endsWith(`.${previewDomain}`))) {
    return {
      ok: false,
      errors: ["OSTRA_PREVIEW_DOMAIN can't hold core's own host (OSTRA_CORE_PUBLIC_URL): core answers every name under the preview domain with the preview proxy alone"],
    };
  }
  const maxBytes = value.OSTRA_BLOB_MAX_MIB * 1024 * 1024;
  let blobStore: BlobStoreSettings = { kind: "postgres", maxBytes };
  if (value.OSTRA_BLOB_STORE === "s3") {
    const bucket = value.OSTRA_S3_BUCKET;
    const accessKeyId = value.OSTRA_S3_ACCESS_KEY_ID;
    const secretAccessKey = value.OSTRA_S3_SECRET_ACCESS_KEY;
    if (bucket === undefined || accessKeyId === undefined || secretAccessKey === undefined) {
      const missing = [
        bucket === undefined ? "OSTRA_S3_BUCKET" : null,
        accessKeyId === undefined ? "OSTRA_S3_ACCESS_KEY_ID" : null,
        secretAccessKey === undefined ? "OSTRA_S3_SECRET_ACCESS_KEY" : null,
      ].flatMap((name) => (name === null ? [] : [`${name} is required with OSTRA_BLOB_STORE=s3`]));
      return { ok: false, errors: missing };
    }
    blobStore = {
      kind: "s3",
      maxBytes,
      endpoint: value.OSTRA_S3_ENDPOINT ?? null,
      bucket,
      region: value.OSTRA_S3_REGION ?? null,
      accessKeyId,
      secretAccessKey,
    };
  }
  const email = emailFromSettings(value);
  if (!email.ok) {
    return { ok: false, errors: email.errors };
  }
  return {
    ok: true,
    settings: {
      mode: value.NODE_ENV,
      // Set as any other setting is: present and not empty. Never read past this.
      ignoredSettings: retiredSettingNames.filter((name) => {
        const set = env[name];
        return set !== undefined && set !== "";
      }),
      databaseUrl: value.DATABASE_URL ?? devDatabaseUrl(devPgPort(env)),
      webPort: value.OSTRA_WEB_PORT,
      corePort: value.OSTRA_CORE_PORT,
      publicUrl: value.OSTRA_PUBLIC_URL,
      trustedProxies: value.OSTRA_TRUSTED_PROXIES,
      corePublicUrl: value.OSTRA_CORE_PUBLIC_URL,
      coreInternalUrl: (value.OSTRA_CORE_INTERNAL_URL ?? `http://127.0.0.1:${String(value.OSTRA_CORE_PORT)}`).replace(/\/+$/, ""),
      githubApiUrl: value.OSTRA_GITHUB_API_URL.replace(/\/+$/, ""),
      linearApiUrl: value.OSTRA_LINEAR_API_URL,
      jiraApiUrl: value.OSTRA_JIRA_API_URL === undefined ? null : value.OSTRA_JIRA_API_URL.replace(/\/+$/, ""),
      resendApiUrl: value.OSTRA_RESEND_API_URL.replace(/\/+$/, ""),
      slackApiUrl: value.OSTRA_SLACK_API_URL.replace(/\/+$/, ""),
      slackTokenRefreshMinutes: value.OSTRA_SLACK_TOKEN_REFRESH_MINUTES,
      slackSocketMaxPerReplica: value.OSTRA_SLACK_SOCKET_MAX_PER_REPLICA,
      githubLfsHosts: value.OSTRA_GITHUB_LFS_HOSTS,
      dataDir: value.OSTRA_DATA_DIR ?? (production ? "/var/lib/ostra" : path.join(devDataDir, "server")),
      secretsKey: value.OSTRA_SECRETS_KEY ?? null,
      runnerTokenKey: value.OSTRA_RUNNER_TOKEN_KEY === undefined ? null : decodeKey32(value.OSTRA_RUNNER_TOKEN_KEY),
      catalogFetch: value.OSTRA_CATALOG_FETCH,
      modelEndpointAllowPrivate: value.OSTRA_MODEL_ENDPOINT_ALLOW_PRIVATE,
      betterAuthSecret: value.BETTER_AUTH_SECRET ?? null,
      firstAdmin: {
        email: value.OSTRA_ADMIN_EMAIL.toLowerCase(),
        username: value.OSTRA_ADMIN_USERNAME,
        password: value.OSTRA_ADMIN_PASSWORD ?? null,
        organizationName: value.OSTRA_ORGANIZATION_NAME,
      },
      allowDefaultPassword: value.OSTRA_ALLOW_DEFAULT_PASSWORD,
      boxIdleMinutes: value.OSTRA_BOX_IDLE_MINUTES,
      sessionMaxMinutes: value.OSTRA_SESSION_MAX_MINUTES,
      sessionStallMinutes: value.OSTRA_SESSION_STALL_MINUTES,
      taskSpendCapMicroUsd: Math.round(value.OSTRA_TASK_SPEND_CAP_USD * 1_000_000),
      taskTokenCap: value.OSTRA_TASK_TOKEN_CAP,
      trackerPollSeconds: value.OSTRA_TRACKER_POLL_SECONDS,
      reconcileMinutes: value.OSTRA_RECONCILE_MINUTES,
      webhookInsertDeadlineMs: value.OSTRA_WEBHOOK_INSERT_DEADLINE_MS,
      boxReleaseIdleDays: value.OSTRA_BOX_RELEASE_IDLE_DAYS,
      retentionDays: value.OSTRA_RETENTION_DAYS ?? null,
      blobStore,
      email: email.value,
      emailDelaySeconds: value.OSTRA_EMAIL_DELAY_SECONDS,
      trackerNotifyCoalesceMinutes: value.OSTRA_TRACKER_NOTIFY_COALESCE_MINUTES,
      checkTimeoutSeconds: value.OSTRA_CHECK_TIMEOUT_SECONDS,
      checksTotalMinutes: value.OSTRA_CHECKS_TOTAL_MINUTES,
      cliSessionDays: value.OSTRA_CLI_SESSION_DAYS,
      snapshotNightlyHour: value.OSTRA_SNAPSHOT_NIGHTLY_HOUR,
      diffMaxFiles: value.OSTRA_DIFF_MAX_FILES,
      diffMaxPatchBytes: value.OSTRA_DIFF_MAX_PATCH_KIB * 1024,
      invitationDays: value.OSTRA_INVITATION_DAYS,
      resetLinkHours: value.OSTRA_RESET_LINK_HOURS,
      budgetWarnPercent: value.OSTRA_BUDGET_WARN_PERCENT,
      insightsIntervalMinutes: value.OSTRA_INSIGHTS_INTERVAL_MINUTES,
      memoryIndexMaxNotes: value.OSTRA_MEMORY_INDEX_MAX_NOTES,
      memoryIndexMaxBytes: value.OSTRA_MEMORY_INDEX_MAX_KIB * 1024,
      memoryAlwaysMaxBytes: value.OSTRA_MEMORY_ALWAYS_MAX_KIB * 1024,
      memoryProposalsPerTask: value.OSTRA_MEMORY_PROPOSALS_PER_TASK,
      projectMaxRepos: value.OSTRA_PROJECT_MAX_REPOS,
      searchEntryMaxBytes: value.OSTRA_SEARCH_ENTRY_MAX_KIB * 1024,
      joinTokenDays: value.OSTRA_JOIN_TOKEN_DAYS,
      bootstrapJoinToken: value.OSTRA_BOOTSTRAP_JOIN_TOKEN,
      personalRunnerCapacity: value.OSTRA_PERSONAL_RUNNER_CAPACITY,
      queueSweepSeconds: value.OSTRA_QUEUE_SWEEP_SECONDS,
      devHostPoolSameUser: value.OSTRA_DEV_HOST_POOL_SAME_USER,
      registryPrivateHosts: value.OSTRA_REGISTRY_PRIVATE_HOSTS,
      libraryPrivateHosts: value.OSTRA_LIBRARY_PRIVATE_HOSTS,
      docsUrl: `${value.OSTRA_DOCS_URL.replace(/\/+$/, "")}/`,
      team: {
        scheduleMinIntervalMinutes: value.OSTRA_SCHEDULE_MIN_INTERVAL_MINUTES,
        scheduleMissedHours: value.OSTRA_SCHEDULE_MISSED_HOURS,
        intakeStartsPerHour: value.OSTRA_INTAKE_STARTS_PER_HOUR,
        webhookStartsPerHour: value.OSTRA_WEBHOOK_STARTS_PER_HOUR,
        webhookRequestsPerMinute: value.OSTRA_WEBHOOK_REQUESTS_PER_MINUTE,
        webhookBodyMaxBytes: value.OSTRA_WEBHOOK_BODY_MAX_KIB * 1024,
        bulkStartMax: value.OSTRA_BULK_START_MAX,
        subIssuesMax: value.OSTRA_SUB_ISSUES_MAX,
        subIssuesDepth: value.OSTRA_SUB_ISSUES_DEPTH,
        linearHeartbeatMs: value.OSTRA_LINEAR_HEARTBEAT_MINUTES * 60_000,
        linearHeartbeatKind: value.OSTRA_LINEAR_HEARTBEAT_KIND,
        ciWaits: { noneMs: value.OSTRA_CI_NONE_SECONDS * 1000, waitMs: value.OSTRA_CI_WAIT_MINUTES * 60_000 },
        ciLogTailBytes: value.OSTRA_CI_LOG_TAIL_KIB * 1024,
        ciLogChecks: value.OSTRA_CI_LOG_CHECKS,
        roundLimits: { ciRounds: value.OSTRA_CI_ROUNDS, reviewRounds: value.OSTRA_REVIEW_ROUNDS, automaticTurns: value.OSTRA_AUTOMATIC_TURNS },
        reviewFindingsMax: value.OSTRA_REVIEW_FINDINGS_MAX,
        draftImagesMax: value.OSTRA_DRAFT_IMAGES_MAX,
      },
      library: {
        updateHours: value.OSTRA_LIBRARY_UPDATE_HOURS,
        marketplaceSearch: value.OSTRA_MARKETPLACE_SEARCH,
        skillsSearchUrl: value.OSTRA_SKILLS_SEARCH_URL,
      },
      files: {
        messageFilesMax: value.OSTRA_MESSAGE_FILES_MAX,
        messageFileMaxBytes: Math.min(value.OSTRA_MESSAGE_FILE_MAX_MIB, value.OSTRA_BLOB_MAX_MIB) * MiB,
        messageFilesTotalBytes: value.OSTRA_MESSAGE_FILES_TOTAL_MIB * MiB,
        ticketFilesMax: value.OSTRA_TICKET_FILES_MAX,
        ticketFileMaxBytes: Math.min(value.OSTRA_TICKET_FILE_MAX_MIB, value.OSTRA_BLOB_MAX_MIB) * MiB,
        ticketFilesTotalBytes: value.OSTRA_TICKET_FILES_TOTAL_MIB * MiB,
        textExtraction: value.OSTRA_FILE_TEXT_EXTRACTION,
      },
      connectors: {
        linkedDocsMax: value.OSTRA_LINKED_DOCS_MAX,
        linkedDocsMaxBytes: value.OSTRA_LINKED_DOCS_MAX_KIB * 1024,
        notionApiUrl: value.OSTRA_NOTION_API_URL === undefined ? null : value.OSTRA_NOTION_API_URL.replace(/\/+$/, ""),
        googleApiUrl: value.OSTRA_GOOGLE_API_URL === undefined ? null : value.OSTRA_GOOGLE_API_URL.replace(/\/+$/, ""),
      },
      meetings: {
        pollMinutes: value.OSTRA_MEETINGS_POLL_MINUTES,
      },
      previews: {
        domain: previewDomain,
        localDefault: previewChoice.source === "local-default",
        warmMinutes: value.OSTRA_PREVIEW_WARM_MINUTES,
        linkMaxDays: value.OSTRA_PREVIEW_LINK_MAX_DAYS,
        replicaUrl: value.OSTRA_CORE_REPLICA_URL ?? null,
      },
    },
  };
};

/**
 * One warning per retired setting the environment still sets: its name, when it was removed and
 * why, never its value. Core (`startCore`) and the panel (`createApiRuntime`) call it once at start.
 */
export const warnIgnoredSettings = (logger: Logger, settings: Pick<ServerSettings, "ignoredSettings">): void => {
  for (const name of settings.ignoredSettings) {
    const { removedOn, reason } = retiredSettingFields[name];
    logger.warn("settings.retired_ignored", { setting: name, removedOn, reason });
  }
};

/** The email settings, checked: a locked provider needs what it sends with. The errors name variables, never values. */
const emailFromSettings = (
  value: z.infer<typeof rawSettingsSchema>,
): { readonly ok: true; readonly value: EmailFromSettings } | { readonly ok: false; readonly errors: readonly string[] } => {
  const provider = value.OSTRA_EMAIL_PROVIDER;
  const fromName = value.OSTRA_EMAIL_FROM_NAME;
  if (provider === undefined) {
    return { ok: true, value: { source: "panel", fromName } };
  }
  if (provider === "off") {
    return { ok: true, value: { source: "settings", provider: "off" } };
  }
  const from = value.OSTRA_EMAIL_FROM;
  if (provider === "resend") {
    const apiKey = value.OSTRA_RESEND_API_KEY;
    if (from === undefined || apiKey === undefined) {
      const missing = [from === undefined ? "OSTRA_EMAIL_FROM" : null, apiKey === undefined ? "OSTRA_RESEND_API_KEY" : null];
      return { ok: false, errors: missing.flatMap((name) => (name === null ? [] : [`${name} is required with OSTRA_EMAIL_PROVIDER=resend`])) };
    }
    return { ok: true, value: { source: "settings", provider, from, fromName, apiKey } };
  }
  const host = value.OSTRA_SMTP_HOST;
  if (from === undefined || host === undefined) {
    const missing = [from === undefined ? "OSTRA_EMAIL_FROM" : null, host === undefined ? "OSTRA_SMTP_HOST" : null];
    return { ok: false, errors: missing.flatMap((name) => (name === null ? [] : [`${name} is required with OSTRA_EMAIL_PROVIDER=smtp`])) };
  }
  return {
    ok: true,
    value: {
      source: "settings",
      provider,
      from,
      fromName,
      host,
      port: value.OSTRA_SMTP_PORT,
      secure: value.OSTRA_SMTP_SECURE,
      user: value.OSTRA_SMTP_USER ?? null,
      password: value.OSTRA_SMTP_PASSWORD ?? null,
    },
  };
};
