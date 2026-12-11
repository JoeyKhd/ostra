// @ostra/api: the tRPC routers, the auth configuration and the live stream. `apps/web` serves them;
// `apps/core` imports `@ostra/api/auth` to check a device session with the same configuration.
export { appRouter } from "./routers/app-router.ts";
export type { AppRouter } from "./routers/app-router.ts";
export { createContext } from "./trpc/context.ts";
// Milestone 8 (ticket 25): `/api/trpc`, refusing a change from any origin but the panel's own.
export { handleTrpcRequest } from "./trpc/http.ts";
export { handleAuthRequest } from "./auth/http.ts";
// The security review's M-2: the client address the rate limits count, stamped as the server parses each request.
export { installClientAddressStamp } from "./services/client-address.ts";
export type { ApiDeps, ApiSettings, Context, CreateContextInput } from "./trpc/context.ts";
export { createCallerFactory } from "./trpc/init.ts";
export { createCatalogSource } from "./catalog/catalog-source.ts";
export type { CatalogSource, CreateCatalogSourceInput } from "./catalog/catalog-source.ts";
export { createStreamHub } from "./stream/hub.ts";
export type { StreamHub, CreateStreamHubInput } from "./stream/hub.ts";
export { createApiRuntime } from "./runtime.ts";
export type { ApiRuntime, ApiRuntimeInput } from "./runtime.ts";
export { createModelsDevCatalogSource, MODELS_DEV_URL } from "./catalog/models-dev.ts";
export type { ModelsDevCatalogInput } from "./catalog/models-dev.ts";
export type { BlobBody, BlobReadResult, BlobStoreView, BlobUploadResult, CoreBlobReaderOptions } from "./services/blob-store-view.ts";
export { blobBytes, coreBlobReader } from "./services/blob-store-view.ts";
export { handleCliRequest, CLI_CLIENT_ID } from "./services/cli-http.ts";
export { startGitHubLink, completeGitHubLink } from "./services/github-link.ts";
export { serveCheckOutput } from "./services/check-output.ts";
export { serveTaskAttachment } from "./services/attachment-download.ts";
export { appLogDownloadPath, serveTaskAppLog } from "./services/app-log-download.ts";
export { corePanelUploader } from "./services/panel-blobs.ts";
export type { PanelUploaderOptions } from "./services/panel-blobs.ts";
export { serveSkillFileUpload } from "./services/skill-file-upload.ts";
export { serveAuditExport } from "./services/audit-log.ts";
// Milestone 9 (ticket 14): a member's upload through the panel to core, and a sent file's download.
export { serveMessageFileUpload, UPLOAD_FORM_OVERHEAD_BYTES } from "./services/message-file-upload.ts";
export { serveTaskFile } from "./services/message-file-download.ts";
export { corePanelFileUploader, PANEL_FILE_UPLOAD_TIMEOUT_MS } from "./services/panel-files.ts";
export type { MessageFileUploader, MessageFileUploadInput, MessageFileUploadResult } from "./services/panel-files.ts";
export type { PeopleFiles, TaskFileView, TaskLinkedDocView, TicketAttachmentView, TicketContextView, TicketFailure, TicketFileFrom, TicketRoundView } from "./routers/task-files.ts";
export type { LinkedMeetingNoteForTask, LinkedMeetingNoteForTicket } from "./routers/meetings.ts";
// Milestone 8 (ticket 20): a view's stream and input, relayed to core, and the viewer page's data.
export { previewRouteErrorCodeSchema, servePreviewInput, servePreviewStream } from "./services/preview-relay.ts";
export type { PreviewRouteErrorCode } from "./services/preview-relay.ts";
export { PREVIEW_LINK_HEADER } from "./services/preview-link-tries.ts";
export { previewViewerPageSchema, sharedPreviewPageSchema } from "./routers/previews.ts";
export type { PreviewViewerPage, SharedPreviewPage } from "./routers/previews.ts";
export type { PreviewRelay } from "./trpc/context.ts";
export type { GitHubLinkOutcome, GitHubLinkResult, GitHubLinkStart } from "./services/github-link.ts";
export type { LinearTrackerAuth, TrackerDirectory, TrackerLookup } from "./services/trackers.ts";
export { createLinearAppKit, linearEndpoints, linearScopes, linearWebhookEvents } from "./services/linear-app.ts";
export type { LinearEndpoints } from "./services/linear-app.ts";
export { adapterAgentEffort, shippedAgentEffort } from "./services/agent-effort.ts";
export type { AgentEffort, EffortAgent, EffortLevelsInput, ReasoningEffortCapability } from "./services/agent-effort.ts";
// Milestone 15 (F-057, F-167..F-169, ticket 07): Slack connect kit for the panel API.
export { createSlackConnectKit, SLACK_CONNECT_TIMEOUT_MS } from "./services/slack-connect.ts";
export type { SlackApiKit, SlackChannelSummary, SlackConnectKitOptions, SlackListChannelsResult, SlackPostDmResult } from "./services/slack-connect.ts";
// Milestone 16 (F-173..F-179, ADR 0079, ticket 09): MCP OAuth CIMD & callback HTTP routes and connector view types.
export { serveMcpCimdDocument, handleMcpOAuthCallback } from "./services/connector-oauth-http.ts";
export type {
  ConnectorAuthKind,
  ConnectorExternalIdentity,
  ConnectorPendingToolsDiff,
  ConnectorView,
  GalleryConnectorCatalogEntry,
} from "./routers/connectors.ts";
