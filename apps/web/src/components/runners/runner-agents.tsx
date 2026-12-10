"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleXIcon, CopyIcon, DownloadIcon, InfoIcon, LoaderCircleIcon, RotateCcwIcon } from "lucide-react";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import { AGENT_EVENTS_MINOR } from "@ostra/protocol";

import { PropGroup, PropRow, Section } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { copyText } from "@/components/ui/copy-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dot } from "@/components/ui/status";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import {
  agentAction,
  agentFailureText,
  agentImageWord,
  agentLead,
  agentNote,
  agentPinText,
  agentStateText,
  shortDigest,
} from "./runner-words";
import type { AgentAction, AgentLeadTone, RunnerAgentState, RunnerAgentView } from "./runner-words";

// Milestone 12, ticket 21 (F-018/c3): a runner's Agents, as the m12 targets draw them
// (`runner-agents-claude`, `runner-agents-states`; html/runner.html). One plain line leads the
// section; the table under it keeps the facts for engineers: each agent's version at its pin, its
// state, where it runs from, and Set up now or Try again for an admin or the runner's own member.
// On a phone each agent is a block, its button full width.

type Page = RouterOutputs["runners"]["get"];

/** What the section reads of the runner's page. */
export type AgentsPage = Pick<Page, "id" | "agents" | "agentImages" | "executor" | "state" | "minor">;

/** A Set up now or Try again the member asked for, until the runner reports the agent another way (or 30 s pass). */
export type AgentAsk = { readonly agent: string; readonly state: RunnerAgentState; readonly at: number };

const ASK_HOLDS_MS = 30_000;

/** The runner's agents in the catalog's order: the ones that come with the runner first. */
export const orderedAgents = (agents: readonly RunnerAgentView[]): readonly RunnerAgentView[] =>
  [...agents].sort((a, b) => Number(b.bundled) - Number(a.bundled));

/** The state's mark and word: a green dot, a still `loader-circle`, a red `circle-x`, or a grey ring. */
const StateMark = ({ state }: { readonly state: RunnerAgentState }) => {
  const mark = ((): ReactNode => {
    switch (state) {
      case "ready":
        return <Dot tone="green" />;
      case "preparing":
        return <LoaderCircleIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-muted" />;
      case "failed":
        return <CircleXIcon aria-hidden className="size-[14px] shrink-0 stroke-[1.75] text-red" />;
      case "available":
        return <span aria-hidden className="inline-block size-[7px] shrink-0 rounded-full border-[1.5px] border-faint" />;
      default:
        return state satisfies never;
    }
  })();
  return (
    <span className="inline-flex items-center gap-2" data-agent-state={state}>
      {mark}
      <span className={cn(state === "available" ? "text-muted" : "text-text")}>{agentStateText(state)}</span>
    </span>
  );
};

/** The lead line's mark, for the worst state among the agents. */
const LeadMark = ({ tone }: { readonly tone: AgentLeadTone }) => {
  switch (tone) {
    case "ready":
      return <Dot tone="green" className="mx-1" />;
    case "preparing":
      return <LoaderCircleIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-muted" />;
    case "failed":
      return <CircleXIcon aria-hidden className="size-[15px] shrink-0 stroke-[1.75] text-red" />;
    case "available":
      return <span aria-hidden className="mx-1 inline-block size-[7px] shrink-0 rounded-full border-[1.5px] border-faint" />;
    default:
      return tone satisfies never;
  }
};

/** A digest, short, that opens the whole one, the image's name and Copy. */
export const AgentDigest = ({ digest, name }: { readonly digest: string; readonly name: string | null }) => {
  const [copied, setCopied] = useState(false);
  return (
    <Popover>
      <PopoverTrigger className="rounded-sm font-mono text-[12.5px] text-text-2 hover:text-text hover:underline" aria-label={t("runner.agents.digest.open", { digest: shortDigest(digest) })} data-testid="agent-digest">
        {shortDigest(digest)}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[400px] max-w-[calc(100vw-32px)] px-[11px] py-[9px] text-[12.5px] text-muted" data-testid="agent-digest-pop">
        <p>{t("runner.agents.digest.title")}</p>
        <p className="mt-0.5 break-all font-mono text-[11.5px] text-text">{digest}</p>
        <div className="mt-1.5 flex items-center justify-between gap-3">
          <span className="min-w-0 break-all font-mono text-[11.5px] text-muted">{name ?? ""}</span>
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 text-teal hover:underline"
            onClick={() => {
              void copyText(digest, undefined).then((outcome) => {
                setCopied(outcome === "copied");
              });
            }}
          >
            <CopyIcon aria-hidden className="size-[13px] stroke-[1.75]" />
            {copied ? t("common.copied") : t("common.copy")}
          </button>
        </div>
        <span role="status" aria-live="polite" className="sr-only">{copied ? t("common.copied") : ""}</span>
      </PopoverContent>
    </Popover>
  );
};

/** Where the agent runs from on this runner: the Image column, or the line on a phone. */
const ImageCell = ({ agent, page }: { readonly agent: RunnerAgentView; readonly page: AgentsPage }) => {
  const word = agentImageWord(agent, page.executor, page.agentImages);
  const faint = (text: string) => <span className="text-[12.5px] text-faint">{text}</span>;
  switch (word.kind) {
    case "bundled":
      return faint(t("runner.agents.image.bundled"));
    case "image":
      return (
        <span className="inline-flex items-center gap-[7px] text-[12.5px] text-faint">
          {t("runner.agents.image.built")}
          <AgentDigest digest={word.digest} name={word.name} />
        </span>
      );
    case "given":
      return (
        <span className="inline-flex items-center gap-[7px] text-[12.5px] text-faint">
          {t("runner.agents.image.given")}
          <AgentDigest digest={word.digest} name={null} />
        </span>
      );
    case "building":
      return faint(t("runner.agents.image.building"));
    case "installing":
      return faint(t("runner.agents.image.installing"));
    case "folder":
      return <span className="break-all font-mono text-[12.5px] text-text-2">{word.path}</span>;
    case "none":
      return faint(page.executor === "host" ? t("runner.agents.image.notInstalled") : t("runner.agents.image.none"));
    default:
      return word satisfies never;
  }
};

/** The version at the pin, its packages in a tooltip; an older install's version, then ` → pin`. */
const VersionCell = ({ agent }: { readonly agent: RunnerAgentView }) => {
  const behind = agent.pin !== null && agent.pin !== agent.version;
  const text = (
    <span className="font-mono" data-testid="agent-version">
      {agent.version}
      {behind ? <span className="text-faint">{` ${t("runner.agents.behind", { pin: agent.pin ?? "" })}`}</span> : null}
    </span>
  );
  return agent.packages.length === 0 ? text : (
    <Tooltip content={<span className="font-mono text-[12px]">{agentPinText(agent.packages)}</span>} className="max-w-[360px]">
      <span tabIndex={0} className="rounded-sm" data-pin={agentPinText(agent.packages)}>{text}</span>
    </Tooltip>
  );
};

/** The lines under an agent's row: getting ready's step, why it failed, that the runner waits to be asked, and the note. */
const DetailLines = ({ agent, page, phone }: { readonly agent: RunnerAgentView; readonly page: AgentsPage; readonly phone: boolean }) => {
  const note = agentNote(agent, page.executor);
  const line = cn(phone ? "mt-1.5 text-[13px] leading-normal" : "text-[12.5px] leading-[22px]");
  return (
    <>
      {agent.state === "preparing" && agent.progress !== null ? (
        <p className={cn(line, "text-faint")} data-testid="agent-progress">{t("runner.agents.progress", { step: agent.progress.step, of: agent.progress.of, label: agent.progress.label })}</p>
      ) : null}
      {agent.state === "failed" && agent.failure !== null ? (
        <p className={cn(line, "text-red")} data-testid="agent-failure">{agentFailureText(agent.failure.reason, agent.failure.detail, agent.displayName)}</p>
      ) : null}
      {agent.state === "available" && agent.declined ? <p className={cn(line, "text-faint")}>{t("runner.agents.declined")}</p> : null}
      {phone || note === null ? null : <Note note={note} className={line} />}
    </>
  );
};

const Note = ({ note, className }: { readonly note: { readonly text: string; readonly terms: string }; readonly className?: string }) => (
  <p className={cn("flex items-start gap-1.5 text-faint", className)} data-testid="agent-note">
    <InfoIcon aria-hidden className="mt-[5px] size-[13px] shrink-0 stroke-[1.75]" />
    <span>
      {note.text}{" "}
      <a href={note.terms} target="_blank" rel="noreferrer" className="text-teal hover:underline">{t("runner.agents.terms")}</a>
    </span>
  </p>
);

export type AgentButtonProps = {
  readonly agent: RunnerAgentView;
  readonly action: Exclude<AgentAction, null>;
  readonly offline: boolean;
  readonly pending: boolean;
  readonly onSetUp: (agent: RunnerAgentView) => void;
  readonly full?: boolean;
};

/** Set up now or Try again: disabled while it's asked, and offline with the tooltip that says when it happens. */
const AgentButton = ({ agent, action, offline, pending, onSetUp, full = false }: AgentButtonProps) => {
  const label = pending ? t("runner.agents.settingUp") : action === "set-up" ? t("runner.agents.setUp") : t("runner.agents.tryAgain");
  const button = (
    <Button
      size={full ? "lg" : "sm"}
      disabled={offline || pending}
      aria-label={pending ? label : action === "set-up" ? t("runner.agents.setUpFor", { agent: agent.displayName }) : t("runner.agents.tryAgainFor", { agent: agent.displayName })}
      className={cn(full ? "mt-2.5 h-11 w-full text-[15px]" : "[&_svg]:size-[14px]")}
      data-agent-action={action}
      onClick={() => {
        onSetUp(agent);
      }}
    >
      {pending ? <LoaderCircleIcon aria-hidden className="stroke-[1.75]" /> : action === "set-up" ? <DownloadIcon aria-hidden className="stroke-[1.75]" /> : <RotateCcwIcon aria-hidden className="stroke-[1.75]" />}
      {label}
    </Button>
  );
  // A disabled button takes no pointer or focus: its wrapper carries the tooltip that says why.
  return offline ? (
    <Tooltip content={t("runner.agents.offline")}>
      <span tabIndex={0} className={cn("inline-flex rounded-md", full && "w-full")} data-testid="agent-offline">{button}</span>
    </Tooltip>
  ) : button;
};

export type AgentsSectionProps = {
  readonly page: AgentsPage;
  /** An admin, or the member whose personal runner it is. */
  readonly canSetUp: boolean;
  readonly now: number;
  readonly ask: AgentAsk | null;
  readonly error: { readonly agent: string; readonly text: string } | null;
  readonly onSetUp: (agent: RunnerAgentView) => void;
};

/** The Agents section, drawn from its data alone: the hooks are `RunnerAgents`'s. */
export const AgentsSection = ({ page, canSetUp, now, ask, error, onSetUp }: AgentsSectionProps) => {
  const agents = orderedAgents(page.agents);
  if (agents.length === 0) {
    // A runner older than minor 11 reports no agents and runs OpenCode only; a newer one that hasn't said yet shows nothing.
    return (page.minor ?? 0) >= AGENT_EVENTS_MINOR ? null : (
      <Section title={t("runner.agents.title")}>
        <p className="text-[13px] text-muted" data-testid="agents-older">
          {t("runner.agents.older")}{" "}
          <a href="https://github.com/JoeyKhd/ostra/blob/main/docs/configuration.md#the-runner" className="text-teal hover:underline">{t("runner.version.howTo")}</a>
        </p>
      </Section>
    );
  }
  const lead = agentLead(agents);
  const offline = page.state === "offline";
  const host = page.executor === "host";
  const rowOf = (agent: RunnerAgentView) => {
    const action = canSetUp ? agentAction(agent) : null;
    const pending = ask !== null && ask.agent === agent.name && ask.state === agent.state && now - ask.at < ASK_HOLDS_MS;
    const failed = error !== null && error.agent === agent.name ? error.text : null;
    return { action, pending, failed };
  };
  return (
    <Section title={t("runner.agents.title")} count={agents.length} className="mt-7">
      <div data-testid="runner-agents">
        <p className="mb-2 mt-0.5 flex items-start gap-2 text-ui text-text max-sm:leading-normal sm:items-center" data-testid="agents-lead" data-tone={lead.tone}>
          <span className="flex h-[21px] shrink-0 items-center sm:h-auto"><LeadMark tone={lead.tone} /></span>
          <span>{lead.text}</span>
        </p>

        {/* 1440: a table with no box (html/runner.html's `table.t.ag`). */}
        {/* The first three columns fixed, the action's as wide as its button: the Image column takes the rest. */}
        <table className="w-full border-collapse text-ui max-sm:hidden">
          <thead>
            <tr className="border-b border-line">
              <th className="h-[30px] w-[180px] pr-3.5 text-left text-xs font-medium text-faint">{t("runner.agents.colAgent")}</th>
              <th className="h-[30px] w-[110px] pr-3.5 text-left text-xs font-medium text-faint">{t("runner.agents.colVersion")}</th>
              <th className="h-[30px] w-[170px] pr-3.5 text-left text-xs font-medium text-faint">{t("runner.agents.colState")}</th>
              <th className="h-[30px] pr-3.5 text-left text-xs font-medium text-faint">{host ? t("runner.agents.colFolder") : t("runner.agents.colImage")}</th>
              <th className="h-[30px] w-px"><span className="sr-only">{t("runner.actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {agents.map((agent) => {
              const { action, pending, failed } = rowOf(agent);
              const note = agentNote(agent, page.executor);
              const details = (agent.state === "preparing" && agent.progress !== null) || (agent.state === "failed" && agent.failure !== null) || (agent.state === "available" && agent.declined) || note !== null || failed !== null;
              return (
                <Fragment key={agent.name}>
                <tr className={cn("h-10", !details && "border-b border-line")} data-agent={agent.name}>
                  <td className="max-w-[180px] truncate pr-3.5 text-text">{agent.displayName}</td>
                  <td className="pr-3.5 text-[13.5px] text-text"><VersionCell agent={agent} /></td>
                  <td className="pr-3.5"><StateMark state={agent.state} /></td>
                  <td className="max-w-0 truncate pr-3.5"><ImageCell agent={agent} page={page} /></td>
                  <td className="whitespace-nowrap text-right">
                    {action === null ? null : <AgentButton agent={agent} action={action} offline={offline} pending={pending} onSetUp={onSetUp} />}
                  </td>
                </tr>
                {details ? (
                  <tr className="border-b border-line" data-agent-details={agent.name}>
                    <td colSpan={5} className="pb-2.5 pl-[180px]">
                      <DetailLines agent={agent} page={page} phone={false} />
                      {failed === null ? null : <p role="alert" className="text-[12.5px] leading-[22px] text-red">{failed}</p>}
                    </td>
                  </tr>
                ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>

        {/* A phone: each agent a block, its button full width (F-075). */}
        <ul className="sm:hidden">
          {agents.map((agent) => {
            const { action, pending, failed } = rowOf(agent);
            const note = agentNote(agent, page.executor);
            return (
              <li key={agent.name} className="border-b border-line py-3" data-agent-block={agent.name}>
                <div className="flex items-baseline justify-between gap-3 text-[15px] font-medium text-text">
                  {agent.displayName}
                  <span className="text-[13.5px] font-normal text-muted"><VersionCell agent={agent} /></span>
                </div>
                <div className="mt-1.5 text-[14.5px]"><StateMark state={agent.state} /></div>
                <DetailLines agent={agent} page={page} phone />
                <div className="mt-1.5"><ImageCell agent={agent} page={page} /></div>
                {action === null ? null : <AgentButton agent={agent} action={action} offline={offline} pending={pending} onSetUp={onSetUp} full />}
                {failed === null ? null : <p role="alert" className="mt-1.5 text-[13px] text-red">{failed}</p>}
                {note === null ? null : <Note note={note} className="mt-2.5 text-[13px] leading-normal" />}
              </li>
            );
          })}
        </ul>
      </div>
    </Section>
  );
};

/** The Agents section with its call: Set up now and Try again ask the runner through `runners.prepareAgent`. */
export const RunnerAgents = ({ page, canSetUp, now }: { readonly page: AgentsPage; readonly canSetUp: boolean; readonly now: number }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [ask, setAsk] = useState<AgentAsk | null>(null);
  const [error, setError] = useState<{ readonly agent: string; readonly text: string } | null>(null);
  const prepare = useMutation(
    trpc.runners.prepareAgent.mutationOptions({
      onSettled: () => queryClient.invalidateQueries(trpc.runners.get.queryFilter({ runnerId: page.id })),
    }),
  );
  return (
    <AgentsSection
      page={page}
      canSetUp={canSetUp}
      now={now}
      ask={prepare.isPending ? { agent: prepare.variables.agent, state: page.agents.find((one) => one.name === prepare.variables.agent)?.state ?? "available", at: now } : ask}
      error={error}
      onSetUp={(agent) => {
        setError(null);
        prepare.mutate(
          { runnerId: page.id, agent: agent.name },
          {
            onSuccess: (result) => {
              setAsk(result.sent ? { agent: agent.name, state: agent.state, at: Date.now() } : null);
            },
            onError: (failure) => {
              setAsk(null);
              setError({ agent: agent.name, text: errorText(failure) ?? t("errors.unknown") });
            },
          },
        );
      }}
    />
  );
};

/** The panel's Agent images (`docker`, `kubernetes`): the base the images are built from, and how many it keeps; on `host`, its agents' folder. */
export const AgentImagesGroup = ({ page }: { readonly page: Pick<Page, "agents" | "agentImages" | "executor"> }) => {
  if (!page.agents.some((agent) => !agent.bundled)) return null;
  if (page.executor === "host") {
    return (
      <PropGroup title={t("runner.agents.title")}>
        <PropRow label={t("runner.agents.folder")} labelWidth={110}><span className="font-mono">{t("runner.agents.folderPath")}</span></PropRow>
      </PropGroup>
    );
  }
  const built = page.agentImages.filter((image) => image.state === "ready" && !image.given);
  const base = built[0]?.baseDigest ?? null;
  return (
    <PropGroup title={t("runner.agents.images")}>
      <PropRow label={t("runner.agents.base")} labelWidth={110}>
        {base === null ? <span className="text-faint">—</span> : (
          <Tooltip content={<span className="break-all font-mono text-[11.5px]">{base}</span>} className="max-w-[360px]">
            <span tabIndex={0} className="truncate rounded-sm font-mono" data-testid="agent-base">{shortDigest(base)}</span>
          </Tooltip>
        )}
      </PropRow>
      <PropRow label={t("runner.agents.builtHere")} labelWidth={110}>
        {built.length === 0 ? <span className="text-faint">{t("runner.agents.noneYet")}</span> : built.length === 1 ? t("runner.agents.builtOne") : t("runner.agents.builtMany", { n: built.length })}
      </PropRow>
    </PropGroup>
  );
};
