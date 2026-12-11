"use client";

import { GALLERY_CONNECTOR_SLUGS, isGalleryConnectorSlug } from "@ostra/domain/connector-gallery";
import type { GalleryConnectorSlug } from "@ostra/domain";

import { cn } from "@/lib/cn";

// Milestone 16 (F-173/c2, ADR 0021, Q408; context/brand/app-targets/m16-connectors-and-docs/html/m16.js):
// Bundled local inline SVG marks for all 24 curated remote MCP connectors, plus clean local
// monogram tiles for custom registry/URL MCP servers. Zero third-party browser image fetches,
// zero remote URLs, light/dark safe via `currentColor` on monochrome marks.

/** Every bundled local icon key, matching the 24 curated connectors in display order. */
export const CONNECTOR_ICON_KEYS = GALLERY_CONNECTOR_SLUGS;

/**
 * Derives a crisp 2-letter uppercase monogram for a custom MCP server name
 * (e.g. `incidents` -> `IN`, `crm-internal` -> `CR`, `billing-rpc` -> `BI`).
 */
export const monogramFor = (name: string): string => {
  const cleaned = name
    .trim()
    .replace(/^[^a-zA-Z0-9]+/, "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim();
  if (cleaned === "") return "MC";
  const words = cleaned.split(/\s+/).filter((word) => word.length > 0);
  const first = words[0] ?? "";
  if (first.length >= 2) {
    return first.slice(0, 2).toUpperCase();
  }
  const second = words[1] ?? "";
  if (second.length >= 1) {
    return `${first}${second[0] ?? ""}`.toUpperCase();
  }
  return first.toUpperCase().padEnd(2, "X");
};

const renderConnectorPaths = (slug: GalleryConnectorSlug) => {
  switch (slug) {
    case "notion":
      return (
        <>
          <rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke="currentColor" strokeWidth="1.8" />
          <path d="M8.5 16.5V7.8l7 8.4V7.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "google-docs":
      return (
        <>
          <path d="M6 3.5h8.2L19 8.3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5A1.5 1.5 0 0 1 6.5 3.5Z" fill="#4285F4" />
          <path d="M14.2 3.5V8.3H19" fill="#A1C2FA" />
          <path d="M8.5 12h7M8.5 14.8h7M8.5 17.4h4.5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        </>
      );
    case "google-drive":
      return (
        <>
          <path d="M8.6 4h6.8l5.2 9.2h-6.8L8.6 4Z" fill="#F4B400" />
          <path d="M3.4 13.2L8.6 4l3.4 6-5.2 9.2-3.4-6Z" fill="#0F9D58" />
          <path d="M6.8 19.2h10.4l3.4-6H10.2l-3.4 6Z" fill="#4285F4" />
        </>
      );
    case "linear":
      return (
        <>
          <circle cx="12" cy="12" r="8.5" stroke="#5E6AD2" strokeWidth="1.8" />
          <path d="M5.2 14.5l4.3 4.3M4.4 10.6l9 9M7.2 6.8l10 10" stroke="#5E6AD2" strokeWidth="1.6" strokeLinecap="round" />
        </>
      );
    case "atlassian":
      return (
        <>
          <path d="M9.6 11.4c-.4-.6-1.3-.5-1.6.1L4.2 19.1a.9.9 0 0 0 .8 1.3h5.3c.4 0 .7-.2.9-.6 1.1-2.3.5-5.7-1.6-8.4Z" fill="#2684FF" />
          <path d="M12.1 4.1a.9.9 0 0 0-1.6 0c-1.8 3.2-1.7 7.1.3 10.6l2.5 5.1c.2.4.5.6.9.6h5.1a.9.9 0 0 0 .8-1.3L12.1 4.1Z" fill="#2684FF" />
        </>
      );
    case "asana":
      return (
        <>
          <circle cx="12" cy="7.5" r="3.4" fill="#F06A6A" />
          <circle cx="7.2" cy="16" r="3.4" fill="#F06A6A" />
          <circle cx="16.8" cy="16" r="3.4" fill="#F06A6A" />
        </>
      );
    case "monday":
      return (
        <>
          <path d="M5.5 16.8l3.2-8.2" stroke="#FF3D57" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M11.6 16.8l3.2-8.2" stroke="#FFCB00" strokeWidth="3.2" strokeLinecap="round" />
          <circle cx="18.2" cy="16.4" r="2.1" fill="#00CA72" />
        </>
      );
    case "github":
      return (
        <path
          d="M12 3.2a8.8 8.8 0 0 0-2.78 17.15c.44.08.6-.19.6-.42v-1.5c-2.44.53-2.96-1.17-2.96-1.17-.4-1.01-.98-1.28-.98-1.28-.8-.55.06-.54.06-.54.89.06 1.35.91 1.35.91.79 1.35 2.07.96 2.57.73.08-.57.31-.96.56-1.18-1.95-.22-4-.97-4-4.34 0-.96.34-1.74.91-2.36-.09-.22-.39-1.12.09-2.33 0 0 .74-.24 2.42.9a8.4 8.4 0 0 1 4.4 0c1.68-1.14 2.42-.9 2.42-.9.48 1.21.18 2.11.09 2.33.57.62.91 1.4.91 2.36 0 3.38-2.06 4.12-4.02 4.34.32.27.6.81.6 1.64v2.43c0 .23.16.51.61.42A8.8 8.8 0 0 0 12 3.2Z"
          fill="currentColor"
        />
      );
    case "figma":
      return (
        <>
          <path d="M9.5 3.5H12v5H9.5a2.5 2.5 0 0 1 0-5Z" fill="#F24E1E" />
          <path d="M12 3.5h2.5a2.5 2.5 0 0 1 0 5H12v-5Z" fill="#FF7262" />
          <path d="M9.5 8.5H12v5H9.5a2.5 2.5 0 0 1 0-5Z" fill="#A259FF" />
          <circle cx="14.5" cy="11" r="2.5" fill="#1ABCFE" />
          <path d="M9.5 13.5H12V16a2.5 2.5 0 1 1-2.5-2.5Z" fill="#0ACF83" />
        </>
      );
    case "sentry":
      return (
        <path
          d="M12.9 4.7a1.1 1.1 0 0 0-1.9 0L4.4 16.2a1.1 1.1 0 0 0 .95 1.65H8.5a6.8 6.8 0 0 0-1.6-3.7l1.7-2.9a9.7 9.7 0 0 1 3.7 6.6h3.2a12.5 12.5 0 0 0-5.1-9.4l1.55-2.65 5.45 9.45h-2.1v2.6h3.25a1.1 1.1 0 0 0 .95-1.65L12.9 4.7Z"
          fill="#7553FF"
        />
      );
    case "posthog":
      return (
        <>
          <path d="M4 17.5h16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <rect x="5.5" y="11" width="3" height="6.5" rx="1" fill="#F54E00" />
          <rect x="10.5" y="7.5" width="3" height="10" rx="1" fill="#F9BD2B" />
          <rect x="15.5" y="5" width="3" height="12.5" rx="1" fill="#1D4AFF" />
        </>
      );
    case "honeycomb":
      return (
        <>
          <polygon points="12,3.5 15.8,5.7 15.8,10.1 12,12.3 8.2,10.1 8.2,5.7" fill="#F5A623" />
          <polygon points="8.2,11.5 12,13.7 12,18.1 8.2,20.3 4.4,18.1 4.4,13.7" fill="#20B2AA" />
          <polygon points="15.8,11.5 19.6,13.7 19.6,18.1 15.8,20.3 12,18.1 12,13.7" fill="#F5A623" opacity="0.72" />
        </>
      );
    case "pagerduty":
      return (
        <path
          d="M7.5 4.5h5.2c3.2 0 5.3 1.7 5.3 4.5s-2.1 4.5-5.3 4.5H10v6H7.5v-15Zm2.5 2.2v4.6h2.5c1.8 0 2.9-.8 2.9-2.3s-1.1-2.3-2.9-2.3H10Z"
          fill="#06AC38"
        />
      );
    case "vercel":
      return <path d="M12 4.5l8.5 14.8H3.5L12 4.5Z" fill="currentColor" />;
    case "cloudflare":
      return <path d="M16.8 16.5H7.2a3.3 3.3 0 0 1-.4-6.58A5 5 0 0 1 16.4 9.5a3.5 3.5 0 0 1 .4 7Z" fill="#F38020" />;
    case "supabase":
      return (
        <>
          <path d="M13.2 19.6c-.45.57-1.38.25-1.38-.48V13h6.4a.8.8 0 0 1 .64 1.28l-5.66 5.32Z" fill="#3ECF8E" />
          <path d="M10.8 4.4c.45-.57 1.38-.25 1.38.48V11H5.78a.8.8 0 0 1-.64-1.28L10.8 4.4Z" fill="#249361" />
        </>
      );
    case "neon":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3.5" stroke="#00B87A" strokeWidth="2" />
          <path d="M8.5 16V8.5l7 7V8.5" stroke="#00B87A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "stripe":
      return (
        <>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="#635BFF" />
          <path
            d="M14.7 9.6c0-.8-.7-1.2-1.9-1.2-1.3 0-2.5.4-3.3.9V7.1c1-.4 2.1-.7 3.4-.7 2.5 0 4.3 1.1 4.3 3.3 0 3.4-4.7 2.8-4.7 4.4 0 .7.7 1.1 1.8 1.1 1.3 0 2.7-.5 3.6-1v2.2c-1 .5-2.2.8-3.6.8-2.6 0-4.4-1.2-4.4-3.3 0-3.5 4.8-2.9 4.8-4.3Z"
            fill="#fff"
          />
        </>
      );
    case "square":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3.5" stroke="currentColor" strokeWidth="2" />
          <rect x="9.5" y="9.5" width="5" height="5" rx="1" fill="currentColor" />
        </>
      );
    case "intercom":
      return (
        <>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="#286EFA" />
          <path d="M7.5 8.5v5M10.5 7.5v6.5M13.5 7.5v6.5M16.5 8.5v5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M7.8 16.2c1.2.9 2.6 1.3 4.2 1.3s3-.4 4.2-1.3" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
        </>
      );
    case "hubspot":
      return (
        <>
          <circle cx="13.5" cy="12" r="3.2" stroke="#FF7A59" strokeWidth="2" />
          <circle cx="13.5" cy="5.5" r="1.5" fill="#FF7A59" />
          <circle cx="18.8" cy="16.2" r="1.6" fill="#FF7A59" />
          <circle cx="6.8" cy="14.5" r="2.1" stroke="#FF7A59" strokeWidth="1.8" />
          <path d="M13.5 7v1.8M16 14l1.6 1.3M10.5 13l-1.8.8" stroke="#FF7A59" strokeWidth="1.8" strokeLinecap="round" />
        </>
      );
    case "box":
      return (
        <>
          <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" fill="#0061D5" />
          <path d="M7 9.5v5M7 12.2a1.7 1.7 0 1 1 0 2.3M12 12a1.8 1.8 0 1 0 0 .1M15.4 10.5l2.6 3.5M18 10.5l-2.6 3.5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "webflow":
      return (
        <path
          d="M19.8 6.8l-3.4 10.4h-3.1l1.4-4.7h-.1c-1.1 2.2-3 3.9-5.4 4.7V13.8s2.1-.1 3.3-1.4H8.6V6.8h4.5v3.7l1.2-3.7h2.7v3.7l1.3-3.7h1.5Z"
          fill="#146EF5"
        />
      );
    case "context7":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3.5" stroke="currentColor" strokeWidth="1.8" />
          <path d="M11.2 9.2a3 3 0 1 0 0 5.6M13.5 9h4l-2.5 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "exa":
      return (
        <>
          <rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="#1F40ED" />
          <path d="M8 8h8M8 12h6.5M8 16h8M8 8v8" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
    case "tavily":
      return (
        <>
          <circle cx="12" cy="12" r="8.5" stroke="#3B82F6" strokeWidth="1.8" />
          <path d="M7.8 9.2h8.4M12 9.2v7.6" stroke="#3B82F6" strokeWidth="2" strokeLinecap="round" />
          <circle cx="16.4" cy="15.8" r="1.7" fill="#F59E0B" />
        </>
      );
    default:
      return slug satisfies never;
  }
};

/** Bundled local inline SVG mark for any of the 24 curated connectors (zero remote image fetches). */
export const ConnectorIcon = ({ slug, size = 18, className }: { readonly slug: GalleryConnectorSlug; readonly size?: number; readonly className?: string }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    data-connector-icon={slug}
    className={cn("block shrink-0", className)}
  >
    {renderConnectorPaths(slug)}
  </svg>
);

export type ConnectorTileSize = "xs" | "sm" | "md" | "lg";

const tileBoxClass: Readonly<Record<ConnectorTileSize, string>> = {
  xs: "size-5 rounded-[5px]",
  sm: "size-6 rounded-[6px]",
  md: "size-8 rounded-[7px]",
  lg: "size-[38px] rounded-[9px]",
};

const tileSvgSize: Readonly<Record<ConnectorTileSize, number>> = {
  xs: 13,
  sm: 14,
  md: 18,
  lg: 22,
};

/** Framed local SVG tile for a curated gallery connector (`xs` 20px, `sm` 24px, `md` 32px, `lg` 38px). */
export const ConnectorIconTile = ({ slug, size = "md", className }: { readonly slug: GalleryConnectorSlug; readonly size?: ConnectorTileSize; readonly className?: string }) => (
  <span
    className={cn("grid shrink-0 place-items-center border border-line-2 bg-bg text-text", tileBoxClass[size], className)}
    data-connector-tile={slug}
  >
    <ConnectorIcon slug={slug} size={tileSvgSize[size]} />
  </span>
);

const monogramBoxClass: Readonly<Record<"xs" | "sm" | "md" | "lg", string>> = {
  xs: "size-5 rounded-[5px] text-[9.5px]",
  sm: "size-[26px] rounded-[6px] text-[11px]",
  md: "size-8 rounded-[7px] text-[12px]",
  lg: "size-[38px] rounded-[9px] text-[14px]",
};

/** Local monogram tile for custom registry/URL MCP servers (zero remote image fetches, ADR 0021). */
export const CustomMonogramTile = ({ name, size = "sm", className }: { readonly name: string; readonly size?: ConnectorTileSize; readonly className?: string }) => (
  <span
    aria-hidden="true"
    data-monogram-tile={name}
    className={cn(
      "grid shrink-0 place-items-center border border-line-2 bg-sel font-mono font-semibold leading-none tracking-[-0.02em] text-text-2",
      monogramBoxClass[size],
      className,
    )}
  >
    {monogramFor(name)}
  </span>
);

/** Renders a bundled local SVG tile for a gallery connector, or a local monogram tile for a custom server. */
export const ConnectorMark = ({ gallerySlug, name, size = "md", className }: {
  readonly gallerySlug: string | null | undefined;
  readonly name: string;
  readonly size?: ConnectorTileSize;
  readonly className?: string;
}) =>
  gallerySlug !== null && gallerySlug !== undefined && isGalleryConnectorSlug(gallerySlug) ? (
    <ConnectorIconTile slug={gallerySlug} size={size} {...(className === undefined ? {} : { className })} />
  ) : (
    <CustomMonogramTile name={name} size={size} {...(className === undefined ? {} : { className })} />
  );
