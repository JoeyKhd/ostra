"use client";

import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { Section } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

import {
  PROVIDER_CATALOG,
  PROVIDER_DIRECTORY_INITIAL_SHOWN,
  PROVIDER_FILTER_CATEGORIES,
  filterProviderCatalog,
  providerSlugForHost,
} from "./provider-catalog";
import type { ProviderCatalogEntry, ProviderCatalogSlug, ProviderFilterCategory } from "./provider-catalog";
import { ProviderIconTile } from "./provider-icons";

// Organization › Models' known AI provider directory: bundled local SVG logos, zero third-party
// network requests, featuring shared org Claude Code subscriptions first alongside frontier,
// open-weight, cloud and local API providers.

const categoryLabel = (category: ProviderFilterCategory): string => {
  switch (category) {
    case "all":
      return t("models.directory.categories.all");
    case "subscriptions":
      return t("models.directory.categories.subscriptions");
    case "frontier":
      return t("models.directory.categories.frontier");
    case "open-weight":
      return t("models.directory.categories.openWeight");
    case "cloud-local":
      return t("models.directory.categories.cloudLocal");
    default:
      return category satisfies never;
  }
};

export type ProviderDirectoryProps = {
  /** Hosts of already-connected API key providers in this organization. */
  readonly connectedHosts: readonly string[];
  /** Number of active (non-ended) org-shared Claude Code subscriptions. */
  readonly claudeSubscriptionsCount: number;
  /** Currently selected catalog slug in the right-hand panel, if any. */
  readonly selectedSlug: ProviderCatalogSlug | null;
  readonly onPickProvider: (entry: ProviderCatalogEntry) => void;
  readonly onConnectClaude: () => void;
  readonly initialExpanded?: boolean;
};

const ProviderCard = ({
  entry,
  connectedCount,
  selected,
  onAction,
}: {
  readonly entry: ProviderCatalogEntry;
  readonly connectedCount: number;
  readonly selected: boolean;
  readonly onAction: () => void;
}) => {
  const isClaude = entry.kind === "claude-subscription";
  return (
    <article
      data-provider-card={entry.slug}
      data-featured={entry.featured ? "true" : "false"}
      data-selected={selected ? "true" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-[7px] rounded-[8px] border px-3 pb-2.5 pt-[11px] transition-colors",
        selected
          ? "border-teal bg-sel"
          : entry.featured
            ? "border-line-2 bg-raise"
            : "border-line bg-surface",
      )}
    >
      <div className="flex min-w-0 items-center gap-[9px]">
        <ProviderIconTile slug={entry.slug} size="md" />
        <div className="flex min-w-0 flex-col leading-[1.25]">
          <span className="truncate text-[14px] font-semibold text-text">{t(entry.titleKey)}</span>
          <span className="truncate text-[11.5px] leading-[1.3] text-faint">{categoryLabel(entry.category)}</span>
        </div>
      </div>
      <p className="line-clamp-2 min-h-[35px] text-[12.5px] leading-[1.4] text-muted">{t(entry.summaryKey)}</p>
      <div className="mt-auto flex items-center gap-1.5 pt-0.5">
        {connectedCount > 0 ? (
          <span
            data-testid={`provider-connected-badge-${entry.slug}`}
            className="inline-flex h-5 items-center gap-[5px] whitespace-nowrap rounded-[4px] border border-line-2 bg-bg px-1.5 text-[11.5px] font-medium text-text-2"
          >
            <Dot tone="green" className="size-1.5 shadow-none" />
            {t("models.directory.connectedCount", { n: connectedCount })}
          </span>
        ) : (
          <span className="inline-flex h-5 items-center whitespace-nowrap rounded-[4px] border border-line-2 px-1.5 text-[11px] text-faint">
            {t(entry.authBadgeKey)}
          </span>
        )}
        <Button
          size="sm"
          variant={isClaude && connectedCount === 0 ? "primary" : "outline"}
          className="ml-auto h-[26px] px-2.5 text-[12.5px]"
          onClick={onAction}
          data-action={`pick-provider-${entry.slug}`}
        >
          {isClaude
            ? connectedCount > 0
              ? t("models.directory.addAnother")
              : t("models.directory.connect")
            : connectedCount > 0
              ? t("models.directory.addAnother")
              : t("models.directory.addKey")}
        </Button>
      </div>
    </article>
  );
};

export const ProviderDirectory = ({
  connectedHosts,
  claudeSubscriptionsCount,
  selectedSlug,
  onPickProvider,
  onConnectClaude,
  initialExpanded = false,
}: ProviderDirectoryProps) => {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ProviderFilterCategory>("all");
  const [expanded, setExpanded] = useState(initialExpanded);

  const countBySlug = new Map<ProviderCatalogSlug, number>();
  if (claudeSubscriptionsCount > 0) {
    countBySlug.set("claude-subscription", claudeSubscriptionsCount);
  }
  for (const host of connectedHosts) {
    const slug = providerSlugForHost(host);
    if (slug !== null) {
      countBySlug.set(slug, (countBySlug.get(slug) ?? 0) + 1);
    }
  }

  const filtered = filterProviderCatalog(PROVIDER_CATALOG, {
    query,
    category,
    resolveText: (key) => t(key),
  });
  const isFiltered = query.trim() !== "" || category !== "all";
  const shown = isFiltered || expanded ? filtered : filtered.slice(0, PROVIDER_DIRECTORY_INITIAL_SHOWN);
  const remaining = filtered.slice(shown.length);

  return (
    <Section title={t("models.directory.title")} count={PROVIDER_CATALOG.length} note={t("models.directory.note")} className="mt-5">
      <div data-testid="provider-directory">
        <div className="mt-1.5 flex flex-wrap items-center gap-2 sm:flex-nowrap">
          <label className="relative w-full shrink-0 sm:w-[210px]">
            <span className="sr-only">{t("models.directory.searchLabel")}</span>
            <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-[14px] -translate-y-1/2 text-faint" />
            <Input
              value={query}
              onChange={(event) => { setQuery(event.target.value); }}
              placeholder={t("models.directory.searchPlaceholder", { n: PROVIDER_CATALOG.length })}
              className="h-[38px] pl-8 text-ui sm:h-[30px]"
              data-testid="provider-directory-search"
            />
          </label>
          <div
            role="group"
            aria-label={t("models.directory.categoriesLabel")}
            className="flex min-w-0 flex-wrap items-center gap-[3px] sm:flex-nowrap sm:overflow-x-auto"
            data-testid="provider-directory-categories"
          >
            {PROVIDER_FILTER_CATEGORIES.map((entry) => {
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
                  {categoryLabel(entry)}
                </button>
              );
            })}
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="mt-4 text-ui text-muted" data-testid="provider-directory-empty">
            {t("models.directory.noMatch", { query: query.trim() })}{" "}
            <button
              type="button"
              className="text-teal hover:underline"
              onClick={() => { setQuery(""); setCategory("all"); }}
            >
              {t("models.directory.clearFilter")}
            </button>
          </p>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3" data-testid="provider-directory-grid">
              {shown.map((entry) => (
                <ProviderCard
                  key={entry.slug}
                  entry={entry}
                  connectedCount={countBySlug.get(entry.slug) ?? 0}
                  selected={selectedSlug === entry.slug}
                  onAction={() => {
                    if (entry.kind === "claude-subscription") onConnectClaude();
                    else onPickProvider(entry);
                  }}
                />
              ))}
            </div>
            {!isFiltered && PROVIDER_CATALOG.length > PROVIDER_DIRECTORY_INITIAL_SHOWN ? (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-[12.5px] text-faint" data-testid="provider-directory-morebar">
                <span>
                  {t("models.directory.showingOf", { shown: shown.length, total: PROVIDER_CATALOG.length })}
                  {remaining.length > 0
                    ? ` · ${t("models.directory.nextList", { names: remaining.map((entry) => t(entry.titleKey)).join(", ") })}`
                    : ""}
                </span>
                <button
                  type="button"
                  className="ml-auto whitespace-nowrap font-medium text-teal hover:underline"
                  onClick={() => { setExpanded((now) => !now); }}
                  data-action="toggle-all-providers"
                >
                  {expanded
                    ? t("models.directory.showFewer", { n: PROVIDER_DIRECTORY_INITIAL_SHOWN })
                    : t("models.directory.viewAll", { total: PROVIDER_CATALOG.length })}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </Section>
  );
};
