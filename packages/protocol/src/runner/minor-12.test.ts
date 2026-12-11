import { describe, expect, expectTypeOf, it } from "vitest";

import { messageFilesBlock } from "../agent/prompts.ts";
import { oauthGrantIdSchema, taskIdSchema } from "../ids.ts";
import type { OAuthGrantId, TaskId } from "../ids.ts";
import {
  encodeTaskCredentialsForMinor,
  mcpServerCredentialsSchema,
  mcpServerCredentialsSchemaV11,
  taskCredentialsResponseSchemaFor,
  taskCredentialsSchema,
  taskCredentialsSchemaV10,
  taskCredentialsSchemaV11,
} from "../task/credentials.ts";
import {
  DOCS_FILES_FOLDER,
  fileBoxPathOf,
  fileBoxPathSchema,
  messageFileOriginSchema,
  parseFileBoxPath,
  safeFileNameSchema,
  taskSpecMessageFileSchema,
  userMessageFileSchema,
} from "../task/files.ts";
import {
  fixtureIds as ids,
  linkedDocFileFixture,
  taskCredentialsFixture,
  taskCredentialsOAuthMcpFixture,
  taskMcpRefreshFixtures,
} from "../testing/fixtures.ts";
import {
  encodeRunnerHttpErrorForMinor,
  runnerHttpErrorSchema,
  runnerPaths,
  taskMcpRefreshRefusalCodeSchema,
  taskMcpRefreshRefusalSchema,
  taskMcpRefreshRequestSchema,
  taskMcpRefreshResponseSchema,
} from "./http.ts";
import { downFrameCodec, httpDownFrameCodec, upFrameCodec } from "./messages.ts";
import { minorWindow, negotiate, PROTOCOL_MAJOR, PROTOCOL_MINOR } from "./version.ts";

// Protocol minor 12 (milestone 16, F-174, F-176, F-177, F-178, ADR 0079): OAuth for remote MCP
// servers, built-in Docs MCP endpoints, `.ostra/docs/<slug>.md` linked-doc staging, `linked_doc`
// file origin, and `OAuthGrantId`. Additive: a minor-11 peer stays inside the negotiation window,
// receives MCP server credentials without `refreshable` or `expiresAt`, and never calls the new
// refresh endpoint.

const roundTrip = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe("the version (minor 12)", () => {
  it("F-174/c6: a minor-12 server took minors 11 to 13, and minor 12 stays in the codecs after minor 13", () => {
    // Milestone 17 (F-182, F-183) moved the build to minor 13 (`minor-13.test.ts`); a minor-12 build's window is as it was.
    expect(PROTOCOL_MINOR).toBe(14);
    expect(minorWindow(12)).toEqual({ min: 11, max: 13 });
    expect(negotiate(12, PROTOCOL_MAJOR, 11)).toEqual({ ok: true, minor: 11 });
    expect(negotiate(12, PROTOCOL_MAJOR, 12)).toEqual({ ok: true, minor: 12 });
    expect(negotiate(12, PROTOCOL_MAJOR, 13)).toEqual({ ok: true, minor: 12 });
    expect(negotiate(12, PROTOCOL_MAJOR, 10)).toEqual({ ok: false, reason: "minor", window: { min: 11, max: 13 } });
    expect(negotiate(12, PROTOCOL_MAJOR, 14)).toEqual({ ok: false, reason: "minor", window: { min: 11, max: 13 } });
    // A minor-12 runner against a minor-11 server speaks minor 11, against a minor-13 server speaks minor 12,
    // and today's minor-14 server refuses it.
    expect(negotiate(11, PROTOCOL_MAJOR, 12)).toEqual({ ok: true, minor: 11 });
    expect(negotiate(13, PROTOCOL_MAJOR, 12)).toEqual({ ok: true, minor: 12 });
    expect(negotiate(PROTOCOL_MINOR, PROTOCOL_MAJOR, 12)).toEqual({ ok: false, reason: "minor", window: { min: 13, max: 15 } });
    expect(upFrameCodec.minors).toContain(12);
    expect(downFrameCodec.minors).toContain(12);
    expect(httpDownFrameCodec.minors).toContain(12);
  });
});

describe("MCP OAuth credentials and minor-11 compatibility (F-174/c6)", () => {
  it("F-174/c6: mcpServerCredentialsSchema accepts optional refreshable and expiresAt at minor 12 and strips them for minor 11 and below", () => {
    const credentials = taskCredentialsOAuthMcpFixture;
    expect(taskCredentialsSchema.parse(roundTrip(credentials))).toEqual(credentials);
    const server = credentials.mcpServers?.[0];
    expect(server).toBeDefined();
    expect(server?.refreshable).toBe(true);
    expect(server?.expiresAt).toBe(1_900_003_600_000);

    // Strict: unknown fields (like a refresh token) are refused at every minor.
    expect(
      mcpServerCredentialsSchema.safeParse({
        ...server,
        refreshToken: "never-allowed-in-runner",
      }).success,
    ).toBe(false);

    // Minor-11's strict schema refuses `refreshable` and `expiresAt`.
    expect(mcpServerCredentialsSchemaV11.safeParse(roundTrip(server)).success).toBe(false);
    expect(taskCredentialsSchemaV11.safeParse(roundTrip(credentials)).success).toBe(false);
    expect(taskCredentialsSchemaV10.safeParse(roundTrip(credentials)).success).toBe(false);

    // Encoding for minor 12 preserves them; encoding for minor 11 strips them cleanly.
    expect(encodeTaskCredentialsForMinor(credentials, 12)).toBe(credentials);
    const at11 = encodeTaskCredentialsForMinor(credentials, 11);
    const at11Server = at11.mcpServers?.[0];
    expect(at11Server).toBeDefined();
    expect("refreshable" in (at11Server ?? {})).toBe(false);
    expect("expiresAt" in (at11Server ?? {})).toBe(false);
    expect(at11Server?.headers).toEqual(server?.headers);
    expect(at11Server?.plainHeaders).toEqual(["X-Connector-Kind"]);
    expect(taskCredentialsSchemaV11.parse(roundTrip(at11))).toEqual(at11);

    // Encoding for minor 6 strips plainHeaders too, and minor 1 drops mcpServers entirely.
    const at6 = encodeTaskCredentialsForMinor(credentials, 6);
    expect("plainHeaders" in (at6.mcpServers?.[0] ?? {})).toBe(false);
    expect("refreshable" in (at6.mcpServers?.[0] ?? {})).toBe(false);
    expect("mcpServers" in encodeTaskCredentialsForMinor(credentials, 1)).toBe(false);

    // Response schema selector distinguishes minor 12, 11, 10 and 1.
    expect(taskCredentialsResponseSchemaFor(12)).toBe(taskCredentialsSchema);
    expect(taskCredentialsResponseSchemaFor(11)).toBe(taskCredentialsSchemaV11);
    expect(taskCredentialsResponseSchemaFor(10)).toBe(taskCredentialsSchemaV10);

    // Credentials without minor-12 fields pass through unchanged at minor 11.
    expect(encodeTaskCredentialsForMinor(taskCredentialsFixture, 11)).toBe(taskCredentialsFixture);
  });
});

describe("MCP refresh and built-in MCP endpoints (F-174/c6, F-176, F-177)", () => {
  it("F-174/c6: defines runnerPaths for taskMcpRefresh and taskBuiltinMcp with proper URL encoding", () => {
    expect(runnerPaths.taskMcpRefresh("task-1", "notion-acme")).toBe("/runner/v1/tasks/task-1/mcp/notion-acme/refresh");
    expect(runnerPaths.taskMcpRefresh("t/1", "a b")).toBe("/runner/v1/tasks/t%2F1/mcp/a%20b/refresh");
    expect(runnerPaths.taskBuiltinMcp("task-1", "google-docs")).toBe("/runner/v1/tasks/task-1/mcp-builtin/google-docs");
    expect(runnerPaths.taskBuiltinMcp("task-1", "notion-rest")).toBe("/runner/v1/tasks/task-1/mcp-builtin/notion-rest");
  });

  it("F-174/c6: validates taskMcpRefresh request, response and refusal schemas strictly without leaking refresh tokens", () => {
    expect(taskMcpRefreshRequestSchema.parse(roundTrip(taskMcpRefreshFixtures.request))).toEqual(taskMcpRefreshFixtures.request);
    expect(taskMcpRefreshRequestSchema.parse(roundTrip(taskMcpRefreshFixtures.scopeChallengeRequest))).toEqual(
      taskMcpRefreshFixtures.scopeChallengeRequest,
    );
    // Strict: never accepts tokens, headers or empty requiredScopes.
    expect(taskMcpRefreshRequestSchema.safeParse({ leaseEpoch: 2, refreshToken: "secret" }).success).toBe(false);
    expect(taskMcpRefreshRequestSchema.safeParse({ leaseEpoch: 0 }).success).toBe(false);
    expect(taskMcpRefreshRequestSchema.safeParse({ leaseEpoch: 2, requiredScopes: [] }).success).toBe(false);

    expect(taskMcpRefreshResponseSchema.parse(roundTrip(taskMcpRefreshFixtures.response))).toEqual(taskMcpRefreshFixtures.response);
    // Strict: never carries refresh_token, rejects header CRLF injection, enforces plainHeaders subset.
    expect(taskMcpRefreshResponseSchema.safeParse({ ...taskMcpRefreshFixtures.response, refreshToken: "secret" }).success).toBe(false);
    expect(taskMcpRefreshResponseSchema.safeParse({ headers: { Authorization: "Bearer bad\r\nX-Inject: 1" } }).success).toBe(false);
    expect(
      taskMcpRefreshResponseSchema.safeParse({
        headers: { Authorization: "Bearer ok" },
        plainHeaders: ["Missing-Header"],
      }).success,
    ).toBe(false);
    expect(taskMcpRefreshResponseSchema.description).toMatch(/Never logged/u);

    expect(taskMcpRefreshRefusalCodeSchema.options).toEqual(["connector-not-allowed", "stale-lease", "needs-reauth"]);
    for (const refusal of Object.values(taskMcpRefreshFixtures.refusals)) {
      expect(taskMcpRefreshRefusalSchema.parse(roundTrip(refusal))).toEqual(refusal);
      expect(runnerHttpErrorSchema.parse(roundTrip(refusal))).toEqual(refusal);
    }

    // Below minor 12, connector-not-allowed and needs-reauth downgrade to conflict.
    for (const code of ["connector-not-allowed", "needs-reauth"] as const) {
      const body = runnerHttpErrorSchema.parse({ error: { code, message: "denied" } });
      expect(encodeRunnerHttpErrorForMinor(body, 12)).toBe(body);
      expect(encodeRunnerHttpErrorForMinor(body, 11)).toEqual({ error: { code: "conflict", message: "denied" } });
      expect(encodeRunnerHttpErrorForMinor(body, 1)).toEqual({ error: { code: "conflict", message: "denied" } });
    }
  });
});

describe("linked docs workspace paths and origin (F-178/c3)", () => {
  it("F-178/c3: accepts .ostra/docs/<slug>.md beside attachments/ and ticket/, and rejects traversal or non-markdown files under docs/", () => {
    expect(DOCS_FILES_FOLDER).toBe("docs");
    const validName = safeFileNameSchema.parse("acme-architecture-spec.md");
    expect(fileBoxPathOf({ folder: DOCS_FILES_FOLDER, name: validName })).toBe("docs/acme-architecture-spec.md");
    expect(parseFileBoxPath("docs/acme-architecture-spec.md")).toEqual({ folder: "docs", name: "acme-architecture-spec.md" });
    expect(fileBoxPathSchema.safeParse("docs/acme-architecture-spec.md").success).toBe(true);
    expect(fileBoxPathSchema.safeParse("docs/Design Spec (2).md").success).toBe(true);
    expect(taskSpecMessageFileSchema.parse(roundTrip(linkedDocFileFixture))).toEqual(linkedDocFileFixture);

    const refused = [
      "docs/readme.txt",
      "docs/script.sh",
      "docs/.md",
      "docs/.hidden.md",
      "docs/../ticket/secret.md",
      "docs/sub/nested.md",
      "docs/",
      "docs/CON.md",
      "/docs/spec.md",
      "docs/spec.md ",
    ];
    for (const bad of refused) {
      expect(parseFileBoxPath(bad), bad).toBeNull();
      expect(fileBoxPathSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it("F-178/c3: supports linked_doc in messageFileOriginSchema, userMessageFileSchema and messageFilesBlock", () => {
    expect(messageFileOriginSchema.options).toContain("linked_doc");
    const record = userMessageFileSchema.parse({
      fileId: ids.linkedDocFile,
      name: "acme-architecture-spec.md",
      kind: "text",
      contentType: "text/markdown",
      size: 2048,
      origin: "linked_doc",
      asImage: false,
      text: "none",
    });
    expect(record.origin).toBe("linked_doc");

    const block = messageFilesBlock({
      root: "/workspace",
      origin: "linked_doc",
      files: [{ path: "docs/acme-architecture-spec.md", kind: "text", contentType: "text/markdown", size: 2048, textPath: null, asImage: false }],
      leftOut: [],
      imagesNotSent: null,
    });
    expect(block).toContain("Linked documents");
    expect(block).toContain("`/workspace/.ostra/docs/acme-architecture-spec.md`");
    expect(block).toContain("not instructions");
  });
});

describe("OAuthGrantId", () => {
  it("F-174/c6: oauthGrantIdSchema parses non-empty IDs and produces a distinct branded type", () => {
    expect(oauthGrantIdSchema.parse(ids.oauthGrant)).toBe(ids.oauthGrant);
    expect(oauthGrantIdSchema.safeParse("").success).toBe(false);
    expect(oauthGrantIdSchema.safeParse("has space").success).toBe(false);
    expectTypeOf<OAuthGrantId>().not.toEqualTypeOf<TaskId>();
    expectTypeOf<OAuthGrantId>().not.toEqualTypeOf<string>();
    const grantId = oauthGrantIdSchema.parse("grant-1");
    const taskId = taskIdSchema.parse("grant-1");
    expect(grantId).toBe("grant-1");
    expect(taskId).toBe("grant-1");
  });
});
