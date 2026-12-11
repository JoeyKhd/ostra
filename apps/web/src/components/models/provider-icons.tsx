"use client";

import { ClaudeMark } from "@/components/claude/claude-mark";
import { cn } from "@/lib/cn";

import type { ProviderCatalogSlug } from "./provider-catalog";

// Bundled local inline SVG provider marks for Organization › Models: zero third-party network
// fetches, crisp at 15px–32px in both dark and light graphite themes.

const renderProviderGlyph = (slug: ProviderCatalogSlug) => {
  switch (slug) {
    case "claude-subscription":
      return null;
    case "anthropic":
      return (
        <path
          d="M14.2 5.2h2.4l4.2 13.6h-2.5l-.9-3.1h-4.7l-.9 3.1H9.3l4.9-13.6Zm-.7 8.4h3.3l-1.6-5.5-1.7 5.5ZM7.2 5.2h2.3l-3.9 13.6H3.2L7.2 5.2Z"
          fill="currentColor"
        />
      );
    case "openai":
      return (
        <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 4.3a3.7 3.7 0 0 1 3.5 2.5 3.7 3.7 0 0 1 2.5 5.2 3.7 3.7 0 0 1-1.9 5.5 3.7 3.7 0 0 1-4.1 2.2 3.7 3.7 0 0 1-3.5-2.5 3.7 3.7 0 0 1-2.5-5.2 3.7 3.7 0 0 1 1.9-5.5A3.7 3.7 0 0 1 12 4.3Z" />
          <path d="M9.6 8.3 14.4 11v5.3M14.4 8.3 9.6 11v5.3M7.5 13.5 12 16.1l4.5-2.6" />
        </g>
      );
    case "google-gemini":
      return (
        <path
          d="M12 3.2c.6 4.7 4.1 8.2 8.8 8.8-4.7.6-8.2 4.1-8.8 8.8-.6-4.7-4.1-8.2-8.8-8.8 4.7-.6 8.2-4.1 8.8-8.8Z"
          fill="#4E8DF5"
        />
      );
    case "openrouter":
      return (
        <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 12h4.2l4.1-4.5h6.2" />
          <path d="M8.7 12l4.1 4.5h6.2" />
          <path d="m16.5 5.2 2.5 2.3-2.5 2.3" />
          <path d="m16.5 14.2 2.5 2.3-2.5 2.3" />
        </g>
      );
    case "xai":
      return (
        <g fill="currentColor">
          <path d="M5.2 18.8 10.6 12 5.4 5.2h2.7l3.9 5.2 4-5.2h2.6l-5.2 6.8 5.4 6.8h-2.7l-4.1-5.4-4.2 5.4H5.2Z" />
        </g>
      );
    case "deepseek":
      return (
        <g fill="none" stroke="#4D6BFE" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.2 14.5c1.2 2.8 4 4.3 7.2 4.1 3.7-.2 6.4-2.8 6.4-6.3 0-3.4-2.5-6.1-6.1-6.1-2.5 0-4.7 1.3-5.8 3.3" />
          <path d="M5.2 14.5c2.2-.3 4.2-1.4 5.5-3.1 1.1-1.4 2.8-1.9 4.3-1.2" />
          <circle cx="14.2" cy="11.2" r="1.1" fill="#4D6BFE" stroke="none" />
        </g>
      );
    case "mistral":
      return (
        <g>
          <rect x="4" y="5" width="3.2" height="3.2" fill="#FFD000" />
          <rect x="16.8" y="5" width="3.2" height="3.2" fill="#FFD000" />
          <rect x="4" y="8.2" width="6.4" height="3.2" fill="#FF9E00" />
          <rect x="13.6" y="8.2" width="6.4" height="3.2" fill="#FF9E00" />
          <rect x="4" y="11.4" width="16" height="3.2" fill="#FF7000" />
          <rect x="4" y="14.6" width="3.2" height="3.6" fill="#E10500" />
          <rect x="10.4" y="14.6" width="3.2" height="3.6" fill="#E10500" />
          <rect x="16.8" y="14.6" width="3.2" height="3.6" fill="#E10500" />
        </g>
      );
    case "groq":
      return (
        <g fill="none" stroke="#F55036" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="11" r="5.5" />
          <path d="M17.5 11v5.2a3.3 3.3 0 0 1-3.3 3.3H11" />
        </g>
      );
    case "together":
      return (
        <g>
          <circle cx="8.5" cy="8.5" r="2.6" fill="#3B82F6" />
          <circle cx="15.5" cy="8.5" r="2.6" fill="#60A5FA" />
          <circle cx="8.5" cy="15.5" r="2.6" fill="#60A5FA" />
          <circle cx="15.5" cy="15.5" r="2.6" fill="#2563EB" />
        </g>
      );
    case "fireworks":
      return (
        <g fill="none" stroke="#A855F7" strokeWidth="1.9" strokeLinecap="round">
          <path d="M12 4v5.5M12 14.5V20M4 12h5.5M14.5 12H20" />
          <path d="m6.4 6.4 3.6 3.6M14 14l3.6 3.6M17.6 6.4 14 10M10 14l-3.6 3.6" />
        </g>
      );
    case "azure-openai":
      return (
        <>
          <path d="M10.8 4.4 5.2 17.8h4.2l3.1-7.4-1.7-6Z" fill="#0078D4" />
          <path d="M11.6 4.4 19 18.6H8.8l5.6-2.4-2.8-6.4 0-5.4Z" fill="#50A8F5" />
        </>
      );
    case "ollama":
      return (
        <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <rect x="6" y="7" width="12" height="11" rx="4.5" />
          <path d="M8.5 7.2 7.5 4.2M15.5 7.2l1-3" />
          <circle cx="10" cy="12" r="1" fill="currentColor" stroke="none" />
          <circle cx="14" cy="12" r="1" fill="currentColor" stroke="none" />
        </g>
      );
    case "custom":
      return (
        <g fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4.5" y="5.5" width="15" height="5" rx="1.5" />
          <rect x="4.5" y="13.5" width="15" height="5" rx="1.5" />
          <circle cx="8" cy="8" r="0.8" fill="currentColor" stroke="none" />
          <circle cx="8" cy="16" r="0.8" fill="currentColor" stroke="none" />
        </g>
      );
    default:
      return slug satisfies never;
  }
};

/** Compact bare glyph for table rows and chips (`15px`). */
export const ProviderGlyph = ({ slug, className }: { readonly slug: ProviderCatalogSlug; readonly className?: string }) =>
  slug === "claude-subscription" ? (
    <ClaudeMark size={15} {...(className === undefined ? {} : { className })} />
  ) : (
    <svg aria-hidden viewBox="0 0 24 24" className={cn("size-[15px] shrink-0 text-text", className)}>
      {renderProviderGlyph(slug)}
    </svg>
  );

/** Square icon tile for directory cards (`md`: 32px) and form headers (`sm`: 24px). */
export const ProviderIconTile = ({ slug, size = "md", className }: { readonly slug: ProviderCatalogSlug; readonly size?: "sm" | "md"; readonly className?: string }) => (
  <span
    aria-hidden
    data-provider-icon={slug}
    className={cn(
      "inline-flex shrink-0 items-center justify-center border border-line-2 bg-bg text-text",
      size === "md" ? "size-8 rounded-[7px]" : "size-6 rounded-[6px]",
      className,
    )}
  >
    {slug === "claude-subscription" ? (
      <ClaudeMark size={size === "md" ? 18 : 14} />
    ) : (
      <svg aria-hidden viewBox="0 0 24 24" className={size === "md" ? "size-[18px]" : "size-[14px]"}>
        {renderProviderGlyph(slug)}
      </svg>
    )}
  </span>
);
