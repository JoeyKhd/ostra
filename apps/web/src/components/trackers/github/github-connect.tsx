"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightIcon, InfoIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { GitHubMark } from "@/components/github/github-mark";
import { PageFrame, PropRow, Section, pageKeyLine } from "@/components/shell/page-frame";
import { Button, buttonVariants } from "@/components/ui/button";
import { DetailsFold } from "@/components/ui/details-fold";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { PanelLabel } from "../linear/linear-panel";
import { TrackerMark, trackerMarkAt } from "../tracker-mark";
import { accountKindWord, defaultIssuesName, firstFree, shortDay } from "./github-words";
import type { Installation } from "./github-words";

// Connecting GitHub Issues (F-154/c1, c10; targets `github-issues-connect` and
// `connection-github-issues-no-github`), `/organization/trackers/new/github-issues`: the accounts
// ostra's GitHub App is installed on, one held by a connection shown faint with `Open it →`; the
// name, prefilled; Connect makes the connection, then its page (connected, or the walk). With no
// GitHub connected yet, the page says "Connect GitHub first", Connect GitHub its one primary. The
// bodies are pure, so the tests draw every state without a browser.

const Avatar = ({ login }: { readonly login: string }) => (
  <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-[5px] border border-line-2 bg-raise font-mono text-xs text-muted">
    {login.charAt(0)}
  </span>
);

/** The static head of a page that has no connection yet: the mark, `GitHub Issues · connecting`, the title and the lede. */
const ConnectHeader = ({ lede }: { readonly lede: string }) => (
  <div className="mb-2" data-testid="connection-header">
    <div className="flex items-start gap-3">
      <TrackerMark kind="github_issues" size={trackerMarkAt.connectionHeader.size} label={false} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className={pageKeyLine}>{`${t("trackers.kind.github_issues")} · ${t("trackers.github.connecting")}`}</div>
        <h1 className="page-title min-w-0 break-words">{t("trackers.github.connectTitle")}</h1>
      </div>
    </div>
    <p className="mt-2 max-w-[720px] text-lede text-muted">{lede}</p>
  </div>
);

export type GitHubConnectBodyProps = {
  readonly installations: readonly Installation[];
  readonly picked: string | null;
  readonly onPick: (id: string) => void;
  readonly name: string;
  readonly onName: (name: string) => void;
  readonly connect: { readonly run: () => void; readonly pending: boolean; readonly error: string | null };
};

/** The accounts, the name and Connect. */
export const GitHubConnectBody = ({ installations, picked, onPick, name, onName, connect }: GitHubConnectBodyProps) => {
  const chosen = installations.find((row) => row.id === picked);
  return (
    <>
      <Section title={t("trackers.github.account")} note={t("trackers.github.accountNote")} noteClassName="text-faint">
        {installations.length === 0 ? (
          <p className="border-t border-line py-3 text-body text-muted">{t("trackers.github.none")}</p>
        ) : (
          <div role="radiogroup" aria-label={t("trackers.github.account")} className="border-t border-line" data-testid="github-installations">
            {installations.map((row) => {
              const held = row.heldBy;
              const on = row.id === picked;
              const kind = accountKindWord(row.account.kind);
              return (
                <div key={row.id} data-held={held === null ? "false" : "true"} className={cn("grid grid-cols-[22px_24px_minmax(0,1fr)] items-start gap-x-3 border-b border-line px-3 py-2.5", on && "rounded-md bg-sel")}>
                  <input
                    type="radio"
                    name="github-installation"
                    id={`installation-${row.id}`}
                    checked={on}
                    disabled={held !== null}
                    onChange={() => { onPick(row.id); }}
                    className="mt-1.5 size-4 accent-(--text) disabled:opacity-40 max-sm:size-5"
                  />
                  <Avatar login={row.account.login} />
                  <div className="min-w-0">
                    <label htmlFor={`installation-${row.id}`} className={cn("block font-mono text-body", held === null ? "cursor-pointer text-text" : "text-faint")}>
                      {row.account.login}
                    </label>
                    {kind === null ? null : <div className={cn("text-sm", held === null ? "text-muted" : "text-faint")}>{kind}</div>}
                    {held === null ? null : (
                      <div className="text-sm text-muted" data-testid="installation-held">
                        {tNodes("trackers.github.held", { name: <b className="font-medium text-text">{held.name}</b> })}{" "}
                        <Link href={`/organization/trackers/${held.id}`} className="inline-flex items-center gap-1 whitespace-nowrap text-teal hover:underline">
                          {t("trackers.github.openIt")}
                          <ArrowRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
                        </Link>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        <p className="mt-3 flex items-start gap-2 text-sm text-muted">
          <InfoIcon aria-hidden className="mt-[2px] size-[14px] shrink-0 stroke-[1.75] text-faint" />
          <span>
            {t("trackers.github.noAccount")}{" "}
            <Link href="/organization/github" className="inline-flex items-center gap-1 whitespace-nowrap text-teal hover:underline">
              {t("trackers.github.orgGitHub")}
              <ArrowRightIcon aria-hidden className="size-[13px] stroke-[1.75]" />
            </Link>
          </span>
        </p>
      </Section>

      <Section title={t("trackers.github.name")} className="mt-8">
        <div className="max-w-[472px]">
          <div className="mb-1 flex items-baseline justify-between gap-3">
            <label htmlFor="github-issues-name" className="text-sm text-muted">
              {t("trackers.github.name")}
            </label>
            <span className="text-sm text-faint">{t("trackers.github.nameNote")}</span>
          </div>
          <Input id="github-issues-name" value={name} maxLength={60} onChange={(event) => { onName(event.target.value); }} disabled={chosen === undefined} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="primary" disabled={chosen === undefined || name.trim() === "" || connect.pending} onClick={connect.run} data-testid="github-issues-connect">
            {connect.pending ? t("trackers.github.connectingNow") : t("trackers.github.connect")}
          </Button>
          {chosen === undefined ? null : <span className="max-w-[380px] text-sm text-faint">{t("trackers.github.connectHelp", { account: chosen.account.login })}</span>}
        </div>
        {connect.error === null ? null : (
          <p role="alert" className="mt-2 text-sm text-red">
            {connect.error}
          </p>
        )}
      </Section>
    </>
  );
};

/** The panel: the picked account, when it was installed, what ostra does with it, and Details. */
export const GitHubConnectPanel = ({ installation }: { readonly installation: Installation | undefined }) =>
  installation === undefined ? null : (
    <div data-testid="github-connect-panel">
      <div className="flex items-center gap-3">
        <Avatar login={installation.account.login} />
        <div className="min-w-0">
          <div className="truncate font-mono text-[15px] font-semibold text-text">{installation.account.login}</div>
          {accountKindWord(installation.account.kind) === null ? null : <div className="mt-px truncate text-sm text-muted">{accountKindWord(installation.account.kind)}</div>}
        </div>
      </div>
      <div className="mt-4 border-t border-line pt-3">
        <PropRow label={t("trackers.github.installed")}>
          <span className="font-mono text-[13.5px]">{shortDay(installation.linkedAt)}</span>
        </PropRow>
      </div>
      <div className="mt-3 border-t border-line pt-3.5">
        <PanelLabel>{t("trackers.github.whatTitle")}</PanelLabel>
        <p className="text-ui leading-normal text-muted">{t("trackers.github.whatBody")}</p>
      </div>
      <div className="mt-3 border-t border-line pt-2">
        <DetailsFold what={t("trackers.github.detailsApp")} testId="github-connect-details">
          <PropRow label={t("trackers.github.app")}>
            <span className="truncate font-mono text-[13.5px]">{installation.app.slug ?? "–"}</span>
          </PropRow>
          <PanelLabel>{t("trackers.github.needs")}</PanelLabel>
          <p className="text-ui text-muted">{t("trackers.github.needsIssues")}</p>
          <p className="text-ui text-muted">{t("trackers.github.needsEvents")}</p>
        </DetailsFold>
      </div>
    </div>
  );

/** No GitHub yet: why, three steps, and Connect GitHub. */
export const GitHubNotConnected = ({ organization }: { readonly organization: string }) => {
  const steps = [
    tNodes("trackers.github.noGitHub.step1", { b: <b className="font-medium text-text">{t("trackers.github.noGitHub.step1b")}</b> }),
    tNodes("trackers.github.noGitHub.step2", { b: <b className="font-medium text-text">{t("trackers.github.noGitHub.step2b")}</b> }),
    tNodes("trackers.github.noGitHub.step3", { b: <b className="font-medium text-text">{t("trackers.github.noGitHub.step3b")}</b> }),
  ];
  return (
    <Section title={t("trackers.github.noGitHub.title")}>
      <div data-testid="github-not-connected">
        <p className="flex min-h-12 items-center gap-3 border-y border-line text-body text-text">
          <GitHubMark className="size-5 shrink-0 text-text" />
          {t("trackers.github.noGitHub.line", { organization })}
        </p>
        <ol className="mt-3.5 space-y-2.5">
          {steps.map((step, i) => (
            <li key={i} className="flex items-start gap-3 text-ui text-muted">
              <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full border border-line-2 font-mono text-[11px] text-muted">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Link href="/organization/github" className={buttonVariants({ variant: "primary" })}>
            {t("trackers.github.noGitHub.action")}
            <ArrowRightIcon aria-hidden className="stroke-[1.75]" />
          </Link>
          <span className="text-sm text-faint">{t("trackers.github.noGitHub.help")}</span>
        </div>
      </div>
    </Section>
  );
};

/** The panel with no GitHub: its status, one sentence, and the way there. */
export const GitHubNotConnectedPanel = () => (
  <div data-testid="github-not-connected-panel">
    <PanelLabel>{t("trackers.github.noGitHub.panelTitle")}</PanelLabel>
    <PropRow label={t("trackers.github.noGitHub.status")}>
      <span className="text-muted">{t("trackers.github.noGitHub.notConnected")}</span>
    </PropRow>
    <p className="mt-2 text-ui leading-normal text-muted">{t("trackers.github.noGitHub.panelBody")}</p>
    <Link href="/organization/github" className="mt-3 inline-flex items-center gap-1 text-ui text-teal hover:underline">
      {t("trackers.github.orgGitHub")}
      <ArrowRightIcon aria-hidden className="size-[14px] stroke-[1.75]" />
    </Link>
  </div>
);

/** The page: the installations (or Connect GitHub first), the name, Connect, then the new connection's page. */
export const GitHubConnectPage = () => {
  const trpc = useTRPC();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useQuery(trpc.me.get.queryOptions());
  const github = useQuery(trpc.github.connection.queryOptions());
  const listed = useQuery(trpc.trackers.githubIssues.installations.queryOptions());
  const installations = listed.data?.installations ?? [];
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [named, setNamed] = useState<string | null>(null);
  const picked = pickedId ?? firstFree(installations)?.id ?? null;
  const chosen = installations.find((row) => row.id === picked);
  const name = named ?? (chosen === undefined ? "" : defaultIssuesName(chosen.account.login));
  const create = useMutation(
    trpc.trackers.create.mutationOptions({
      onSuccess: async (made) => {
        await queryClient.invalidateQueries({ queryKey: trpc.trackers.pathKey() });
        router.push(`/organization/trackers/${made.connectionId}?connected=1`);
      },
    }),
  );
  const organization = me.data?.organization?.name ?? t("shell.organization");
  const loading = github.isPending || listed.isPending;
  const noGitHub = !loading && github.data === null;
  const crumbs = [{ label: organization }, { label: t("trackers.title"), href: "/organization/trackers" }, { label: t("trackers.github.connectTitle") }];
  return (
    <PageFrame crumbs={crumbs} properties={loading ? <Skeleton className="w-[200px]" /> : noGitHub ? <GitHubNotConnectedPanel /> : <GitHubConnectPanel installation={chosen} />}>
      <ConnectHeader lede={noGitHub ? t("trackers.github.noGitHub.lede") : t("trackers.github.connectLede")} />
      {listed.isError || github.isError ? (
        <p role="alert" className="mt-6 text-sm text-red">
          {errorText(listed.error ?? github.error)}
        </p>
      ) : loading ? (
        <SkeletonRows rows={4} />
      ) : noGitHub ? (
        <GitHubNotConnected organization={organization} />
      ) : (
        <GitHubConnectBody
          installations={installations}
          picked={picked}
          onPick={(id) => {
            setPickedId(id);
            setNamed(null);
          }}
          name={name}
          onName={setNamed}
          connect={{
            run: () => {
              if (chosen !== undefined) create.mutate({ kind: "github_issues", installationId: chosen.id, name: name.trim() });
            },
            pending: create.isPending || create.isSuccess,
            error: errorText(create.error),
          }}
        />
      )}
    </PageFrame>
  );
};
