"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, CircleDashedIcon, LoaderCircleIcon, WrenchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import type { TaskId } from "@ostra/protocol";

import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { ciCheckRow, ciWords } from "./review-words";
import type { CiCheckMark } from "./review-words";

// The Checks tab's code-host CI (task-checks growing, task-rounds.md; F-035, ticket 35): each pull
// request's checks on its head as ostra read them, beside ostra's own checks; a failing one names
// the log file ostra handed the agent and the round it started.

const CheckMarkIcon = ({ mark }: { readonly mark: CiCheckMark }) => {
  switch (mark) {
    case "queued":
      return <CircleDashedIcon aria-hidden className="size-[13px] shrink-0 text-faint" />;
    case "running":
      return <LoaderCircleIcon aria-hidden className="size-[13px] shrink-0 text-muted motion-safe:animate-spin" />;
    case "passed":
      return <CheckIcon aria-hidden className="size-[13px] shrink-0 text-green" />;
    case "failed":
      return <XIcon aria-hidden className="size-[13px] shrink-0 text-red" />;
    default:
      return mark satisfies never;
  }
};

export const CodeHostCi = ({ taskId }: { readonly taskId: TaskId }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [fixError, setFixError] = useState<string | null>(null);
  const screen = useQuery({ ...trpc.review.screen.queryOptions({ taskId }), retry: false, refetchInterval: 15_000 });
  const rounds = useQuery(trpc.tasks.rounds.queryOptions({ taskId }));
  const fixCi = useMutation(
    trpc.review.fixCi.mutationOptions({
      onMutate: () => {
        setFixError(null);
      },
      onSuccess: () => {
        void queryClient.invalidateQueries({ queryKey: trpc.review.screen.queryKey({ taskId }) });
        void queryClient.invalidateQueries({ queryKey: trpc.review.pipeline.queryKey({ taskId }) });
        void queryClient.invalidateQueries({ queryKey: trpc.tasks.rounds.queryKey({ taskId }) });
        void queryClient.invalidateQueries({ queryKey: trpc.tasks.get.queryKey({ taskId }) });
      },
      onError: (error) => {
        setFixError(errorText(error));
      },
    }),
  );
  const prs = (screen.data?.prs ?? []).filter((pr) => pr.ci !== null);
  if (prs.length === 0) return null;
  const hasFailedCi = prs.some((pr) => pr.ci?.state === "failed");
  const ciRounds = (rounds.data?.rounds ?? []).filter((round) => round.cause.kind === "ci");
  return (
    <section className="mt-4" data-testid="code-host-ci" aria-label={t("review.checks.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ui font-semibold text-text">{t("review.checks.title")}</h2>
        {hasFailedCi ? (
          <Button
            size="sm"
            variant="outline"
            disabled={fixCi.isPending}
            onClick={() => {
              fixCi.mutate({ taskId });
            }}
            data-action="checks-fix-failing-ci"
          >
            <WrenchIcon aria-hidden />
            {fixCi.isPending ? t("review.pipeline.fixingCi") : t("review.pipeline.fixFailingCi")}
          </Button>
        ) : null}
      </div>
      {fixError === null ? null : <p className="mt-1.5 text-xs text-red">{fixError}</p>}
      {prs.map((pr) => (
        <div key={pr.taskRepoId} className="mt-2" data-pr={pr.prNumber ?? ""}>
          <p className="flex items-center gap-2 text-sm text-muted">
            <span className="font-mono text-text">{pr.repo}</span>
            {pr.prNumber === null ? null : <span className="font-mono text-faint">#{pr.prNumber}</span>}
            <span>· {ciWords(pr.ci?.state ?? null)}</span>
            {pr.headSha === null ? null : <span className="font-mono text-faint">· {pr.headSha.slice(0, 7)}</span>}
          </p>
          <ul className="mt-1">
            {(pr.ci?.checks ?? []).map((check) => {
              const row = ciCheckRow(check.conclusion);
              const round = ciRounds.find((one) => one.cause.kind === "ci" && one.cause.failing.some((failing) => failing.repo === pr.repo && failing.name === check.name));
              const log = round?.cause.kind === "ci" ? (round.cause.failing.find((failing) => failing.name === check.name)?.logFile ?? null) : null;
              return (
                <li key={check.name} className="flex min-h-[26px] items-center gap-2 text-sm" data-check={check.name} data-conclusion={check.conclusion ?? "pending"}>
                  <CheckMarkIcon mark={row.mark} />
                  <span className="font-mono text-text">{check.name}</span>
                  <span className="text-faint">{row.words}</span>
                  {log === null ? null : <span className="font-mono text-teal">{log}</span>}
                  {round === undefined ? null : <span className="text-xs text-faint">{t("review.checks.startedRound", { n: round.number })}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
};
