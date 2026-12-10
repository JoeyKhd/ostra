"use client";

import type { ReactNode } from "react";

import { PropRow } from "@/components/shell/page-frame";
import { TrackerMark, trackerMarkAt } from "@/components/trackers/tracker-mark";
import { capabilityRows } from "@/components/trackers/tracker-words";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

import { VisibilityIcon } from "./attach-picker";
import type { PickedBoard } from "./attach-picker";
import { mappedStep, shortAge } from "./board-words";
import type { BoardView, Mapping } from "./board-words";
import { GitHubStatusIcon, githubGroups } from "./github-mapping";

// A repo board's panel (F-154/c10; targets `boards-github-mapping` and `boards-attach-repo`): the
// repo, its visibility, the label filter, the tracker, its open issues and the last change; then
// the repo's statuses with the step each is mapped to, and what GitHub Issues does here. While a
// repo is being attached: the repo, and what happens after attaching.

const PanelLabel = ({ children, count }: { readonly children: ReactNode; readonly count?: number }) => (
  <h3 className="mb-2 flex items-center gap-2 text-xs font-medium text-faint">
    {children}
    {count === undefined ? null : <span className="font-mono">{count}</span>}
  </h3>
);
const Sep = () => <div className="my-3.5 h-px bg-line" />;

export const GitHubBoardProperties = ({ board, mapping, now }: { readonly board: BoardView; readonly mapping: Mapping | null; readonly now: number }) => {
  const repo = board.key ?? board.name;
  const groups = githubGroups(board);
  const count = groups.reduce((n, group) => n + group.statuses.length, 0);
  return (
    <div data-testid="github-board-properties">
      <PanelLabel>{t("boards.panel.board")}</PanelLabel>
      <PropRow label={t("boards.github.repo")}>
        <span className="truncate font-mono text-[13.5px]">{repo}</span>
      </PropRow>
      {board.visibility === null ? null : (
        <PropRow label={t("boards.github.visibilityRow")}>
          <VisibilityIcon visibility={board.visibility} className="size-[14px] text-muted" />
          <span>{t(`boards.github.visibilityName.${board.visibility}`)}</span>
        </PropRow>
      )}
      <PropRow label={t("boards.github.labelFilter")}>
        {mapping?.labelFilter === undefined ? (
          <span className="text-faint">–</span>
        ) : (
          <>
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-[#6FB8AA]" />
            <span className="truncate">{mapping.labelFilter}</span>
          </>
        )}
      </PropRow>
      <PropRow label={t("boards.panel.tracker")}>
        <TrackerMark kind={board.connection.kind} size={trackerMarkAt.property.size} label={false} />
        <span className="truncate">{board.connection.name}</span>
      </PropRow>
      <PropRow label={t("boards.github.issues")}>{t("boards.panel.openCount", { n: board.openTickets })}</PropRow>
      <PropRow label={t("boards.github.lastChange")}>
        {board.lastEvent === null && board.lastPolledAt === null ? (
          <span className="text-faint">–</span>
        ) : (
          <>
            <Dot tone="green" />
            <span className="font-mono">{t("boards.attached.ago", { age: shortAge(board.lastEvent?.at ?? board.lastPolledAt ?? now, now) })}</span>
          </>
        )}
      </PropRow>
      <Sep />
      <PanelLabel count={count}>{t("boards.github.statusesOn", { repo })}</PanelLabel>
      {groups.flatMap((group) =>
        group.statuses.map((status) => {
          const step = mappedStep(mapping, status.id);
          return (
            <div key={status.id} className="flex h-[26px] items-center gap-2 text-ui">
              <GitHubStatusIcon board={board} id={status.id} />
              <span className="min-w-0 flex-1 truncate text-text">{status.name}</span>
              <span className="text-xs text-faint">{group.kind === "label" && step !== "–" ? t("boards.github.stepLabel", { step }) : step}</span>
            </div>
          );
        }),
      )}
      <p className="mt-2 text-[13px] leading-normal text-faint">{t("boards.github.labelsNote")}</p>
      <Sep />
      <PanelLabel>{t("trackers.panel.does", { kind: t("trackers.kind.github_issues") })}</PanelLabel>
      {capabilityRows(board.connection.kind, board.capabilities, null).map((row) => (
        <PropRow key={row.label} label={row.label}>
          <span className={cn("truncate", row.faint && "text-faint")}>{row.value}</span>
        </PropRow>
      ))}
    </div>
  );
};

/** While a repo is picked to attach: its connection, the repo and its visibility, and what happens next. */
export const GitHubAttachPanel = ({ picked }: { readonly picked: PickedBoard }) => (
  <div data-testid="github-attach-panel">
    <PanelLabel>{t("boards.github.panelAttach")}</PanelLabel>
    <PropRow label={t("boards.github.connection")}>
      <TrackerMark kind={picked.kind} size={trackerMarkAt.property.size} label={false} />
      <span className="truncate">{picked.connectionName}</span>
    </PropRow>
    <PropRow label={t("boards.github.repo")}>
      <span className="truncate font-mono text-[13.5px]">{picked.key}</span>
    </PropRow>
    {picked.visibility === null ? null : (
      <PropRow label={t("boards.github.visibilityRow")}>
        <VisibilityIcon visibility={picked.visibility} className="size-[14px] text-muted" />
        <span>{t(`boards.github.visibilityName.${picked.visibility}`)}</span>
      </PropRow>
    )}
    <Sep />
    <PanelLabel>{t("boards.github.afterTitle")}</PanelLabel>
    <p className="text-ui leading-normal text-muted">{t("boards.github.afterBody")}</p>
  </div>
);
