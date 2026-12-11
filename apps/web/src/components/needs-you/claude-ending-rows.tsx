"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { SUBSCRIPTION_ENDING_NOTICE_MS } from "@ostra/domain/claude-lifecycle";

import { dateOf } from "@/components/claude/claude-words";
import type { ClaudeList, Subscription } from "@/components/claude/claude-words";
import { Dot } from "@/components/ui/status";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

// The member's own needs-you row per Claude subscription whose sign-in ends soon (milestone 12,
// F-018/c16; Q374's default (a); ticket 20; `admin-claude-states`' "needs you, two weeks before"):
// derived from `claude.list`, not a needs-you item, since an item belongs to a task. From 14 days
// before its end, and still once it has ended, until the member signs in again (a new end a year
// on) or disconnects it (gone from the list). Each names its subscription and opens Account › Claude.

/** A row: the subscription, its end, and whether that end has passed. */
export type ClaudeEndingRow = { readonly id: Subscription["id"]; readonly name: string; readonly endsAt: number; readonly ended: boolean };

/** The member's subscriptions whose sign-in ends within two weeks or has ended, soonest first. */
export const claudeEndingRows = (list: ClaudeList | undefined, now: number): readonly ClaudeEndingRow[] =>
  (list?.subscriptions ?? [])
    .flatMap((subscription): ClaudeEndingRow[] => {
      if (subscription.state.kind === "ended") return [{ id: subscription.id, name: subscription.name, endsAt: subscription.state.endedAt, ended: true }];
      return subscription.expiresAt - now <= SUBSCRIPTION_ENDING_NOTICE_MS ? [{ id: subscription.id, name: subscription.name, endsAt: subscription.expiresAt, ended: false }] : [];
    })
    .sort((a, b) => a.endsAt - b.endsAt);

/** The rows, above the task rows on Home's Needs you and the Needs you page. */
export const ClaudeEndingRows = ({ rows, now, timeZone }: { readonly rows: readonly ClaudeEndingRow[]; readonly now: number; readonly timeZone?: string }) =>
  rows.length === 0 ? null : (
    <ul className="rows" data-testid="claude-ending">
      {rows.map((row) => (
        <li key={row.id} className="grid min-h-[38px] grid-cols-[18px_minmax(0,1fr)] items-center gap-x-2 border-b border-line py-1.5" data-testid="claude-ending-row">
          <span className="grid place-items-center">
            <Dot tone="amber" />
          </span>
          <Link href="/organization/models" className="min-w-0 truncate text-text hover:underline">
            {t("claudeEnding.title", { name: row.name })}
          </Link>
          <span />
          <span className="min-w-0 truncate text-sm text-muted">
            {t("claudeEnding.where")} ·{" "}
            <span className="text-amber-text" suppressHydrationWarning>
              {t(row.ended ? "claudeEnding.ended" : "claudeEnding.ends", { date: dateOf(row.endsAt, now, timeZone) })}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );

/** The organization's ending subscriptions (admins only, from `claude.list`). */
export const useClaudeEndingRows = (now: number): readonly ClaudeEndingRow[] => {
  const trpc = useTRPC();
  const me = useQuery(trpc.me.get.queryOptions());
  const admin = me.data?.organization?.role === "admin";
  const list = useQuery({ ...trpc.claude.list.queryOptions(), enabled: admin, staleTime: 60_000 });
  return claudeEndingRows(list.data, now);
};
