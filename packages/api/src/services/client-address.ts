import { randomBytes } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { BlockList, isIPv4, isIPv6 } from "node:net";

// The client's address, as the panel's rate limits count it (the pre-launch security review's
// M-2). A route handler under Next.js never sees the socket, and Next.js fills `X-Forwarded-For`
// from it only when the request has none: a client that sends its own, fresh on each try, would
// open a fresh window each time, sign-in's included. So the panel stamps each request itself, as
// Node.js parses it and before Next.js reads it, through Node's `http.server.request.start`
// diagnostics channel:
//
// - The address is the socket's. Only when the socket's address is a listed proxy
//   (`OSTRA_TRUSTED_PROXIES`) is `X-Forwarded-For` read, from the right, past every listed proxy:
//   the first address that isn't one is the client's.
// - The stamp is `x-ostra-client-address: <secret> <address>`, written over whatever the client
//   sent under that name. The secret is this process's, so a request that arrived before the stamp
//   was installed, still carrying a client's own value, is read as no address at all.
// - better-auth reads the address from `x-ostra-client-ip`, which `handleAuthRequest` writes from
//   the stamp and nothing else.

/** The header the stamp writes on every request the panel's server parses. */
export const CLIENT_ADDRESS_HEADER = "x-ostra-client-address";

/** The header better-auth's rate limit reads the client's address from (`advanced.ipAddress`). */
export const AUTH_CLIENT_IP_HEADER = "x-ostra-client-ip";

/** What a request whose address isn't known is counted under: one window for all of them. */
export const UNKNOWN_CLIENT = "unknown";

type StampState = {
  /** This process's secret, which a stamp carries and a client can't know. */
  readonly secret: string;
  /** The listed proxies. */
  trusted: BlockList;
  subscribed: boolean;
};

const STATE_KEY = Symbol.for("ostra.client-address");

const isStampState = (value: unknown): value is StampState =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, "secret") === "string" && Reflect.get(value, "trusted") instanceof BlockList;

// Next.js bundles this module more than once (its start hook, each route), so the state is the
// process's own, on `globalThis`, and every copy reads the same secret.
const stampState = (): StampState => {
  const found: unknown = Reflect.get(globalThis, STATE_KEY);
  if (isStampState(found)) {
    return found;
  }
  const created: StampState = { secret: randomBytes(24).toString("base64url"), trusted: new BlockList(), subscribed: false };
  Reflect.set(globalThis, STATE_KEY, created);
  return created;
};

/** An address as the stamp keeps it: an IPv4 one mapped into IPv6 is its IPv4 form. `null` for anything that isn't an address. */
const addressOf = (raw: string | undefined): { readonly address: string; readonly family: "ipv4" | "ipv6" } | null => {
  if (raw === undefined) {
    return null;
  }
  let text = raw.trim();
  // A proxy may write `[v6]:port` or `v4:port`.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(text);
  if (bracketed?.[1] !== undefined) {
    text = bracketed[1];
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(text)) {
    text = text.slice(0, text.lastIndexOf(":"));
  }
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  if (mapped?.[1] !== undefined) {
    text = mapped[1];
  }
  if (isIPv4(text)) {
    return { address: text, family: "ipv4" };
  }
  if (isIPv6(text)) {
    return { address: text.toLowerCase(), family: "ipv6" };
  }
  return null;
};

/** The proxies `OSTRA_TRUSTED_PROXIES` lists, as a block list. An entry that isn't an address or range is skipped (the settings refuse one). */
export const trustedProxiesOf = (entries: readonly string[]): BlockList => {
  const list = new BlockList();
  for (const entry of entries) {
    const [base, bits] = entry.split("/");
    const address = addressOf(base);
    if (address === null) {
      continue;
    }
    if (bits === undefined) {
      list.addAddress(address.address, address.family);
    } else {
      list.addSubnet(address.address, Number(bits), address.family);
    }
  }
  return list;
};

/**
 * The client's address for a request that came from `peer` with `forwardedFor`: the peer's own,
 * unless the peer is a listed proxy, then the nearest `X-Forwarded-For` hop that isn't one. A hop
 * that isn't an address ends the walk at the last one believed. `null` when the peer is no address.
 */
export const clientAddressFrom = (peer: string | undefined, forwardedFor: string | undefined, trusted: BlockList): string | null => {
  const socket = addressOf(peer);
  if (socket === null) {
    return null;
  }
  const listed = (address: { readonly address: string; readonly family: "ipv4" | "ipv6" }): boolean => trusted.check(address.address, address.family);
  let believed = socket;
  if (!listed(believed)) {
    return believed.address;
  }
  const hops = (forwardedFor ?? "").split(",").filter((hop) => hop.trim() !== "");
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = addressOf(hops[index]);
    if (hop === null) {
      return believed.address;
    }
    believed = hop;
    if (!listed(hop)) {
      return hop.address;
    }
  }
  return believed.address;
};

/** The headers of a request, as the stamp writes them: Node's `IncomingMessage.headers`. */
type IncomingHeaders = Record<string, string | string[] | undefined>;

/** Stamps one request Node.js parsed: the client's address under this process's secret, or no stamp. */
export const stampRequest = (request: { readonly headers: IncomingHeaders; readonly socket: { readonly remoteAddress?: string | undefined } }): void => {
  const state = stampState();
  const forwarded = request.headers["x-forwarded-for"];
  const address = clientAddressFrom(request.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(",") : forwarded, state.trusted);
  if (address === null) {
    Reflect.deleteProperty(request.headers, CLIENT_ADDRESS_HEADER);
    return;
  }
  request.headers[CLIENT_ADDRESS_HEADER] = `${state.secret} ${address}`;
};

const isIncomingHeaders = (value: unknown): value is IncomingHeaders => typeof value === "object" && value !== null;

/** The channel's message: `{ request, response, socket, server }` (Node.js's `http.server.request.start`). */
const stampMessage = (message: unknown): void => {
  if (typeof message !== "object" || message === null) {
    return;
  }
  const request: unknown = Reflect.get(message, "request");
  const socket: unknown = Reflect.get(message, "socket");
  if (typeof request !== "object" || request === null || typeof socket !== "object" || socket === null) {
    return;
  }
  const headers: unknown = Reflect.get(request, "headers");
  const remoteAddress: unknown = Reflect.get(socket, "remoteAddress");
  if (!isIncomingHeaders(headers)) {
    return;
  }
  stampRequest({ headers, socket: { remoteAddress: typeof remoteAddress === "string" ? remoteAddress : undefined } });
};

/**
 * Stamps every request this process's HTTP servers parse from now on, with `trustedProxies`
 * (`OSTRA_TRUSTED_PROXIES`). Called once at the panel's start; a second call only changes the list.
 */
export const installClientAddressStamp = (trustedProxies: readonly string[]): void => {
  const state = stampState();
  state.trusted = trustedProxiesOf(trustedProxies);
  if (!state.subscribed) {
    subscribe("http.server.request.start", stampMessage);
    state.subscribed = true;
  }
};

/** The client's address as the stamp gave it, or `unknown` when the request carries no stamp of this process's. */
export const clientAddressOf = (headers: Headers): string => {
  const stamp = headers.get(CLIENT_ADDRESS_HEADER);
  if (stamp === null) {
    return UNKNOWN_CLIENT;
  }
  const [secret, address, ...rest] = stamp.split(" ");
  return secret === stampState().secret && address !== undefined && address !== "" && rest.length === 0 ? address : UNKNOWN_CLIENT;
};

/** A stamp of `address`, as the panel's own server would write it: for tests that call a procedure as a client. */
export const stampOf = (address: string): string => `${stampState().secret} ${address}`;

/**
 * `request` as better-auth gets it: `x-ostra-client-ip` holds the stamped address and nothing a
 * client sent, and the stamp itself stays behind.
 */
export const withAuthClientIp = (request: Request): Request => {
  const address = clientAddressOf(request.headers);
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_ADDRESS_HEADER);
  headers.delete(AUTH_CLIENT_IP_HEADER);
  if (address !== UNKNOWN_CLIENT) {
    headers.set(AUTH_CLIENT_IP_HEADER, address);
  }
  return new Request(request, { headers });
};
