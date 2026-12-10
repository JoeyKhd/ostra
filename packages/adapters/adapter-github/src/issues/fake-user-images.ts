import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

// Milestone 13, ticket 13 (F-154/c6, Q369): the fake GitHub's images in issues, as a run on
// github.com showed them (research/github-issues.md §12, 2026-12-09 and 2026-12-10):
//
// - a person's upload is written in the markdown under its stable URL,
//   `<web>/user-attachments/assets/<uuid>`, which the fake never serves (github.com answers it 404
//   to an installation token);
// - the rendered body (`body_html`) shows it as `<img>` on the user-content host,
//   `<host>/<user>/<id>-<uuid>.<ext>?jwt=…`, signed for 5 minutes of the fake's clock, and the
//   host answers it with no credential while it's valid, 404 after;
// - an image on any other site is rendered as it's written (GitHub proxies it through camo; the
//   fake leaves the harder case for the adapter), and a non-media upload stays a link;
// - every request the user-content host gets is recorded with the credentials it carried.

/** A person's upload, as a test puts it in an issue. */
export type FakeUpload = {
  /** Its UUID. */
  readonly asset: string;
  /** Its stable URL, `<web>/user-attachments/assets/<uuid>`: what the markdown carries. */
  readonly url: string;
  /** The markdown GitHub writes for it: `![name](url)`. */
  readonly markdown: string;
};

/** A request the user-content host got: its path (never the signature) and the credentials it carried. */
export type FakeUserContentRequest = { readonly path: string; readonly credentials: readonly string[] };

/** The fake's images in issues, as a test drives them. */
export type FakeUserImages = {
  /** The user-content host's origin: where `body_html`'s signed images point. */
  readonly url: () => string;
  /** A person uploads an image into an issue (a PNG by default; `size` pads it). */
  readonly upload: (input?: { readonly name?: string; readonly bytes?: Uint8Array; readonly size?: number; readonly extension?: string }) => FakeUpload;
  /** An upload whose body never ends and declares no length. */
  readonly uploadEndless: () => FakeUpload;
  /** A non-media upload's link (`<web>/user-attachments/files/<id>/<name>`), which stays a link. */
  readonly fileLink: (name: string) => string;
  /** Every request the user-content host got, in order. */
  readonly requests: readonly FakeUserContentRequest[];
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const SIGNED_FOR_MS = 5 * 60_000;
const UPLOADER_ID = 583_231;
const CONTENT_TYPES: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization", "x-api-key"] as const;

/** `![alt](url)` and `<img …>`, as the fake renders them. */
const IMAGE_TOKEN = /!\[([^\]\n]{0,500})\]\(\s{0,10}<?([^\s)<>]{1,2048})>?\s{0,10}\)|<img\b([^<>]{0,4000})>/gi;
const SRC = /\ssrc\s{0,5}=\s{0,5}["']([^"'\s]{1,2048})["']/i;
const ALT = /\salt\s{0,5}=\s{0,5}["']([^"']{0,500})["']/i;

const escapeText = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeAttribute = (text: string): string => escapeText(text).replaceAll('"', "&quot;");

type Upload = { readonly id: number; readonly extension: string; readonly bytes: Uint8Array | null };

export const createFakeUserImages = (deps: {
  /** The web origin whose `/user-attachments/assets/<uuid>` is an upload's stable URL. */
  readonly webBase: string;
  /** The fake's clock: signatures last 5 minutes of it. */
  readonly now: () => number;
}): {
  readonly images: FakeUserImages;
  /** The rendered body of a piece of markdown, as `body_html` holds it, each upload freshly signed. */
  readonly render: (markdown: string | null) => string | null;
  /** Answers a request to the user-content host. */
  readonly serve: (request: IncomingMessage, response: ServerResponse) => void;
  /** Sets the user-content host's origin, once its server listens. */
  readonly listening: (origin: string) => void;
} => {
  const uploads = new Map<string, Upload>();
  const signatures = new Map<string, { readonly asset: string; readonly until: number }>();
  const requests: FakeUserContentRequest[] = [];
  let origin = "";
  let nextId = 380_000_001;
  let nextFileId = 24_000_001;

  const add = (bytes: Uint8Array | null, extension: string, name: string): FakeUpload => {
    const asset = randomUUID();
    uploads.set(asset, { id: nextId++, extension, bytes });
    const url = `${deps.webBase}/user-attachments/assets/${asset}`;
    return { asset, url, markdown: `![${name}](${url})` };
  };

  const signed = (asset: string, upload: Upload): string => {
    const token = randomBytes(16).toString("hex");
    signatures.set(token, { asset, until: deps.now() + SIGNED_FOR_MS });
    return `${origin}/${String(UPLOADER_ID)}/${String(upload.id)}-${asset}.${upload.extension}?jwt=${token}`;
  };

  const imageHtml = (url: string, alt: string): string => {
    const stable = /\/user-attachments\/assets\/([0-9a-f-]{36})$/.exec(url);
    const upload = stable?.[1] === undefined || !url.startsWith(`${deps.webBase}/`) ? undefined : uploads.get(stable[1]);
    if (stable?.[1] === undefined || upload === undefined) {
      return `<img src="${escapeAttribute(url)}" alt="${escapeAttribute(alt)}" style="max-width: 100%;">`;
    }
    const fresh = escapeAttribute(signed(stable[1], upload));
    return `<a target="_blank" rel="noopener noreferrer" href="${fresh}"><img src="${fresh}" alt="${escapeAttribute(alt)}" style="max-width: 100%;"></a>`;
  };

  const render = (markdown: string | null): string | null => {
    if (markdown === null) {
      return null;
    }
    let html = "";
    let from = 0;
    for (const match of markdown.matchAll(IMAGE_TOKEN)) {
      html += escapeText(markdown.slice(from, match.index));
      from = match.index + match[0].length;
      if (match[2] !== undefined) {
        html += imageHtml(match[2], match[1] ?? "");
        continue;
      }
      const tag = ` ${match[3] ?? ""}`;
      const src = SRC.exec(tag)?.[1];
      html += src === undefined ? escapeText(match[0]) : imageHtml(src, ALT.exec(tag)?.[1] ?? "");
    }
    html += escapeText(markdown.slice(from));
    return `<p dir="auto">${html}</p>`;
  };

  const serve = (request: IncomingMessage, response: ServerResponse): void => {
    const url = new URL(request.url ?? "/", "http://fake");
    requests.push({ path: url.pathname, credentials: CREDENTIAL_HEADERS.filter((name) => request.headers[name] !== undefined) });
    const path = /^\/\d+\/(\d+)-([0-9a-f-]{36})\.([a-z0-9]+)$/.exec(url.pathname);
    const signature = signatures.get(url.searchParams.get("jwt") ?? "");
    const upload = path?.[2] === undefined ? undefined : uploads.get(path[2]);
    if (path?.[2] === undefined || upload === undefined || signature?.asset !== path[2] || signature.until < deps.now()) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("Not Found");
      return;
    }
    const contentType = CONTENT_TYPES[upload.extension] ?? "application/octet-stream";
    if (upload.bytes === null) {
      // Chunked, with no length, until the client goes: only a reader that stops at its cap returns.
      response.writeHead(200, { "content-type": contentType });
      const chunk = Buffer.alloc(64 * 1024, 7);
      const pump = (): void => {
        while (!response.destroyed && response.write(chunk)) {
          // The socket takes more: write on until it's full.
        }
        if (!response.destroyed) {
          response.once("drain", pump);
        }
      };
      pump();
      return;
    }
    response.writeHead(200, { "content-type": contentType, "content-length": String(upload.bytes.length) });
    response.end(Buffer.from(upload.bytes));
  };

  const images: FakeUserImages = {
    url: () => origin,
    upload: (input = {}) => {
      const extension = input.extension ?? "png";
      const given = input.bytes ?? PNG;
      const size = Math.max(input.size ?? given.length, given.length);
      const bytes = new Uint8Array(size);
      bytes.set(given);
      return add(bytes, extension, input.name ?? "image");
    },
    uploadEndless: () => add(null, "png", "endless.png"),
    fileLink: (name) => `${deps.webBase}/user-attachments/files/${String(nextFileId++)}/${encodeURIComponent(name)}`,
    requests,
  };

  return {
    images,
    render,
    serve,
    listening: (at) => {
      origin = at;
    },
  };
};
