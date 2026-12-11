import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

// Minimal loopback RFC 6455 WebSocket server for the fake Slack Socket Mode transport (F-167,
// spec section 5.2; ADR 0078). Built directly on `node:http` + `node:crypto` with zero external
// dependencies: handles the HTTP/1.1 Upgrade handshake, RFC 6455 frame encode/decode (masked
// client frames, fragmentation, ping/pong, close), Slack's 10-connection-per-app cap, `hello`
// greetings, `events_api` / `interactive` / `disconnect` envelopes, `{ envelope_id }` ack
// tracking, and deterministic unacked redelivery onto another active connection. Test-only.

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;
const DEFAULT_MAX_CONNECTIONS = 10;
const DEFAULT_CONNECTION_TIME_SECONDS = 3600;
const DEBUG_RECONNECT_TIME_SECONDS = 360;

export type FakeSlackDisconnectReason = "warning" | "refresh_requested" | "link_disabled";

export type FakeSlackSocketConnection = {
  readonly id: string;
  readonly ticket: string;
  readonly connectedAt: number;
  readonly debugReconnects: boolean;
};

export type FakeSlackSocketAck = {
  readonly envelopeId: string;
  readonly connectionId: string;
  readonly payload: unknown;
  readonly receivedAt: number;
};

export type FakeSlackTrackedEnvelope = {
  readonly envelopeId: string;
  readonly type: "events_api" | "interactive";
  readonly payload: Readonly<Record<string, unknown>>;
  readonly connectionId: string;
  readonly acked: boolean;
  readonly retryAttempt: number;
};

export type FakeSlackPushOptions = {
  readonly envelopeId?: string;
  readonly connectionId?: string;
  readonly retryAttempt?: number;
  readonly retryReason?: string;
};

export type FakeSlackPushedEnvelope = {
  readonly envelopeId: string;
  readonly connectionId: string;
};

export type FakeSlackDisconnectOptions = {
  readonly connectionId?: string;
  readonly close?: boolean;
  readonly closeCode?: number;
};

export type FakeSlackRedeliverOptions = {
  readonly targetConnectionId?: string;
  readonly retryReason?: string;
};

export type FakeSlackRedeliverResult = {
  readonly delivered: boolean;
  readonly connectionId: string | null;
  readonly retryAttempt: number;
};

export type FakeSlackSocketServerOptions = {
  readonly appId: string;
  readonly path?: string;
  readonly maxConnections?: number;
  readonly approximateConnectionTimeSeconds?: number;
  readonly now: () => number;
  readonly consumeTicket: (ticket: string) => boolean;
};

export type FakeSlackSocketServer = {
  readonly pushEvent: (payload: Readonly<Record<string, unknown>>, options?: FakeSlackPushOptions) => FakeSlackPushedEnvelope;
  readonly pushInteractive: (payload: Readonly<Record<string, unknown>>, options?: FakeSlackPushOptions) => FakeSlackPushedEnvelope;
  readonly pushDisconnect: (reason: FakeSlackDisconnectReason, options?: FakeSlackDisconnectOptions) => boolean;
  readonly redeliverUnacked: (envelopeId: string, options?: FakeSlackRedeliverOptions) => FakeSlackRedeliverResult;
  readonly acks: () => readonly FakeSlackSocketAck[];
  readonly unackedEnvelopes: () => readonly FakeSlackTrackedEnvelope[];
  readonly connections: () => readonly FakeSlackSocketConnection[];
  readonly rejectedCount: () => number;
  readonly waitForConnections: (count: number, timeoutMs?: number) => Promise<void>;
  readonly waitForAck: (envelopeId: string, timeoutMs?: number) => Promise<FakeSlackSocketAck>;
  readonly closeConnection: (connectionId: string, code?: number) => boolean;
  readonly closeAll: () => void;
};

type LiveConnection = {
  readonly info: FakeSlackSocketConnection;
  readonly socket: Duplex;
  closed: boolean;
  readonly sendText: (text: string) => void;
  readonly close: (code?: number) => void;
};

type MutableEnvelopeRecord = {
  readonly envelopeId: string;
  readonly type: "events_api" | "interactive";
  readonly payload: Readonly<Record<string, unknown>>;
  connectionId: string;
  acked: boolean;
  retryAttempt: number;
};

const randomId = (prefix: string): string => `${prefix}${randomBytes(8).toString("hex")}`;

const encodeFrame = (opcode: number, payload: Buffer): Buffer => {
  const length = payload.length;
  if (length < 126) {
    const header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = length;
    return Buffer.concat([header, payload]);
  }
  if (length <= 0xffff) {
    const header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.allocUnsafe(10);
  header[0] = 0x80 | (opcode & 0x0f);
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(length), 2);
  return Buffer.concat([header, payload]);
};

const encodeCloseFrame = (code?: number): Buffer => {
  if (code === undefined) {
    return encodeFrame(OPCODE_CLOSE, Buffer.alloc(0));
  }
  const payload = Buffer.allocUnsafe(2);
  payload.writeUInt16BE(code, 0);
  return encodeFrame(OPCODE_CLOSE, payload);
};

const rejectUpgrade = (socket: Duplex, status: number, reason: string): void => {
  if (!socket.destroyed && socket.writable) {
    socket.write(`HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }
  socket.destroy();
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Attaches a loopback RFC 6455 Socket Mode server to an existing `node:http` server. */
export const attachFakeSlackSocketServer = (server: Server, options: FakeSlackSocketServerOptions): FakeSlackSocketServer => {
  const socketPath = options.path ?? "/socket";
  const maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  const approxTime = options.approximateConnectionTimeSeconds ?? DEFAULT_CONNECTION_TIME_SECONDS;

  const liveConnections = new Map<string, LiveConnection>();
  const acks: FakeSlackSocketAck[] = [];
  const envelopes = new Map<string, MutableEnvelopeRecord>();
  let rejected = 0;
  let roundRobinIndex = 0;

  type Waiter = { readonly resolve: () => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> };
  const connectionWaiters: { readonly count: number; readonly waiter: Waiter }[] = [];
  const ackWaiters = new Map<string, { readonly resolve: (ack: FakeSlackSocketAck) => void; readonly reject: (error: Error) => void; readonly timer: ReturnType<typeof setTimeout> }[]>();

  const notifyConnectionWaiters = (): void => {
    for (let i = connectionWaiters.length - 1; i >= 0; i -= 1) {
      const entry = connectionWaiters[i];
      if (entry !== undefined && liveConnections.size >= entry.count) {
        connectionWaiters.splice(i, 1);
        clearTimeout(entry.waiter.timer);
        entry.waiter.resolve();
      }
    }
  };

  const notifyAckWaiters = (ack: FakeSlackSocketAck): void => {
    const list = ackWaiters.get(ack.envelopeId);
    if (list === undefined) return;
    ackWaiters.delete(ack.envelopeId);
    for (const waiter of list) {
      clearTimeout(waiter.timer);
      waiter.resolve(ack);
    }
  };

  const handleClientText = (connectionId: string, rawText: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    const envelopeId = parsed["envelope_id"];
    if (typeof envelopeId !== "string" || envelopeId === "") return;
    const ack: FakeSlackSocketAck = {
      envelopeId,
      connectionId,
      payload: parsed["payload"],
      receivedAt: options.now(),
    };
    acks.push(ack);
    const tracked = envelopes.get(envelopeId);
    if (tracked !== undefined) {
      tracked.acked = true;
    }
    notifyAckWaiters(ack);
  };

  const handleUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const parsedUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (parsedUrl.pathname !== socketPath) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const ticket = parsedUrl.searchParams.get("ticket");
    if (ticket === null || !options.consumeTicket(ticket)) {
      rejected += 1;
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    if (liveConnections.size >= maxConnections) {
      rejected += 1;
      rejectUpgrade(socket, 429, "Too Many Requests");
      return;
    }
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string" || key.trim() === "") {
      rejected += 1;
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    const accept = createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const id = randomId("conn-");
    const debugReconnects = parsedUrl.searchParams.get("debug_reconnects") === "true";
    const info: FakeSlackSocketConnection = {
      id,
      ticket,
      connectedAt: options.now(),
      debugReconnects,
    };

    const writeRaw = (frame: Buffer): void => {
      if (!connection.closed && !socket.destroyed && socket.writable) {
        socket.write(frame);
      }
    };

    const connection: LiveConnection = {
      info,
      socket,
      closed: false,
      sendText: (text) => {
        writeRaw(encodeFrame(OPCODE_TEXT, Buffer.from(text, "utf8")));
      },
      close: (code) => {
        if (connection.closed) return;
        writeRaw(encodeCloseFrame(code));
        connection.closed = true;
        liveConnections.delete(id);
        socket.end();
      },
    };

    liveConnections.set(id, connection);

    let buffer: Buffer = Buffer.alloc(0);
    let fragments: Buffer[] = [];
    let fragmentOpcode: number | null = null;

    const drainFrames = (chunk: Buffer): void => {
      if (chunk.length > 0) {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
      }
      while (buffer.length >= 2) {
        const b0 = buffer[0];
        const b1 = buffer[1];
        if (b0 === undefined || b1 === undefined) break;
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLength = b1 & 0x7f;
        let offset = 2;

        if (payloadLength === 126) {
          if (buffer.length < 4) break;
          payloadLength = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLength === 127) {
          if (buffer.length < 10) break;
          payloadLength = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLength = masked ? 4 : 0;
        const frameEnd = offset + maskLength + payloadLength;
        if (buffer.length < frameEnd) break;

        let payload: Buffer;
        if (masked) {
          const m0 = buffer[offset] ?? 0;
          const m1 = buffer[offset + 1] ?? 0;
          const m2 = buffer[offset + 2] ?? 0;
          const m3 = buffer[offset + 3] ?? 0;
          const mask = [m0, m1, m2, m3] as const;
          payload = Buffer.allocUnsafe(payloadLength);
          const dataStart = offset + 4;
          for (let i = 0; i < payloadLength; i += 1) {
            const rawByte = buffer[dataStart + i] ?? 0;
            const maskByte = mask[i % 4] ?? 0;
            payload[i] = rawByte ^ maskByte;
          }
        } else {
          payload = Buffer.from(buffer.subarray(offset, offset + payloadLength));
        }

        buffer = buffer.subarray(frameEnd);

        if (opcode === OPCODE_CLOSE) {
          const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : undefined;
          connection.close(closeCode);
          return;
        }
        if (opcode === OPCODE_PING) {
          writeRaw(encodeFrame(OPCODE_PONG, payload));
          continue;
        }
        if (opcode === OPCODE_PONG) {
          continue;
        }
        if (opcode === OPCODE_TEXT || opcode === OPCODE_BINARY) {
          if (fin) {
            if (opcode === OPCODE_TEXT) {
              handleClientText(id, payload.toString("utf8"));
            }
          } else {
            fragmentOpcode = opcode;
            fragments = [payload];
          }
          continue;
        }
        if (opcode === OPCODE_CONTINUATION && fragmentOpcode !== null) {
          fragments.push(payload);
          if (fin) {
            const combined = Buffer.concat(fragments);
            const activeOpcode = fragmentOpcode;
            fragments = [];
            fragmentOpcode = null;
            if (activeOpcode === OPCODE_TEXT) {
              handleClientText(id, combined.toString("utf8"));
            }
          }
        }
      }
    };

    const cleanup = (): void => {
      connection.closed = true;
      liveConnections.delete(id);
    };

    socket.on("data", drainFrames);
    socket.on("close", cleanup);
    socket.on("end", cleanup);
    socket.on("error", cleanup);

    const hello = {
      type: "hello",
      num_connections: liveConnections.size,
      debug_info: {
        host: "fake-slack-socket",
        build_number: 1,
        approximate_connection_time: debugReconnects ? DEBUG_RECONNECT_TIME_SECONDS : approxTime,
      },
      connection_info: {
        app_id: options.appId,
      },
    };
    connection.sendText(JSON.stringify(hello));

    if (head.length > 0) {
      drainFrames(head);
    }
    notifyConnectionWaiters();
  };

  server.on("upgrade", handleUpgrade);

  const pickConnection = (connectionId?: string): LiveConnection => {
    if (connectionId !== undefined) {
      const target = liveConnections.get(connectionId);
      if (target === undefined) {
        throw new Error(`fake Slack Socket Mode connection not found: ${connectionId}`);
      }
      return target;
    }
    const list = [...liveConnections.values()];
    if (list.length === 0) {
      throw new Error("fake Slack Socket Mode has no active connections");
    }
    const chosen = list[roundRobinIndex % list.length];
    roundRobinIndex += 1;
    if (chosen === undefined) {
      throw new Error("fake Slack Socket Mode has no active connections");
    }
    return chosen;
  };

  const formatEnvelope = (record: MutableEnvelopeRecord, retryReason: string): string => {
    switch (record.type) {
      case "events_api":
        return JSON.stringify({
          envelope_id: record.envelopeId,
          type: "events_api",
          payload: record.payload,
          accepts_response_payload: false,
          retry_attempt: record.retryAttempt,
          retry_reason: retryReason,
        });
      case "interactive":
        return JSON.stringify({
          envelope_id: record.envelopeId,
          type: "interactive",
          payload: record.payload,
          accepts_response_payload: true,
        });
      default:
        return record.type satisfies never;
    }
  };

  const pushEnvelope = (
    type: "events_api" | "interactive",
    payload: Readonly<Record<string, unknown>>,
    pushOptions: FakeSlackPushOptions = {},
  ): FakeSlackPushedEnvelope => {
    const target = pickConnection(pushOptions.connectionId);
    const envelopeId = pushOptions.envelopeId ?? randomId("env-");
    const record: MutableEnvelopeRecord = {
      envelopeId,
      type,
      payload,
      connectionId: target.info.id,
      acked: false,
      retryAttempt: pushOptions.retryAttempt ?? 0,
    };
    envelopes.set(envelopeId, record);
    target.sendText(formatEnvelope(record, pushOptions.retryReason ?? ""));
    return { envelopeId, connectionId: target.info.id };
  };

  const pushDisconnect = (reason: FakeSlackDisconnectReason, disconnectOptions: FakeSlackDisconnectOptions = {}): boolean => {
    const targets: LiveConnection[] = [];
    if (disconnectOptions.connectionId !== undefined) {
      const single = liveConnections.get(disconnectOptions.connectionId);
      if (single === undefined) return false;
      targets.push(single);
    } else {
      targets.push(...liveConnections.values());
    }
    if (targets.length === 0) return false;
    const message = JSON.stringify({
      type: "disconnect",
      reason,
      debug_info: { host: "fake-slack-socket" },
    });
    for (const target of targets) {
      target.sendText(message);
      if (disconnectOptions.close === true) {
        target.close(disconnectOptions.closeCode ?? 1000);
      }
    }
    return true;
  };

  const redeliverUnacked = (envelopeId: string, redeliverOptions: FakeSlackRedeliverOptions = {}): FakeSlackRedeliverResult => {
    const record = envelopes.get(envelopeId);
    if (record === undefined || record.acked) {
      return { delivered: false, connectionId: null, retryAttempt: record?.retryAttempt ?? 0 };
    }
    let target: LiveConnection | undefined;
    if (redeliverOptions.targetConnectionId !== undefined) {
      target = liveConnections.get(redeliverOptions.targetConnectionId);
    } else {
      target = [...liveConnections.values()].find((candidate) => candidate.info.id !== record.connectionId);
    }
    if (target === undefined) {
      return { delivered: false, connectionId: null, retryAttempt: record.retryAttempt };
    }
    record.retryAttempt += 1;
    record.connectionId = target.info.id;
    target.sendText(formatEnvelope(record, redeliverOptions.retryReason ?? "timeout"));
    return { delivered: true, connectionId: target.info.id, retryAttempt: record.retryAttempt };
  };

  const waitForConnections = (count: number, timeoutMs = 5000): Promise<void> => {
    if (liveConnections.size >= count) {
      return Promise.resolve();
    }
    const { promise, resolve, reject } = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => {
      const idx = connectionWaiters.findIndex((entry) => entry.waiter.resolve === resolve);
      if (idx >= 0) connectionWaiters.splice(idx, 1);
      reject(new Error(`timed out waiting for ${String(count)} Socket Mode connection(s); active=${String(liveConnections.size)}`));
    }, timeoutMs);
    connectionWaiters.push({ count, waiter: { resolve: () => { resolve(undefined); }, reject, timer } });
    return promise;
  };

  const waitForAck = (envelopeId: string, timeoutMs = 5000): Promise<FakeSlackSocketAck> => {
    const existing = acks.find((entry) => entry.envelopeId === envelopeId);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    const { promise, resolve, reject } = Promise.withResolvers<FakeSlackSocketAck>();
    const list = ackWaiters.get(envelopeId) ?? [];
    const timer = setTimeout(() => {
      const current = ackWaiters.get(envelopeId);
      if (current !== undefined) {
        const filtered = current.filter((entry) => entry.resolve !== resolve);
        if (filtered.length === 0) ackWaiters.delete(envelopeId);
        else ackWaiters.set(envelopeId, filtered);
      }
      reject(new Error(`timed out waiting for ack of envelope ${envelopeId}`));
    }, timeoutMs);
    list.push({ resolve, reject, timer });
    ackWaiters.set(envelopeId, list);
    return promise;
  };

  const closeConnection = (connectionId: string, code = 1000): boolean => {
    const target = liveConnections.get(connectionId);
    if (target === undefined) return false;
    target.close(code);
    return true;
  };

  const closeAll = (): void => {
    for (const connection of [...liveConnections.values()]) {
      connection.close(1001);
      connection.socket.destroy();
    }
    liveConnections.clear();
    for (const entry of connectionWaiters.splice(0)) {
      clearTimeout(entry.waiter.timer);
      entry.waiter.reject(new Error("fake Slack Socket Mode server closed"));
    }
    for (const list of ackWaiters.values()) {
      for (const entry of list) {
        clearTimeout(entry.timer);
        entry.reject(new Error("fake Slack Socket Mode server closed"));
      }
    }
    ackWaiters.clear();
  };

  return {
    pushEvent: (payload, pushOptions) => pushEnvelope("events_api", payload, pushOptions),
    pushInteractive: (payload, pushOptions) => pushEnvelope("interactive", payload, pushOptions),
    pushDisconnect,
    redeliverUnacked,
    acks: () => [...acks],
    unackedEnvelopes: () =>
      [...envelopes.values()]
        .filter((record) => !record.acked)
        .map((record) => ({
          envelopeId: record.envelopeId,
          type: record.type,
          payload: record.payload,
          connectionId: record.connectionId,
          acked: record.acked,
          retryAttempt: record.retryAttempt,
        })),
    connections: () => [...liveConnections.values()].map((entry) => entry.info),
    rejectedCount: () => rejected,
    waitForConnections,
    waitForAck,
    closeConnection,
    closeAll,
  };
};
