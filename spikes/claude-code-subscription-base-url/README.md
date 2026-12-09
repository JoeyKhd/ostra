# Spike: does a subscription token go through a base URL ostra controls?

Throwaway code (`AGENTS.md`). The finding is `context/research/spike-claude-code-subscription.md`.

## The question

With `CLAUDE_CODE_OAUTH_TOKEN` set to a **placeholder** and `ANTHROPIC_BASE_URL` pointing at a local recording server, does Claude Code (the binary the pinned Agent SDK bundles, headless, and through the ACP adapter with `--hide-claude-auth`) send its model calls to that base URL, and with which auth headers and `anthropic-beta` values? Does it refuse a custom base URL in OAuth mode, or call another host first? The same with an `ANTHROPIC_API_KEY` placeholder, for comparison. And, since the runner's key proxy sees every response: what Claude Code and the ACP adapter make of the `anthropic-ratelimit-unified-*` headers near and at a subscription's limit.

## What it uses

- `@agentclientprotocol/claude-agent-acp@0.116.0`, which pins `@anthropic-ai/claude-agent-sdk@0.3.337`, whose platform package carries Claude Code 2.1.337. Installed with `--ignore-scripts` into a scratch folder **outside the repo**; never committed.
- Node 22 or later, no dependency. Windows for the TCP watch (`net-watch.ps1`); elsewhere the run works without it.

## Files

- `recorder.mjs`: the stand-in for the Messages API and a refusing forward proxy. It records the method, path, header **names**, which header carries each placeholder and in what shape (never a value), the `anthropic-beta` values, the body's `model`, `stream`, top-level keys and `metadata` keys, and, per system block, only which of Claude Code's own identity lines or attribution prefix it starts with (with the attribution block's field names). It answers `POST /v1/messages` with a canned reply (SSE when asked to stream), held 3 s so the TCP watch sees any connection opened beside it; in the `limit` cases with a 429 carrying made-up `anthropic-ratelimit-unified-*` headers. `CONNECT` and absolute-form requests (anything sent through `HTTPS_PROXY`) are recorded with their host and refused with a 403.
- `run.mjs`: the driver. Each case gets a fresh folder for `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and `CLAUDE_CONFIG_DIR`, an environment built from an allowlist (never the parent's), random placeholders, and `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `DISABLE_AUTOUPDATER` set to `1`. It records the machine's own `~/.claude/.credentials.json` modification time before and after (never its content).
- `net-watch.ps1`: polls the TCP connections of the driver's process tree every 100 ms, from before the child starts, and writes every remote endpoint that isn't loopback: a backstop for a call that ignores `HTTPS_PROXY`.
- `results/`: what the run of 2026-12-09 wrote. Per case, `<case>.requests.jsonl` (the recorder), `<case>.net.jsonl` (the TCP watch) and `<case>.summary.json` (exit, the CLI's JSON result or the ACP steps and notifications, the files written under the fresh config folder); `run.json` for the whole run.

## Cases

| Case | Runs | Credential | Recorder answers |
|---|---|---|---|
| `cli-oauth` | `claude -p hi --output-format json` | `CLAUDE_CODE_OAUTH_TOKEN=ostra-fake-…` | canned 200 |
| `cli-oauth-noproxy` | the same, without `HTTPS_PROXY` (only the TCP watch sees other hosts) | the same | canned 200 |
| `cli-oauth-shaped` | the same | `CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-spike-placeholder-…` (made up, in a real token's prefix) | canned 200 |
| `cli-apikey` | the same | `ANTHROPIC_API_KEY=ostra-fake-…` | canned 200 |
| `cli-both` | the same | both, each its own placeholder | canned 200 |
| `acp-oauth` | `node …/claude-agent-acp/dist/index.js --hide-claude-auth`, then `initialize`, `session/new`, `session/prompt` "hi" (ACP v1) | OAuth placeholder | canned 200 |
| `acp-apikey` | the same | API key placeholder | canned 200 |
| `acp-oauth-near-limit` | the same | OAuth placeholder | canned 200 with made-up near-limit `anthropic-ratelimit-unified-*` headers |
| `acp-oauth-limit` | the same | OAuth placeholder | 429 with made-up at-limit headers |
| `cli-oauth-limit` | `claude -p` | OAuth placeholder | 429 with made-up at-limit headers |

## Commands

From the repo root, in Git Bash on Windows (any shell works; the paths are the only difference):

```sh
SCRATCH="$TEMP/cc-acp"            # any empty folder outside the repo
mkdir -p "$SCRATCH/install" "$SCRATCH/work"
cd "$SCRATCH/install"
echo '{"name":"cc-acp-install","private":true}' > package.json
npm install --ignore-scripts --no-audit --no-fund --save-exact @agentclientprotocol/claude-agent-acp@0.116.0
cd -

node spikes/claude-code-subscription-base-url/run.mjs --install "$SCRATCH/install" --work "$SCRATCH/work"
# one case:  … --case acp-oauth
```

No real credential is needed or read anywhere: every placeholder is random, and every request that left the CLI went to the recorder on 127.0.0.1.
