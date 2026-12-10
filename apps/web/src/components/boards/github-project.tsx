"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon, CheckIcon, CircleXIcon, InfoIcon, ListIcon, LoaderCircleIcon, SquareKanbanIcon } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { agoText } from "@/components/trackers/tracker-words";
import { errorText } from "@/lib/errors";
import { tNodes } from "@/lib/message-nodes";
import { plural, t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import type { BoardView, Mapping } from "./board-words";
import { isGitHub, Row as ProjectRow } from "./github-mapping";

// A repo board's optional GitHub Project (F-154/c11, m13 ticket 12; targets `boards-github-project`
// and `boards-github-states`, revised 2026-12-10 for product people): the project, its Status
// field and an option per step, saved in the mapping as IDs; a personal account's board gets a line
// and no picker; a missing permission gets the two links to grant it. The body is pure, so the
// tests draw it without a browser; the section around it asks `boards.projects`.

export type BoardProject = NonNullable<Mapping["project"]>;
export type BoardProjects = RouterOutputs["boards"]["projects"];
type Available = Extract<BoardProjects, { readonly availability: "available" }>;
export type ProjectField = NonNullable<Available["fields"]>[number];
type Step = keyof BoardProject["options"];

/** What the admin has picked so far: a project, then its field, then an option per step. */
export type ProjectChoice = {
  readonly projectNumber: number;
  readonly projectNodeId: string;
  readonly statusFieldId: string | null;
  readonly options: Readonly<Record<Step, string | null>>;
};

export const choiceOf = (project: BoardProject | undefined): ProjectChoice | null =>
  project === undefined ? null : { projectNumber: project.projectNumber, projectNodeId: project.projectNodeId, statusFieldId: project.statusFieldId, options: project.options };

/** The mapping's project once every part is picked, or `null` while one is missing. */
export const projectOfChoice = (choice: ProjectChoice | null): BoardProject | null => {
  if (choice === null) return null;
  const { statusFieldId, options } = choice;
  const { started, inReview, done } = options;
  if (statusFieldId === null || started === null || inReview === null || done === null) return null;
  return { projectNumber: choice.projectNumber, projectNodeId: choice.projectNodeId, statusFieldId, options: { started, inReview, done } };
};

const named = (field: ProjectField, pattern: RegExp): string | null => field.options.find((option) => pattern.test(option.name))?.id ?? null;

/** A field's options for each step, by GitHub's usual names: In progress, In review, Done. */
export const defaultOptions = (field: ProjectField | undefined): ProjectChoice["options"] =>
  field === undefined
    ? { started: null, inReview: null, done: null }
    : { started: named(field, /^in progress$/i), inReview: named(field, /review/i), done: named(field, /^done$/i) };

/** A project just picked, with its fields: the field named Status (or the first), and its options by name. */
export const pickedChoice = (project: { readonly number: number; readonly nodeId: string }, fields: readonly ProjectField[]): ProjectChoice => {
  const field = fields.find((one) => one.name.toLowerCase() === "status") ?? fields[0];
  return { projectNumber: project.number, projectNodeId: project.nodeId, statusFieldId: field?.id ?? null, options: defaultOptions(field) };
};

/** The mapping with the choice in it: the project when every part is picked, none otherwise. */
export const mappingWithChoice = (mapping: Mapping, choice: ProjectChoice | null): Mapping => {
  const project = projectOfChoice(choice);
  if (project !== null) return { ...mapping, project };
  const next = { ...mapping };
  delete next.project;
  return next;
};

/** The names a set project's next-task lines and the board's panel show. */
export type ProjectNames = {
  readonly number: number;
  readonly title: string | null;
  readonly field: string | null;
  readonly started: string | null;
  readonly inReview: string | null;
  readonly done: string | null;
};

export const projectNamesOf = (project: BoardProject | undefined, answer: BoardProjects | undefined): ProjectNames | null => {
  if (project === undefined) return null;
  const available = answer?.availability === "available" ? answer : null;
  const field = available?.fields?.find((one) => one.id === project.statusFieldId);
  const option = (id: string) => field?.options.find((one) => one.id === id)?.name ?? null;
  return {
    number: project.projectNumber,
    title: available?.projects.find((one) => one.number === project.projectNumber)?.title ?? null,
    field: field?.name ?? null,
    started: option(project.options.started),
    inReview: option(project.options.inReview),
    done: option(project.options.done),
  };
};

/** The account a repo board's repo is on: `acme` of `acme/calculator`. */
export const accountOf = (board: BoardView): string => (board.key ?? board.name).split("/")[0] ?? board.name;

const NONE = "none";
const stepWords = {
  started: { name: "boards.github.project.started", hint: "boards.github.project.startedHint" },
  inReview: { name: "boards.github.project.inReview", hint: "boards.github.project.inReviewHint" },
  done: { name: "boards.github.project.done", hint: "boards.github.project.doneHint" },
} as const;

const Head = () => (
  <div className="mb-1 flex items-baseline gap-2.5">
    <h3 className="text-body font-semibold text-text">{t("boards.github.project.title")}</h3>
    <span className="text-sm text-faint">{t("boards.github.optional")}</span>
  </div>
);

const Note = ({ account }: { readonly account: string }) => <p className="mb-2.5 max-w-[700px] text-ui leading-normal text-muted">{t("boards.github.project.note", { account })}</p>;

const ExternalLink = ({ href, children }: { readonly href: string | null; readonly children: ReactNode }) =>
  href === null ? (
    <span className="text-text">{children}</span>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-teal hover:underline">
      {children}
      <ArrowUpRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
    </a>
  );

/** Where the walk's two steps are on GitHub: the App's settings and the installation; `null` for someone who can't act there. */
export type ProjectWalk = { readonly appName: string | null; readonly appPermissions: string | null; readonly installation: string | null };

export type GitHubProjectBodyProps = {
  readonly board: BoardView;
  /** `boards.projects`' answer for the project picked (or none), `undefined` while it loads. */
  readonly answer: BoardProjects | undefined;
  readonly error: string | null;
  readonly choice: ProjectChoice | null;
  readonly canEdit: boolean;
  readonly picking: boolean;
  /** Epoch ms the answer came from GitHub, for "Checked … ago". */
  readonly checkedAt: number;
  readonly now: number;
  readonly walk: ProjectWalk;
  readonly onPick: (project: { readonly number: number; readonly nodeId: string } | null) => void;
  readonly onChoice: (choice: ProjectChoice) => void;
};

/** The section: the line a board can't take one with, or the project, its field and an option per step. */
export const GitHubProjectBody = ({ board, answer, error, choice, canEdit, picking, checkedAt, now, walk, onPick, onChoice }: GitHubProjectBodyProps) => {
  const account = accountOf(board);
  if (answer?.availability === "personal-account") {
    return (
      <div data-testid="github-project" data-state="personal">
        <Head />
        <p className="flex max-w-[700px] items-start gap-2 text-ui leading-normal text-muted" data-testid="project-personal">
          <InfoIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>{tNodes("boards.github.project.personal", { account: <span className="font-mono text-text">{account}</span> })}</span>
        </p>
      </div>
    );
  }
  const missing = answer?.availability === "needs-permission" || board.projectGrant === "organization-projects";
  if (missing) {
    const strong = (text: string) => <b className="font-medium text-text">{text}</b>;
    return (
      <div data-testid="github-project" data-state="missing">
        <Head />
        <Note account={account} />
        <p className="flex max-w-[700px] items-start gap-2.5 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui leading-normal text-text" data-testid="project-missing">
          <CircleXIcon aria-hidden className="mt-[3px] size-[15px] shrink-0 stroke-[1.75] text-red" />
          <span>
            {tNodes("boards.github.project.missing", {
              account,
              permissions: <ExternalLink href={walk.appPermissions}>{t("boards.github.project.permissionsLink", { app: walk.appName ?? t("boards.github.project.theApp") })}</ExternalLink>,
              path: strong(t("boards.github.project.path")),
              level: strong(t("boards.github.project.level")),
              installation: <ExternalLink href={walk.installation}>{t("boards.github.project.installationLink", { account })}</ExternalLink>,
            })}
          </span>
        </p>
      </div>
    );
  }
  if (answer !== undefined && answer.availability !== "available") {
    return (
      <div data-testid="github-project" data-state="unavailable">
        <Head />
        <p className="flex max-w-[700px] items-start gap-2 text-ui leading-normal text-muted">
          <InfoIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>{answer.message}</span>
        </p>
      </div>
    );
  }
  const projects = answer?.projects ?? [];
  const fields = answer?.fields ?? [];
  const field = fields.find((one) => one.id === choice?.statusFieldId);
  const picked = choice === null ? undefined : projects.find((one) => one.number === choice.projectNumber);
  const setStep = (step: Step, id: string) => {
    if (choice !== null) onChoice({ ...choice, options: { ...choice.options, [step]: id } });
  };
  const incomplete = choice !== null && projectOfChoice(choice) === null && !picking;
  return (
    <div data-testid="github-project" data-state={choice === null ? "off" : "set"}>
      <Head />
      <Note account={account} />
      {error === null ? null : <p role="alert" className="mb-2 text-ui text-red">{error}</p>}
      {answer === undefined && error === null ? (
        <Skeleton className="h-[34px] w-[300px]" />
      ) : (
        <div className="border-t border-line">
          <ProjectRow name={t("boards.github.project.project")} hint={t("boards.github.project.projectHint", { account })} testId="project-pick">
            <Select
              value={choice === null ? NONE : String(choice.projectNumber)}
              disabled={!canEdit || picking}
              onValueChange={(value) => {
                const next = projects.find((one) => String(one.number) === value);
                onPick(next === undefined ? null : { number: next.number, nodeId: next.nodeId });
              }}
            >
              <SelectTrigger aria-label={t("boards.github.project.project")} className="h-[34px] w-auto min-w-[200px] max-w-[300px] max-sm:h-11">
                <SelectValue>
                  {choice === null ? (
                    <span className="text-faint">{t("boards.github.project.none")}</span>
                  ) : (
                    <span className="flex min-w-0 items-center gap-2">
                      <SquareKanbanIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />
                      <span className="truncate">{picked?.title ?? t("boards.github.project.numbered", { n: choice.projectNumber })}</span>
                      <span className="font-mono text-[12.5px] text-faint">#{choice.projectNumber}</span>
                    </span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value={NONE}>{t("boards.github.project.none")}</SelectItem>
                {projects
                  .filter((one) => !one.closed || one.number === choice?.projectNumber)
                  .map((one) => (
                    <SelectItem key={one.number} value={String(one.number)}>
                      <SquareKanbanIcon aria-hidden className="size-[15px] stroke-[1.75] text-muted" />
                      {one.title}
                      <span className="font-mono text-[12.5px] text-faint">#{one.number}</span>
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {picking ? <LoaderCircleIcon aria-label={t("boards.github.project.reading")} className="size-[15px] animate-spin text-muted" /> : null}
            {choice !== null && canEdit && !picking ? (
              <button type="button" className="text-ui text-teal hover:underline" onClick={() => { onPick(null); }} data-testid="project-stop">
                {t("boards.github.project.stop")}
              </button>
            ) : null}
          </ProjectRow>
          {choice === null || picking ? null : (
            <>
              <ProjectRow name={t("boards.github.project.field")} hint={t("boards.github.project.fieldHint")} testId="project-field">
                <Select
                  value={choice.statusFieldId ?? ""}
                  disabled={!canEdit}
                  onValueChange={(id) => { onChoice({ ...choice, statusFieldId: id, options: defaultOptions(fields.find((one) => one.id === id)) }); }}
                >
                  <SelectTrigger aria-label={t("boards.github.project.field")} className="h-[34px] w-auto min-w-[160px] max-w-[240px] max-sm:h-11">
                    <SelectValue placeholder={t("boards.github.project.pickField")}>
                      {field === undefined ? undefined : (
                        <span className="flex items-center gap-2">
                          <ListIcon aria-hidden className="size-[15px] stroke-[1.75] text-muted" />
                          {field.name}
                        </span>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent align="start">
                    {fields.map((one) => (
                      <SelectItem key={one.id} value={one.id}>
                        <ListIcon aria-hidden className="size-[15px] stroke-[1.75] text-muted" />
                        {one.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {field === undefined ? null : <span className="text-sm text-faint">{plural(field.options.length, "boards.github.project.options.one", "boards.github.project.options.other")}</span>}
              </ProjectRow>
              {(["started", "inReview", "done"] as const).map((step) => (
                <ProjectRow
                  key={step}
                  name={t(stepWords[step].name)}
                  hint={t(stepWords[step].hint)}
                  testId={`project-${step}`}
                  {...(step === "done" ? { effect: tNodes("boards.github.project.doneEffect", { itemClosed: <b className="font-medium text-text">{t("boards.github.project.itemClosed")}</b> }) } : {})}
                >
                  <Select value={choice.options[step] ?? ""} disabled={!canEdit || field === undefined} onValueChange={(id) => { setStep(step, id); }}>
                    <SelectTrigger aria-label={t(stepWords[step].name)} className="h-[34px] w-full max-w-[240px] max-sm:h-11">
                      <SelectValue placeholder={t("boards.github.project.pickOption")}>
                        {field?.options.find((option) => option.id === choice.options[step])?.name}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent align="start">
                      {(field?.options ?? []).map((option) => (
                        <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ProjectRow>
              ))}
            </>
          )}
        </div>
      )}
      {incomplete ? <p className="mt-2.5 text-ui text-red" data-testid="project-incomplete">{t("boards.github.project.incomplete")}</p> : null}
      {choice !== null && answer?.availability === "available" && !incomplete && !picking ? (
        <p className="mt-2.5 flex items-center gap-2 text-ui text-muted" data-testid="project-ok">
          <CheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-green" />
          {t("boards.github.project.ok", { account, checked: agoText(checkedAt, now) })}
        </p>
      ) : null}
    </div>
  );
};

/** `boards.projects` for a board and the project its choice names: the section's and the panel's query. */
export const useBoardProjects = (board: BoardView | undefined, projectNumber: number | undefined, enabled: boolean) => {
  const trpc = useTRPC();
  const reads = enabled && board !== undefined && isGitHub(board) && board.state.state === "attached";
  return useQuery({
    ...trpc.boards.projects.queryOptions(!reads ? skipToken : { boardId: board.id, ...(projectNumber === undefined ? {} : { projectNumber }) }),
    placeholderData: (previous) => previous,
    // The missing permission's line says the page notices by itself: it asks GitHub again now and then.
    refetchInterval: (query) => (query.state.data?.availability === "needs-permission" ? 30_000 : false),
  });
};

/** The section on a repo board: the project's choice, kept as the mapping's IDs once complete. */
export const GitHubProjectSection = ({ board, mapping, canEdit, onChange, now }: { readonly board: BoardView; readonly mapping: Mapping; readonly canEdit: boolean; readonly onChange: (mapping: Mapping) => void; readonly now: number }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<ProjectChoice | null>(() => choiceOf(mapping.project));
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const answer = useBoardProjects(board, choice?.projectNumber, canEdit);
  const connection = useQuery(trpc.trackers.get.queryOptions({ id: board.connection.id }));
  const github = connection.data?.kind === "github_issues" ? connection.data.githubIssues : null;
  const walk: ProjectWalk = { appName: github?.appName ?? null, appPermissions: github?.links?.appPermissions ?? null, installation: github?.links?.installation ?? null };
  const choose = (next: ProjectChoice | null) => {
    setChoice(next);
    onChange(mappingWithChoice(mapping, next));
  };
  const pick = async (project: { readonly number: number; readonly nodeId: string } | null) => {
    setPickError(null);
    if (project === null) {
      choose(null);
      return;
    }
    setPicking(true);
    try {
      const read = await queryClient.query(trpc.boards.projects.queryOptions({ boardId: board.id, projectNumber: project.number }));
      choose(read.availability === "available" ? pickedChoice(project, read.fields ?? []) : null);
    } catch (error) {
      setPickError(error instanceof Error ? errorText(error) : t("boards.github.project.readFailed"));
    } finally {
      setPicking(false);
    }
  };
  if (!canEdit) {
    return mapping.project === undefined ? null : (
      <div className="mt-8" data-testid="github-project" data-state="read-only">
        <Head />
        <p className="text-ui text-muted">{t("boards.github.project.readOnly", { n: mapping.project.projectNumber })}</p>
      </div>
    );
  }
  return (
    <div className="mt-8">
      <GitHubProjectBody
        board={board}
        answer={answer.data}
        error={pickError ?? (answer.error === null ? null : errorText(answer.error))}
        choice={choice}
        canEdit={board.state.state === "attached"}
        picking={picking}
        checkedAt={answer.dataUpdatedAt === 0 ? now : answer.dataUpdatedAt}
        now={now}
        walk={walk}
        onPick={(project) => { void pick(project); }}
        onChoice={choose}
      />
    </div>
  );
};
