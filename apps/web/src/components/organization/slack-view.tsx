"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon, CheckIcon, PlusIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { PageFrame, PageHeading } from "@/components/shell/page-frame";
import { Button } from "@/components/ui/button";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import {
  ConnectPropertiesPanel,
  ConnectWorkspaceForm,
  DisconnectWorkspaceDialog,
  SlackEmptyState,
  SlackReadOnlyNotice,
  WorkspaceDetail,
  WorkspacePropertiesPanel,
  WorkspacesTable,
} from "./slack-settings";
import type { SlackConnectReadBack, SlackTestOutcome } from "./slack-settings";
import { workspaceNameOf } from "./slack-words";
import type { SlackInstallationView, SlackTransportKind } from "./slack-words";

// Milestone 15, ticket 09 (organization-slack.md; F-057/c1, c2, F-167/c2): Organization › Slack
// wired to `slack.installations.*`. Org admins connect workspaces over Socket Mode (default) or
// HTTP / OAuth v2, test DMs, re-check health, inspect folded details/manifest, and disconnect.

export const SlackOrganizationView = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const me = useQuery(trpc.me.get.queryOptions());
  const isAdmin = me.data?.organization?.role === "admin";
  const orgName = me.data?.organization?.name ?? t("shell.organization");

  const [mode, setMode] = useState<"list" | "connect">("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [transport, setTransport] = useState<SlackTransportKind>("socket_mode");
  const [testOutcome, setTestOutcome] = useState<Readonly<Record<string, SlackTestOutcome>>>({});
  const [checkedId, setCheckedId] = useState<string | null>(null);
  const [readBack, setReadBack] = useState<SlackConnectReadBack | null>(null);
  const [disconnecting, setDisconnecting] = useState<SlackInstallationView | null>(null);
  const [disconnectedName, setDisconnectedName] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  const installationsQuery = useQuery({
    ...trpc.slack.installations.list.queryOptions(),
    enabled: isAdmin,
  });

  const manifestQuery = useQuery({
    ...trpc.slack.installations.manifest.queryOptions({ transport }),
    enabled: isAdmin,
  });

  const invalidateInstallations = () => queryClient.invalidateQueries({ queryKey: trpc.slack.installations.list.queryKey() });

  const connectSocketMode = useMutation(
    trpc.slack.installations.connectSocketMode.mutationOptions({
      onSuccess: (connected) => {
        setReadBack({
          teamName: connected.teamName,
          teamId: connected.teamId,
          botUserId: connected.botUserId,
          scopes: connected.scopes,
        });
        setSelectedId(connected.installationId);
        void invalidateInstallations();
        setMode("list");
      },
    }),
  );

  const startOAuth = useMutation(
    trpc.slack.installations.startOAuth.mutationOptions({
      onSuccess: (started) => {
        window.location.assign(started.authorizeUrl);
      },
    }),
  );

  const checkMutation = useMutation(
    trpc.slack.installations.check.mutationOptions({
      onSuccess: (checked) => {
        setCheckedId(checked.installationId);
        void invalidateInstallations();
      },
    }),
  );

  const sendTestMutation = useMutation(
    trpc.slack.installations.sendTestDm.mutationOptions({
      onSuccess: (result, variables) => {
        setTestOutcome((prev) => ({
          ...prev,
          [variables.installationId]: { ok: result.ok, words: result.words },
        }));
      },
    }),
  );

  const disconnectMutation = useMutation(
    trpc.slack.installations.disconnect.mutationOptions({
      onSuccess: () => {
        if (disconnecting !== null) {
          setDisconnectedName(workspaceNameOf(disconnecting));
        }
        setDisconnecting(null);
        void invalidateInstallations();
      },
    }),
  );

  const connectedParam = searchParams.get("connected");
  const errorParam = searchParams.get("error");

  const baseCrumbs = [{ label: orgName }, { label: t("shell.slack") }];

  if (me.data !== undefined && !isAdmin) {
    return (
      <PageFrame crumbs={baseCrumbs}>
        <PageHeading title={t("slack.title")} lede={t("slack.lede")} />
        <SlackReadOnlyNotice />
      </PageFrame>
    );
  }

  const installations: readonly SlackInstallationView[] = installationsQuery.data?.installations ?? [];
  const activeSelected =
    installations.find((row) => row.id === selectedId) ??
    installations.find((row) => row.state === "active") ??
    installations[0] ??
    null;

  if (mode === "connect") {
    return (
      <PageFrame
        crumbs={[
          { label: orgName },
          { label: t("shell.slack"), href: "/organization/slack" },
          { label: t("slack.connect.crumb") },
        ]}
        actions={
          <Button
            onClick={() => {
              connectSocketMode.reset();
              startOAuth.reset();
              setMode("list");
            }}
          >
            <ArrowLeftIcon aria-hidden />
            {t("slack.backToSlack")}
          </Button>
        }
        properties={<ConnectPropertiesPanel />}
      >
        <PageHeading title={t("slack.connect.title")} lede={t("slack.connect.lede")} />
        <ConnectWorkspaceForm
          transport={transport}
          onTransportChange={(next) => {
            setTransport(next);
            connectSocketMode.reset();
            startOAuth.reset();
          }}
          manifest={manifestQuery.data}
          connecting={connectSocketMode.isPending}
          connectError={connectSocketMode.error === null ? null : errorText(connectSocketMode.error)}
          readBack={readBack}
          onConnectSocketMode={(input) => {
            setDisconnectedName(null);
            connectSocketMode.mutate(input);
          }}
          startingOAuth={startOAuth.isPending}
          oauthError={startOAuth.error === null ? null : errorText(startOAuth.error)}
          onStartOAuth={(input) => {
            startOAuth.mutate(input);
          }}
        />
      </PageFrame>
    );
  }

  return (
    <PageFrame
      crumbs={baseCrumbs}
      actions={
        <Button
          variant="primary"
          onClick={() => {
            connectSocketMode.reset();
            startOAuth.reset();
            setReadBack(null);
            setMode("connect");
          }}
          data-action="connect-slack-workspace"
        >
          <PlusIcon aria-hidden />
          {t("slack.connectWorkspace")}
        </Button>
      }
      properties={activeSelected === null ? <ConnectPropertiesPanel /> : <WorkspacePropertiesPanel row={activeSelected} now={now} />}
    >
      <PageHeading title={t("slack.title")} lede={t("slack.lede")} />

      {connectedParam === "1" ? (
        <p role="status" className="mt-4 flex items-center gap-1.5 text-ui text-green">
          <CheckIcon aria-hidden className="size-[15px] shrink-0" />
          {t("slack.connectedBanner")}
        </p>
      ) : null}

      {errorParam !== null && errorParam.trim().length > 0 ? (
        <p role="alert" className="mt-4 text-ui text-red">
          {errorParam}
        </p>
      ) : null}

      {disconnectedName !== null ? (
        <p role="status" className="mt-4 flex items-center gap-1.5 text-ui text-muted">
          <CheckIcon aria-hidden className="size-[15px] shrink-0 text-green" />
          {t("slack.disconnectedNotice", { workspace: disconnectedName })}
        </p>
      ) : null}

      {installationsQuery.error !== null ? (
        <p role="alert" className="mt-4 text-ui text-red">
          {errorText(installationsQuery.error)}
        </p>
      ) : null}

      {installationsQuery.isSuccess && installations.length === 0 ? (
        <SlackEmptyState onConnect={() => { setMode("connect"); }} />
      ) : null}

      {installations.length > 0 ? (
        <>
          <WorkspacesTable
            installations={installations}
            selectedId={activeSelected?.id ?? null}
            onSelect={(id) => {
              setSelectedId(id);
              setCheckedId(null);
              checkMutation.reset();
            }}
            onTestDm={(id) => {
              const target = installations.find((row) => row.id === id);
              if (target !== undefined) sendTestMutation.mutate({ installationId: target.id });
            }}
            onCheck={(id) => {
              const target = installations.find((row) => row.id === id);
              if (target !== undefined) {
                setCheckedId(null);
                checkMutation.mutate({ installationId: target.id });
              }
            }}
            onRequestDisconnect={(row) => {
              disconnectMutation.reset();
              setDisconnecting(row);
            }}
            testingId={sendTestMutation.isPending ? sendTestMutation.variables.installationId : null}
            checkingId={checkMutation.isPending ? checkMutation.variables.installationId : null}
          />

          {activeSelected !== null ? (
            <WorkspaceDetail
              row={activeSelected}
              manifestYaml={manifestQuery.data?.yaml ?? null}
              now={now}
              testing={sendTestMutation.isPending && sendTestMutation.variables.installationId === activeSelected.id}
              testOutcome={testOutcome[activeSelected.id] ?? null}
              checking={checkMutation.isPending && checkMutation.variables.installationId === activeSelected.id}
              checkedOk={checkedId === activeSelected.id}
              checkError={checkMutation.error === null ? null : errorText(checkMutation.error)}
              onTestDm={() => { sendTestMutation.mutate({ installationId: activeSelected.id }); }}
              onCheck={() => {
                setCheckedId(null);
                checkMutation.mutate({ installationId: activeSelected.id });
              }}
              onRequestDisconnect={() => {
                disconnectMutation.reset();
                setDisconnecting(activeSelected);
              }}
            />
          ) : null}
        </>
      ) : null}

      <DisconnectWorkspaceDialog
        workspace={disconnecting}
        busy={disconnectMutation.isPending}
        error={disconnectMutation.error === null ? null : errorText(disconnectMutation.error)}
        onOpenChange={(open) => {
          if (!open) setDisconnecting(null);
        }}
        onConfirm={() => {
          if (disconnecting === null) return;
          disconnectMutation.mutate({ installationId: disconnecting.id });
        }}
      />
    </PageFrame>
  );
};
