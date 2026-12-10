"use client";

import { CheckIcon, ChevronDownIcon, CircleAlertIcon, CircleCheckIcon, CircleDotIcon, CircleSlashIcon, CornerDownRightIcon, TagIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import { tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";
import type { MessageKey } from "@/lib/messages";

import { mappingProblems, statusExists, statusName } from "./board-words";
import type { BoardStatus, BoardView, Mapping, NextLine } from "./board-words";
import type { ProjectNames } from "./github-project";

// A GitHub repo board's mapping (F-154/c4, c10; targets `boards-github-mapping` and
// `boards-github-states`, revised 2026-12-10 for product people): GitHub has two states, Open and
// Closed, and the steps between are step labels on an open issue. Open's statuses, a step label for
// Started and In review (with Create step labels while the repo has none picked), Done as a closed
// reason, Comments from anyone on a public repo, and who closes the issue and the PR's line under
// Details. Pure, so the tests draw it without a browser.

/** GitHub's three kinds of status, as the adapter lists them: the open state, a label, a closed reason. */
export type GitHubStatusKind = "state" | "label" | "closed";

export const isGitHub = (board: BoardView): boolean => board.connection.kind === "github_issues";

const allStatuses = (board: BoardView): readonly BoardStatus[] => (board.statusGroups ?? []).flatMap((group) => group.statuses);

export const githubKindOf = (status: Pick<BoardStatus, "vendorType">): GitHubStatusKind =>
  status.vendorType === "label" ? "label" : status.vendorType === "state_reason" ? "closed" : "state";

const kindOfId = (board: BoardView, id: string): GitHubStatusKind => {
  const status = allStatuses(board).find((item) => item.id === id);
  return status === undefined ? "state" : githubKindOf(status);
};

/** Whether a mapped status is one of the repo's labels. */
export const isLabel = (board: BoardView, id: string): boolean => allStatuses(board).some((status) => status.id === id && githubKindOf(status) === "label");

/** Whether the board still needs step labels: Started or In review isn't one of the repo's labels. */
export const needsStepLabels = (board: BoardView, mapping: Mapping): boolean => !isLabel(board, mapping.started) || !isLabel(board, mapping.inReview);

/** Every status, grouped as GitHub shows them: the state, the labels, the closed reasons. */
export const githubGroups = (board: BoardView): readonly { readonly kind: GitHubStatusKind; readonly statuses: readonly BoardStatus[] }[] =>
  (["state", "label", "closed"] as const)
    .map((kind) => ({ kind, statuses: allStatuses(board).filter((status) => githubKindOf(status) === kind).sort((a, b) => a.position - b.position) }))
    .filter((group) => group.statuses.length > 0);

const groupWord: Readonly<Record<GitHubStatusKind, MessageKey>> = {
  state: "boards.github.groupState",
  label: "boards.github.groupLabels",
  closed: "boards.github.groupClosed",
};

/** A GitHub status's icon: Open's ring, a label's 8px teal dot (ostra's own step labels' colour), a closed reason's check or slash. */
export const GitHubStatusIcon = ({ board, id }: { readonly board: BoardView; readonly id: string }) => {
  switch (kindOfId(board, id)) {
    case "state":
      return <CircleDotIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />;
    case "label":
      return <span aria-hidden className="mx-[3.5px] size-2 shrink-0 rounded-full bg-[#6FB8AA]" />;
    case "closed":
      return id === "closed:completed" ? <CircleCheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" /> : <CircleSlashIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />;
    default:
      return null;
  }
};

/** A status as a value: its icon and name, ` label` after a label; a gone one in red, struck through. */
const GitHubStatusValue = ({ board, id }: { readonly board: BoardView; readonly id: string }) =>
  statusExists(board, id) ? (
    <span className="flex min-w-0 items-center gap-2">
      <GitHubStatusIcon board={board} id={id} />
      <span className="truncate">{statusName(board, id)}</span>
      {isLabel(board, id) ? <span className="text-xs text-faint">{t("boards.github.label")}</span> : null}
    </span>
  ) : (
    <span className="flex min-w-0 items-center gap-2 text-red">
      <CircleAlertIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75]" />
      <span className="truncate line-through">{statusName(board, id)}</span>
    </span>
  );

const StepSelect = ({ board, value, onChange, label, kinds }: { readonly board: BoardView; readonly value: string; readonly onChange: (id: string) => void; readonly label: string; readonly kinds: readonly GitHubStatusKind[] }) => (
  <Select value={value} onValueChange={onChange}>
    <SelectTrigger aria-label={label} className="h-[34px] w-full max-w-[300px] max-sm:h-11">
      <SelectValue placeholder={t("boards.mapping.pickStatus")}>{value === "" ? undefined : <GitHubStatusValue board={board} id={value} />}</SelectValue>
    </SelectTrigger>
    <SelectContent align="start">
      {githubGroups(board)
        .filter((group) => kinds.includes(group.kind))
        .map((group) => (
          <SelectGroup key={group.kind}>
            <SelectLabel>{t(groupWord[group.kind])}</SelectLabel>
            {group.statuses.map((status) => (
              <SelectItem key={status.id} value={status.id}>
                <GitHubStatusIcon board={board} id={status.id} />
                {status.name}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
    </SelectContent>
  </Select>
);

const OpenStatuses = ({ board, value, onChange }: { readonly board: BoardView; readonly value: readonly string[]; readonly onChange: (ids: readonly string[]) => void }) => {
  const toggle = (id: string) => { onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]); };
  return (
    <div className="flex min-h-[34px] w-full max-w-[300px] items-center gap-1.5 rounded-md border border-line-2 bg-surface py-1 pl-1.5 pr-1 max-sm:min-h-11">
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
        {value.map((id) => (
          <span key={id} className={cn("inline-flex h-[24px] items-center gap-1.5 rounded-sm border border-line-2 pl-2 pr-1 text-ui", statusExists(board, id) ? "text-text" : "text-red")}>
            <GitHubStatusValue board={board} id={id} />
            <button type="button" aria-label={t("boards.mapping.remove", { name: statusName(board, id) })} onClick={() => { toggle(id); }} className="grid size-5 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text">
              <XIcon aria-hidden className="size-3 stroke-[1.75]" />
            </button>
          </span>
        ))}
      </div>
      <Popover>
        <PopoverTrigger aria-label={t("boards.mapping.addStatus")} className="grid size-7 shrink-0 place-items-center rounded-sm text-muted hover:bg-sel hover:text-text">
          <ChevronDownIcon aria-hidden className="size-4 stroke-[1.75]" />
        </PopoverTrigger>
        <PopoverContent className="w-[280px]">
          {githubGroups(board).map((group) => (
            <div key={group.kind} role="group" aria-label={t(groupWord[group.kind])}>
              <div className="px-2 pb-1 pt-2 text-xs font-medium text-faint">{t(groupWord[group.kind])}</div>
              {group.statuses.map((status) => (
                <button
                  key={status.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={value.includes(status.id)}
                  onClick={() => { toggle(status.id); }}
                  className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-ui text-text hover:bg-sel"
                >
                  <GitHubStatusIcon board={board} id={status.id} />
                  <span className="flex-1 truncate">{status.name}</span>
                  {value.includes(status.id) ? <CheckIcon aria-hidden className="size-[14px] stroke-[1.75] text-text" /> : null}
                </button>
              ))}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
};

/** One row of a repo board's mapping: the step and its hint, the control, and what it does on GitHub. */
export const Row = ({ name, hint, hintRed = false, effect, children, testId }: { readonly name: string; readonly hint?: string; readonly hintRed?: boolean; readonly effect?: ReactNode; readonly children: ReactNode; readonly testId?: string }) => (
  <div className="grid min-h-12 grid-cols-1 items-start gap-x-4 gap-y-1.5 border-b border-line py-2.5 sm:grid-cols-[200px_minmax(0,1fr)]" data-testid={testId}>
    <div className="pt-1">
      <div className="text-body font-medium leading-5 text-text">{name}</div>
      {hint === undefined ? null : <div className={cn("text-xs leading-4", hintRed ? "text-red" : "text-faint")}>{hint}</div>}
    </div>
    <div className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5">{children}</div>
      {effect === undefined ? null : (
        <div className="mt-1.5 flex items-start gap-1.5 text-[13px] text-muted">
          <CornerDownRightIcon aria-hidden className="mt-[2px] size-[13px] shrink-0 stroke-[1.75] text-faint" />
          <span>{effect}</span>
        </div>
      )}
    </div>
  </div>
);

export type GitHubMappingProps = {
  readonly board: BoardView;
  readonly mapping: Mapping;
  readonly onChange: (mapping: Mapping) => void;
  readonly canEdit: boolean;
  /** "Create step labels": makes `ostra: in progress` and `ostra: in review` on the repo, then picks them. */
  readonly createLabels: { readonly run: () => void; readonly pending: boolean; readonly error: string | null };
};

/** `Closes acme/calculator#142`: a PR's line on a repo board. */
export const githubMagicSample = (mapping: Mapping, key: string | null): string => `${mapping.magicWord} ${key ?? ""}#142`;

/** A repo board's mapping: Open, the step labels, Done, Comments from anyone, and the closing under Details. */
export const GitHubMapping = ({ board, mapping, onChange, canEdit, createLabels }: GitHubMappingProps) => {
  const problems = mappingProblems(board, mapping);
  const repo = board.key ?? board.name;
  const strong = (text: string) => <b className="font-medium text-text">{text}</b>;
  const gone = (id: string) => (problems.gone.has(id) ? { hint: t("boards.mapping.gone"), hintRed: true } : {});
  const single = (key: "started" | "inReview" | "done", label: string, kinds: readonly GitHubStatusKind[]) =>
    canEdit ? (
      <StepSelect board={board} value={mapping[key]} label={label} kinds={kinds} onChange={(id) => { onChange({ ...mapping, [key]: id }); }} />
    ) : (
      <span className="text-body text-text">
        <GitHubStatusValue board={board} id={mapping[key]} />
      </span>
    );
  const offer = needsStepLabels(board, mapping);
  return (
    <div data-testid="github-mapping">
      {offer && canEdit ? (
        <div className="mb-3 flex max-w-[720px] flex-wrap items-center gap-x-4 gap-y-2 rounded-[8px] border border-line-2 px-3.5 py-2.5" data-testid="step-labels-offer">
          <TagIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />
          <p className="min-w-0 flex-1 text-ui leading-normal text-muted">
            {tNodes("boards.github.noLabels", { repo: <span className="font-mono text-text">{repo}</span>, started: strong(t("boards.github.inProgressLabel")), inReview: strong(t("boards.github.inReviewLabel")) })}
          </p>
          <Button onClick={createLabels.run} disabled={createLabels.pending} data-testid="create-step-labels">
            {createLabels.pending ? t("boards.github.creating") : t("boards.github.createLabels")}
          </Button>
          {createLabels.error === null ? null : (
            <p role="alert" className="basis-full text-sm text-red">
              {createLabels.error}
            </p>
          )}
        </div>
      ) : null}
      <div className="border-t border-line">
        <Row name={t("boards.mapping.open")} {...(problems.openEmpty ? { hint: t("boards.mapping.openEmpty"), hintRed: true } : { hint: t("boards.github.openHint") })}>
          {canEdit ? (
            <OpenStatuses board={board} value={mapping.open} onChange={(open) => { onChange({ ...mapping, open: [...open] }); }} />
          ) : (
            <span className="flex flex-wrap gap-x-4 gap-y-1 text-body text-text">
              {mapping.open.map((id) => (
                <GitHubStatusValue key={id} board={board} id={id} />
              ))}
            </span>
          )}
        </Row>
        <Row name={t("boards.mapping.started")} hint={t("boards.mapping.startedHint")} {...gone(mapping.started)} effect={t("boards.github.startedEffect")} testId="step-started">
          {single("started", t("boards.mapping.started"), ["label", "state"])}
        </Row>
        <Row
          name={t("boards.mapping.inReview")}
          hint={t("boards.mapping.inReviewHint")}
          {...gone(mapping.inReview)}
          effect={tNodes("boards.github.inReviewEffect", { label: strong(statusName(board, mapping.started)) })}
          testId="step-in-review"
        >
          {single("inReview", t("boards.mapping.inReview"), ["label", "state"])}
        </Row>
        <Row name={t("boards.mapping.done")} hint={t("boards.mapping.doneHint")} {...gone(mapping.done)} effect={t("boards.github.doneEffect")}>
          {single("done", t("boards.mapping.done"), ["closed"])}
        </Row>
        {board.visibility === "public" ? (
          <Row name={t("boards.github.comments")} hint={t("boards.github.commentsHint")} testId="comments-from-anyone">
            <label className="flex max-w-[520px] items-start gap-3 text-ui text-muted">
              <Switch
                checked={mapping.commentsFromAnyone === true}
                disabled={!canEdit}
                aria-label={t("boards.github.comments")}
                onCheckedChange={(on) => { onChange({ ...mapping, commentsFromAnyone: on }); }}
                className="mt-[2px]"
              />
              <span>
                {mapping.commentsFromAnyone === true
                  ? tNodes("boards.github.commentsOn", { on: strong(t("boards.github.on")) })
                  : tNodes("boards.github.commentsOff", { off: strong(t("boards.github.off")), repo })}
              </span>
            </label>
          </Row>
        ) : null}
      </div>
      <DetailsFold what={t("boards.github.detailsWhat")} testId="github-mapping-details" className="mt-1">
        <div className="border-t border-line">
          <Row name={t("boards.mapping.doneBy")} effect={mapping.doneBy === "integration" ? t("boards.github.doneByHint") : undefined}>
            <ToggleGroup
              type="single"
              value={mapping.doneBy}
              disabled={!canEdit}
              aria-label={t("boards.mapping.doneBy")}
              onValueChange={(value) => { if (value === "integration" || value === "ostra") onChange({ ...mapping, doneBy: value }); }}
            >
              <ToggleGroupItem value="integration">{t("boards.github.keyword")}</ToggleGroupItem>
              <ToggleGroupItem value="ostra">{t("boards.mapping.ostra")}</ToggleGroupItem>
            </ToggleGroup>
          </Row>
          <Row name={t("boards.mapping.magicWord")} hint={t("boards.mapping.magicWordHint")}>
            <ToggleGroup
              type="single"
              value={mapping.magicWord}
              disabled={!canEdit}
              aria-label={t("boards.mapping.magicWord")}
              onValueChange={(value) => { if (value === "Closes" || value === "Refs") onChange({ ...mapping, magicWord: value }); }}
            >
              <ToggleGroupItem value="Closes" className="px-5">Closes</ToggleGroupItem>
              <ToggleGroupItem value="Refs" className="px-5">Refs</ToggleGroupItem>
            </ToggleGroup>
            <span className="font-mono text-ui text-faint">{githubMagicSample(mapping, board.key)}</span>
          </Row>
        </div>
      </DetailsFold>
    </div>
  );
};

/** What the next task does on the issue, one sentence per step, from the unsaved mapping. */
export const githubNextLines = (board: BoardView, mapping: Mapping, project: ProjectNames | null = null): readonly NextLine[] => {
  const name = (id: string) => statusName(board, id);
  const done = name(mapping.done).replace(/^Closed as /, "");
  // Ticket 12 (F-154/c11): with a Project whose options are read, each step also names the Status it sets.
  const line = (plain: MessageKey, withProject: MessageKey, status: string, option: string | null | undefined): NextLine =>
    option === null || option === undefined
      ? { text: t(plain), status, transition: null }
      : { text: t(withProject, { project: project?.title ?? t("boards.github.project.numbered", { n: project?.number ?? 0 }) }), status, transition: option };
  return [
    line("boards.github.next1", "boards.github.next1Project", name(mapping.started), project?.started),
    mapping.inReview === mapping.started
      ? line("boards.github.next2Same", "boards.github.next2SameProject", name(mapping.inReview), project?.inReview)
      : line("boards.github.next2", "boards.github.next2Project", name(mapping.inReview), project?.inReview),
    mapping.doneBy === "integration"
      ? line("boards.github.next3Keyword", "boards.github.next3KeywordProject", mapping.magicWord, project?.done)
      : line("boards.github.next3", "boards.github.next3Project", done, project?.done),
  ];
};
