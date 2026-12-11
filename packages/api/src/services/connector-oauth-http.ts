import { buildCimdDocument } from "@ostra/domain";
import { TRPCError } from "@trpc/server";

import { appRouter } from "../routers/app-router.ts";
import { createContext } from "../trpc/context.ts";
import type { ApiDeps } from "../trpc/context.ts";
import { createCallerFactory } from "../trpc/init.ts";

// Milestone 16 (F-174/c3, F-174/c4, ADR 0079, ticket 09):
// HTTP route handlers backing Next.js `/api/oauth/mcp-client.json` (Client ID Metadata Document)
// and `/api/oauth/mcp/callback` (OAuth 2.1 authorization return). Never puts authorization codes,
// states, verifiers, or tokens in redirect URLs, error messages, or logs.

const createCaller = createCallerFactory(appRouter);

const OAUTH_REFUSALS: Readonly<Record<string, string>> = {
  access_denied: "Authorization was declined, so the connector was not connected. Try again when you are ready.",
  invalid_scope: "The connector refused the requested permissions. Check your app settings and try again.",
};

/**
 * Serves ostra's MCP Client ID Metadata Document (`GET /api/oauth/mcp-client.json`) when
 * `OSTRA_PUBLIC_URL` is a public, non-private `https://` origin; returns `404` on localhost or
 * private RFC 6890 hosts (F-174/c3, Q402).
 */
export const serveMcpCimdDocument = (publicUrl: string): Response => {
  const document = buildCimdDocument(publicUrl);
  if (document === null) {
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }
  return new Response(JSON.stringify(document), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
};

/**
 * Completes an MCP OAuth 2.1 callback (`GET /api/oauth/mcp/callback`): verifies the signed-in
 * organization admin session, checks `code`, `state`, and exact RFC 9207 `iss`, completes the
 * code exchange, and redirects to `/organization/library/connectors/<id>` (or back to the
 * Connectors tab with a plain-English error). Never echoes codes, states, or tokens.
 */
export const handleMcpOAuthCallback = async (deps: ApiDeps, request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const fallback = new URL("/organization/library", url);
  fallback.searchParams.set("tab", "connectors");

  const refused = url.searchParams.get("error");
  if (refused !== null && refused.trim() !== "") {
    fallback.searchParams.set(
      "error",
      OAUTH_REFUSALS[refused.trim()] ?? "The connector did not complete sign-in. Try connecting again.",
    );
    return Response.redirect(fallback, 303);
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code === null || state === null || code.trim() === "" || state.trim() === "") {
    fallback.searchParams.set("error", "The connector did not send the sign-in details back. Start connecting again.");
    return Response.redirect(fallback, 303);
  }

  const iss = url.searchParams.get("iss");
  const caller = createCaller(await createContext(deps, { headers: request.headers, resHeaders: new Headers() }));
  try {
    const done = await caller.library.connectors.completeOAuth({
      code,
      state,
      ...(iss === null ? {} : { iss }),
    });
    const detail = new URL(`/organization/library/connectors/${done.itemId}`, url);
    detail.searchParams.set("connected", "1");
    return Response.redirect(detail, 303);
  } catch (error) {
    fallback.searchParams.set(
      "error",
      error instanceof TRPCError
        ? error.message
        : "Connecting this connector failed. Start connecting again.",
    );
    return Response.redirect(fallback, 303);
  }
};
