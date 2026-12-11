"use client";

import { FileTextIcon, MinusCircleIcon, ShieldIcon } from "lucide-react";

import type { TaskLinkedDocView } from "@ostra/api";

import { ConnectorMark } from "@/components/library/connector-icons";
import { sizeText } from "@/components/library/library-model";
import { PropGroup, PropRow } from "@/components/shell/page-frame";
import { Dot } from "@/components/ui/status";
import { t } from "@/lib/messages";

// Milestone 16 (F-178/c4; app-targets/m16-connectors-and-docs/what-the-agent-got-linked-docs.md):
// Linked documents pre-fetched into `.ostra/docs/<slug>.md` (fenced as untrusted data) shown in
// "What the agent got" and the right-hand Properties panel's `Connectors active` section.

export type ActiveTaskConnector = {
  readonly itemId: string;
  readonly name: string;
  readonly gallerySlug: string | null;
  readonly writeEnabled: boolean;
  readonly builtin: boolean;
};

/** Counts ready and quietly skipped linked docs for section headers and collapsed summaries. */
export const linkedDocsCounts = (docs: readonly TaskLinkedDocView[]): { readonly saved: number; readonly skipped: number } => {
  let saved = 0;
  let skipped = 0;
  for (const doc of docs) {
    if (doc.state === "ready") saved += 1;
    else skipped += 1;
  }
  return { saved, skipped };
};

/**
 * Extracts an optional Google Docs tab label encoded in a linked doc's title (e.g.
 * `"Q1 Billing & Tax PRD — Tab: API design"` or `"Q1 Billing & Tax PRD (Tab: API design)"`).
 */
export const extractDocTab = (title: string): { readonly cleanTitle: string; readonly tab: string | null } => {
  const dash = /^(.*?)\s+[—–-]\s+Tab:\s*(.+)$/i.exec(title);
  if (dash?.[1] !== undefined && dash[2] !== undefined) {
    return { cleanTitle: dash[1].trim(), tab: dash[2].trim() };
  }
  const parens = /^(.*?)\s*\(Tab:\s*([^)]+)\)\s*$/i.exec(title);
  if (parens?.[1] !== undefined && parens[2] !== undefined) {
    return { cleanTitle: parens[1].trim(), tab: parens[2].trim() };
  }
  return { cleanTitle: title, tab: null };
};

/** Translates a backend skip reason code into calm plain-English words (never amber or red). */
export const linkedDocSkipReasonText = (reason: string | null): string => {
  switch (reason) {
    case "no_access":
    case "no-access":
    case "forbidden":
    case "not_allowed":
    case "connector_not_allowed":
    case "no_connector":
      return t("task.linkedDocs.skipNoAccess");
    case "over_cap":
    case "over-cap":
    case "too-many":
      return t("task.linkedDocs.skipOverCap");
    case "untrusted_author":
    case "untrusted":
      return t("task.linkedDocs.skipUntrusted");
    case null:
    default:
      return t("task.linkedDocs.skipUnavailable");
  }
};

/** Plain mode subtitle for an active connector in the task Properties panel. */
export const activeConnectorModeText = (connector: Pick<ActiveTaskConnector, "writeEnabled" | "builtin">): string => {
  if (connector.writeEnabled) {
    return connector.builtin ? t("task.linkedDocs.modeReadWriteBuiltin") : t("task.linkedDocs.modeReadWriteProxied");
  }
  return connector.builtin ? t("task.linkedDocs.modeReadOnlyBuiltin") : t("task.linkedDocs.modeReadOnlyProxied");
};

/**
 * Linked documents section inside "What the agent got" (`what-the-agent-got-linked-docs.png`):
 * - Two-line ready rows: local mini-logo + full title + optional `Tab:` badge + truncation/meta on
 *   line 1; mono `.ostra/docs/<slug>.md` path badge indented on line 2.
 * - Quiet dashed skip rows (never amber or red) for inaccessible or cross-client links.
 * - Calm untrusted-data shield note underneath.
 */
export const LinkedDocumentsSection = ({ docs }: { readonly docs: readonly TaskLinkedDocView[] }) => {
  if (docs.length === 0) return null;
  const { saved, skipped } = linkedDocsCounts(docs);
  return (
    <section className="mt-3" aria-label={t("task.linkedDocs.heading")} data-testid="linked-docs-section">
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs font-medium text-faint">
        <FileTextIcon aria-hidden className="size-3 shrink-0" />
        <span>{t("task.linkedDocs.heading")}</span>
        <span aria-hidden>·</span>
        <span className="font-mono font-normal">{t("task.linkedDocs.savedInDocs", { n: saved })}</span>
        {skipped > 0 ? (
          <>
            <span aria-hidden>·</span>
            <span className="font-mono font-normal">{t("task.linkedDocs.skippedCount", { n: skipped })}</span>
          </>
        ) : null}
      </p>

      <ul className="mt-1.5 flex flex-col gap-1.5" data-testid="linked-docs-list">
        {docs.map((doc) => {
          if (doc.state === "skipped") {
            return (
              <li
                key={doc.fileId}
                data-linked-doc-state="skipped"
                data-linked-doc-title={doc.title}
                className="flex min-h-[32px] flex-wrap items-center gap-2 rounded-[6px] border border-dashed border-line bg-transparent px-[9px] py-[5px] text-[13px] text-faint"
              >
                <MinusCircleIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate text-muted">{doc.title}</span>
                <span className="ml-auto whitespace-nowrap text-[12px] text-faint">
                  {linkedDocSkipReasonText(doc.skippedReason)}
                </span>
              </li>
            );
          }

          const { cleanTitle, tab } = extractDocTab(doc.title);
          const metaLine = [doc.size > 0 ? sizeText(doc.size) : null, doc.connectorName].filter((part): part is string => part !== null && part !== "").join(" · ");

          return (
            <li
              key={doc.fileId}
              data-linked-doc-state="ready"
              data-linked-doc-title={cleanTitle}
              className="flex flex-col gap-1 rounded-[6px] border border-line bg-bg px-[9px] py-1.5 text-[13px]"
            >
              <div className="flex min-w-0 items-center gap-[7px]">
                <ConnectorMark
                  gallerySlug={doc.gallerySlug}
                  name={doc.connectorName ?? cleanTitle}
                  size="xs"
                />
                <span className="min-w-0 truncate font-medium text-text">{cleanTitle}</span>
                {tab === null ? null : (
                  <span
                    data-testid="linked-doc-tab"
                    className="inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-[4px] border border-line-2 px-1.5 text-[11.5px] font-medium text-teal"
                  >
                    {t("task.linkedDocs.tabBadge", { tab })}
                  </span>
                )}
                {doc.truncated ? (
                  <span
                    data-testid="linked-doc-truncated"
                    className="ml-auto inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-[4px] border border-line-2 px-1.5 text-[11.5px] text-muted"
                  >
                    {t("task.linkedDocs.truncatedBadge")}
                  </span>
                ) : metaLine !== "" ? (
                  <span className="ml-auto shrink-0 whitespace-nowrap text-[12px] text-faint">{metaLine}</span>
                ) : null}
              </div>

              <div className="flex min-w-0 items-center gap-[7px] pl-[27px]">
                {doc.path === null ? null : doc.download === null ? (
                  <span
                    data-testid="linked-doc-path"
                    className="inline-flex h-5 max-w-full items-center truncate rounded-[4px] border border-line-2 bg-surface px-1.5 font-mono text-[11.5px] text-text-2"
                  >
                    {doc.path}
                  </span>
                ) : (
                  <a
                    href={doc.download}
                    download
                    data-testid="linked-doc-path"
                    className="inline-flex h-5 max-w-full items-center truncate rounded-[4px] border border-line-2 bg-surface px-1.5 font-mono text-[11.5px] text-text-2 hover:border-teal hover:text-teal"
                  >
                    {doc.path}
                  </a>
                )}
                {doc.truncated && doc.connectorName !== null ? (
                  <span className="ml-auto shrink-0 whitespace-nowrap text-[12px] text-faint">{doc.connectorName}</span>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <p className="mt-2 flex items-start gap-1.5 text-[12px] leading-[1.45] text-faint" data-testid="linked-docs-untrusted-note">
        <ShieldIcon aria-hidden className="mt-[2px] size-3 shrink-0" />
        <span>{t("task.linkedDocs.untrustedNote")}</span>
      </p>
    </section>
  );
};

/**
 * Right properties panel `Connectors active` section (`what-the-agent-got-linked-docs.png`):
 * hairline-separated above `<Details>`, showing active connectors allowed on the task's project
 * with local mini-logos and the task's linked-doc counts.
 */
export const TaskConnectorsGroup = ({
  connectors,
  linkedDocs,
}: {
  readonly connectors: readonly ActiveTaskConnector[];
  readonly linkedDocs: readonly TaskLinkedDocView[];
}) => {
  if (connectors.length === 0 && linkedDocs.length === 0) return null;
  const { saved, skipped } = linkedDocsCounts(linkedDocs);
  return (
    <div className="mt-3.5 border-t border-line pt-3.5" data-testid="task-connectors-active">
      <PropGroup
        title={
          <span className="flex items-center gap-1.5">
            <span>{t("task.linkedDocs.connectorsActive")}</span>
            {connectors.length > 0 ? (
              <span className="font-mono text-[11.5px] font-normal text-faint">{connectors.length}</span>
            ) : null}
          </span>
        }
      >
        {connectors.map((connector) => (
          <div
            key={connector.itemId}
            data-active-connector={connector.name}
            className="grid grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-[9px] py-1.5"
          >
            <ConnectorMark gallerySlug={connector.gallerySlug} name={connector.name} size="sm" />
            <span className="min-w-0">
              <span className="block truncate text-[13.5px] font-medium leading-[1.25] text-text">{connector.name}</span>
              <span className="block truncate text-[12px] leading-[1.3] text-faint">{activeConnectorModeText(connector)}</span>
            </span>
            <Dot tone="green" className="size-1.5 shadow-none" />
          </div>
        ))}
        {linkedDocs.length > 0 ? (
          <PropRow label={t("task.linkedDocs.propsLabel")} labelWidth={96} className="mt-1 min-h-[28px]">
            <span className="truncate text-[13px] text-text" data-testid="task-linked-docs-summary">
              {skipped > 0
                ? t("task.linkedDocs.propsSavedAndSkipped", { saved, skipped })
                : t("task.linkedDocs.propsSavedOnly", { n: saved })}
            </span>
          </PropRow>
        ) : null}
      </PropGroup>
    </div>
  );
};
