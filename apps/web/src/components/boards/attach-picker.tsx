"use client";

import { BookIcon, Building2Icon, GlobeIcon, LockIcon, SquareKanbanIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TrackerMark, trackerMarkAt } from "@/components/trackers/tracker-mark";
import { cn } from "@/lib/cn";
import { tNodes } from "@/lib/message-nodes";
import { t } from "@/lib/messages";

import type { AttachableConnection } from "./board-words";

// The attach picker (boards-mixed.md, F-152/c4): one select of every connection's teams, projects
// or repos, grouped by connection, each group headed by its mark and name. A board already attached
// to this project is faint and unpickable; a pending or failed connection's head says so, with the
// line that says where to finish it. Typing filters across every group (Radix's typeahead), and a
// disabled item is skipped. Milestone 13 (F-154/c10, `boards-attach-repo`): a GitHub repo shows its
// visibility, and once picked, the label filter and, on a public repo, what ostra does about
// outsiders.

type Visibility = NonNullable<AttachableConnection["items"][number]["visibility"]>;

export const groupWord = (connection: Pick<AttachableConnection, "kind">): string => {
  switch (connection.kind) {
    case "jira":
      return t("boards.attach.projects");
    case "linear":
      return t("boards.attach.teams");
    case "github_issues":
      return t("boards.github.repos");
    default:
      return connection.kind satisfies never;
  }
};

/** A repo's visibility icon: a globe, a lock, or a building for an enterprise's internal repo. */
export const VisibilityIcon = ({ visibility, className }: { readonly visibility: Visibility; readonly className?: string }) => {
  const look = cn("size-[13px] shrink-0 stroke-[1.75]", className);
  switch (visibility) {
    case "public":
      return <GlobeIcon aria-hidden className={look} />;
    case "private":
      return <LockIcon aria-hidden className={look} />;
    case "internal":
      return <Building2Icon aria-hidden className={look} />;
    default:
      return visibility satisfies never;
  }
};

/** `🌐 public`: the visibility's icon and word. */
export const VisibilityTag = ({ visibility, className }: { readonly visibility: Visibility; readonly className?: string }) => (
  <span className={cn("inline-flex items-center gap-1 text-sm text-faint", className)}>
    <VisibilityIcon visibility={visibility} />
    {t(`boards.github.visibility.${visibility}`)}
  </span>
);

/** A connection's head in the picker: its mark, name, and the word for what it lists (or its state). */
export const ConnectionHead = ({ connection }: { readonly connection: AttachableConnection }) => (
  <SelectLabel className="flex h-[26px] items-center gap-2 px-2 pt-0">
    <TrackerMark kind={connection.kind} size={trackerMarkAt.attachGroup.size} label={false} />
    <span className="min-w-0 truncate text-xs font-medium text-faint">{connection.name}</span>
    <span className={cn("ml-auto font-mono text-[11.5px] font-normal", connection.state === "active" ? "text-faint" : "text-muted")}>
      {connection.state === "active" ? groupWord(connection) : t(connection.state === "pending" ? "boards.attach.pendingState" : "boards.attach.failedState")}
    </span>
  </SelectLabel>
);

/** A pending connection's line: GitHub Issues waits on Trackers in plain words. */
export const pendingLine = (connection: AttachableConnection): string =>
  connection.state === "pending" ? t(connection.kind === "github_issues" ? "boards.github.pendingLine" : "boards.attach.pending") : t("boards.attach.failed");

/** Every connection's boards, grouped, as the attach picker and Create a project both list them. */
export const BoardGroups = ({ connections }: { readonly connections: readonly AttachableConnection[] }) => (
  <>
    {connections.map((connection) => (
      <SelectGroup key={connection.id}>
        <ConnectionHead connection={connection} />
        {connection.state === "active" ? null : (
          <SelectItem value={`${connection.id}:${connection.state}`} disabled className="h-[26px] text-[13px] text-faint">
            {pendingLine(connection)}
          </SelectItem>
        )}
        {connection.items.map((board) => (
          <SelectItem
            key={`${connection.id}:${board.externalId}`}
            value={`${connection.id}:${board.externalId}`}
            disabled={board.attachedHere}
            className={cn(board.attachedHere && "text-faint")}
          >
            {connection.kind === "github_issues" ? (
              <>
                <BookIcon aria-hidden />
                <span className="truncate font-mono text-[13.5px]">{board.key}</span>
              </>
            ) : (
              <>
                <SquareKanbanIcon aria-hidden />
                <span className="truncate">{board.name}</span>
                <span className="font-mono text-sm text-muted">· {board.key}</span>
              </>
            )}
            {board.attachedHere ? (
              <span className="ml-auto text-sm text-faint">{t("boards.attach.attached")}</span>
            ) : board.alsoOn[0] === undefined ? (
              board.visibility === null ? null : <VisibilityTag visibility={board.visibility} className="ml-auto" />
            ) : (
              <span className="ml-auto truncate text-sm text-faint">{t("boards.attached.alsoOn", { name: board.alsoOn[0].name })}</span>
            )}
          </SelectItem>
        ))}
      </SelectGroup>
    ))}
  </>
);

/** What a picked value names: the connection, the board, and a repo's visibility. */
export type PickedBoard = {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly externalId: string;
  readonly name: string;
  readonly key: string;
  readonly kind: AttachableConnection["kind"];
  readonly visibility: Visibility | null;
};

/** The board a picked value names: `<connectionId>:<externalId>`, and only when it can be attached. */
export const pickedBoard = (connections: readonly AttachableConnection[], value: string): PickedBoard | undefined => {
  for (const connection of connections) {
    for (const board of connection.items) {
      if (`${connection.id}:${board.externalId}` === value && !board.attachedHere) {
        return { connectionId: connection.id, connectionName: connection.name, externalId: board.externalId, name: board.name, key: board.key, kind: connection.kind, visibility: board.visibility };
      }
    }
  }
  return undefined;
};

export type AttachPickerProps = {
  readonly connections: readonly AttachableConnection[] | undefined;
  readonly onAttach: (connectionId: string, externalId: string, labelFilter: string | undefined) => void;
  /** The board picked, or none: the page's panel describes a picked repo. */
  readonly onPick?: (picked: PickedBoard | undefined) => void;
  readonly pending: boolean;
  readonly error: string | null;
};

/** A picked GitHub repo's label filter and, when it's public, what ostra does about people outside it. */
export const RepoAttachForm = ({ picked, label, onLabel }: { readonly picked: PickedBoard; readonly label: string; readonly onLabel: (label: string) => void }) => {
  const trimmed = label.trim();
  return (
    <div data-testid="attach-repo">
      <div className="mt-3 grid grid-cols-1 items-start gap-x-3 gap-y-1.5 sm:grid-cols-[82px_222px_minmax(0,1fr)]">
        <label htmlFor="attach-label-filter" className="pt-1 text-[13px] text-text">
          {t("boards.github.labelFilter")}
          <span className="block text-sm text-faint">{t("boards.github.optional")}</span>
        </label>
        <Input id="attach-label-filter" value={label} maxLength={50} placeholder={t("boards.github.labelPlaceholder")} onChange={(event) => { onLabel(event.target.value); }} className="h-[34px]" />
        <p className="text-sm leading-normal text-muted">
          {trimmed === "" ? t("boards.github.labelHelpNone") : tNodes("boards.github.labelHelp", { label: <b className="font-medium text-text">{trimmed}</b> })}
        </p>
      </div>
      {picked.visibility === "public" ? (
        <p className="mt-3 flex max-w-[680px] items-start gap-2.5 rounded-[8px] border border-line-2 px-3.5 py-2.5 text-[13.5px] leading-normal text-muted" data-testid="attach-public">
          <GlobeIcon aria-hidden className="mt-[3px] size-[14px] shrink-0 stroke-[1.75] text-muted" />
          <span>{tNodes("boards.github.publicLine", { repo: <span className="font-mono text-text">{picked.key}</span>, public: <b className="font-medium text-text">{t("boards.github.visibility.public")}</b> })}</span>
        </p>
      ) : null}
    </div>
  );
};

/** The Attach line: one select of every connection's boards, then Attach; a repo's label filter under it. */
export const AttachPicker = ({ connections, onAttach, onPick, pending, error }: AttachPickerProps) => {
  const [picked, setPicked] = useState("");
  const [label, setLabel] = useState("");
  const listed = connections ?? [];
  const free = listed.flatMap((connection) => connection.items.filter((board) => !board.attachedHere));
  const chosen = pickedBoard(listed, picked);
  const repo = chosen?.kind === "github_issues" ? chosen : undefined;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-ui text-muted">{t("boards.attach.label")}</span>
        <Select
          value={chosen === undefined ? "" : picked}
          onValueChange={(value) => {
            setPicked(value);
            setLabel("");
            onPick?.(pickedBoard(listed, value));
          }}
          disabled={connections === undefined || free.length === 0 || pending}
        >
          <SelectTrigger aria-label={t("boards.attach.label")} className="h-[30px] w-[300px]">
            <SelectValue placeholder={connections !== undefined && free.length === 0 ? t("boards.attach.none") : t("boards.attach.pick")}>
              {chosen === undefined ? undefined : (
                <span className="flex min-w-0 items-center gap-2">
                  <TrackerMark kind={chosen.kind} size={trackerMarkAt.boardSelect.size} label={false} />
                  {chosen.kind === "github_issues" ? (
                    <span className="truncate font-mono text-[13.5px]">{chosen.key}</span>
                  ) : (
                    <>
                      <span className="truncate">{chosen.name}</span>
                      <span className="font-mono text-sm text-muted">· {chosen.key}</span>
                    </>
                  )}
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start" className="w-[360px]">
            <BoardGroups connections={listed} />
          </SelectContent>
        </Select>
        <Button
          disabled={chosen === undefined || pending}
          onClick={() => {
            if (chosen !== undefined) onAttach(chosen.connectionId, chosen.externalId, repo === undefined || label.trim() === "" ? undefined : label.trim());
          }}
        >
          {pending ? t("boards.attach.attaching") : t("boards.attach.action")}
        </Button>
      </div>
      {repo === undefined ? null : <RepoAttachForm picked={repo} label={label} onLabel={setLabel} />}
      {error === null ? null : <p role="alert" className="mt-2 text-ui text-red">{error}</p>}
    </div>
  );
};
