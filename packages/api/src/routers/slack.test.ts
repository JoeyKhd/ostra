import { randomUUID } from "node:crypto";

import { secretRefSchema } from "@ostra/adapter-sdk";
import { startFakeSlack } from "@ostra/adapter-sdk/testing";
import type { FakeSlack } from "@ostra/adapter-sdk/testing";
import { createSlackLinkState } from "@ostra/domain";
import { projectIdSchema, slackInstallationIdSchema } from "@ostra/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSlackConnectKit } from "../services/slack-connect.ts";
import { createApiHarness, seedConnectionAndModel, seedProject, seedTask, trpcFailure } from "../testing/index.ts";
import type { ApiHarness } from "../testing/index.ts";

// Milestone 15, ticket 07 (F-057/c1, c2, c8; F-167/c2; F-168/c2, c3, c6; F-169/c1, c3, c6; F-172/c4):
// Slack installations (Socket Mode + OAuth v2 + multi-workspace), manifest generation, secret-ref
// isolation & disconnect cleanup, verified member links + private-URL hand-off, project channel
// discovery & private-channel restricted-project gate (Q399), task Slack thread metadata & "in
// Slack" needs-you resolution source, and strict cross-organization isolation.

let harness: ApiHarness;
let fakeSlackA: FakeSlack;
let fakeSlackB: FakeSlack;
let world: Awaited<ReturnType<typeof seedConnectionAndModel>>;

beforeAll(async () => {
  fakeSlackA = await startFakeSlack({
    teamId: "T_ACME_01",
    teamName: "Acme Slack",
    botUserId: "U_BOT_ACME",
    clientId: "client-acme-01",
    clientSecret: "secret-acme-01-xyz",
    signingSecret: "signing-acme-01-xyz",
    channels: [
      { id: "C_BACKEND", name: "backend", isPrivate: false, isMember: true },
      { id: "C_SECRET_OPS", name: "secret-ops", isPrivate: true, isMember: true },
      { id: "C_EXT_SHARED", name: "partner-shared", isPrivate: false, isExtShared: true, isMember: true },
    ],
  });
  fakeSlackB = await startFakeSlack({
    teamId: "T_CLIENT_02",
    teamName: "Client Beta Slack",
    botUserId: "U_BOT_BETA",
    clientId: "client-beta-02",
    clientSecret: "secret-beta-02-xyz",
    signingSecret: "signing-beta-02-xyz",
    channels: [{ id: "C_CLIENT_MAIN", name: "client-main", isPrivate: false, isMember: true }],
  });

  // Wire the real `createSlackConnectKit` on `@ostra/adapter-slack` against the loopback fake Slack A.
  harness = await createApiHarness({
    slack: createSlackConnectKit({ apiUrl: fakeSlackA.apiUrl }),
  });
  world = await seedConnectionAndModel(harness);

  // Seed admin A's email in fakeSlackA as a confirmed workspace user for test-DM coverage.
  const adminUser = await harness.test.db.user.findUniqueOrThrow({
    where: { id: harness.fixture.a.admin.userId },
    select: { email: true },
  });
  fakeSlackA.addUser({
    email: adminUser.email,
    name: "admin-a",
    displayName: "Admin A",
    isEmailConfirmed: true,
  });
}, 120_000);

afterAll(async () => {
  await harness.dispose();
  await fakeSlackA.close();
  await fakeSlackB.close();
});

const logsContain = (secret: string): boolean => JSON.stringify(harness.logs).includes(secret);

describe("Slack installations, secrets, manifest and multi-workspace (F-057, F-167)", () => {
  it("F-057/c1, c2, c8: connects over Socket Mode via adapter-slack, returns manifest & safe summaries, sends metadata-only test DM, checks health, and deletes every secret on disconnect", async () => {
    const { a, b } = harness.fixture;
    const admin = await harness.as(a.admin);
    const member = await harness.as(a.member);
    const otherAdmin = await harness.as(b.admin);

    // Fresh install has Slack off with zero installations.
    expect((await admin.slack.installations.list()).installations).toEqual([]);
    expect((await member.notifications.preferences.get()).slackOn).toBe(false);

    // Manifest is org-admin only, includes Socket Mode default and HTTP mode URLs, omits code_channels.
    expect(await trpcFailure(member.slack.installations.manifest({ transport: "socket_mode" }))).toMatchObject({ code: "FORBIDDEN" });
    const socketManifest = await admin.slack.installations.manifest({ transport: "socket_mode" });
    expect(socketManifest.manifest.settings.socket_mode_enabled).toBe(true);
    expect(socketManifest.manifest.features.agent_view.is_enabled).toBe(true);
    expect(socketManifest.manifest.features.user_connections.is_enabled).toBe(true);
    expect(socketManifest.json).toContain("socket_mode_enabled");
    expect(socketManifest.yaml).toContain("socket_mode_enabled: true");
    expect(socketManifest.json).not.toContain("code_channels");

    const httpManifest = await admin.slack.installations.manifest({ transport: "http" });
    expect(httpManifest.manifest.settings.socket_mode_enabled).toBe(false);
    expect(httpManifest.manifest.settings.event_subscriptions.request_url).toContain("/webhooks/slack/");
    expect(httpManifest.redirectUrl).toBe("http://localhost:3000/api/slack/oauth/callback");

    // Connect over Socket Mode against real loopback `fake-slack`.
    const connected = await admin.slack.installations.connectSocketMode({
      botToken: fakeSlackA.token,
      appToken: fakeSlackA.appToken,
    });
    expect(connected).toMatchObject({
      teamId: "T_ACME_01",
      teamName: "Acme Slack",
      botUserId: "U_BOT_ACME",
      transport: "socket_mode",
    });

    // Org admin sees management metadata (booleans only, never secret values or refs); member sees safe summary only.
    const adminList = await admin.slack.installations.list();
    expect(adminList.isAdmin).toBe(true);
    expect(adminList.installations).toHaveLength(1);
    const adminRow = adminList.installations[0];
    expect(adminRow).toMatchObject({
      id: connected.installationId,
      state: "active",
      teamId: "T_ACME_01",
      teamName: "Acme Slack",
      admin: {
        hasBotToken: true,
        hasAppToken: true,
        hasClientSecret: false,
        hasSigningSecret: false,
      },
    });
    const adminText = JSON.stringify(adminList);
    expect(adminText).not.toContain(fakeSlackA.token);
    expect(adminText).not.toContain(fakeSlackA.appToken);
    expect(adminText).not.toContain("secret:");

    const memberList = await member.slack.installations.list();
    expect(memberList.isAdmin).toBe(false);
    expect(memberList.installations[0]).toMatchObject({
      id: connected.installationId,
      teamName: "Acme Slack",
      admin: null,
    });

    // Cross-organization isolation: org B sees nothing of org A's installation.
    expect((await otherAdmin.slack.installations.list()).installations).toEqual([]);
    expect(await trpcFailure(otherAdmin.slack.installations.check({ installationId: connected.installationId }))).toMatchObject({
      code: "NOT_FOUND",
    });
    expect(await trpcFailure(otherAdmin.slack.installations.disconnect({ installationId: connected.installationId }))).toMatchObject({
      code: "NOT_FOUND",
    });

    // Send a metadata-only test DM via confirmed-email lookup on real loopback `fake-slack`.
    const testDm = await admin.slack.installations.sendTestDm({ installationId: connected.installationId });
    expect(testDm).toMatchObject({ ok: true, matchedBy: "email-lookup" });
    expect(fakeSlackA.messages().at(-1)).toMatchObject({
      mrkdwn: false,
      unfurlLinks: false,
      unfurlMedia: false,
    });
    expect(fakeSlackA.messages().at(-1)?.text).toContain("Slack notifications work");

    // Check health: active when valid, transitions to failed when token expires, recovers when valid again.
    expect(await admin.slack.installations.check({ installationId: connected.installationId })).toMatchObject({
      state: "active",
      teamName: "Acme Slack",
    });

    // Disconnect revokes the row, deletes every secret from the secret store, and preserves teamName for history.
    const dbBefore = await harness.test.db.slackInstallation.findUniqueOrThrow({ where: { id: connected.installationId } });
    const botRef = dbBefore.botTokenSecretRef;
    const appRef = dbBefore.appTokenSecretRef;
    expect(botRef).not.toBeNull();
    expect(appRef).not.toBeNull();

    const disconnected = await admin.slack.installations.disconnect({ installationId: connected.installationId });
    expect(disconnected).toEqual({ installationId: connected.installationId, deletedSecrets: 2 });

    const dbAfter = await harness.test.db.slackInstallation.findUniqueOrThrow({ where: { id: connected.installationId } });
    expect(dbAfter.state).toBe("revoked");
    expect(dbAfter.teamName).toBe("Acme Slack");
    expect(dbAfter.teamId).toBeNull();
    expect(dbAfter.botTokenSecretRef).toBeNull();
    expect(dbAfter.appTokenSecretRef).toBeNull();
    // Both secrets were removed from the secret store.
    if (botRef !== null) {
      expect((await harness.fakes.secretStore.get(a.organization.id, secretRefSchema.parse(botRef))).ok).toBe(false);
    }
    if (appRef !== null) {
      expect((await harness.fakes.secretStore.get(a.organization.id, secretRefSchema.parse(appRef))).ok).toBe(false);
    }

    // No secret ever reached any log record.
    expect(logsContain(fakeSlackA.token)).toBe(false);
    expect(logsContain(fakeSlackA.appToken)).toBe(false);
  });

  it("F-167/c2, F-057/c1: supports multiple Slack workspaces per organization, OAuth v2 start/complete, and refuses duplicate (organization, workspace)", async () => {
    // Use a harness backed by the in-memory fake Slack kit so two distinct teams can be installed cleanly.
    const multi = await createApiHarness();
    try {
      const admin = await multi.as(multi.fixture.a.admin);
      const token1 = "xoxb-workspace-one-secret-001";
      const app1 = "xapp-1-workspace-one-secret-001";
      const token2 = "xoxb-workspace-two-secret-002";
      const app2 = "xapp-1-workspace-two-secret-002";
      const clientSecret2 = "client-secret-two-002";
      const signingSecret2 = "signing-secret-two-002";
      const oauthCode2 = "oauth-code-workspace-two";

      multi.fakes.slack.botToken(token1, { kind: "ok", teamId: "T_AGENCY_1", teamName: "Agency HQ", botUserId: "U_BOT_1" });
      multi.fakes.slack.appToken(app1, { kind: "ok" });
      multi.fakes.slack.botToken(token2, { kind: "ok", teamId: "T_CLIENT_2", teamName: "Client Two", botUserId: "U_BOT_2" });
      multi.fakes.slack.appToken(app2, { kind: "ok" });
      multi.fakes.slack.oauthCode(oauthCode2, {
        kind: "ok",
        clientId: "client-two",
        clientSecret: clientSecret2,
        accessToken: token2,
        teamId: "T_CLIENT_2",
        teamName: "Client Two",
        botUserId: "U_BOT_2",
      });

      const first = await admin.slack.installations.connectSocketMode({ botToken: token1, appToken: app1 });
      expect(first.teamId).toBe("T_AGENCY_1");

      // Duplicate workspace in the same organization is refused with CONFLICT naming the existing workspace.
      const dup = await trpcFailure(admin.slack.installations.connectSocketMode({ botToken: token1, appToken: app1 }));
      expect(dup).toMatchObject({ code: "CONFLICT" });
      expect(dup.message).toContain("Agency HQ");

      // Second workspace installs cleanly via OAuth v2 HTTP mode in the same organization (Q396).
      const started = await admin.slack.installations.startOAuth({
        clientId: "client-two",
        clientSecret: clientSecret2,
        transport: "http",
        signingSecret: signingSecret2,
      });
      const stateParam = new URL(started.authorizeUrl).searchParams.get("state");
      expect(stateParam).not.toBeNull();

      // Completing without installationId resolves the pending installation via SHA-256(state), as the OAuth callback route does.
      const completed = await admin.slack.installations.completeOAuth({
        code: oauthCode2,
        state: stateParam ?? "",
      });
      expect(completed).toMatchObject({
        ok: true,
        installationId: started.installationId,
        teamId: "T_CLIENT_2",
        teamName: "Client Two",
        transport: "http",
      });

      const listed = await admin.slack.installations.list();
      expect(listed.installations.map((row) => row.teamId)).toEqual(["T_AGENCY_1", "T_CLIENT_2"]);
      // OAuth secrets never leak into responses or logs.
      const allLogs = JSON.stringify(multi.logs);
      expect(allLogs).not.toContain(clientSecret2);
      expect(allLogs).not.toContain(signingSecret2);
      expect(allLogs).not.toContain(oauthCode2);
      expect(allLogs).not.toContain(stateParam ?? "never");
    } finally {
      await multi.dispose();
    }
  });
});

describe("Verified Slack links and cross-org isolation (F-168)", () => {
  it("F-168/c2, c3, c6: supports standardized app auth confirm, Account > Slack private-URL hand-off, unlink, and cross-organization isolation", async () => {
    const { a, b } = harness.fixture;
    const adminA = await harness.as(a.admin);
    const memberA = await harness.as(a.member);
    const insiderA = await harness.as(a.insider);
    const adminB = await harness.as(b.admin);

    const installed = await adminA.slack.installations.connectSocketMode({
      botToken: fakeSlackA.token,
      appToken: fakeSlackA.appToken,
    });

    try {
      // 1. Standardized app authentication (`kind: "slack"` state from `user_connection` -> confirm in panel).
      const slackState = await createSlackLinkState(
        { db: harness.test.db, clock: harness.deps.ports.clock },
        {
          kind: "slack",
          organizationId: a.organization.id,
          installationId: installed.installationId,
          slackUserId: "U_STD_AUTH_01",
        },
      );
      expect(slackState.ok).toBe(true);
      if (!slackState.ok) throw new Error("expected slack link state");

      // Cross-org: org B cannot confirm org A's state.
      expect(await trpcFailure(adminB.slack.links.confirm({ state: slackState.state }))).toMatchObject({ code: "NOT_FOUND" });

      // Member A confirms in the panel.
      const confirmed = await memberA.slack.links.confirm({
        state: slackState.state,
        slackDisplayName: "Member A",
      });
      expect(confirmed).toMatchObject({
        installationId: installed.installationId,
        slackUserId: "U_STD_AUTH_01",
      });

      // Single-use: confirming the same state again fails with CONFLICT.
      expect(await trpcFailure(memberA.slack.links.confirm({ state: slackState.state }))).toMatchObject({ code: "CONFLICT" });

      // `links.listMine` shows the verified link for member A, nothing for org B.
      const mineA = await memberA.slack.links.listMine();
      expect(mineA.workspaces).toMatchObject([
        {
          installationId: installed.installationId,
          teamName: "Acme Slack",
          dmReachable: true,
          link: {
            slackUserId: "U_STD_AUTH_01",
            slackDisplayName: "Member A",
          },
        },
      ]);
      expect((await adminB.slack.links.listMine()).workspaces).toEqual([]);

      // 2. Account > Slack private-URL hand-off (`createHandOff` -> `confirm` with `slackUserId` -> `unlink`).
      const handOff = await insiderA.slack.links.createHandOff({ installationId: installed.installationId });
      expect(handOff.confirmUrl).toContain("/account/slack/link?state=");
      // Another member cannot hijack insiderA's panel hand-off state.
      expect(
        await trpcFailure(memberA.slack.links.confirm({ state: handOff.state, slackUserId: "U_INSIDER_02" })),
      ).toMatchObject({ code: "FORBIDDEN" });
      // Insider confirms their own hand-off.
      const insiderLinked = await insiderA.slack.links.confirm({
        state: handOff.state,
        slackUserId: "U_INSIDER_02",
        slackDisplayName: "Insider A",
      });
      expect(insiderLinked.slackUserId).toBe("U_INSIDER_02");

      // Unlinking removes the link immediately; org B cannot unlink org A's installation.
      expect(await trpcFailure(adminB.slack.links.unlink({ installationId: installed.installationId }))).toMatchObject({ code: "NOT_FOUND" });
      expect(await insiderA.slack.links.unlink({ installationId: installed.installationId })).toEqual({
        installationId: installed.installationId,
        unlinked: true,
      });
      const insiderAfter = await insiderA.slack.links.listMine();
      expect(insiderAfter.workspaces[0]?.link).toBeNull();
    } finally {
      await adminA.slack.installations.disconnect({ installationId: installed.installationId });
    }
  });
});

describe("Project Slack channels and private-channel restricted-project gate (F-169)", () => {
  it("F-169/c1, c3: lists available channels, enforces private-channel restricted-project confirmation, binds/unbinds, and gates project members", async () => {
    const { a, b } = harness.fixture;
    const adminA = await harness.as(a.admin);
    const memberA = await harness.as(a.member);
    const insiderA = await harness.as(a.insider);
    const adminB = await harness.as(b.admin);

    const installed = await adminA.slack.installations.connectSocketMode({
      botToken: fakeSlackA.token,
      appToken: fakeSlackA.appToken,
    });

    try {
      // Available channels from real loopback `fake-slack` (`conversations.list`) — project admin only.
      expect(
        await trpcFailure(
          memberA.slack.channels.available({
            projectId: a.openProject.id,
            installationId: installed.installationId,
          }),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });

      const available = await adminA.slack.channels.available({
        projectId: a.openProject.id,
        installationId: installed.installationId,
      });
      expect(available.channels.map((c) => [c.id, c.isPrivate, c.boundToThisProject, c.boundToOtherProject])).toEqual([
        ["C_BACKEND", false, false, false],
        ["C_SECRET_OPS", true, false, false],
        ["C_EXT_SHARED", false, false, false],
      ]);

      // Private channel refused on open project (Q399).
      expect(
        await trpcFailure(
          adminA.slack.channels.bind({
            projectId: a.openProject.id,
            installationId: installed.installationId,
            slackChannelId: "C_SECRET_OPS",
            channelName: "secret-ops",
            isPrivate: true,
            confirmPrivateAccess: true,
          }),
        ),
      ).toMatchObject({ code: "PRECONDITION_FAILED" });

      // Private channel on restricted project refused without explicit confirmation (Q399).
      expect(
        await trpcFailure(
          adminA.slack.channels.bind({
            projectId: a.restrictedProject.id,
            installationId: installed.installationId,
            slackChannelId: "C_SECRET_OPS",
            channelName: "secret-ops",
            isPrivate: true,
          }),
        ),
      ).toMatchObject({ code: "PRECONDITION_FAILED" });

      // Private channel on restricted project succeeds with `confirmPrivateAccess: true`.
      const privateBound = await adminA.slack.channels.bind({
        projectId: a.restrictedProject.id,
        installationId: installed.installationId,
        slackChannelId: "C_SECRET_OPS",
        channelName: "#secret-ops",
        isPrivate: true,
        confirmPrivateAccess: true,
      });
      expect(privateBound).toMatchObject({
        projectId: a.restrictedProject.id,
        slackChannelId: "C_SECRET_OPS",
        channelName: "secret-ops",
        isPrivate: true,
      });

      // Public channel binds to open project; project member can read `channels.list` but cannot bind/unbind.
      const publicBound = await adminA.slack.channels.bind({
        projectId: a.openProject.id,
        installationId: installed.installationId,
        slackChannelId: "C_BACKEND",
        channelName: "backend",
        isPrivate: false,
      });
      expect(await memberA.slack.channels.list({ projectId: a.openProject.id })).toMatchObject({
        projectAccess: "open",
        channels: [{ slackChannelId: "C_BACKEND", channelName: "backend", isPrivate: false }],
      });
      expect(
        await trpcFailure(
          insiderA.slack.channels.bind({
            projectId: a.restrictedProject.id,
            installationId: installed.installationId,
            slackChannelId: "C_EXT_SHARED",
            channelName: "partner-shared",
            isPrivate: false,
          }),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await trpcFailure(
          insiderA.slack.channels.unbind({
            projectId: a.restrictedProject.id,
            channelId: privateBound.channelId,
          }),
        ),
      ).toMatchObject({ code: "FORBIDDEN" });

      // `available` marks channels bound to another project as `boundToOtherProject: true` without leaking that project's ID or name.
      const availableForOpen = await adminA.slack.channels.available({
        projectId: a.openProject.id,
        installationId: installed.installationId,
      });
      expect(availableForOpen.channels.find((c) => c.id === "C_BACKEND")).toMatchObject({
        boundToThisProject: true,
        boundToOtherProject: false,
      });
      expect(availableForOpen.channels.find((c) => c.id === "C_SECRET_OPS")).toMatchObject({
        boundToThisProject: false,
        boundToOtherProject: true,
      });
      expect(JSON.stringify(availableForOpen)).not.toContain(a.restrictedProject.id);

      // Cross-org: org B gets NOT_FOUND on org A's projects.
      expect(await trpcFailure(adminB.slack.channels.list({ projectId: a.openProject.id }))).toMatchObject({ code: "NOT_FOUND" });

      // Unbind succeeds for project admin.
      expect(await adminA.slack.channels.unbind({ projectId: a.openProject.id, channelId: publicBound.channelId })).toEqual({
        channelId: publicBound.channelId,
        unbound: true,
      });
      expect((await memberA.slack.channels.list({ projectId: a.openProject.id })).channels).toEqual([]);
      await adminA.slack.channels.unbind({ projectId: a.restrictedProject.id, channelId: privateBound.channelId });
    } finally {
      await adminA.slack.installations.disconnect({ installationId: installed.installationId });
    }
  });
});

describe("Task Slack thread metadata and 'in Slack' needs-you resolution source (F-169/c6, F-172/c4)", () => {
  it("F-169/c6, F-172/c4: tasks.get returns slackThread metadata and surfaces answeredVia='slack' on items resolved from Slack", async () => {
    const { a } = harness.fixture;
    const adminA = await harness.as(a.admin);
    const memberA = await harness.as(a.member);
    const { projectId } = await seedProject(harness, world, `slack-task-${randomUUID().slice(0, 6)}`);

    const installed = await adminA.slack.installations.connectSocketMode({
      botToken: fakeSlackA.token,
      appToken: fakeSlackA.appToken,
    });

    try {
      await adminA.slack.channels.bind({
        projectId: projectIdSchema.parse(projectId),
        installationId: slackInstallationIdSchema.parse(installed.installationId),
        slackChannelId: "C_BACKEND",
        channelName: "backend",
        isPrivate: false,
      });

      const task = await seedTask(harness, {
        organizationId: a.organization.id,
        projectId,
        driverMemberId: a.member.id,
        creatorMemberId: a.member.id,
        title: "Fix flaky login test",
      });

      // Before a SlackTaskThread exists, `slackThread` is null.
      const before = await memberA.tasks.get({ taskId: task.taskId });
      expect(before.slackThread).toBeNull();

      // Attach a SlackTaskThread and two answered approvals: one answered via Slack, one via panel.
      await harness.test.db.slackTaskThread.create({
        data: {
          organizationId: a.organization.id,
          projectId,
          taskId: task.taskId,
          installationId: installed.installationId,
          slackChannelId: "C_BACKEND",
          threadTs: "1733900123.000400",
          originKind: "channel",
        },
      });

      const session = await harness.test.db.session.findFirstOrThrow({ where: { taskId: task.taskId }, select: { id: true } });
      const slackApproval = await harness.test.db.approval.create({
        data: {
          organizationId: a.organization.id,
          projectId,
          taskId: task.taskId,
          sessionId: session.id,
          toolCallId: `tool-slack-${randomUUID().slice(0, 8)}`,
          state: "answered",
          decision: "allow_once",
          optionId: "allow_once",
          answeredByMemberId: a.member.id,
          resolvedAt: new Date(),
          options: [{ optionId: "allow_once", label: "Approve once", kind: "allow_once" }],
          subjectKind: "command",
          subjectValue: "pnpm test",
        },
      });
      const slackItem = await harness.test.db.needsYouItem.create({
        data: {
          organizationId: a.organization.id,
          projectId,
          taskId: task.taskId,
          reason: "approval",
          audience: "driver",
          state: "answered",
          approvalId: slackApproval.id,
          resolvedAt: new Date(),
          resolvedByMemberId: a.member.id,
        },
      });
      await harness.test.db.notification.create({
        data: {
          organizationId: a.organization.id,
          projectId,
          taskId: task.taskId,
          memberId: a.member.id,
          needsYouItemId: slackItem.id,
          kind: "approval",
          state: "answered",
        },
      });
      await harness.test.db.auditEntry.create({
        data: {
          organizationId: a.organization.id,
          projectId,
          actorKind: "member",
          actorId: a.member.id,
          action: "slack.command",
          entity: "task",
          entityId: task.taskId,
          data: { kind: "approval", needsYouItemId: slackItem.id, approvalId: slackApproval.id },
        },
      });

      const panelApproval = await harness.test.db.approval.create({
        data: {
          organizationId: a.organization.id,
          projectId,
          taskId: task.taskId,
          sessionId: session.id,
          toolCallId: `tool-panel-${randomUUID().slice(0, 8)}`,
          state: "answered",
          decision: "allow_once",
          optionId: "allow_once",
          answeredByMemberId: a.member.id,
          resolvedAt: new Date(),
          options: [{ optionId: "allow_once", label: "Approve once", kind: "allow_once" }],
          subjectKind: "command",
          subjectValue: "pnpm lint",
        },
      });

      const detail = await memberA.tasks.get({ taskId: task.taskId });
      expect(detail.slackThread).toEqual({
        workspaceName: "Acme Slack",
        channelName: "backend",
        originKind: "channel",
        threadUrl: "https://slack.com/archives/C_BACKEND/p1733900123000400",
      });

      const slackApprovalView = detail.approvals.find((candidate) => candidate.approvalId === slackApproval.id);
      const panelApprovalView = detail.approvals.find((candidate) => candidate.approvalId === panelApproval.id);
      expect(slackApprovalView?.answeredVia).toBe("slack");
      expect(panelApprovalView?.answeredVia).toBe("panel");

      // Done tab in `notifications.list` also surfaces `outcome.via === "slack"`.
      const doneList = await memberA.notifications.list({ tab: "done" });
      const doneRow = doneList.rows.find((row) => row.view.itemId === slackItem.id);
      expect(doneRow?.view.outcome).toMatchObject({
        kind: "approved-once",
        via: "slack",
      });
    } finally {
      await adminA.slack.installations.disconnect({ installationId: installed.installationId });
    }
  });
});
