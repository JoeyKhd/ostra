"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightIcon, ArrowUpRightIcon, CheckIcon, ChevronRightIcon, CircleXIcon, ExternalLinkIcon, LoaderCircleIcon, SquareCheckIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { PageFrame, PropRow, Section } from "@/components/shell/page-frame";
import { AlertDialog, AlertDialogContent, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Status } from "@/components/ui/status";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";
import type { MessageKey } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { ConnectionBoards } from "../connection-boards";
import { ConnectionHeader } from "../connection-header";
import { PanelLabel, Sep } from "../linear/linear-panel";
import { agoText, capabilityRows } from "../tracker-words";
import { accountKindWord, boardsWord, clock, githubIssuesView, optionalGrantsOf, shortDay, walkSteps } from "./github-words";
import type { GitHubIssuesDetail } from "./github-words";

// A GitHub Issues connection's page (F-154/c2, c10; targets `connection-github-issues`, `-access`
// and `-states`, revised 2026-12-10 for product people): ready (the status line, Issues, the last
// change, Checked with Check again, the rest under Details, Disconnect); Needs Issues access (what
// ostra found on GitHub, the two steps with GitHub's own words and links, waiting for GitHub with
// Check again); and a failure, its line saying what fixes it. A member reads it without the walk,
// Check again or Disconnect. The body is pure, so every state is drawn in the tests.

const KeyRow = ({ label, children, end, testId }: { readonly label: string; readonly children: ReactNode; readonly end?: ReactNode; readonly testId?: string }) => (
  <li className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[156px_minmax(0,1fr)_auto] sm:py-0" data-testid={testId}>
    <span className="col-span-2 text-sm text-muted sm:col-span-1 sm:text-body">{label}</span>
    <span className="flex min-w-0 items-center gap-2 text-body text-text">{children}</span>
    {end === undefined ? <span /> : <span className="flex shrink-0 items-center gap-3">{end}</span>}
  </li>
);

const LinkAction = ({ children, onClick, testId, disabled = false }: { readonly children: ReactNode; readonly onClick: () => void; readonly testId?: string; readonly disabled?: boolean }) => (
  <button type="button" data-testid={testId} disabled={disabled} onClick={onClick} className="text-ui text-teal hover:underline disabled:opacity-50 max-sm:min-h-11">
    {children}
  </button>
);

/** A link on GitHub's website, with `↗`. */
const GitHubLink = ({ href, children, testId }: { readonly href: string | null; readonly children: ReactNode; readonly testId?: string }) =>
  href === null ? (
    <span className="text-ui text-faint">{children}</span>
  ) : (
    <a href={href} target="_blank" rel="noopener noreferrer" data-testid={testId} className="inline-flex items-center gap-1 whitespace-nowrap text-ui text-teal hover:underline">
      {children}
      <ArrowUpRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
    </a>
  );

/** GitHub's own word in a box, as its settings page shows it. */
const GitHubWord = ({ children, check = false }: { readonly children: ReactNode; readonly check?: boolean }) => (
  <span className="inline-flex h-[26px] items-center gap-1.5 rounded-[5px] border border-line-2 bg-raise px-2 text-[13px] font-medium text-text">
    {check ? <SquareCheckIcon aria-hidden className="size-[13px] stroke-[1.75] text-muted" /> : null}
    {children}
  </span>
);

const ok = <CheckIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-green" />;
const missingMark = <CircleXIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-red" />;

export type GitHubIssuesOps = {
  readonly recheck: { readonly run: () => void; readonly pending: boolean; readonly error: string | null };
  readonly disconnect: { readonly run: () => void; readonly pending: boolean; readonly error: string | null };
};

export type GitHubIssuesBodyProps = {
  readonly detail: GitHubIssuesDetail;
  readonly now: number;
  readonly canManage: boolean;
  readonly justConnected: boolean;
  readonly ops: GitHubIssuesOps;
};

/** The status line: Connected, Needs Issues access (grey, the pending ring) or Failed; the account; since when. */
const ConnectionLine = ({ detail, justConnected }: { readonly detail: GitHubIssuesDetail; readonly justConnected: boolean }) => {
  const view = githubIssuesView(detail);
  const gh = detail.githubIssues;
  const kind = accountKindWord(gh.account.kind);
  const who = [gh.accountName, kind?.toLowerCase()].filter((part) => part !== null && part !== undefined).join(" · ");
  return (
    <li className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-1.5 sm:grid-cols-[auto_auto_minmax(0,1fr)_auto]" data-testid="github-issues-connection" data-view={view.kind}>
      {view.kind === "ready" ? (
        <Status tone="green" className="text-green">
          {t("trackers.github.ready.connected")}
        </Status>
      ) : view.kind === "access" ? (
        <span className="inline-flex items-center gap-[7px] whitespace-nowrap text-text">
          <span aria-hidden className="inline-block size-[9px] shrink-0 rounded-full border-[1.5px] border-dashed border-faint" />
          {t("trackers.github.ready.needsAccess")}
        </span>
      ) : (
        <Status tone="red" className="text-red">
          {t("trackers.github.ready.failed")}
        </Status>
      )}
      <span className="hidden font-mono text-text sm:block">{gh.account.login}</span>
      <span className="hidden min-w-0 truncate text-muted sm:block">{who}</span>
      <span className="justify-self-end font-mono text-sm text-faint">
        {justConnected && view.kind === "ready" ? (
          <span className="inline-flex items-center gap-1.5 font-sans">
            <CheckIcon aria-hidden className="size-[14px] stroke-[1.75] text-green" />
            {t("trackers.jira.connect.connected.justConnected")}
          </span>
        ) : view.kind === "ready" && gh.activatedAt !== null ? (
          t("trackers.linear.connection.since", { date: shortDay(gh.activatedAt) })
        ) : view.kind === "access" ? (
          t("trackers.github.access.addedNoName", { time: clock(detail.createdAt) })
        ) : null}
      </span>
    </li>
  );
};

/** What ostra found on GitHub: the installation, Issues, and the events, each ticked or missing. */
const FoundOnGitHub = ({ detail, now }: { readonly detail: GitHubIssuesDetail; readonly now: number }) => {
  const gh = detail.githubIssues;
  const missing = gh.missing ?? [];
  const writes = !missing.includes("issues-write");
  const strong = (text: string) => <b className="font-medium text-text">{text}</b>;
  return (
    <div className="mt-3.5 max-w-[640px] rounded-[8px] border border-line-2 px-3.5 py-2.5" data-testid="github-found">
      <div className="mb-1 flex items-center justify-between text-sm text-muted">
        <span>{t("trackers.github.access.found")}</span>
        {gh.checkedAt === null ? null : <span className="font-mono text-xs text-faint" title={agoText(gh.checkedAt, now)}>{clock(gh.checkedAt)}</span>}
      </div>
      <ul className="divide-y divide-line text-ui">
        <li className="flex min-h-8 items-center gap-2.5 py-1 text-text">
          {ok}
          <span>{tNodes("trackers.github.access.installedOn", { account: <span className="font-mono">{gh.account.login}</span> })}</span>
        </li>
        <li className="flex min-h-8 items-center gap-2.5 py-1 text-text" data-testid="found-issues">
          {writes ? ok : missingMark}
          <span>
            {writes
              ? t("trackers.github.access.issuesOk")
              : tNodes("trackers.github.access.issuesReadOnly", { readOnly: strong(t("trackers.github.ready.readOnly")), readWrite: strong(t("trackers.github.ready.readWrite")) })}
          </span>
        </li>
        {missing.includes("issues-event") ? (
          <li className="flex min-h-8 items-center gap-2.5 py-1 text-text" data-testid="found-events">
            {missingMark}
            <span>{t("trackers.github.access.eventsMissing")}</span>
          </li>
        ) : missing.includes("sub-issues-event") ? (
          <li className="flex min-h-8 items-center gap-2.5 py-1 text-text" data-testid="found-events">
            {missingMark}
            <span>{t("trackers.github.access.subEventsMissing")}</span>
          </li>
        ) : null}
      </ul>
    </div>
  );
};

/** A step's number: ticked when done, drawn strong while it's the next one, quiet after it. */
const StepNumber = ({ n, done, current }: { readonly n: number; readonly done: boolean; readonly current: boolean }) =>
  done ? (
    <span className="mt-px grid size-[22px] shrink-0 place-items-center rounded-full border border-green bg-green text-on-primary">
      <CheckIcon aria-label={t("checklist.done")} className="size-[13px] stroke-[2.25]" />
    </span>
  ) : (
    <span className={cn("mt-px grid size-[22px] shrink-0 place-items-center rounded-full border font-mono text-xs", current ? "border-text text-text" : "border-line-2 text-muted")}>{n}</span>
  );

/** The walk: two steps on GitHub, ticked from what ostra reads back, and the wait with Check again. */
const Walk = ({ detail, ops }: { readonly detail: GitHubIssuesDetail; readonly ops: GitHubIssuesOps }) => {
  const gh = detail.githubIssues;
  const steps = walkSteps(gh.missing ?? []);
  const app = gh.appName ?? t("trackers.github.app");
  const account = gh.account.login;
  // The next step's page on GitHub, the phone's one primary action.
  const nextHref = steps.appDone ? (gh.links?.installation ?? null) : (gh.links?.appPermissions ?? null);
  const next = nextHref === null ? null : { href: nextHref, label: steps.appDone ? t("trackers.github.access.step2Link", { account }) : t("trackers.github.access.step1Link") };
  return (
    <Section title={t("trackers.github.access.allow")} note={t("trackers.github.access.of", { done: steps.done, total: 2 })} noteClassName="font-mono text-faint" className="mt-8">
      <ol className="border-t border-line" data-testid="github-walk">
        <li className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 border-b border-line py-3.5" data-step="app" data-done={steps.appDone ? "true" : "false"}>
          <StepNumber n={1} done={steps.appDone} current={!steps.appDone} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 className="text-body font-medium text-text">{t("trackers.github.access.step1Title", { app })}</h3>
              <GitHubLink href={gh.links?.appPermissions ?? null} testId="link-app-permissions">
                {t("trackers.github.access.step1Link")}
              </GitHubLink>
            </div>
            {steps.appDone ? (
              <p className="mt-1 text-ui text-muted">{t("trackers.github.access.step1Done", { app })}</p>
            ) : (
              <>
                <p className="mt-1 text-ui text-muted">{tNodes("trackers.github.access.step1Body", { app, pe: <b className="font-medium text-text">{t("trackers.github.access.step1Link")}</b> })}</p>
                <div className="mt-3 max-w-[600px] rounded-[8px] border border-line-2 text-ui" data-testid="github-settings-box">
                  {/* GitHub's path to the setting, then its value, on one line. */}
                  <div className="flex min-h-10 flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-line px-3 py-2">
                    <span className="text-muted">{t("trackers.github.access.repoPermissions")}</span>
                    <ChevronRightIcon aria-hidden className="size-[13px] stroke-[1.75] text-faint" />
                    <span className="text-muted">{t("trackers.github.access.issuesWord")}</span>
                    <GitHubWord>{t("trackers.github.ready.readWrite")}</GitHubWord>
                  </div>
                  <div className="grid min-h-10 grid-cols-1 items-center gap-x-4 gap-y-1 border-b border-line px-3 py-2 sm:grid-cols-[208px_minmax(0,1fr)]">
                    <span className="text-muted">{t("trackers.github.access.subscribe")}</span>
                    <span className="flex flex-wrap gap-1.5">
                      <GitHubWord check>{t("trackers.github.access.issuesWord")}</GitHubWord>
                      <GitHubWord check>{t("trackers.github.access.subIssuesWord")}</GitHubWord>
                    </span>
                  </div>
                  <div className="grid grid-cols-1 items-center gap-x-4 gap-y-1 px-3 py-2.5 sm:grid-cols-[208px_minmax(0,1fr)_auto]">
                    <span className="text-muted">{t("trackers.github.access.note")}</span>
                    <span id="github-owner-note" className="text-text">{t("trackers.github.access.noteText")}</span>
                    <CopyButton text={t("trackers.github.access.noteText")} selectId="github-owner-note" />
                  </div>
                </div>
              </>
            )}
          </div>
        </li>
        <li className="grid grid-cols-[22px_minmax(0,1fr)] gap-x-3 border-b border-line py-3.5" data-step="owner" data-done={steps.ownerDone ? "true" : "false"}>
          <StepNumber n={2} done={steps.ownerDone} current={steps.appDone && !steps.ownerDone} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h3 className="text-body font-medium text-text">{t("trackers.github.access.step2Title", { account })}</h3>
              <GitHubLink href={gh.links?.installation ?? null} testId="link-installation">
                {t("trackers.github.access.step2Link", { account })}
              </GitHubLink>
            </div>
            <p className="mt-1 max-w-[600px] text-ui text-muted">{t("trackers.github.access.step2Body", { account })}</p>
          </div>
        </li>
      </ol>
      {/* On a phone the wait and its actions are pinned under the walk (`connection-github-issues-access-phone`). */}
      <div
        className="mt-4 flex max-w-[640px] flex-wrap items-center gap-x-3 gap-y-1 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-ui max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-4 max-sm:max-w-none max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:bg-bg max-sm:px-4 max-sm:pb-[max(12px,env(safe-area-inset-bottom))] max-sm:pt-3"
        data-testid="github-waiting"
      >
        <LoaderCircleIcon aria-hidden className="size-[15px] shrink-0 animate-spin stroke-[1.75] text-muted motion-reduce:animate-none" />
        <span className="min-w-0 flex-1">
          <span className="text-text">{t("trackers.github.access.waiting")}</span> <span className="text-muted">{t("trackers.github.access.waitingBody", { name: detail.name, account })}</span>
        </span>
        <span className="max-sm:hidden">
          <LinkAction onClick={ops.recheck.run} disabled={ops.recheck.pending} testId="github-check-again">
            {ops.recheck.pending ? t("trackers.github.ready.checking") : t("trackers.github.ready.checkAgain")}
          </LinkAction>
        </span>
        <div className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-2 pt-2 sm:hidden">
          <Button size="lg" className="h-11 px-6" onClick={ops.recheck.run} disabled={ops.recheck.pending} data-testid="github-check-again-phone">
            {ops.recheck.pending ? t("trackers.github.ready.checking") : t("trackers.github.ready.checkAgain")}
          </Button>
          {next === null ? null : (
            <a href={next.href} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: "primary", size: "lg" }), "h-11 min-w-0")}>
              <span className="truncate">{next.label}</span>
              <ArrowUpRightIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75]" />
            </a>
          )}
        </div>
      </div>
      {ops.recheck.error === null ? null : (
        <p role="alert" className="mt-2 text-sm text-red">
          {ops.recheck.error}
        </p>
      )}
    </Section>
  );
};

/** The ready connection's rows: Issues, the last change, Checked; then the App, its events and the backstop under Details. */
const ReadyRows = ({ detail, now, canManage, ops }: { readonly detail: GitHubIssuesDetail; readonly now: number; readonly canManage: boolean; readonly ops: GitHubIssuesOps }) => {
  const gh = detail.githubIssues;
  return (
    <>
      <KeyRow label={t("trackers.github.ready.issues")} testId="github-issues-access">
        {ok}
        {t("trackers.github.ready.readWrite")}
      </KeyRow>
      <KeyRow label={t("trackers.github.ready.lastChange")} end={detail.lastEventAt === null ? undefined : <span className="font-mono text-sm text-faint">{agoText(detail.lastEventAt, now)}</span>}>
        {detail.lastEventAt === null ? <span className="text-faint">{t("trackers.github.ready.noChange")}</span> : <span className="text-text">{t("trackers.github.ready.changeOnGitHub")}</span>}
      </KeyRow>
      <KeyRow
        label={t("trackers.github.ready.checked")}
        end={
          <>
            {gh.checkedAt === null ? null : <span className="font-mono text-sm text-faint">{agoText(gh.checkedAt, now)}</span>}
            {canManage ? (
              <LinkAction onClick={ops.recheck.run} disabled={ops.recheck.pending} testId="github-check-again">
                {ops.recheck.pending ? t("trackers.github.ready.checking") : t("trackers.github.ready.checkAgain")}
              </LinkAction>
            ) : null}
          </>
        }
      >
        <span className="min-w-0 text-muted">{t("trackers.github.ready.checkedBody")}</span>
      </KeyRow>
    </>
  );
};

/** What only engineers need: the App, its events and the backstop's period. */
const ReadyDetails = ({ detail }: { readonly detail: GitHubIssuesDetail }) => {
  const gh = detail.githubIssues;
  return (
    <DetailsFold what={t("trackers.github.detailsReady")} testId="github-ready-details" className="mt-1">
      <ul className="max-w-[720px]">
        <KeyRow label={t("trackers.github.ready.appRow")}>
          <span className="truncate font-mono text-ui">{gh.appName ?? "–"}</span>
        </KeyRow>
        <KeyRow label={t("trackers.github.ready.eventsRow")}>
          {detail.webhookMode === "webhooks" ? (
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <GitHubWord>{t("trackers.github.ready.eventsIssues")}</GitHubWord>
              <GitHubWord>{t("trackers.github.ready.eventsSubIssues")}</GitHubWord>
              <span className="text-sm text-faint">{t("trackers.github.ready.eventsThrough", { app: gh.appName ?? t("trackers.github.app") })}</span>
            </span>
          ) : (
            <span className="text-muted">{t("trackers.github.ready.eventsPolling")}</span>
          )}
        </KeyRow>
        <KeyRow label={t("trackers.github.ready.backstop")}>
          <span className="min-w-0 text-muted">{t("trackers.github.ready.backstopBody", { minutes: gh.reconcileMinutes })}</span>
        </KeyRow>
      </ul>
    </DetailsFold>
  );
};

/** What Disconnect does: the boards it pauses, and no word of boards while it has none. */
const disconnectWords = (detail: GitHubIssuesDetail, withBoards: MessageKey, noBoards: MessageKey): string =>
  detail.boards.length === 0
    ? t(noBoards, { account: detail.githubIssues.account.login })
    : t(withBoards, { account: detail.githubIssues.account.login, boards: boardsWord(detail.boards.length) });

/** Optional organization grant notices on a ready GitHub Issues connection (F-159/c3, F-165/c3; neutral grey, never amber). */
const OptionalGrantNotices = ({ detail }: { readonly detail: GitHubIssuesDetail }) => {
  const gh = detail.githubIssues;
  const grants = optionalGrantsOf(gh.missing);
  if (grants.length === 0) return null;
  const account = gh.account.login;
  const app = gh.appName ?? t("trackers.github.app");
  const strong = (text: string) => <b className="font-medium text-text">{text}</b>;
  return (
    <div className="mt-4 max-w-[720px] rounded-[8px] border border-line-2 px-3.5 py-3 text-ui leading-normal text-muted" data-testid="github-optional-grants">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-body font-medium text-text">{t("trackers.github.optional.title")}</h3>
        <span className="text-xs text-faint">{t("trackers.github.optional.note")}</span>
      </div>
      <ul className="mt-2 divide-y divide-line">
        {grants.map((grant) => {
          const path = grant === "issue-fields-read" ? t("trackers.github.optional.pathIssueFields") : t("trackers.github.optional.pathProjects");
          const body = grant === "issue-fields-read" ? t("trackers.github.optional.issueFields", { account }) : t("trackers.github.optional.projectsRead", { account });
          return (
            <li key={grant} data-grant={grant} className="space-y-1 py-2 first:pt-1 last:pb-0">
              <p className="text-text-2">{body}</p>
              <p className="text-sm text-muted">
                {tNodes("trackers.github.optional.walk", {
                  permissions: <GitHubLink href={gh.links?.appPermissions ?? null}>{t("boards.github.project.permissionsLink", { app })}</GitHubLink>,
                  path: strong(path),
                  level: strong(t("trackers.github.optional.readOnly")),
                  account,
                  installation: <GitHubLink href={gh.links?.installation ?? null}>{t("boards.github.project.installationLink", { account })}</GitHubLink>,
                })}
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/** The page's sections under the header: Connection (with the walk while it waits), then Disconnect. */
export const GitHubIssuesBody = ({ detail, now, canManage, justConnected, ops }: GitHubIssuesBodyProps) => {
  const view = githubIssuesView(detail);
  const walks = canManage && (view.kind === "access" || (view.kind === "failed" && detail.failedReason === "issues-access-lost"));
  return (
    <>
      <Section title={t("trackers.github.ready.connection")}>
        <ul className="rows">
          <ConnectionLine detail={detail} justConnected={justConnected} />
          {view.kind === "ready" ? <ReadyRows detail={detail} now={now} canManage={canManage} ops={ops} /> : null}
        </ul>
        {view.kind === "failed" ? (
          <p role="status" className="mt-3 flex max-w-[720px] items-start gap-2 text-ui text-text" data-testid="github-failure">
            <TriangleAlertIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-red" />
            <span>
              {view.line}
              {detail.failedReason === "installation-removed" || detail.failedReason === "github-disconnected" || detail.githubIssues.access === "github-not-connected" ? (
                <>
                  {" "}
                  <Link href="/organization/github" className="inline-flex items-center gap-1 whitespace-nowrap text-teal hover:underline">
                    {t("trackers.github.orgGitHub")}
                    <ArrowRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
                  </Link>
                </>
              ) : null}
            </span>
          </p>
        ) : null}
        {view.kind === "ready" ? <ReadyDetails detail={detail} /> : null}
        {view.kind === "ready" && canManage ? <OptionalGrantNotices detail={detail} /> : null}
        {walks && detail.githubIssues.missing !== null ? <FoundOnGitHub detail={detail} now={now} /> : null}
        {ops.recheck.error !== null && !walks ? (
          <p role="alert" className="mt-2 text-sm text-red">
            {ops.recheck.error}
          </p>
        ) : null}
      </Section>

      {walks ? <Walk detail={detail} ops={ops} /> : null}

      {!canManage || view.kind === "access" ? null : (
        <Section title={t("trackers.github.ready.disconnect")}>
          <ul className="rows">
            <li className="flex min-h-12 flex-wrap items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-body text-muted">{disconnectWords(detail, "trackers.github.ready.disconnectBody", "trackers.github.ready.disconnectBodyNoBoards")}</span>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button disabled={ops.disconnect.pending}>{ops.disconnect.pending ? t("trackers.github.ready.disconnecting") : t("trackers.github.ready.disconnect")}</Button>
                </AlertDialogTrigger>
                <AlertDialogContent
                  title={t("trackers.github.ready.disconnectTitle", { name: detail.name })}
                  body={disconnectWords(detail, "trackers.github.ready.disconnectConfirm", "trackers.github.ready.disconnectConfirmNoBoards")}
                  cancel={t("common.cancel")}
                  action={t("trackers.github.ready.disconnect")}
                  onAction={ops.disconnect.run}
                />
              </AlertDialog>
            </li>
          </ul>
          {ops.disconnect.error === null ? null : (
            <p role="alert" className="mt-2 text-sm text-red">
              {ops.disconnect.error}
            </p>
          )}
        </Section>
      )}
    </>
  );
};

/** The panel: the account, its boards and what GitHub Issues does here; while it waits, why ostra asks and who's asked. */
export const GitHubIssuesPanel = ({ detail }: { readonly detail: GitHubIssuesDetail }) => {
  const gh = detail.githubIssues;
  const view = githubIssuesView(detail);
  if (view.kind === "access")
    return (
      <div data-testid="github-issues-panel" data-view="access">
        <PanelLabel>{t("trackers.github.access.whyTitle")}</PanelLabel>
        <p className="text-ui leading-normal text-text-2">{t("trackers.github.access.whyBody")}</p>
        <Sep />
        <PanelLabel>{t("trackers.github.access.whoTitle")}</PanelLabel>
        <p className="text-ui leading-normal text-text-2">{t("trackers.github.access.whoBody")}</p>
        {gh.granted === null ? null : (
          <>
            <Sep />
            <DetailsFold what={t("trackers.github.detailsGranted")} testId="github-granted">
              <ul>
                {gh.granted.map((permission) => (
                  <li key={permission.name} className="flex h-6 items-center gap-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate font-mono text-muted">{permission.name}</span>
                    <span className="font-mono text-faint">{permission.level}</span>
                  </li>
                ))}
              </ul>
            </DetailsFold>
          </>
        )}
      </div>
    );
  const kind = accountKindWord(gh.account.kind);
  return (
    <div data-testid="github-issues-panel" data-view={view.kind}>
      <PanelLabel>{t("trackers.github.panel.account")}</PanelLabel>
      <PropRow label={t("trackers.github.panel.account")}>
        <span className="truncate font-mono text-[13.5px]">{gh.account.login}</span>
        {kind === null ? null : <span className="truncate text-[13px] text-faint">{`· ${kind.toLowerCase()}`}</span>}
      </PropRow>
      {gh.accountName === null ? null : (
        <PropRow label={t("trackers.github.panel.name")}>
          <span className="truncate">{gh.accountName}</span>
        </PropRow>
      )}
      {gh.botLogin === null ? null : (
        <PropRow label={t("trackers.github.panel.commentsAs")}>
          <span className="truncate font-mono text-[13.5px]">{gh.botLogin}</span>
        </PropRow>
      )}
      <Sep />
      <PanelLabel count={detail.boards.length}>{t("trackers.github.panel.boards")}</PanelLabel>
      <ConnectionBoards boards={detail.boards} />
      <Sep />
      <PanelLabel>{t("trackers.panel.does", { kind: t("trackers.kind.github_issues") })}</PanelLabel>
      <div data-testid="tracker-capabilities">
        {capabilityRows(detail.kind, detail.capabilities, detail.agentModeAt).map((row) => (
          <PropRow key={row.label} label={row.label} labelWidth={104}>
            <span className={cn("truncate", row.faint && "text-faint")}>{row.value}</span>
          </PropRow>
        ))}
      </div>
    </div>
  );
};

/** The page: the frame, the header with its rename, the body and the panel, and the mutations. */
export const GitHubIssuesPage = ({ detail, canManage, now }: { readonly detail: GitHubIssuesDetail; readonly canManage: boolean; readonly now: number }) => {
  const trpc = useTRPC();
  const router = useRouter();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const me = useQuery(trpc.me.get.queryOptions());
  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.trackers.pathKey() });
  const recheck = useMutation(trpc.trackers.githubIssues.recheck.mutationOptions({ onSettled: refresh }));
  const disconnect = useMutation(
    trpc.trackers.disconnect.mutationOptions({
      onSuccess: () => {
        void refresh();
        router.push("/organization/trackers");
      },
    }),
  );
  const view = githubIssuesView(detail);
  const account = detail.githubIssues.account.login;
  const lede =
    view.kind === "access"
      ? t(canManage ? "trackers.github.access.lede" : "trackers.github.access.memberLede", { account })
      : t(canManage ? "trackers.github.ready.lede" : "trackers.github.ready.memberLede", { account });
  // GitHub's website: the walk's links name it (a GitHub Enterprise Server's own), else github.com.
  const links = detail.githubIssues.links;
  const site = links?.installation ?? links?.appPermissions ?? null;
  const repoOwner = `${site === null ? "https://github.com" : new URL(site).origin}/${encodeURIComponent(account)}`;
  return (
    <PageFrame
      crumbs={[{ label: me.data?.organization?.name ?? t("shell.organization") }, { label: t("trackers.title"), href: "/organization/trackers" }, { label: detail.name }]}
      actions={
        view.kind === "access" ? undefined : (
          <a href={repoOwner} target="_blank" rel="noopener noreferrer" className={buttonVariants()} data-testid="open-on-github">
            <ExternalLinkIcon className="stroke-[1.75]" />
            {t("trackers.github.ready.openOnGitHub")}
          </a>
        )
      }
      properties={<GitHubIssuesPanel detail={detail} />}
    >
      <ConnectionHeader connectionId={detail.id} kind="github_issues" name={detail.name} site={detail.site ?? account} lede={lede} admin={canManage} />
      <GitHubIssuesBody
        detail={detail}
        now={now}
        canManage={canManage}
        justConnected={params.get("connected") === "1"}
        ops={{
          recheck: { run: () => { recheck.mutate({ connectionId: detail.id }); }, pending: recheck.isPending, error: errorText(recheck.error) },
          disconnect: { run: () => { disconnect.mutate({ id: detail.id }); }, pending: disconnect.isPending, error: errorText(disconnect.error) },
        }}
      />
    </PageFrame>
  );
};
