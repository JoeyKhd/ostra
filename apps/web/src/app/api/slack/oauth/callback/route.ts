import { appRouter, createCallerFactory, createContext } from "@ostra/api";
import { TRPCError } from "@trpc/server";

import { getApiDeps } from "@/server/deps";

// Milestone 15, ticket 07 (F-057, F-167; ADR 0078): Slack OAuth v2 consent return. Slack redirects
// here with `code` and `state`, or with `error` (such as `access_denied`). The router verifies the
// single-use SHA-256 state hash in this organization, exchanges the code, checks workspace
// uniqueness, stores tokens as `SecretRef`s, and activates the installation. Redirects back to
// `/organization/slack` with plain-word status — never leaking codes, states or tokens.

const createCaller = createCallerFactory(appRouter);

export const dynamic = "force-dynamic";

const SLACK_REFUSALS: Readonly<Record<string, string>> = {
  access_denied: "Slack consent was declined, so the workspace was not connected. Try again when you are ready.",
};

export const GET = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const back = new URL("/organization/slack", url);

  const refused = url.searchParams.get("error");
  if (refused !== null) {
    back.searchParams.set("error", SLACK_REFUSALS[refused] ?? "Slack did not complete the installation. Try again.");
    return Response.redirect(back, 303);
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (code === null || state === null || code.trim() === "" || state.trim() === "") {
    back.searchParams.set("error", "Slack did not send the consent details back. Start the installation again.");
    return Response.redirect(back, 303);
  }

  const deps = await getApiDeps();
  const caller = createCaller(await createContext(deps, { headers: request.headers, resHeaders: new Headers() }));
  try {
    const done = await caller.slack.installations.completeOAuth({ code, state });
    if (done.ok) {
      back.searchParams.set("connected", "1");
      return Response.redirect(back, 303);
    }
    back.searchParams.set("error", done.message);
    return Response.redirect(back, 303);
  } catch (error) {
    back.searchParams.set(
      "error",
      error instanceof TRPCError ? error.message : "Connecting Slack failed. Start the installation again.",
    );
    return Response.redirect(back, 303);
  }
};
