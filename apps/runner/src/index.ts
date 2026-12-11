// @ostra/runner: the `ostra` CLI. `main.ts` is the program; these are its parts, for tests and
// for the sidecar image.
export { runCli, exitCodes } from "./cli/cli.ts";
export type { CliDeps, RunSignedIn, RunSidecar } from "./cli/cli.ts";
export { RUNNER_VERSION } from "./version.ts";
// Milestone 5 (ticket 18): the connection on its own, for core's tests of the HTTP fallback against
// the real gateway, and the load test's simulated runners (ticket 34).
export { startConnection } from "./connection/peer.ts";
export type { CommandHandlers, CommandOutcome, ConnectionHooks, ConnectionOptions, ConnectionReport, PeerStatus, RunnerConnection, SessionChannel, SessionRef, TokenSource } from "./connection/peer.ts";
export type { Carrier, FallbackReason, NetworkOptions, Transport } from "./connection/http-carrier.ts";
// Milestone 5 (ticket 19): the whole `ostra runner` start, for core's test of a pool runner's join,
// approval and reports against the real gateway.
export { runSignedInRunner } from "./run-runner.ts";
export { createCapturingTerminal } from "./cli/terminal.ts";
export type { Terminal } from "./cli/terminal.ts";
// Ticket 34: what a simulated runner needs to join like a real one: its key pair, `register` with a
// join token, and its access tokens. No behaviour changes; the load test's runners are these.
export { generateRunnerKeyPair } from "./identity/key-pair.ts";
export type { RunnerKeyPair } from "./identity/key-pair.ts";
export { register } from "./server/register.ts";
export type { RegisterInput, RegisterProof } from "./server/register.ts";
export { createAccessTokens } from "./server/access-token.ts";
export type { AccessTokens, AccessTokensInput } from "./server/access-token.ts";
export type { CallFailure, CallResult } from "./server/http.ts";
// Milestone 8 (ticket 22): the box's side of a tunnel view, for core's test of its own tunnel code
// against the runner's (`apps/core/src/previews/runner-tunnel.test.ts`).
export { openPreviewConnection } from "./connection/preview-connection.ts";
export type { PreviewConnectionFailure, PreviewConnectionResult } from "./connection/preview-connection.ts";
export { TUNNEL_NEEDS_WEBSOCKET } from "./connection/peer.ts";
export { createPreviewViews, RUNNER_PREVIEW_SUPPORT } from "./task-host/preview-views.ts";
export type { PreviewViews, PreviewViewsDeps } from "./task-host/preview-views.ts";
// Milestone 8 (ticket 24): the member's CLI session file, for core's test of `ostra preview` against
// the web app's route, core's tunnel and the runner's side (`apps/core/src/previews/cli-preview.test.ts`).
export { cliSessionPath, saveCliSession } from "./cli/cli-session.ts";
export type { CliSessionFile } from "./cli/cli-session.ts";
// Milestone 8 (ticket 18): the box's side of a browser view, for core's test of its own preview code
// against the runner's (`apps/core/src/previews/runner-stream.test.ts`): the runner's own link to
// core, the box's browser, its shared pages, its app processes and its pictures.
export { runnerServerLink } from "./task-host/server-link.ts";
export type { McpRefreshResult, ServerLink } from "./task-host/server-link.ts";
// Milestone 16 (ticket 05, F-174, ADR 0079): the sidecar's MCP proxy, for core's scripted
// connectors-and-docs flow test (`apps/core/src/library/connectors-and-docs-flow.test.ts`).
export { parseInsufficientScopeHeader, startMcpProxy } from "./sidecar/mcp-proxy.ts";
export type { McpProxy, McpProxyOptions, McpProxyRoute, McpRouteRefreshResult } from "./sidecar/mcp-proxy.ts";
export { boxBrowser } from "./browser/box-browser.ts";
export type { BoxBrowserHolder, BoxBrowserReport } from "./browser/box-browser.ts";
export { createSharedPages } from "./task-host/shared-pages.ts";
export type { SharedPages } from "./task-host/shared-pages.ts";
export { createAppProcesses } from "./task-host/app-processes.ts";
export type { AppProcesses } from "./task-host/app-processes.ts";
export { createAppPictures } from "./task-host/app-pictures.ts";
export type { AppPictures } from "./task-host/app-pictures.ts";
export type { StreamAim } from "./task-host/preview-views.ts";
