"use client";

import { MessageSquarePlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import type { GalleryConnectorSlug } from "@ostra/domain";

import { PropGroup, PropRow } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { plural, t } from "@/lib/messages";

import { ConnectorIconTile, CustomMonogramTile } from "./connector-icons";
import {
  cardCategoryLabel,
  connectedInstanceSubtitle,
  connectorAuthSummary,
  customServerHostLine,
  filterCategoryLabel,
  filterGalleryConnectors,
  GALLERY_FILTER_CATEGORIES,
  GALLERY_INITIAL_SHOWN,
  isFeaturedConnector,
  partitionInstalledConnectors,
  slugHealthTone,
} from "./connectors-model";
import type { CatalogEntry, ConnectorItem, GalleryFilterCategory } from "./connectors-model";

// Milestone 16 (F-173/c1, c2, c4, c5; app-targets/m16-connectors-and-docs/library-connectors-gallery.md):
// The curated Connectors gallery (24 verified Streamable HTTP connectors, Notion and Google Docs/Drive
// featured on row 1, bundled local SVG logos, zero third-party image requests) and its right-hand
// properties panel listing connected instances (supporting multiple named workspaces per org) and
// custom MCP servers with local monogram tiles.

export type ConnectorsGalleryViewProps = {
  readonly connectors: readonly CatalogEntry[];
  readonly installed: readonly ConnectorItem[];
  readonly admin: boolean;
  readonly loading?: boolean;
  readonly onConnect: (slug: GalleryConnectorSlug) => void;
  readonly onSuggest: () => void;
  /** Initial expanded state (primarily for tests or showing all 24 immediately). */
  readonly initialExpanded?: boolean;
};

/** One curated connector card in the 3-column gallery grid (`library-connectors-gallery.png`). */
const ConnectorCard = ({ entry, installed, admin, onConnect, onSuggest }: {
  readonly entry: CatalogEntry;
  readonly installed: readonly ConnectorItem[];
  readonly admin: boolean;
  readonly onConnect: (slug: GalleryConnectorSlug) => void;
  readonly onSuggest: () => void;
}) => {
  const featured = isFeaturedConnector(entry.slug);
  const connected = entry.connectedCount;
  const tone = connected > 0 ? slugHealthTone(entry.slug, installed) : null;
  return (
    <article
      data-connector-card={entry.slug}
      data-featured={featured ? "true" : "false"}
      className={cn(
        "flex min-w-0 flex-col gap-[7px] rounded-[8px] border px-3 pb-2.5 pt-[11px] transition-colors duration-150",
        featured ? "border-line-2 bg-raise" : "border-line bg-surface",
      )}
    >
      <div className="flex min-w-0 items-center gap-[9px]">
        <ConnectorIconTile slug={entry.iconKey} size="md" />
        <div className="flex min-w-0 flex-col leading-[1.25]">
          <span className="truncate text-[14px] font-semibold text-text">{entry.title}</span>
          <span className="truncate text-[11.5px] leading-[1.3] text-faint">{cardCategoryLabel(entry.category)}</span>
        </div>
      </div>
      <p className="line-clamp-2 min-h-[35px] text-[12.5px] leading-[1.4] text-muted">{entry.summary}</p>
      <div className="mt-auto flex items-center gap-1.5 pt-0.5">
        {connected > 0 && tone !== null ? (
          <span
            data-testid={`connector-connected-badge-${entry.slug}`}
            className="ostra-pill-enter inline-flex h-5 items-center gap-[5px] whitespace-nowrap rounded-[4px] border border-line-2 bg-bg px-1.5 text-[11.5px] font-medium text-text-2"
          >
            <Dot tone={tone} className="size-1.5 shadow-none" />
            {t("library.connectors.connectedCount", { n: connected })}
          </span>
        ) : (
          <span className="inline-flex h-5 items-center whitespace-nowrap rounded-[4px] border border-line-2 px-1.5 text-[11px] text-faint">
            {connectorAuthSummary(entry)}
          </span>
        )}
        {admin ? (
          <Button
            size="sm"
            className="ml-auto h-[26px] px-2.5 text-[12.5px]"
            onClick={() => { onConnect(entry.slug); }}
            data-action={`connect-${entry.slug}`}
          >
            {connected > 0 ? t("library.connectors.addAnother") : t("library.connectors.connect")}
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-[26px] px-2 text-[12.5px]"
            onClick={onSuggest}
            data-action={`suggest-${entry.slug}`}
          >
            {t("library.connectors.suggestShort")}
          </Button>
        )}
      </div>
    </article>
  );
};

export const ConnectorsGalleryView = ({
  connectors,
  installed,
  admin,
  loading = false,
  onConnect,
  onSuggest,
  initialExpanded = false,
}: ConnectorsGalleryViewProps) => {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<GalleryFilterCategory>("all");
  const [expanded, setExpanded] = useState(initialExpanded);

  const filtered = filterGalleryConnectors(connectors, { query, category });
  const isFiltered = query.trim() !== "" || category !== "all";
  const shown = isFiltered || expanded ? filtered : filtered.slice(0, GALLERY_INITIAL_SHOWN);
  const remaining = filtered.slice(shown.length);

  return (
    <div data-testid="connectors-gallery">
      <div className="mt-3 flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <label className="relative w-full shrink-0 sm:w-[196px]">
          <span className="sr-only">{t("library.connectors.searchLabel")}</span>
          <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-[14px] -translate-y-1/2 text-faint" />
          <Input
            value={query}
            onChange={(event) => { setQuery(event.target.value); }}
            placeholder={t("library.connectors.searchPlaceholder", { n: connectors.length || 26 })}
            className="h-[44px] pl-8 text-ui sm:h-[30px]"
            data-testid="connectors-search"
          />
        </label>
        <div
          role="group"
          aria-label={t("library.connectors.categoriesLabel")}
          className="flex min-w-0 flex-wrap items-center gap-[3px] sm:flex-nowrap sm:overflow-x-auto"
          data-testid="connectors-categories"
        >
          {GALLERY_FILTER_CATEGORIES.map((entry) => {
            const active = category === entry;
            return (
              <button
                key={entry}
                type="button"
                aria-pressed={active}
                data-category={entry}
                onClick={() => { setCategory(entry); }}
                className={cn(
                  "inline-flex h-[32px] shrink-0 items-center whitespace-nowrap rounded-[6px] border px-2 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal sm:h-[28px]",
                  active ? "border-line-2 bg-sel text-text" : "border-transparent text-muted hover:text-text",
                )}
              >
                {filterCategoryLabel(entry)}
              </button>
            );
          })}
        </div>
      </div>

      {!admin ? (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[7px] border border-line bg-surface px-3 py-2 text-[13px] text-muted"
          data-testid="connectors-member-bar"
        >
          <span>{t("library.connectors.memberReadOnlyBar")}</span>
          <Button size="sm" onClick={onSuggest} data-action="suggest-connector">
            <MessageSquarePlusIcon aria-hidden className="size-[13px]" />
            {t("library.connectors.suggestButton")}
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div aria-busy className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="rounded-[8px] border border-line bg-surface p-3">
              <div className="flex items-center gap-2.5">
                <Skeleton className="size-8 rounded-[7px]" />
                <div className="space-y-1.5">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-2.5 w-16" />
                </div>
              </div>
              <Skeleton className="mt-2.5 h-8 w-full" />
              <div className="mt-3 flex items-center justify-between">
                <Skeleton className="h-5 w-20" />
                <Skeleton className="h-6 w-16" />
              </div>
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <p className="mt-5 text-ui text-muted" data-testid="connectors-no-match">
          {t("library.connectors.noMatch", { query: query.trim() })}{" "}
          <button
            type="button"
            className="text-teal hover:underline"
            onClick={() => { setQuery(""); setCategory("all"); }}
          >
            {t("library.connectors.clearFilter")}
          </button>
        </p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3" data-testid="connectors-grid">
            {shown.map((entry) => (
              <ConnectorCard
                key={entry.slug}
                entry={entry}
                installed={installed}
                admin={admin}
                onConnect={onConnect}
                onSuggest={onSuggest}
              />
            ))}
          </div>
          {!isFiltered && connectors.length > GALLERY_INITIAL_SHOWN ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-[12.5px] text-faint" data-testid="connectors-morebar">
              <span>
                {t("library.connectors.showingOf", { shown: shown.length, total: connectors.length })}
                {remaining.length > 0
                  ? ` · ${t("library.connectors.nextList", { names: `${remaining.slice(0, 6).map((c) => c.title).join(", ")}${remaining.length > 6 ? ", …" : ""}` })}`
                  : ""}
              </span>
              <button
                type="button"
                className="ml-auto whitespace-nowrap font-medium text-teal hover:underline"
                onClick={() => { setExpanded((now) => !now); }}
                data-action="toggle-all-connectors"
              >
                {expanded
                  ? t("library.connectors.showFewer", { n: GALLERY_INITIAL_SHOWN })
                  : t("library.connectors.viewAll", { total: connectors.length })}
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
};

/** Status pill for a connected instance in the right properties panel. */
const InstanceStatusPill = ({ healthState }: { readonly healthState: ConnectorItem["healthState"] }) => {
  switch (healthState) {
    case "active":
      return (
        <span className="inline-flex items-center gap-[5px] whitespace-nowrap text-[12px] font-medium text-green">
          <Dot tone="green" className="size-1.5 shadow-none" />
          {t("library.connectors.statusActive")}
        </span>
      );
    case "needs_reauth":
      return (
        <span className="inline-flex items-center gap-[5px] whitespace-nowrap text-[12px] font-medium text-amber-text">
          <Dot tone="amber" className="size-1.5 shadow-none" />
          {t("library.connectors.statusReconnect")}
        </span>
      );
    case "tools_changed":
      return (
        <span className="inline-flex items-center gap-[5px] whitespace-nowrap text-[12px] font-medium text-teal">
          {t("library.connectors.statusReview")}
        </span>
      );
    case "disconnected":
      return <span className="text-[12px] text-faint">—</span>;
    default:
      return healthState satisfies never;
  }
};

/**
 * Right properties panel for the Connectors tab (`library-connectors-gallery.png`):
 * - Connected gallery instances (multiple named connections separated)
 * - Custom MCP servers rendered with local monogram tiles (zero remote icon fetches)
 * - Team sharing policy summary
 */
export const ConnectorsPropertiesPanel = ({ items, loading = false }: {
  readonly items: readonly ConnectorItem[];
  readonly loading?: boolean;
}) => {
  const { gallery, custom } = partitionInstalledConnectors(items);
  return (
    <div data-testid="connectors-properties">
      <PropGroup
        title={
          <span className="flex items-center gap-1.5">
            <span>{t("library.connectors.connectedHeading")}</span>
            <span className="font-mono text-[11.5px] font-normal text-faint">{gallery.length}</span>
          </span>
        }
      >
        {loading ? (
          <div aria-busy className="space-y-2 py-1">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        ) : gallery.length === 0 ? (
          <p className="py-1.5 text-[12.5px] text-faint">{t("library.connectors.noConnectedYet")}</p>
        ) : (
          <ul data-testid="connected-instances-list">
            {gallery.map((item) => (
              <li key={item.itemId} className="border-b border-line last:border-b-0">
                <Link
                  href={`/organization/skills/${item.itemId}`}
                  data-connected-instance={item.name}
                  className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-[9px] py-1.5 hover:bg-hover"
                >
                  {item.iconKey !== null ? (
                    <ConnectorIconTile slug={item.iconKey} size="sm" />
                  ) : (
                    <CustomMonogramTile name={item.name} size="sm" />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-medium leading-[1.25] text-text">{item.name}</span>
                    <span className="block truncate text-[12px] leading-[1.3] text-faint">{connectedInstanceSubtitle(item)}</span>
                  </span>
                  <InstanceStatusPill healthState={item.healthState} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </PropGroup>

      <PropGroup
        title={
          <span className="flex items-center gap-1.5">
            <span>{t("library.connectors.customHeading")}</span>
            <span className="font-mono text-[11.5px] font-normal text-faint">{custom.length}</span>
          </span>
        }
      >
        {custom.length === 0 ? (
          <p className="py-1 text-[12.5px] text-faint">{t("library.connectors.noCustomYet")}</p>
        ) : (
          <ul data-testid="custom-servers-list">
            {custom.map((item) => (
              <li key={item.itemId} className="border-b border-line last:border-b-0">
                <Link
                  href={`/organization/skills/${item.itemId}`}
                  data-custom-server={item.name}
                  className="grid grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-x-[9px] py-1.5 hover:bg-hover"
                >
                  <CustomMonogramTile name={item.name} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-medium leading-[1.25] text-text">{item.name}</span>
                    <span className="block truncate font-mono text-[11.5px] leading-[1.3] text-faint">{customServerHostLine(item.remoteUrl)}</span>
                  </span>
                  <span className="whitespace-nowrap text-[12px] text-faint">
                    {item.everyProfile
                      ? t("library.row.everyProfile")
                      : plural(item.profiles.length, "library.row.profilesOne", "library.row.profilesMany")}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-[12px] leading-[1.45] text-faint" data-testid="monogram-policy-note">
          {t("library.connectors.monogramNote")}
        </p>
      </PropGroup>

      <PropGroup title={t("library.connectors.teamSharingHeading")}>
        <PropRow label={t("library.connectors.manageLabel")}>{t("library.props.orgAdmins")}</PropRow>
        <PropRow label={t("library.connectors.membersLabel")}>{t("library.props.suggestWord")}</PropRow>
        <PropRow label={t("library.connectors.scopeLabel")}>{t("library.connectors.scopeValue")}</PropRow>
        <PropRow label={t("library.connectors.logosLabel")}>{t("library.connectors.logosValue")}</PropRow>
      </PropGroup>
    </div>
  );
};
