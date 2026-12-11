"use client";

import { CheckIcon, CircleXIcon } from "lucide-react";
import type { ReactNode } from "react";

import { PropRow } from "@/components/shell/page-frame";
import { TrackerMark, trackerMarkAt } from "@/components/trackers/tracker-mark";
import { capabilityRows } from "@/components/trackers/tracker-words";
import { Dot } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

import { VisibilityIcon } from "./attach-picker";
import type { PickedBoard } from "./attach-picker";
import { categoryName, mappedStep, shortAge } from "./board-words";
import type { BoardView, Mapping } from "./board-words";
import type { GitHubBoardTab } from "./github-board-tabs";
import { GitHubStatusIcon, githubGroups, isGitHubStatusesMode, planningCategoryGroups, PlanningStatusIcon } from "./github-mapping";
import type { ProjectNames } from "./github-project";

// A repo board's panel (F-154/c10; grown in milestone 14 F-158 to F-165; targets
// `board-github-statuses`, `-filter`, `-fields`, `-projects`, `-people`): the repo, its
// visibility, tracker, status source and open issues; then the tab's right-panel details
// (GitHub statuses or step labels, Projects read/write + 5-min poll note, and capabilities).

const PanelLabel = ({ children, count }: { readonly children: ReactNode; readonly count?: number }) => (
  <h3 className="mb-2 flex items-center gap-2 text-xs font-medium text-faint">
    {children}
    {count === undefined ? null : <span className="font-mono">{count}</span>}
  </h3>
);
const Sep = () => <div className="my-3.5 h-px bg-line" />;

export const GitHubBoardProperties = ({
  board,
  mapping,
  now,
  project = null,
  activeTab,
  readProjectTitles = [],
}: {
  readonly board: BoardView;
  readonly mapping: Mapping | null;
  readonly now: number;
  readonly project?: ProjectNames | null;
  readonly activeTab?: GitHubBoardTab;
  readonly readProjectTitles?: readonly string[];
}) => {
  const repo = board.key ?? board.name;
  const planning = mapping !== null && isGitHubStatusesMode(mapping);
  const planningGroups = planningCategoryGroups(board);
  const planningCount = planningGroups.reduce((n, group) => n + group.statuses.length, 0);
  // Open, the step labels the mapping uses and the closed reasons: the repo's other labels stay out.
  const groups = githubGroups(board)
    .filter((group) => group.kind !== "planning")
    .map((group) => (group.kind === "label" ? { ...group, statuses: group.statuses.filter((status) => mappedStep(mapping, status.id) !== "–") } : group));
  const count = groups.reduce((n, group) => n + group.statuses.length, 0);
  const showProjectsPanel = activeTab === "projects" || (activeTab === undefined && mapping?.project !== undefined);
  const projectsReadCount = mapping?.projectsRead?.length ?? 0;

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
      {mapping?.labelFilter !== undefined ? (
        <PropRow label={t("boards.github.labelFilter")}>
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-[#6FB8AA]" />
          <span className="truncate">{mapping.labelFilter}</span>
        </PropRow>
      ) : null}
      <PropRow label={t("boards.panel.tracker")}>
        <TrackerMark kind={board.connection.kind} size={trackerMarkAt.property.size} label={false} />
        <span className="truncate">{board.connection.name}</span>
      </PropRow>
      <PropRow label={t("boards.github.tabs.statuses")}>
        <span>{t(planning ? "boards.github.statusSource.github" : "boards.github.statusSource.labels")}</span>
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
      {showProjectsPanel ? (
        <div data-testid="github-project-properties">
          <PanelLabel>{t("boards.github.projectsRead.panelTitle")}</PanelLabel>
          {projectsReadCount > 0 ? (
            <PropRow label={t("boards.github.projectsRead.panelReads")}>
              <span className="whitespace-normal">
                {readProjectTitles.length > 0
                  ? readProjectTitles.join(", ")
                  : (mapping?.projectsRead ?? []).map((p) => `#${String(p.projectNumber)}`).join(", ")}
              </span>
            </PropRow>
          ) : null}
          {mapping?.project !== undefined ? (
            <>
              <PropRow label={t("boards.github.project.project")}>
                <span className="truncate">{project?.title ?? t("boards.github.project.numbered", { n: mapping.project.projectNumber })}</span>
                {(project?.title ?? null) === null ? null : <span className="font-mono text-[12.5px] text-faint">#{mapping.project.projectNumber}</span>}
              </PropRow>
              <PropRow label={t("boards.github.project.fieldRow")}>{project?.field ?? <span className="text-faint">–</span>}</PropRow>
            </>
          ) : null}
          <PropRow label={t("boards.github.project.access")}>
            {board.projectGrant === null && board.projectsReadGrant === null ? (
              <>
                <CheckIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-green" />
                {t(mapping?.project !== undefined && projectsReadCount > 0 ? "boards.github.projectsRead.panelCanReadWrite" : mapping?.project !== undefined ? "boards.github.project.canUpdate" : "boards.github.projectsRead.panelCanRead")}
              </>
            ) : (
              <>
                <CircleXIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-red" />
                {t("boards.github.project.needsPermission")}
              </>
            )}
          </PropRow>
          {projectsReadCount > 0 || activeTab === "projects" ? (
            <p className="mt-2.5 text-[13px] leading-normal text-faint">
              {t("boards.github.projectsRead.pollNote", { minutes: 5 })}
            </p>
          ) : null}
        </div>
      ) : planning ? (
        <>
          <PanelLabel count={planningCount}>{t("boards.github.statusSource.panelStatuses", { repo })}</PanelLabel>
          {planningGroups.flatMap((group) =>
            group.statuses.map((status) => (
              <div key={status.id} className="flex h-[26px] items-center gap-2 text-ui">
                <PlanningStatusIcon category={group.category} />
                <span className="min-w-0 flex-1 truncate text-text">{status.name}</span>
                <span className="text-xs text-faint">{categoryName(group.category)}</span>
              </div>
            )),
          )}
          <p className="mt-2 text-[13px] leading-normal text-faint">{t("boards.github.statusSource.panelCategoryNote")}</p>
        </>
      ) : (
        <>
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
        </>
      )}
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
