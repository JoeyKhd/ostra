"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PageFrame, PageHeading } from "@/components/shell/page-frame";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { SlackLinkConfirmCard } from "./slack-account";

// Milestone 15, ticket 09 (account-slack.md; F-168/c2): signed-in confirmation page for
// `/account/slack/link?state=…` opened by Slack's standardized app auth (`user_connection` →
// `requestAuth`) or Account › Slack's private-URL hand-off.

export const SlackLinkConfirmView = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const me = useQuery(trpc.me.get.queryOptions());
  const [confirmed, setConfirmed] = useState<{ readonly slackUserId: string } | null>(null);

  const confirm = useMutation(
    trpc.slack.links.confirm.mutationOptions({
      onSuccess: (result) => {
        setConfirmed({ slackUserId: result.slackUserId });
        void queryClient.invalidateQueries({ queryKey: trpc.slack.links.listMine.queryKey() });
        void queryClient.invalidateQueries({ queryKey: trpc.notifications.preferences.get.queryKey() });
      },
    }),
  );

  const stateParam = searchParams.get("state");

  return (
    <PageFrame
      crumbs={[
        { label: t("shell.account"), href: "/account" },
        { label: t("shell.slack"), href: "/account/slack" },
        { label: t("accountSlack.confirm.crumb") },
      ]}
    >
      <PageHeading title={t("accountSlack.confirm.title")} lede={t("accountSlack.confirm.subtitle")} />
      <SlackLinkConfirmCard
        stateParam={stateParam}
        memberName={me.data?.name ?? t("shell.account")}
        memberEmail={me.data?.email ?? null}
        confirming={confirm.isPending}
        confirmed={confirmed}
        error={confirm.error === null ? null : errorText(confirm.error)}
        onConfirm={(input) => {
          confirm.mutate(input);
        }}
      />
    </PageFrame>
  );
};
