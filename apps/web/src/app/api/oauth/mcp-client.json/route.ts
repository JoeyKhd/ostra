import { serveMcpCimdDocument } from "@ostra/api";

import { getApiDeps } from "@/server/deps";

// Milestone 16 (F-174/c3, Q402, ADR 0079, ticket 09): serves ostra's MCP Client ID Metadata
// Document (CIMD) when `OSTRA_PUBLIC_URL` is a public non-private `https://` origin, and returns
// `404` on localhost or private networks.

export const dynamic = "force-dynamic";

export const GET = async (): Promise<Response> => {
  const deps = await getApiDeps();
  return serveMcpCimdDocument(deps.settings.publicUrl);
};
