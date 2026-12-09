import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

import { assertPublicEndpoint } from "./endpoint-guard.ts";
import type { AddressResolver, VettedAddress } from "./endpoint-guard.ts";

// A `fetch` for the calls the server makes to an address an admin typed: the snapshot registry's
// API (F-120) and the library's sources (F-145). Each call resolves its host, refuses a private,
// loopback, link-local, CGNAT or metadata address (`assertPublicEndpoint`), and connects to the
// very address it vetted, so a second lookup can't send it elsewhere (DNS rebinding). Every call
// is vetted on its own, so a redirect's next hop is vetted again when the caller follows it.
//
// An operator's own internal services are named in a list (`privateHosts`): a host on it is called
// as it is, through the platform's `fetch`, unchecked. `*` names every host.
//
// It never follows a redirect: the 3xx answer comes back as `redirect: "manual"` gives it, and the
// caller decides. A body is a string, bytes, a Blob or URLSearchParams.

/** The error a refused call rejects with: its message says why, and how an operator allows the host. */
export const PRIVATE_ADDRESS_REFUSED = "PrivateAddressRefused";

/** Whether a rejected call was refused for its address, rather than not answering. */
export const isPrivateAddressRefusal = (error: unknown): boolean => error instanceof Error && error.name === PRIVATE_ADDRESS_REFUSED;

const refusal = (message: string): Error => {
  const error = new Error(message);
  error.name = PRIVATE_ADDRESS_REFUSED;
  return error;
};

/** A `privateHosts` entry: `*`, or a host name or IP address (IPv6 in brackets), with an optional `:port`. */
export const PRIVATE_HOST_PATTERN = /^(?:\*|(?:(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?)$/;

const defaultPort = (url: URL): string => (url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80");

/** Whether the URL's host is on the list: by name or address alone, or with its port too. */
export const hostListed = (url: URL, privateHosts: readonly string[]): boolean => {
  const name = url.hostname.toLowerCase().replace(/\.$/, "");
  const port = defaultPort(url);
  return privateHosts.some((entry) => {
    if (entry === "*") {
      return true;
    }
    const withPort = /^(.*):(\d{1,5})$/.exec(entry);
    // An entry like `[::1]` has colons of its own: only a colon after the bracket is a port.
    if (withPort?.[1] !== undefined && withPort[2] !== undefined && (!withPort[1].includes(":") || withPort[1].endsWith("]"))) {
      return withPort[1] === name && withPort[2] === port;
    }
    return entry === name;
  });
};

export type GuardedFetchOptions = {
  /** An operator's own internal hosts, called unchecked (`hostListed`). Empty: every host is checked. */
  readonly privateHosts: readonly string[];
  /** The setting that lists them, named in a refusal's words. */
  readonly setting: string;
  /** Replaces the system resolver; for tests. */
  readonly resolve?: AddressResolver;
  /** What a listed host is called through. Default: the platform's `fetch`, read at each call. */
  readonly fetch?: typeof fetch;
};

type PinnedInit = {
  readonly method: string;
  readonly headers: Headers;
  readonly body: Buffer | null;
  readonly signal: AbortSignal | null;
};

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

const toHeaders = (raw: http.IncomingHttpHeaders): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) {
        headers.append(name, item);
      }
    }
  }
  return headers;
};

/** A body as bytes, from what a `fetch` call may be given. */
const bodyBytes = async (body: RequestInit["body"], headers: Headers): Promise<Buffer | null> => {
  if (body === undefined || body === null) {
    return null;
  }
  if (typeof body === "string") {
    return Buffer.from(body, "utf8");
  }
  if (body instanceof URLSearchParams) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    }
    return Buffer.from(body.toString(), "utf8");
  }
  if (body instanceof ArrayBuffer) {
    return Buffer.from(body);
  }
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof Blob) {
    return Buffer.from(await body.arrayBuffer());
  }
  throw new TypeError("the guarded fetch takes a string, bytes, a Blob or URLSearchParams as a body");
};

/** Why a signal aborted, as `fetch` rejects with it: its own reason (a `TimeoutError`), or an `AbortError`. */
const abortReason = (signal: AbortSignal): Error => {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new DOMException("This operation was aborted", "AbortError");
};

/**
 * One request to the address the guard vetted. The Host header and the TLS server name (so the
 * certificate check) stay the URL's own host name; only the socket goes to `vetted`.
 */
export const fetchPinned = (url: URL, vetted: VettedAddress, init: PinnedInit): Promise<Response> =>
  new Promise<Response>((resolve, reject) => {
    const { signal } = init;
    if (signal?.aborted === true) {
      reject(abortReason(signal));
      return;
    }
    const secure = url.protocol === "https:";
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const headers: Record<string, string> = {};
    for (const [name, value] of init.headers) {
      headers[name] = value;
    }
    headers["host"] = url.host;
    if (init.body !== null) {
      headers["content-length"] = String(init.body.length);
    }
    let incoming: http.IncomingMessage | null = null;
    const onAbort = (): void => {
      const reason = signal === null ? new DOMException("This operation was aborted", "AbortError") : abortReason(signal);
      request.destroy();
      incoming?.destroy();
      reject(reason);
    };
    const request = (secure ? https : http).request(
      {
        host: vetted.address,
        family: vetted.family,
        port: Number(defaultPort(url)),
        path: `${url.pathname}${url.search}`,
        method: init.method,
        headers,
        // The certificate is checked against the URL's own name, not the pinned address.
        ...(secure ? { servername: isIP(hostname) === 0 ? hostname : "" } : {}),
        agent: false,
      },
      (response) => {
        incoming = response;
        const status = response.statusCode ?? 0;
        if (status < 200 || status > 599) {
          response.destroy();
          signal?.removeEventListener("abort", onAbort);
          reject(new TypeError(`fetch failed: the server answered status ${String(status)}`));
          return;
        }
        const responseHeaders = toHeaders(response.headers);
        if (NULL_BODY_STATUSES.has(status) || init.method === "HEAD") {
          response.resume();
          signal?.removeEventListener("abort", onAbort);
          resolve(new Response(null, { status, statusText: response.statusMessage ?? "", headers: responseHeaders }));
          return;
        }
        let finished = false;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            response.on("data", (chunk: Buffer) => {
              if (finished) return;
              controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
              if ((controller.desiredSize ?? 1) <= 0) {
                response.pause();
              }
            });
            response.on("end", () => {
              if (finished) return;
              finished = true;
              signal?.removeEventListener("abort", onAbort);
              controller.close();
            });
            const fail = (error: unknown): void => {
              if (finished) return;
              finished = true;
              signal?.removeEventListener("abort", onAbort);
              controller.error(error);
            };
            response.on("error", fail);
            response.on("close", () => {
              if (!response.complete) {
                fail(signal?.aborted === true ? abortReason(signal) : new TypeError("fetch failed: the answer ended early"));
              }
            });
          },
          pull() {
            response.resume();
          },
          cancel() {
            finished = true;
            signal?.removeEventListener("abort", onAbort);
            response.destroy();
          },
        });
        resolve(new Response(body, { status, statusText: response.statusMessage ?? "", headers: responseHeaders }));
      },
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    request.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.aborted === true ? abortReason(signal) : new TypeError("fetch failed", { cause: error }));
    });
    request.end(init.body ?? undefined);
  });

/** The guarded `fetch` (above): a listed host as it is, any other only at a public address it vetted. */
export const createGuardedFetch =
  (options: GuardedFetchOptions): typeof fetch =>
  async (input, init) => {
    const original = input instanceof Request ? input : null;
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (hostListed(url, options.privateHosts)) {
      return (options.fetch ?? globalThis.fetch)(input, init);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new TypeError(`fetch failed: ${url.protocol} isn't http or https`);
    }
    const vetted = await assertPublicEndpoint(url, {
      allowPrivate: false,
      allowHint: `an operator can allow the host by naming it in ${options.setting}`,
      ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    });
    if (!vetted.ok) {
      throw vetted.error.code === "invalid-input" ? refusal(vetted.error.message) : new TypeError("fetch failed: the host name did not resolve");
    }
    const headers = new Headers(original?.headers);
    for (const [name, value] of new Headers(init?.headers)) {
      headers.set(name, value);
    }
    const method = (init?.method ?? original?.method ?? "GET").toUpperCase();
    const body = init?.body !== undefined ? await bodyBytes(init.body, headers) : original !== null && method !== "GET" && method !== "HEAD" ? Buffer.from(await original.arrayBuffer()) : null;
    const response = await fetchPinned(url, vetted.value, { method, headers, body, signal: init?.signal ?? original?.signal ?? null });
    if (init?.redirect === "error" && response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new TypeError("fetch failed: redirect mode is set to error");
    }
    return response;
  };
