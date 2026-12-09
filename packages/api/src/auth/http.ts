import { bodyCaps, bodyTooLarge, withCappedBody } from "../services/capped-body.ts";
import { withAuthClientIp } from "../services/client-address.ts";
import { foreignOriginRefusal, fromPanelOrigin } from "../services/panel-origin.ts";
import type { ApiDeps } from "../trpc/context.ts";

/**
 * better-auth's routes (`/api/auth/*`, ADR 0003). A request that changes something from any origin
 * but the panel's own is refused before better-auth reads it (ticket 25, ADR 0068 "The panel's own
 * defences"): better-auth checks `Origin` itself on a request with cookies, except under a test
 * runner, and this holds in every environment. A client that isn't a browser names no origin.
 *
 * better-auth's rate limit (sign-in's 3 tries in 10 seconds) counts the client by the address the
 * panel's server stamped, never by a header the client wrote (the security review's M-2). A body
 * over `bodyCaps.auth` is refused before better-auth reads it (L-4).
 */
export const handleAuthRequest = async (deps: Pick<ApiDeps, "auth" | "settings" | "logger">, request: Request): Promise<Response> => {
  if (!fromPanelOrigin(request, deps.settings.publicUrl)) {
    deps.logger.info("auth.foreign-origin-refused", { method: request.method });
    return foreignOriginRefusal();
  }
  const capped = await withCappedBody(request, bodyCaps.auth);
  if (capped === null) {
    deps.logger.info("auth.body-too-large", { method: request.method });
    return bodyTooLarge();
  }
  return deps.auth.handler(withAuthClientIp(capped));
};
