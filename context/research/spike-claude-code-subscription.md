# Spike: does Claude Code's subscription token go through a base URL ostra controls?

**Status:** Research, 2026-12-09. Feeds ADR 0062 (Claude Code over ACP, to be amended for a member's subscription) and the runner's key proxy (`apps/runner/src/sidecar/key-proxy.ts`). The reading behind it, with the Agent SDK's and the binary's citations, is `claude-code-acp.md` sections 7 and 8.

**Question.** With `CLAUDE_CODE_OAUTH_TOKEN` set to a placeholder and `ANTHROPIC_BASE_URL` pointing at a local recording server, does Claude Code send its requests to that base URL, and with which auth headers and `anthropic-beta` values? Does it refuse a custom base URL in OAuth mode, or call another host (claude.ai, console.anthropic.com, statsig, sentry) first? The same with an `ANTHROPIC_API_KEY` placeholder, for comparison. And, since the key proxy sees every response, what Claude Code and the ACP adapter make of the `anthropic-ratelimit-unified-*` headers near a subscription's limit and at it.

**Method.**

- **What ran:** `@agentclientprotocol/claude-agent-acp@0.116.0`, its pinned `@anthropic-ai/claude-agent-sdk@0.3.337`, and the Claude Code 2.1.337 binary of the SDK's win32-x64 package, installed with `--ignore-scripts` into a scratch folder outside the repo (`R/run.json:2-7`). Windows 11, Node 24.14.0 (`R/run.json:3-4`). The code and the exact commands are in `SPIKE/README.md`.
- **Ten cases** (`SPIKE/README.md`, "Cases"): `claude -p hi --output-format json` on an OAuth placeholder (with and without `HTTPS_PROXY`, and in a real token's `sk-ant-oat01-` prefix), on a key placeholder, and on both; the ACP adapter with `--hide-claude-auth` (`initialize`, `session/new`, `session/prompt` "hi") on each placeholder; and three limit cases, where the recorder answered with made-up near-limit or at-limit `anthropic-ratelimit-unified-*` headers.
- **The recorder** (`SPIKE/recorder.mjs`) stood in for the Messages API on 127.0.0.1 and, through `HTTPS_PROXY`, for every other host (recorded and refused). It recorded the method, path, header **names**, which header held each placeholder and in what shape, the `anthropic-beta` values, and the body's shape (top-level keys, model, which of Claude Code's own identity lines each system block starts with). No header value other than `anthropic-beta` was logged. A TCP watch (`SPIKE/net-watch.ps1`) polled the process tree's connections every 100 ms, from before the child started, for any non-loopback endpoint.
- **Safety:** each case got fresh folders for `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `CLAUDE_CONFIG_DIR`, an environment built from an allowlist, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `DISABLE_AUTOUPDATER` at `1`, and random placeholders (`SPIKE/run.mjs`, `buildEnv`; the names are in each summary's `envNames`, e.g. `R/cli-oauth.summary.json:13-43`). No real credential was used. The machine's own Claude Code login file was untouched (`R/run.json:20`).

**Source links.** `SPIKE` means `spikes/claude-code-subscription-base-url/`, and `R` its `results/` folder. Each case wrote `R/<case>.requests.jsonl` (one line per request the recorder saw), `R/<case>.net.jsonl` (the TCP watch) and `R/<case>.summary.json`. `[N…]`, `[T…]` and `[B…]` are sources in `claude-code-acp.md`.

## Answer

Yes. With a placeholder `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_BASE_URL` at the recorder, Claude Code, headless and through the ACP adapter under `--hide-claude-auth`, sent its one request, `POST /v1/messages?beta=true`, to the base URL, with the placeholder as `Authorization: Bearer <placeholder>`, no `x-api-key`, and `anthropic-beta` carrying `oauth-2025-04-20`. It didn't refuse the custom base URL and called no other host. On a key placeholder it sent `x-api-key` and no OAuth beta, and with both set the key won.

## Results

### Where the calls go

- **One request per case, to the base URL.** Every case's recorder log has one line, `POST /v1/messages?beta=true`, of kind `base-url` (`R/<case>.requests.jsonl:1`; `"requests": 1`, e.g. `R/cli-oauth.summary.json:44-47`, `R/acp-oauth.summary.json:44`). No `HEAD /api/hello`, no `count_tokens`, no `/api/oauth/profile` or `/api/oauth/usage`, no model list.
- **No other host.** No request reached the recorder through `HTTPS_PROXY`, and the TCP watch saw no non-loopback endpoint in any case (`R/<case>.net.jsonl:2`, `"remoteEndpoints":0`), including `cli-oauth-noproxy`, run without `HTTPS_PROXY` (`R/cli-oauth-noproxy.summary.json:11`). This is with the four traffic variables set; with them off it wasn't run.
- **No refusal of the base URL in OAuth mode.** The OAuth cases ended normally: `"result": "spike reply"`, `terminal_reason: "completed"`, exit 0 (`R/cli-oauth.summary.json:55-70`); over ACP, `stopReason: "end_turn"` (`R/acp-oauth.summary.json:87-91`).

### The credential header

| Case | Credential set | Where the placeholder went | Source |
|---|---|---|---|
| `cli-oauth`, `acp-oauth` | `CLAUDE_CODE_OAUTH_TOKEN` | `authorization`, as `Bearer <placeholder>`; not in the URL or body | `R/cli-oauth.requests.jsonl:1`, `R/acp-oauth.requests.jsonl:1` |
| `cli-oauth-shaped` | the same, in a real token's prefix (`sk-ant-oat01-spike-placeholder-…`) | the same | `R/cli-oauth-shaped.summary.json:9`, `R/cli-oauth-shaped.requests.jsonl:1` |
| `cli-apikey`, `acp-apikey` | `ANTHROPIC_API_KEY` | `x-api-key`, exactly | `R/cli-apikey.requests.jsonl:1`, `R/acp-apikey.requests.jsonl:1` |
| `cli-both` | both | `x-api-key` only; the OAuth placeholder in no header | `R/cli-both.summary.json:5-7`, `R/cli-both.requests.jsonl:1` |

The token's shape made no difference: the `ostra-fake-…` placeholder, the shape of the key proxy's own fake keys (`createFakeKey`, `key-proxy.ts:123`), was sent the same way as the `sk-ant-oat01-` one.

### `anthropic-beta`

From `R/<case>.requests.jsonl:1`:

- **On the key (CLI):** `claude-code-20250219`, `interleaved-thinking-2025-05-14`, `context-management-2025-06-27`, `per-turn-control-2026-07-01`, `mid-conversation-tool-changes-2026-07-01`, `thinking-token-count-2026-05-13`, `advanced-tool-use-2025-11-20`, `effort-2025-11-24`.
- **On the OAuth token (CLI):** the same, plus `oauth-2025-04-20` and `extended-cache-ttl-2025-04-11`.
- **Through ACP**, each adds `dangerous-tool-use-2026-09-03`, `thinking-display-updates-2026-08-18` and `afk-mode-2026-01-31`.

### The rest of the request

- **The same header names on both credentials** apart from the credential: `accept`, `accept-encoding`, `anthropic-beta`, `anthropic-dangerous-direct-browser-access`, `anthropic-version`, `content-type`, `user-agent`, `x-app`, `x-claude-code-session-id` and the `x-stainless-*` set (`R/cli-oauth.requests.jsonl:1`, `R/cli-apikey.requests.jsonl:1`).
- **The same body shape:** keys `context_management`, `max_tokens`, `messages`, `metadata` (`user_id`), `model`, `output_config`, `stream`, `system`, `thinking`, `tools`; system block 0 is the 74-character attribution block `x-anthropic-billing-header:` with `cc_version` and `cc_entrypoint`, without `cache_control`; block 1 is "You are a Claude agent, built on Anthropic's Claude Agent SDK."; block 2 is the rest of the prompt (`R/cli-oauth.requests.jsonl:1`, `R/cli-apikey.requests.jsonl:1`).
- **A different default model** with no `ANTHROPIC_MODEL`: `claude-sonnet-5-5` on the OAuth token, `claude-opus-5-5` on the key (`R/cli-oauth.summary.json:67-69`, `R/cli-apikey.summary.json:67-68`, `R/cli-both.summary.json:70-71`). ostra sets `ANTHROPIC_MODEL`, so this doesn't reach a task.

### The ACP adapter under `--hide-claude-auth`

- `initialize` answered with `authMethods: []` on either credential (`R/acp-oauth.summary.json:66`, `R/acp-apikey.summary.json:66`).
- The flag didn't refuse the OAuth token: `session/new` and the prompt ran (`R/acp-oauth.summary.json:82-91`). The adapter's guard lets an environment token through by design [T8].
- The agent pushed `_auth/status_update` as `kind: "account"`, "Claude subscription", "OAuth token" on the token, and `kind: "api_key"`, "Anthropic API key", `ANTHROPIC_API_KEY` on the key, then ACP's own `auth/status_update` with `kind: "authenticated"` (`R/acp-oauth.summary.json:94-105`, `R/acp-apikey.summary.json:94-105`). Its stderr noted the account "carries no identity signal" (`R/acp-oauth.summary.json`, `stderr`): with only the `user:inference` scope, Claude Code knows no plan for the token [B7].

### Near the limit and at it

- **With no rate-limit headers at all,** the ACP stream still carried a `usage_update` with `_meta["_claude/rateLimit"]` `{status: "allowed", isUsingOverage: false}` (`R/acp-oauth.summary.json:127-134`).
- **Near the limit** (`acp-oauth-near-limit`: a 200 with made-up headers, five-hour window at 0.93, weekly at 0.41, overage off), ACP carried `status: "allowed_warning"`, `resetsAt` (Unix seconds), `rateLimitType: "five_hour"`, `utilization: 0.93`, `overageStatus: "rejected"`, `overageDisabledReason: "org_level_disabled"`, `isUsingOverage: false`, and `unifiedWindows` with each window's `utilization`, `resetsAt` and `status` (`R/acp-oauth-near-limit.summary.json:127-150`).
- **At the limit** (a 429 with made-up at-limit headers, `-status: rejected`, `-representative-claim: five_hour`, `-reset`, and a body with no reset time, `SPIKE/recorder.mjs:83-101`, `:202-206`), Claude Code didn't retry: one request (`R/cli-oauth-limit.requests.jsonl`). Headless it exited 1 with `is_error: true`, `terminal_reason: "api_error"` and "You've hit your 5-hour limit · resets <local time> (<machine time zone>)" (`R/cli-oauth-limit.summary.json:55-68`; the run redacted the clock time and zone). The reset came from the `-reset` header, the only place it was.
- **At the limit over ACP** the agent sent that text as an `agent_message_chunk`, and `session/prompt` failed with -32603, "Internal error: You've hit your 5-hour limit · resets …", and `data: {errorKind: "rate_limit"}`, with no `rateLimit` and no `resetsAt` (`R/acp-oauth-limit.summary.json:89-97`, `:121-125`). No `_claude/rateLimit` update came in that turn (`R/acp-oauth-limit.summary.json`, `notifications`), so the adapter had none to attach [T11].

### What it wrote

On the environment token Claude Code wrote, under the fresh `CLAUDE_CONFIG_DIR`, only `.claude.json`, its backup, a plugin store entry and the session transcript, and through ACP a `sessions/` lock and key file; no `.credentials.json`; nothing in the fresh home (`R/cli-oauth.summary.json:48-54`, `R/acp-oauth.summary.json:48-56`).

## What it means for the key proxy

The maintainer's design (`claude-code-acp.md`, note 2026-12-09) gives the agent a placeholder and has the proxy swap in the member's token. From the run:

1. **The agent's environment** for a subscription task: `CLAUDE_CODE_OAUTH_TOKEN=<fake key>` and `ANTHROPIC_BASE_URL=<proxy>`, with no `ANTHROPIC_API_KEY` and no `ANTHROPIC_AUTH_TOKEN`, since either would win over the token (`R/cli-both.requests.jsonl:1`; [D9] in `claude-code-acp.md`). The proxy's existing fake key works as the placeholder (`R/cli-oauth.summary.json:9`).
2. **The header to swap is `Authorization`.** The agent sends `Authorization: Bearer <fake>` (`R/cli-oauth.requests.jsonl:1`). The proxy already reads a presented key from `Authorization: Bearer` (`key-proxy.ts:125-140`), drops every credential header (`:107-118`, `:367`), and its `bearer` auth scheme sets `authorization: Bearer <real>` (`:249-252`). So a subscription is a model credential with the `bearer` scheme on the Anthropic Messages format, against `https://api.anthropic.com`.
3. **Keep `anthropic-beta` as the agent sends it; add nothing.** Claude Code itself adds `oauth-2025-04-20` when it runs on `CLAUDE_CODE_OAUTH_TOKEN` (`R/cli-oauth.requests.jsonl:1`). The proxy forwards every non-credential header as is (`key-proxy.ts:148-164`, `:367`), and must keep doing so: dropping that beta, or rewriting the header, would change what Anthropic sees. `anthropic-version` comes from the agent too. The body, with its attribution and identity system blocks, passes untouched. Whether Anthropic would accept the call without the beta is not settled (`claude-code-acp.md` 8.5), and doesn't need to be.
4. **Routes:** the only call is `POST /v1/messages?beta=true`; the proxy's route check reads the path without the query (`key-proxy.ts:212-221`, `:321`) and passes the query on (`:375`). Nothing else needs to be allowed.
5. **Rate limits:** the proxy forwards the response headers (`key-proxy.ts:390`), so it can read `anthropic-ratelimit-unified-*` on every response to show a member their five-hour and weekly use; the names and formats are in `claude-code-acp.md` 8.8. On a 429 it calls `onRateLimited` with `Retry-After` only (`:406-408`), and the server holds new work for at most the protocol's cap (`:241-246`). A subscription's 429 says when it resets in `anthropic-ratelimit-unified-reset` (Unix seconds) and which window in `-representative-claim`; the spike's 429 had no `Retry-After`, and Claude Code took the reset from that header. The hold should come from `-reset`, and it belongs to the member's token, not to every task on the provider. Whether a real 429 also carries `Retry-After` is not settled.
6. **A refused token** (401 or 403) still goes to `onUpstreamRefused` (`key-proxy.ts:403-405`): a setup-token token lasts a year ([D9]), and the fix is the member running `claude setup-token` again.
7. **No other egress** is needed for the agent, with the four traffic variables set (`R/<case>.net.jsonl:2`).

## Not settled

- **A real token.** The run used placeholders only, so whether Anthropic accepts a subscription token that comes through the proxy, and with what checks, wasn't seen. Calls with made-up tokens to Anthropic's API fail authentication before anything else (`claude-code-acp.md` [U1]).
- **A real 429** at a subscription's limit: its body, and whether it carries `Retry-After`. The spike's headers were made up in the names and formats Claude Code reads ([B11], [B12]).
- **Other platforms and settings:** only Windows, only with the four traffic variables set, only the bundled 2.1.337.
- **The terms.** Whether a member's runner may hold their token, and the proxy swap it in, is a question for the maintainer (`claude-code-acp.md` 8.10), not one this spike answers.
