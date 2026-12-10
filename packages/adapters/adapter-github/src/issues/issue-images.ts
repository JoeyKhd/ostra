// Milestone 13 (F-154/c6, F-149, ADR 0076 section 6, Q369): an issue's images, as GitHub shows them.
// An image uploaded into an issue on github.com is written in its markdown as
// `![alt](https://github.com/user-attachments/assets/<uuid>)` (or an `<img>` with that `src`),
// which an installation token can't fetch: 404 with it or without it. The rendered body
// (`body_html`, from `application/vnd.github.full+json`) shows the same upload as
// `<img src="https://private-user-images.githubusercontent.com/<user>/<id>-<uuid>.<ext>?jwt=…">`,
// signed for 5 minutes and answered with no credential (research/github-issues.md §12: ticket 06's
// run on a private repo, 2026-12-09, and a read of the same issue on 2026-12-10 that found the
// markdown's UUID in the signed path).
//
// The text is untrusted, so this only reads it: every pattern is bounded and linear in its input,
// and nothing it finds is run. A file's URL is the upload's stable `user-attachments` URL, so a
// later read knows it again; the signed URL is fetched only by `downloadFile`, and never kept.

/** Where an issue's images live: the web host that names them and the host that serves them signed. */
export type IssueImageHosts = {
  /** The web origin whose `/user-attachments/assets/<uuid>` is an image's stable URL. Never fetched. */
  readonly web: string;
  /** The origin of `body_html`'s signed images, fetched with no credential. */
  readonly images: string;
};

/** github.com's: the only hosts a run has shown (research §12). */
export const GITHUB_COM_IMAGE_HOSTS: IssueImageHosts = { web: "https://github.com", images: "https://private-user-images.githubusercontent.com" };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** A signed image's path: `/<user>/<id>-<uuid>.<ext>`. */
const SIGNED_PATH = new RegExp(`^/\\d{1,20}/\\d{1,20}-(${UUID})\\.([a-z0-9]{1,8})$`, "i");
/** An upload's stable path on the web host. */
const ASSET_PATH = new RegExp(`^/user-attachments/assets/(${UUID})$`, "i");
/** An `<img …>` tag, its attributes captured. */
const IMG_TAG = /<img\b([^<>]{0,4000})>/gi;
/** One `name="value"` attribute, as GitHub's sanitized HTML writes them. */
const ATTRIBUTE = /\s([a-z][a-z-]{0,39})\s{0,5}=\s{0,5}"([^"]{0,4096})"/gi;
/** `![alt](url)` and `![alt](<url> "title")`. Alt text has no `]`; a URL has no space or `)`. */
const MARKDOWN_IMAGE = /!\[([^\]\n]{0,500})\]\(\s{0,10}<?([^\s)<>]{1,2048})>?(?:\s{1,10}"[^"\n]{0,500}")?\s{0,10}\)/g;
/** A name that already ends like an image file's. */
const IMAGE_NAME = /^[\w .-]{1,200}\.(png|jpe?g|gif|webp|bmp|svg|avif|heic)$/i;
const PLAIN_NAME = /^[\w .-]{1,200}$/;

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", quot: '"', lt: "<", gt: ">", "#39": "'", "#x27": "'" };

/** An attribute's value, its HTML entities read once (so `&amp;lt;` stays `&lt;`). */
const decodeAttribute = (value: string): string => value.replace(/&(amp|quot|lt|gt|#39|#x27);/g, (entity, name: string) => ENTITIES[name] ?? entity);

/** A tag's attributes by name, lower-cased; the first of a repeated name wins. */
const attributesOf = (tag: string): ReadonlyMap<string, string> => {
  const found = new Map<string, string>();
  for (const match of tag.matchAll(ATTRIBUTE)) {
    const name = match[1]?.toLowerCase();
    const value = match[2];
    if (name !== undefined && value !== undefined && !found.has(name)) {
      found.set(name, decodeAttribute(value));
    }
  }
  return found;
};

/** An upload `body_html` shows on the signed host: its ID, its extension, its alt text and the URL to fetch it from. */
export type ShownImage = { readonly asset: string; readonly extension: string; readonly alt: string; readonly fetchUrl: URL };

/**
 * The uploads a rendered body shows as images on the signed host, in order, each once. An image
 * anywhere else (a link to another site, which GitHub proxies, or a host that only looks like
 * GitHub's) isn't one: it stays a link, and is never fetched.
 */
export const shownImagesIn = (html: string, hosts: IssueImageHosts): readonly ShownImage[] => {
  const origin = new URL(hosts.images).origin;
  const images: ShownImage[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(IMG_TAG)) {
    const attributes = attributesOf(` ${match[1] ?? ""}`);
    const src = attributes.get("src");
    if (src === undefined || !URL.canParse(src)) {
      continue;
    }
    const url = new URL(src);
    const path = SIGNED_PATH.exec(url.pathname);
    const asset = path?.[1]?.toLowerCase();
    const extension = path?.[2]?.toLowerCase();
    if (url.origin !== origin || url.username !== "" || url.password !== "" || asset === undefined || extension === undefined || seen.has(asset)) {
      continue;
    }
    seen.add(asset);
    images.push({ asset, extension, alt: attributes.get("alt") ?? "", fetchUrl: url });
  }
  return images;
};

/** An upload's stable URL on the web host: the URL ostra knows a file by. */
export const stableImageUrl = (hosts: IssueImageHosts, asset: string): string => `${new URL(hosts.web).origin}/user-attachments/assets/${asset}`;

/** The upload a stable URL names, or `null` for any other URL (another host, a query, a fragment, another path). */
export const assetOf = (raw: string, hosts: IssueImageHosts): string | null => {
  if (!URL.canParse(raw)) {
    return null;
  }
  const url = new URL(raw);
  if (url.origin !== new URL(hosts.web).origin || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
    return null;
  }
  return ASSET_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
};

/**
 * An image's name: its alt text when that's a plain name ending like an image, else the alt text
 * (or `image-<the upload's first 8>` for none or GitHub's own "image") with the extension added
 * when it's known. Untrusted either way: core makes it safe before it touches a disk or a prompt.
 */
export const imageFileName = (alt: string, asset: string, extension: string | null): string => {
  const text = alt.trim();
  if (IMAGE_NAME.test(text) && (extension === null || text.toLowerCase().endsWith(`.${extension}`))) {
    return text;
  }
  const base = PLAIN_NAME.test(text) && text.toLowerCase() !== "image" ? text : `image-${asset.slice(0, 8)}`;
  return extension === null ? base : `${base}.${extension}`;
};

/**
 * The uploads a piece of markdown shows as images (`![alt](url)` or `<img src="url">` with a stable
 * URL), in order, each once. The markdown carries no signed URL, so these are named, not located.
 */
export const uploadedImagesIn = (markdown: string, hosts: IssueImageHosts): readonly { readonly asset: string; readonly alt: string }[] => {
  const found: { readonly index: number; readonly asset: string; readonly alt: string }[] = [];
  for (const match of markdown.matchAll(MARKDOWN_IMAGE)) {
    const asset = assetOf(match[2] ?? "", hosts);
    if (asset !== null) {
      found.push({ index: match.index, asset, alt: (match[1] ?? "").trim() });
    }
  }
  for (const match of markdown.matchAll(IMG_TAG)) {
    const attributes = attributesOf(` ${match[1] ?? ""}`);
    const asset = assetOf(attributes.get("src") ?? "", hosts);
    if (asset !== null) {
      found.push({ index: match.index, asset, alt: attributes.get("alt") ?? "" });
    }
  }
  const seen = new Set<string>();
  return found
    .sort((a, b) => a.index - b.index)
    .flatMap(({ asset, alt }) => {
      if (seen.has(asset)) {
        return [];
      }
      seen.add(asset);
      return [{ asset, alt }];
    });
};
