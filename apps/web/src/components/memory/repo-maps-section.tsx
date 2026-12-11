"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2Icon, GitBranchIcon, LayersIcon, PencilIcon } from "lucide-react";
import { useState } from "react";

import type { ProjectId } from "@ostra/protocol";

import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Chip, Status } from "@/components/ui/status";
import { errorText } from "@/lib/errors";
import { formatAge } from "@/lib/format";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { NoteBody } from "./memory-parts";

// Shared living repository architecture maps (F-186, ADR 0082): one per repository, shared across
// every session and runner. Members can inspect what an agent analyzed or edit and verify a map.

type RepoMapEntry = RouterOutputs["memory"]["repoMaps"]["repos"][number];

const parsePaths = (raw: string): readonly string[] =>
  raw
    .split(/[,\n]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");

const RepoMapRow = ({ projectId, entry, now }: { readonly projectId: ProjectId; readonly entry: RepoMapEntry; readonly now: number }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState(entry.map?.summary ?? "");
  const [architecture, setArchitecture] = useState(entry.map?.architecture ?? "");
  const [commands, setCommands] = useState(entry.map?.commands ?? "");
  const [keyPathsText, setKeyPathsText] = useState((entry.map?.keyPaths ?? []).join(", "));

  const save = useMutation(
    trpc.memory.saveRepoMap.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.memory.pathKey() });
        setEditing(false);
      },
    }),
  );

  const openEditor = (): void => {
    setSummary(entry.map?.summary ?? "");
    setArchitecture(entry.map?.architecture ?? "");
    setCommands(entry.map?.commands ?? "");
    setKeyPathsText((entry.map?.keyPaths ?? []).join(", "));
    save.reset();
    setEditing(true);
  };

  const canSave = summary.trim() !== "" && architecture.trim() !== "" && !save.isPending;

  return (
    <li className="border-b border-line py-4" data-testid="repo-map-row" data-repo={entry.fullName}>
      <div className="flex flex-wrap items-center gap-2">
        <LayersIcon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />
        <span className="font-mono text-[14.5px] font-medium text-text">{entry.fullName}</span>
        <Chip className="font-mono">
          <GitBranchIcon aria-hidden className="mr-1 inline size-3" />
          {entry.defaultBranch}
        </Chip>
        {entry.map === null ? (
          <Status tone="grey">{t("memory.repoMaps.unmapped")}</Status>
        ) : entry.map.verified ? (
          <Status tone="green">{t("memory.repoMaps.verified")}</Status>
        ) : (
          <Status tone="grey">{t("memory.repoMaps.agentAnalyzed")}</Status>
        )}
        {entry.map?.analyzedSha !== undefined && entry.map.analyzedSha !== null ? (
          <span className="font-mono text-xs text-faint">{entry.map.analyzedSha.slice(0, 7)}</span>
        ) : null}
        {entry.map !== null ? (
          <span className="font-mono text-xs text-faint" suppressHydrationWarning>
            {t("memory.repoMaps.meta", { version: entry.map.version, reads: entry.map.readCount, age: formatAge(entry.map.updatedAt, now) })}
          </span>
        ) : null}
        {editing ? null : (
          <Button type="button" variant="outline" className="ml-auto h-[28px] px-2.5 text-sm" onClick={openEditor}>
            <PencilIcon aria-hidden className="size-3.5" />
            {entry.map === null ? t("memory.repoMaps.write") : entry.map.verified ? t("memory.edit") : t("memory.repoMaps.editVerify")}
          </Button>
        )}
      </div>

      {editing ? (
        <form
          className="mt-4 space-y-3 rounded-[8px] border border-line bg-surface p-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSave) return;
            save.mutate({
              projectId,
              repoId: entry.repoId,
              summary: summary.trim(),
              architecture: architecture.trim(),
              commands: commands.trim(),
              keyPaths: [...parsePaths(keyPathsText)],
            });
          }}
        >
          <Field id={`map-summary-${entry.repoId}`} label={t("memory.repoMaps.summaryLabel")}>
            <Input
              id={`map-summary-${entry.repoId}`}
              value={summary}
              placeholder={t("memory.repoMaps.summaryPlaceholder")}
              onChange={(event) => { setSummary(event.target.value); }}
            />
          </Field>
          <Field id={`map-arch-${entry.repoId}`} label={t("memory.repoMaps.architectureLabel")}>
            <Textarea
              id={`map-arch-${entry.repoId}`}
              rows={6}
              className="font-mono text-[13.5px] leading-[1.6]"
              value={architecture}
              placeholder={t("memory.repoMaps.architecturePlaceholder")}
              onChange={(event) => { setArchitecture(event.target.value); }}
            />
          </Field>
          <Field id={`map-commands-${entry.repoId}`} label={t("memory.repoMaps.commandsLabel")}>
            <Textarea
              id={`map-commands-${entry.repoId}`}
              rows={2}
              className="font-mono text-[13px]"
              value={commands}
              placeholder={t("memory.repoMaps.commandsPlaceholder")}
              onChange={(event) => { setCommands(event.target.value); }}
            />
          </Field>
          <Field id={`map-paths-${entry.repoId}`} label={t("memory.repoMaps.keyPathsLabel")}>
            <Input
              id={`map-paths-${entry.repoId}`}
              className="font-mono text-[13px]"
              value={keyPathsText}
              placeholder={t("memory.repoMaps.keyPathsPlaceholder")}
              onChange={(event) => { setKeyPathsText(event.target.value); }}
            />
          </Field>
          {save.error === null ? null : (
            <p role="alert" className="text-sm text-red">{errorText(save.error)}</p>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" variant="primary" disabled={!canSave}>
              <CheckCircle2Icon aria-hidden className="size-4" />
              {save.isPending ? t("memory.note.saving") : t("memory.repoMaps.saveVerify")}
            </Button>
            <Button type="button" variant="ghost" onClick={() => { setEditing(false); }}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      ) : entry.map === null ? (
        <p className="mt-2 text-sm text-muted">{t("memory.repoMaps.emptyRepo")}</p>
      ) : (
        <div className="mt-2.5 space-y-2.5">
          <p className="text-[14.5px] text-text">{entry.map.summary}</p>
          {entry.map.keyPaths.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {entry.map.keyPaths.map((path) => (
                <code key={path} className="rounded-[5px] border border-line bg-surface px-1.5 py-px font-mono text-xs text-muted">
                  {path}
                </code>
              ))}
            </div>
          ) : null}
          {entry.map.commands.trim() !== "" ? (
            <pre className="overflow-x-auto rounded-[6px] border border-line bg-surface px-3 py-2 font-mono text-[12.5px] text-muted">
              {entry.map.commands}
            </pre>
          ) : null}
          <NoteBody body={entry.map.architecture} className="text-sm text-muted" />
        </div>
      )}
    </li>
  );
};

export const RepoMapsSection = ({ projectId }: { readonly projectId: ProjectId }) => {
  const trpc = useTRPC();
  const query = useQuery(trpc.memory.repoMaps.queryOptions({ projectId }));
  const now = query.dataUpdatedAt || Date.now();

  if (query.error !== null) {
    return <p role="alert" className="mt-6 text-red">{errorText(query.error)}</p>;
  }
  if (query.data === undefined) {
    return <div className="mt-4 space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>;
  }
  if (query.data.repos.length === 0) {
    return <p className="mt-6 text-sm text-muted">{t("memory.repoMaps.noRepos")}</p>;
  }
  return (
    <div className="mt-4" data-testid="repo-maps-section">
      <p className="text-sm text-muted">{t("memory.repoMaps.lede")}</p>
      <ul className="mt-3 border-t border-line">
        {query.data.repos.map((entry) => (
          <RepoMapRow key={entry.repoId} projectId={projectId} entry={entry} now={now} />
        ))}
      </ul>
    </div>
  );
};
