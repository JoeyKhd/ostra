import { handleMcpOAuthCallback } from "@ostra/api";

import { getApiDeps } from "@/server/deps";

// Milestone 16 (F-174/c4, ADR 0079, ticket 09): OAuth 2.1 callback for remote MCP connectors and
// Google Workspace 3LO Web OAuth. Verifies the signed-in organization admin session, validates
// single-use state and strict RFC 9207 `iss`, exchanges the code, and redirects back to
// `/organization/library/connectors/<id>` without putting codes, states or tokens in query params.

export const dynamic = "force-dynamic";

export const GET = async (request: Request): Promise<Response> => {
  const deps = await getApiDeps();
  return handleMcpOAuthCallback(deps, request);
};
