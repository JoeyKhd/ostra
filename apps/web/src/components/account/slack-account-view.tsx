"use client";

import { slackInstallationIdSchema } from "@ostra/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { PageFrame, PageHeading } from "@/components/shell/page-frame";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { AccountSlackPanel, AccountSlackWorkspaces, UnlinkSlackDialog } from "./slack-account";
import type { SlackHandOffView, SlackWorkspaceLinkView } from "./slack-account";

// Milestone 15, ticket 09 (account-slack.md; F-168/c2, c3): Account › Slack wired to
// `slack.links.listMine`, `slack.links.createHandOff`, and `slack.links.unlink`.

export const AccountSlackView = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const me = useQuery(trpc.me.get.queryOptions());
  const links = useQuery(trpc.slack.links.listMine.queryOptions());

  const [handOff, setHandOff] = useState<SlackHandOffView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [unlinking, setUnlinking] = useState<SlackWorkspaceLinkView | null>(null);
  const [unlinkedWorkspace, setUnlinkedWorkspace] = useState<string | null>(null);

  useEffect(() => {
    if (handOff === null) return undefined;
    const handle = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(handle);
    };
  }, [handOff]);

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: trpc.slack.links.listMine.queryKey() }),
      queryClient.invalidateQueries({ queryKey: trpc.notifications.preferences.get.queryKey() }),
    ]);

  const createHandOff = useMutation(
    trpc.slack.links.createHandOff.mutationOptions({
      onSuccess: (created, variables) => {
        const ws = links.data?.workspaces.find((candidate) => candidate.installationId === variables.installationId);
        setUnlinkedWorkspace(null);
        setNow(Date.now());
        setHandOff({
          installationId: slackInstallationIdSchema.parse(variables.installationId),
          workspaceName: ws?.teamName ?? t("slack.unnamedWorkspace"),
          state: created.state,
          confirmUrl: created.confirmUrl,
          expiresAt: created.expiresAt,
        });
      },
    }),
  );

  const unlinkMutation = useMutation(
    trpc.slack.links.unlink.mutationOptions({
      onSuccess: () => {
        if (unlinking !== null) {
          setUnlinkedWorkspace(unlinking.teamName ?? t("slack.unnamedWorkspace"));
        }
        setUnlinking(null);
        setHandOff(null);
        void invalidate();
      },
    }),
  );

  const workspaces: readonly SlackWorkspaceLinkView[] = links.data?.workspaces ?? [];
  const admin = me.data?.organization?.role === "admin";
  const profile =
    me.data === undefined
      ? null
      : {
          name: me.data.name,
          email: me.data.email,
          role: me.data.organization?.role ?? ("member" as const),
          organization: me.data.organization?.name ?? t("shell.organization"),
        };

  return (
    <PageFrame
      crumbs={[{ label: t("shell.account"), href: "/account" }, { label: t("shell.slack") }]}
      properties={profile === null ? undefined : <AccountSlackPanel me={profile} workspaces={workspaces} />}
    >
      <PageHeading title={t("accountSlack.title")} lede={t("accountSlack.lede")} />

      {links.error !== null ? (
        <p role="alert" className="mt-4 text-ui text-red">
          {errorText(links.error)}
        </p>
      ) : null}

      {links.isSuccess ? (
        <AccountSlackWorkspaces
          workspaces={workspaces}
          email={me.data?.email ?? null}
          admin={admin}
          handOff={handOff}
          now={now}
          creatingForId={createHandOff.isPending ? createHandOff.variables.installationId : null}
          unlinkedWorkspace={unlinkedWorkspace}
          error={createHandOff.error === null ? null : errorText(createHandOff.error)}
          onCreateHandOff={(workspace) => {
            createHandOff.reset();
            createHandOff.mutate({ installationId: workspace.installationId });
          }}
          onRequestUnlink={(workspace) => {
            unlinkMutation.reset();
            setUnlinking(workspace);
          }}
        />
      ) : null}

      <UnlinkSlackDialog
        workspace={unlinking}
        busy={unlinkMutation.isPending}
        error={unlinkMutation.error === null ? null : errorText(unlinkMutation.error)}
        onOpenChange={(open) => {
          if (!open) setUnlinking(null);
        }}
        onConfirm={() => {
          if (unlinking === null) return;
          unlinkMutation.mutate({ installationId: unlinking.installationId });
        }}
      />
    </PageFrame>
  );
};
