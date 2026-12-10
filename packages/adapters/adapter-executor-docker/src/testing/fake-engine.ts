import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A fake Docker Engine API for the docker executor's unit tests (spec section 8): it keeps
// networks, volumes, containers and images in memory, records every create body, and answers the
// calls `createDockerBoxes` and `createDockerSnapshots` make, under the API version prefix. No
// container runs: a test sets a container's health and answers its execs (milestone 3).
//
// Milestone 5 (ticket 09): it answers `info` (CPUs and memory a test sets), records each pull by
// digest and each push with the credential the call's `X-Registry-Auth` header carried, refuses to
// create a container from a digest it never pulled, tags images, and answers a container's inspect
// with its `HostConfig` as the Engine keeps it: a `Memory` with no `MemorySwap` gets Docker's own
// default, swap as large as the memory again, so a missing `MemorySwap` shows.
//
// F-017 (ADR 0029, Q154): a network gets a subnet as the Engine gives one. A create that names its
// subnet (`IPAM.Config[0].Subnet`) gets it unless another network's overlaps it, which is refused
// as moby refuses it (403, `ErrPoolOverlap`); one that names none gets the next of Docker's default
// pools, 31 networks at most, and once they are all in use the create is refused as moby refuses
// it (400, `ErrNoMoreSubnets`). The networks list shows each network's subnet, as the Engine's does.
//
// The security review's box F3 and F7: it answers `version` with the version a test sets, and a
// container's exec sees the container's create body, so a test answers a probe by its network.

export type FakeContainer = {
  readonly id: string;
  readonly name: string;
  readonly body: Readonly<Record<string, unknown>>;
  status: "created" | "running" | "exited";
  exitCode: number;
  readonly networks: string[];
  /** Docker's health, for a container with a health check: `starting` until a test says. */
  health: "starting" | "healthy" | "unhealthy" | undefined;
};

/** An image the fake holds: what `docker build` would have left. */
export type FakeImage = {
  readonly id: string;
  readonly tags: readonly string[];
  readonly labels: Readonly<Record<string, string>>;
  /** `docker save`'s archive of it. */
  readonly archive: Buffer;
};

/** A pull or a push, with the credential its header carried (`null` without one). */
export type FakeRegistryCall = {
  /** `repository@digest` for a pull, `repository:tag` for a push. */
  readonly ref: string;
  readonly username: string | null;
  readonly password: string | null;
  /** The registry the header named. */
  readonly serverAddress: string | null;
  /** The calls made before this one, by index into `calls`, so a test can order a push after a scan. */
  readonly atCall: number;
};

/** How the fake answers an exec: by the container and the command. */
export type FakeExec = (container: FakeContainer, cmd: readonly string[]) => { readonly exitCode: number; readonly output: string };

export type FakeEngine = {
  readonly address: { readonly kind: "tcp"; readonly host: string; readonly port: number };
  readonly networks: Map<string, Readonly<Record<string, unknown>>>;
  readonly volumes: Map<string, Readonly<Record<string, unknown>>>;
  readonly containers: Map<string, FakeContainer>;
  readonly images: Map<string, FakeImage>;
  /** Adds an image, as a build would: its ID is the digest of its archive. */
  readonly addImage: (image: { readonly tag: string; readonly labels: Readonly<Record<string, string>>; readonly archive: Buffer }) => FakeImage;
  /** Every exec, in order: the container's name and the command. */
  readonly execs: { readonly container: string; readonly cmd: readonly string[]; readonly user: string | null }[];
  /** Answers each exec; by default every command exits 0 with no output. */
  exec: FakeExec;
  readonly calls: string[];
  /** Fails the next create of this kind with a status; a pull or a push fails in its stream, as the Engine does. */
  readonly failNext: Map<"container" | "network" | "volume" | "pull" | "push", number>;
  /** Milestone 5: what `info` answers; `version` is what `version` answers (the security review's box F7). */
  readonly info: { cpus: number; memoryBytes: number; version: string };
  /** Every pull, in order. */
  readonly pulls: FakeRegistryCall[];
  /** Every push, in order. */
  readonly pushes: FakeRegistryCall[];
  readonly close: () => Promise<void>;
};

const readJson = async (request: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") {
    return {};
  }
  const value: unknown = JSON.parse(text);
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
};

const send = (response: ServerResponse, status: number, body?: unknown): void => {
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};

const labelsOf = (body: Readonly<Record<string, unknown>>): Record<string, string> => {
  const labels: unknown = body["Labels"];
  return typeof labels === "object" && labels !== null ? Object.fromEntries(Object.entries(labels).map(([key, value]) => [key, String(value)])) : {};
};

const listOf = (value: unknown): readonly string[] => (Array.isArray(value) ? value.map(String) : []);

/**
 * Docker's default local address pools, as moby's `ipamutils` cuts them: 172.17.0.0/16 to
 * 172.31.0.0/16, then 192.168.0.0/16 in /20s. 31 networks.
 */
export const DOCKER_DEFAULT_SUBNETS: readonly string[] = [
  ...Array.from({ length: 15 }, (_, index) => `172.${String(17 + index)}.0.0/16`),
  ...Array.from({ length: 16 }, (_, index) => `192.168.${String(index * 16)}.0/20`),
];

/** An IPv4 CIDR's first and last address, as numbers; `null` for anything else. Its own arithmetic, not the executor's. */
const rangeOf = (cidr: string): { readonly low: number; readonly high: number } | null => {
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/.exec(cidr);
  if (match === null) {
    return null;
  }
  const value = [match[1], match[2], match[3], match[4]].reduce((sum, octet) => sum * 256 + Number(octet), 0);
  const span = 2 ** (32 - Number(match[5]));
  const low = value - (value % span);
  return { low, high: low + span - 1 };
};

const overlap = (one: string, other: string): boolean => {
  const a = rangeOf(one);
  const b = rangeOf(other);
  return a !== null && b !== null && a.low <= b.high && b.low <= a.high;
};

/** The subnet a network's create body names, if any. */
const namedSubnetOf = (body: Readonly<Record<string, unknown>>): string | undefined => {
  const config: unknown = Reflect.get(Object(body["IPAM"]), "Config");
  const first: unknown = Array.isArray(config) ? config[0] : undefined;
  const subnet: unknown = Reflect.get(Object(first), "Subnet");
  return typeof subnet === "string" ? subnet : undefined;
};

/** The credential an `X-Registry-Auth` header carried, decoded as the Engine reads it. */
const registryAuthOf = (request: IncomingMessage): { readonly username: string | null; readonly password: string | null; readonly serverAddress: string | null } => {
  const header = request.headers["x-registry-auth"];
  if (typeof header !== "string" || header === "") {
    return { username: null, password: null, serverAddress: null };
  }
  try {
    const value: unknown = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
    const field = (name: string): string | null => {
      const found: unknown = Reflect.get(Object(value), name);
      return typeof found === "string" ? found : null;
    };
    return { username: field("username"), password: field("password"), serverAddress: field("serveraddress") };
  } catch {
    return { username: null, password: null, serverAddress: null };
  }
};

/** A container's mounts, as its create body named them. */
const mountsOf = (body: Readonly<Record<string, unknown>>): readonly unknown[] => {
  const mounts: unknown = Reflect.get(Object(body["HostConfig"]), "Mounts");
  return Array.isArray(mounts) ? mounts : [];
};

/** A container's `HostConfig` as `docker inspect` shows it: Docker's own swap default filled in. */
const inspectedHostConfig = (body: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const host: unknown = body["HostConfig"];
  const config: Record<string, unknown> = typeof host === "object" && host !== null ? Object.fromEntries(Object.entries(host)) : {};
  const memory = config["Memory"];
  const swap = config["MemorySwap"];
  if (typeof memory === "number" && memory > 0 && (swap === undefined || swap === 0)) {
    // The Engine's default with a memory limit and no swap limit: as much swap as memory.
    config["MemorySwap"] = memory * 2;
  }
  return config;
};

/** A tar archive of the entries, as `docker save` and a layer are: ustar headers, 512-byte blocks. */
export const tarOf = (entries: readonly { readonly name: string; readonly content: Buffer }[]): Buffer => {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512);
    header.write(entry.name.slice(0, 100), 0, "latin1");
    header.write("0000644\0", 100, "latin1");
    header.write("0000000\0", 108, "latin1");
    header.write("0000000\0", 116, "latin1");
    header.write(`${entry.content.length.toString(8).padStart(11, "0")}\0`, 124, "latin1");
    header.write("00000000000\0", 136, "latin1");
    header.write("        ", 148, "latin1");
    header.write("0", 156, "latin1");
    header.write("ustar\u000000", 257, "latin1");
    let sum = 0;
    for (const byte of header) {
      sum += byte;
    }
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    blocks.push(header, entry.content, Buffer.alloc((512 - (entry.content.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
};

export const startFakeEngine = async (): Promise<FakeEngine> => {
  const networks = new Map<string, Readonly<Record<string, unknown>>>();
  const volumes = new Map<string, Readonly<Record<string, unknown>>>();
  const containers = new Map<string, FakeContainer>();
  const images = new Map<string, FakeImage>();
  const execs: FakeEngine["execs"] = [];
  const pendingExecs = new Map<string, { readonly container: FakeContainer; readonly cmd: readonly string[] }>();
  const doneExecs = new Map<string, number>();
  const answerExec: { current: FakeExec } = { current: () => ({ exitCode: 0, output: "" }) };
  const calls: string[] = [];
  const failNext = new Map<"container" | "network" | "volume" | "pull" | "push", number>();
  const info = { cpus: 16, memoryBytes: 64 * 1024 * 1024 * 1024, version: "27.5.1" };
  const pulls: FakeRegistryCall[] = [];
  const pushes: FakeRegistryCall[] = [];
  /** What was pulled by digest, so a container can start from it. */
  const pulled = new Set<string>();
  /** A pull's or a push's stream: progress lines, then an error line when it fails. */
  const stream = (response: ServerResponse, lines: readonly unknown[]): void => {
    response.writeHead(200, { "content-type": "application/json" }).end(lines.map((line) => JSON.stringify(line)).join("\n"));
  };
  const byIdOrName = (key: string): FakeContainer | undefined => containers.get(key) ?? [...containers.values()].find((item) => item.name === key);

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? "/", "http://engine.invalid");
    const method = request.method ?? "GET";
    const path = url.pathname.replace(/^\/v\d+\.\d+/, "");
    calls.push(`${method} ${path}`);
    if (request.headers["user-agent"] === undefined) {
      send(response, 400, { message: "no user agent" });
      return;
    }
    const failure = (kind: "container" | "network" | "volume"): boolean => {
      const status = failNext.get(kind);
      if (status === undefined) {
        return false;
      }
      failNext.delete(kind);
      send(response, status, { message: `fake ${kind} failure` });
      return true;
    };
    // ---- milestone 5: info, pulls by digest, tags and pushes ----
    if (method === "GET" && path === "/info") {
      send(response, 200, { NCPU: info.cpus, MemTotal: info.memoryBytes, ServerVersion: info.version });
      return;
    }
    if (method === "GET" && path === "/version") {
      send(response, 200, { Version: info.version, ApiVersion: "1.47", Os: "linux" });
      return;
    }
    if (method === "POST" && path === "/images/create") {
      await readJson(request);
      const fromImage = url.searchParams.get("fromImage") ?? "";
      const tag = url.searchParams.get("tag") ?? "latest";
      const ref = tag.startsWith("sha256:") ? `${fromImage}@${tag}` : `${fromImage}:${tag}`;
      pulls.push({ ref, ...registryAuthOf(request), atCall: calls.length - 1 });
      const status = failNext.get("pull");
      if (status !== undefined) {
        failNext.delete("pull");
        stream(response, [{ status: "Pulling" }, { errorDetail: { message: `fake pull refused (${String(status)})` }, error: `fake pull refused (${String(status)})` }]);
        return;
      }
      pulled.add(ref);
      stream(response, [{ status: `Pulling from ${fromImage}` }, { status: `Digest: ${tag}` }, { status: `Status: Downloaded newer image for ${ref}` }]);
      return;
    }
    const imageTag = /^\/images\/([^/]+)\/tag$/.exec(path);
    if (method === "POST" && imageTag?.[1] !== undefined) {
      const key = decodeURIComponent(imageTag[1]);
      const image = images.get(key) ?? [...images.values()].find((each) => each.tags.includes(key));
      if (image === undefined) {
        send(response, 404, { message: "no such image" });
        return;
      }
      const repo = url.searchParams.get("repo") ?? "";
      const tag = url.searchParams.get("tag") ?? "latest";
      images.set(image.id, { ...image, tags: [...image.tags, `${repo}:${tag}`] });
      send(response, 201);
      return;
    }
    const imagePush = /^\/images\/([^/]+)\/push$/.exec(path);
    if (method === "POST" && imagePush?.[1] !== undefined) {
      await readJson(request);
      const repository = decodeURIComponent(imagePush[1]);
      const tag = url.searchParams.get("tag") ?? "latest";
      const ref = `${repository}:${tag}`;
      pushes.push({ ref, ...registryAuthOf(request), atCall: calls.length - 1 });
      const image = [...images.values()].find((each) => each.tags.includes(ref));
      const status = failNext.get("push");
      if (image === undefined || status !== undefined) {
        failNext.delete("push");
        stream(response, [{ status: `The push refers to repository [${repository}]` }, { errorDetail: { message: "fake push refused" }, error: "fake push refused" }]);
        return;
      }
      // The manifest's digest in the registry: not the image's ID, as with a real registry.
      const digest = `sha256:${createHash("sha256").update(`${image.id} ${ref}`).digest("hex")}`;
      stream(response, [{ status: `The push refers to repository [${repository}]` }, { status: `${tag}: digest: ${digest} size: 525` }, { progressDetail: {}, aux: { Tag: tag, Digest: digest, Size: 525 } }]);
      return;
    }
    // ---- images (milestone 3: snapshots) ----
    if (method === "GET" && path === "/images/json") {
      const filter: unknown = JSON.parse(url.searchParams.get("filters") ?? "{}");
      const pairs = listOf(Reflect.get(Object(filter), "label")).map((item) => item.split("="));
      const matching = [...images.values()].filter((image) => pairs.every(([key = "", value]) => image.labels[key] === value));
      send(response, 200, matching.map((image) => ({ Id: image.id, RepoTags: image.tags, Labels: image.labels })));
      return;
    }
    // Milestone 12 (F-018): an image's inspect, by its ID or a tag, for the agent image's base.
    const imageInspect = /^\/images\/(.+)\/json$/.exec(path);
    if (method === "GET" && imageInspect?.[1] !== undefined) {
      const key = decodeURIComponent(imageInspect[1]);
      const image = images.get(key) ?? [...images.values()].find((each) => each.tags.includes(key));
      if (image === undefined) {
        send(response, 404, { message: "no such image" });
        return;
      }
      send(response, 200, { Id: image.id, RepoTags: image.tags, RepoDigests: [], Labels: image.labels, Architecture: "amd64", Os: "linux" });
      return;
    }
    const imageAction = /^\/images\/([^/]+)\/get$/.exec(path);
    if (method === "GET" && imageAction?.[1] !== undefined) {
      const image = images.get(decodeURIComponent(imageAction[1]));
      if (image === undefined) {
        send(response, 404, { message: "no such image" });
        return;
      }
      response.writeHead(200, { "content-type": "application/x-tar" }).end(image.archive);
      return;
    }
    const imageRemoved = /^\/images\/([^/]+)$/.exec(path);
    if (method === "DELETE" && imageRemoved?.[1] !== undefined) {
      const existed = images.delete(decodeURIComponent(imageRemoved[1]));
      send(response, existed ? 200 : 404, existed ? [{ Deleted: imageRemoved[1] }] : { message: "no such image" });
      return;
    }
    // ---- exec (milestone 3: a service's port probe) ----
    const execCreate = /^\/containers\/([^/]+)\/exec$/.exec(path);
    if (method === "POST" && execCreate?.[1] !== undefined) {
      const container = byIdOrName(execCreate[1]);
      const body = await readJson(request);
      if (container?.status !== "running") {
        send(response, container === undefined ? 404 : 409, { message: "no such running container" });
        return;
      }
      const id = randomBytes(8).toString("hex");
      const cmd = listOf(body["Cmd"]);
      pendingExecs.set(id, { container, cmd });
      execs.push({ container: container.name, cmd, user: typeof body["User"] === "string" ? body["User"] : null });
      send(response, 201, { Id: id });
      return;
    }
    const execStart = /^\/exec\/([^/]+)\/(start|json)$/.exec(path);
    if (execStart?.[1] !== undefined) {
      if (execStart[2] === "json") {
        send(response, 200, { ExitCode: doneExecs.get(execStart[1]) ?? null });
        return;
      }
      const pending = pendingExecs.get(execStart[1]);
      if (pending === undefined) {
        send(response, 404, { message: "no such exec" });
        return;
      }
      const answer = answerExec.current(pending.container, pending.cmd);
      doneExecs.set(execStart[1], answer.exitCode);
      // Docker's multiplexed stream: one stdout frame.
      const payload = Buffer.from(answer.output);
      const frame = Buffer.alloc(8);
      frame[0] = 1;
      frame.writeUInt32BE(payload.length, 4);
      response.writeHead(200, { "content-type": "application/vnd.docker.raw-stream" }).end(Buffer.concat([frame, payload]));
      return;
    }
    if (method === "GET" && path === "/_ping") {
      response.writeHead(200, { "content-type": "text/plain" }).end("OK");
      return;
    }
    if (method === "GET" && path === "/networks") {
      const filter: unknown = JSON.parse(url.searchParams.get("filters") ?? "{}");
      const names = listOf(Reflect.get(Object(filter), "name"));
      send(
        response,
        200,
        [...networks.entries()]
          .filter(([name]) => names.length === 0 || names.includes(name))
          .map(([name, body]) => {
            const subnet = namedSubnetOf(body);
            return { Id: name, Name: name, IPAM: { Driver: "default", Config: subnet === undefined ? [] : [{ Subnet: subnet }] } };
          }),
      );
      return;
    }
    if (method === "POST" && path === "/networks/create") {
      if (failure("network")) {
        return;
      }
      const body = await readJson(request);
      const name = String(body["Name"]);
      if (networks.has(name)) {
        send(response, 409, { message: "network exists" });
        return;
      }
      const held = [...networks.values()].flatMap((network) => namedSubnetOf(network) ?? []);
      const named = namedSubnetOf(body);
      if (named !== undefined && held.some((subnet) => overlap(subnet, named))) {
        send(response, 403, { message: "invalid pool request: Pool overlaps with other one on this address space" });
        return;
      }
      const subnet = named ?? DOCKER_DEFAULT_SUBNETS.find((candidate) => !held.some((each) => overlap(each, candidate)));
      if (subnet === undefined) {
        send(response, 400, { message: "all predefined address pools have been fully subnetted" });
        return;
      }
      networks.set(name, { ...body, IPAM: { Driver: "default", Config: [{ Subnet: subnet }] } });
      send(response, 201, { Id: name });
      return;
    }
    const connect = /^\/networks\/([^/]+)\/connect$/.exec(path);
    if (method === "POST" && connect?.[1] !== undefined) {
      const body = await readJson(request);
      const container = byIdOrName(String(body["Container"]));
      if (!networks.has(connect[1]) || container === undefined) {
        send(response, 404, { message: "no such network or container" });
        return;
      }
      container.networks.push(connect[1]);
      send(response, 200);
      return;
    }
    const network = /^\/networks\/([^/]+)$/.exec(path);
    if (method === "DELETE" && network?.[1] !== undefined) {
      const existed = networks.delete(network[1]);
      send(response, existed ? 204 : 404, existed ? undefined : { message: "no such network" });
      return;
    }
    if (method === "POST" && path === "/volumes/create") {
      if (failure("volume")) {
        return;
      }
      const body = await readJson(request);
      volumes.set(String(body["Name"]), body);
      send(response, 201, { Name: body["Name"] });
      return;
    }
    const volume = /^\/volumes\/([^/]+)$/.exec(path);
    if (method === "DELETE" && volume?.[1] !== undefined) {
      const existed = volumes.delete(volume[1]);
      send(response, existed ? 204 : 404, existed ? undefined : { message: "no such volume" });
      return;
    }
    if (method === "POST" && path === "/containers/create") {
      if (failure("container")) {
        return;
      }
      const body = await readJson(request);
      // As the Engine does: an image by digest must be on the host, which only a pull puts there.
      const image = body["Image"];
      if (typeof image === "string" && image.includes("@sha256:") && !pulled.has(image)) {
        send(response, 404, { message: `No such image: ${image}` });
        return;
      }
      // As the Engine does: a container's name is unique.
      const wanted = url.searchParams.get("name");
      if (wanted !== null && [...containers.values()].some((container) => container.name === wanted)) {
        send(response, 409, { message: `Conflict. The container name "/${wanted}" is already in use` });
        return;
      }
      const id = randomBytes(16).toString("hex");
      const hostConfig: unknown = body["HostConfig"];
      const mode: unknown = Reflect.get(Object(hostConfig), "NetworkMode");
      const healthcheck: unknown = body["Healthcheck"];
      containers.set(id, {
        id,
        name: url.searchParams.get("name") ?? id,
        body,
        status: "created",
        exitCode: 0,
        networks: typeof mode === "string" ? [mode] : [],
        health: typeof healthcheck === "object" && healthcheck !== null ? "starting" : undefined,
      });
      send(response, 201, { Id: id, Warnings: [] });
      return;
    }
    if (method === "GET" && path === "/containers/json") {
      const filter: unknown = JSON.parse(url.searchParams.get("filters") ?? "{}");
      const pairs = listOf(Reflect.get(Object(filter), "label")).map((item) => item.split("="));
      const matching = [...containers.values()].filter((container) => pairs.every(([key = "", value]) => labelsOf(container.body)[key] === value));
      send(response, 200, matching.map((container) => ({ Id: container.id, Names: [`/${container.name}`], Labels: labelsOf(container.body), State: container.status })));
      return;
    }
    const action = /^\/containers\/([^/]+)\/(start|stop|json)$/.exec(path);
    if (action?.[1] !== undefined) {
      const container = byIdOrName(action[1]);
      if (container === undefined) {
        send(response, 404, { message: "no such container" });
        return;
      }
      if (action[2] === "start") {
        container.status = "running";
        send(response, 204);
        return;
      }
      if (action[2] === "stop") {
        container.status = "exited";
        send(response, 204);
        return;
      }
      send(response, 200, {
        Id: container.id,
        Name: `/${container.name}`,
        Config: { Image: container.body["Image"], Env: container.body["Env"], Cmd: container.body["Cmd"], Labels: labelsOf(container.body) },
        HostConfig: inspectedHostConfig(container.body),
        Mounts: mountsOf(container.body),
        State: {
          Status: container.status,
          Running: container.status === "running",
          ExitCode: container.exitCode,
          ...(container.health === undefined ? {} : { Health: { Status: container.health } }),
        },
      });
      return;
    }
    const removed = /^\/containers\/([^/]+)$/.exec(path);
    if (method === "DELETE" && removed?.[1] !== undefined) {
      const container = byIdOrName(removed[1]);
      if (container === undefined) {
        send(response, 404, { message: "no such container" });
        return;
      }
      // As the Engine does: a running container goes only with `force`, which kills it whatever its init does.
      if (container.status === "running" && url.searchParams.get("force") !== "true") {
        send(response, 409, { message: `You cannot remove a running container ${container.id}. Stop the container before attempting removal or force remove` });
        return;
      }
      containers.delete(container.id);
      send(response, 204);
      return;
    }
    send(response, 404, { message: `the fake engine has no ${method} ${path}` });
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      send(response, 500, { message: "fake engine failure" });
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address: AddressInfo | string | null = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    address: { kind: "tcp", host: "127.0.0.1", port },
    networks,
    volumes,
    containers,
    images,
    addImage: (image) => {
      const id = `sha256:${createHash("sha256").update(image.archive).digest("hex")}`;
      const made = { id, tags: [image.tag], labels: image.labels, archive: image.archive };
      images.set(id, made);
      return made;
    },
    execs,
    get exec(): FakeExec {
      return answerExec.current;
    },
    set exec(answer: FakeExec) {
      answerExec.current = answer;
    },
    calls,
    failNext,
    info,
    pulls,
    pushes,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
};
