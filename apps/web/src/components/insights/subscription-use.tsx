import { ClaudeMark } from "@/components/claude/claude-mark";
import { Avatar } from "@/components/ui/avatar";
import { Chip } from "@/components/ui/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCount } from "@/lib/format";
import { tNodes } from "@/lib/message-nodes";
import { plural, t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";

import { Meter } from "./insights-charts";
import { formatTokenCount } from "./insights-words";

// Insights' `Subscription use, by member` (milestone 12, F-018/c11, c14, F-108; spec section 5.8;
// ticket 19; target `insights-subscriptions`): ostra's tasks, turns and tokens on members' own Claude
// plans over the page's period, one row per member summed across their subscriptions, from
// `insights.subscriptions` (admins only). Outside spend and budgets, so the Tokens and spend figure
// and the spend panel say what they leave out. Never a percentage of a plan, a limit, a reset, a
// subscription's name or how many subscriptions a member has: the API gives none of them.

export type SubscriptionUse = RouterOutputs["insights"]["subscriptions"];

/** Where Models › Keys' `Who used them, in Insights →` lands. */
export const SUBSCRIPTION_USE_ID = "subscription-use";

/** The Tokens and spend figure's second note: the tokens members' plans paid, which spend leaves out. `null`: none in the period. */
export const subscriptionFigureNote = (use: SubscriptionUse | undefined): string | null =>
  use === undefined || use.tokens === 0 ? null : t("insights.subscriptions.figureNote", { n: formatTokenCount(use.tokens) });

/** The section's totals row: members, and their tasks, turns and tokens summed. */
export const subscriptionTotals = (use: SubscriptionUse): { readonly members: number; readonly tasks: number; readonly turns: number; readonly tokens: number } => ({
  members: use.members.length,
  tasks: use.members.reduce((sum, row) => sum + row.tasks, 0),
  turns: use.members.reduce((sum, row) => sum + row.turns, 0),
  tokens: use.tokens,
});

/** The section under the six figures; nothing when no subscription turn falls in the period. */
export const SubscriptionUseSection = ({ use }: { readonly use: SubscriptionUse | undefined }) => {
  if (use === undefined || use.members.length === 0) return null;
  const totals = subscriptionTotals(use);
  return (
    <section className="mt-[26px] scroll-mt-4" id={SUBSCRIPTION_USE_ID} data-testid="insights-subscriptions" aria-labelledby={`${SUBSCRIPTION_USE_ID}-title`}>
      <div className="mb-1 flex min-h-[30px] items-center gap-2.5">
        <h2 id={`${SUBSCRIPTION_USE_ID}-title`} className="text-body font-semibold">{t("insights.subscriptions.title")}</h2>
        <Chip className="h-[21px] gap-[5px] px-[7px] text-xs font-medium text-text-2">
          <ClaudeMark size={12} mono className="text-muted" />
          {t("insights.subscriptions.chip")}
        </Chip>
      </div>
      <p className="-mt-0.5 mb-1.5 text-sm leading-normal text-muted">{t("insights.subscriptions.sub")}</p>
      <Table className="mt-1">
        <colgroup>
          <col />
          <col className="w-[60px] sm:w-[90px]" />
          <col className="w-[60px] sm:w-[90px]" />
          <col className="w-[72px] sm:w-[100px]" />
          <col className="hidden w-[220px] md:table-column" />
        </colgroup>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-0.5">{t("insights.subscriptions.member")}</TableHead>
            <TableHead num className="pr-3">{t("insights.subscriptions.tasks")}</TableHead>
            <TableHead num className="pr-3">{t("insights.subscriptions.turns")}</TableHead>
            <TableHead num className="pr-3">{t("insights.subscriptions.tokens")}</TableHead>
            <TableHead className="hidden pr-5 md:table-cell">{t("insights.subscriptions.share")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {use.members.map((row) => (
            <TableRow key={row.memberId} data-testid="subscription-use-row">
              <TableCell className="pl-0.5">
                <span className="flex min-w-0 items-center gap-[9px]">
                  <Avatar name={row.name} className="size-5 text-[9px]" />
                  <span className="min-w-0 truncate text-ui text-text">{row.name}</span>
                </span>
              </TableCell>
              <TableCell num className="pr-3">{formatCount(row.tasks)}</TableCell>
              <TableCell num className="pr-3">{formatCount(row.turns)}</TableCell>
              <TableCell num className="pr-3">{formatTokenCount(row.tokens)}</TableCell>
              <TableCell className="hidden pr-5 md:table-cell">
                <Meter value={row.shareOfTokens} max={1} />
              </TableCell>
            </TableRow>
          ))}
          <TableRow className="border-b-0" data-testid="subscription-use-total">
            <TableCell className="pl-0.5 text-[13.5px] text-muted">{plural(totals.members, "insights.subscriptions.totalOne", "insights.subscriptions.totalMany", { n: totals.members })}</TableCell>
            <TableCell num className="pr-3 text-text-2">{formatCount(totals.tasks)}</TableCell>
            <TableCell num className="pr-3 text-text-2">{formatCount(totals.turns)}</TableCell>
            <TableCell num className="pr-3 text-text-2">{formatTokenCount(totals.tokens)}</TableCell>
            <TableCell className="hidden md:table-cell" />
          </TableRow>
        </TableBody>
      </Table>
    </section>
  );
};

/** The spend panel's line: what spend leaves out. */
export const NotInSpend = ({ tokens, organization }: { readonly tokens: number; readonly organization: string }) => (
  <p className="mt-2.5 grid grid-cols-[16px_minmax(0,1fr)] gap-x-2 text-sm leading-normal text-muted" data-testid="insights-not-in-spend">
    <ClaudeMark size={13} mono className="mt-[3px] text-faint" />
    <span>
      {tNodes("insights.subscriptions.notInSpend", {
        n: <span className="font-mono text-[12.5px] text-text-2">{formatTokenCount(tokens)}</span>,
        organization,
      })}
    </span>
  </p>
);
