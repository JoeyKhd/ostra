"use client";

import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

import { usePausedRules } from "@/components/automations/paused-rules";
import { PageFrame, PageHeading } from "@/components/shell/page-frame";
import { useClaudeEndingRows } from "@/components/needs-you/claude-ending-rows";
import { useBudgetNotices } from "@/components/spend/budget-notices";
import { buttonVariants } from "@/components/ui/button";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { homeHref, viewOf } from "./board-words";
import { HomeToolbar } from "./home-board";
import { HomeBoardView } from "./home-board-view";
import { HomePanel } from "./home-panel";
import { ActivitySection, NeedsYouSection, ProjectsSection } from "./home-sections";
import type { Load } from "./home-sections";
import { summaryText } from "./home-words";
import { homeSetupView, NoRunnerNotice } from "./no-runner-notice";
import { SetupChecklist } from "./setup-checklist";

type Overview = RouterOutputs["home"]["overview"];

const today = (now: Date): string => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" }).format(now);

/** Home refreshes its counts and ages every half minute while it's open. */
const REFRESH_MS = 30_000;

/**
 * The organization's Home (home.md, F-062): Needs you, Projects and Recent activity, with PRs,
 * spend and runners in the right panel. While setup isn't done (F-076), the checklist takes Needs
 * you's place and the right panel stays (the maintainer, 2026-11-20: the first-run picture is gone).
 * Once setup was done it stays done: with no runner online later, a notice says so at the top
 * instead of the checklist (2026-11-21).
 */
export const HomeView = () => {
  const trpc = useTRPC();
  const me = useQuery(trpc.me.get.queryOptions());
  const setup = useQuery(trpc.setup.status.queryOptions());
  const overview = useQuery({ ...trpc.home.overview.queryOptions(), refetchInterval: REFRESH_MS });
  const budgetNotices = useBudgetNotices();
  const pausedRules = usePausedRules();
  const [now] = useState(() => new Date());
  // Milestone 12 (F-018/c16): the member's Claude subscriptions whose sign-in ends soon or has ended.
  const claudeEnding = useClaudeEndingRows(now.getTime());
  const router = useRouter();
  const params = useSearchParams();
  const view = viewOf(params);
  const project = params.get("project");
  const projects = (overview.data?.projects.rows ?? []).map((row) => ({ id: row.id, name: row.name }));
  const organization = me.data?.organization;
  const admin = organization?.role === "admin";
  // Linear is optional: setup is done once every other step is, and stays done after (F-076).
  const setupView = homeSetupView(setup.data);
  const setupDone = setupView === "done" || setupView === "no-runner";
  const firstRun = setupView === "checklist";

  const load = <T,>(pick: (data: Overview) => T): Load<T> =>
    overview.data !== undefined
      ? { kind: "ready", data: pick(overview.data) }
      : overview.isError
        ? { kind: "error", retry: () => void overview.refetch() }
        : { kind: "loading" };
  const at = overview.dataUpdatedAt === 0 ? now.getTime() : overview.dataUpdatedAt;
  const lede = overview.data === undefined || overview.data.summary.projects === 0 ? t("home.lede") : summaryText(overview.data.summary);

  return (
    <PageFrame
      crumbs={[{ label: organization?.name ?? "" }, { label: t("home.title") }]}
      // The board takes the full width: no properties panel in the board view (home-board.md, "Layout").
      {...(setup.data === undefined || (view === "board" && !firstRun) ? {} : { properties: <HomePanel overview={overview.data} now={now} /> })}
    >
      <PageHeading
        eyebrow={<span suppressHydrationWarning>{today(now)}</span>}
        title={organization?.name ?? t("home.title")}
        lede={lede}
        actions={
          // Until setup is done, the checklist's next step is the page's one primary button.
          <Link href="/tasks/new" className={buttonVariants({ variant: setupDone ? "primary" : "outline" })}>
            <PlusIcon /> {t("shell.newTask")}
          </Link>
        }
      />
      {setupView === "no-runner" ? <NoRunnerNotice admin={admin} /> : null}
      {firstRun ? null : (
        <HomeToolbar
          view={view}
          onView={(next) => { router.replace(homeHref(next, project)); }}
          projects={projects}
          project={project}
          onProject={(next) => { router.replace(homeHref("board", next)); }}
        />
      )}
      {view === "board" && !firstRun ? (
        <div className="mt-4">
          <HomeBoardView projectId={project} projectName={projects.find((one) => one.id === project)?.name ?? null} now={at} />
        </div>
      ) : (
        <>
          {firstRun ? <SetupChecklist admin={admin} /> : <NeedsYouSection load={load((data) => data.needsYou)} now={at} budget={{ notices: budgetNotices.data ?? [], organizationAdmin: admin }} paused={pausedRules.data ?? []} claude={claudeEnding} />}
          <ProjectsSection load={load((data) => data.projects)} admin={admin} now={now} />
          <ActivitySection load={load((data) => data.activity)} now={at} admin={admin} />
        </>
      )}
    </PageFrame>
  );
};
