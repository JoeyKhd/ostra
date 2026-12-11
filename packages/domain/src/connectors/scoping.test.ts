import { libraryItemIdSchema, projectIdSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { auditActions, connectorAuditActions, isAuditAction } from "../audit/actions.ts";
import {
  connectorAllowedInProject,
  connectorAllowsWriteTools,
  connectorOmitReason,
  effectiveConnectorReadOnly,
  filterConnectorsForProject,
  isConnectorRunnable,
  projectsLosingConnectorAccess,
} from "./scoping.ts";

const projectAcme = projectIdSchema.parse("proj-acme");
const projectGlobex = projectIdSchema.parse("proj-globex");
const projectInternal = projectIdSchema.parse("proj-internal");

describe("ADR 0065 connector project scoping and health gating (F-175, F-176/c4, F-179)", () => {
  it("F-175/c1: scopes connectors to all projects or selected client projects, failing closed on empty selections and cross-client access", () => {
    const orgWide = { projectScope: "all" as const, projectIds: [] };
    const acmeOnly = { projectScope: "selected" as const, projectIds: [projectAcme] };
    const emptySelected = { projectScope: "selected" as const, projectIds: [] };

    expect(connectorAllowedInProject(orgWide, projectAcme)).toBe(true);
    expect(connectorAllowedInProject(orgWide, projectGlobex)).toBe(true);
    expect(connectorAllowedInProject(acmeOnly, projectAcme)).toBe(true);
    expect(connectorAllowedInProject(acmeOnly, projectGlobex)).toBe(false);
    expect(connectorAllowedInProject(emptySelected, projectAcme)).toBe(false);

    // Scope narrowing identifies exact projects whose boxes must be released.
    const allOrg = [projectAcme, projectGlobex, projectInternal];
    expect(projectsLosingConnectorAccess(orgWide, acmeOnly, allOrg)).toEqual([projectGlobex, projectInternal]);
    expect(
      projectsLosingConnectorAccess(
        { projectScope: "selected", projectIds: [projectAcme, projectGlobex] },
        acmeOnly,
        allOrg,
      ),
    ).toEqual([projectGlobex]);
    expect(projectsLosingConnectorAccess(acmeOnly, orgWide, allOrg)).toEqual([]);
  });

  it("F-175/c1 & F-179/c3: omits disallowed, needs_reauth and disconnected connectors non-blockingly and enforces librarySourceRule on tools_changed", () => {
    const items = [
      { id: libraryItemIdSchema.parse("c-acme"), name: "notion-acme", projectScope: "selected" as const, projectIds: [projectAcme], healthState: "active" as const },
      { id: libraryItemIdSchema.parse("c-globex"), name: "notion-globex", projectScope: "selected" as const, projectIds: [projectGlobex], healthState: "active" as const },
      { id: libraryItemIdSchema.parse("c-reauth"), name: "docs-reauth", projectScope: "all" as const, projectIds: [], healthState: "needs_reauth" as const },
      { id: libraryItemIdSchema.parse("c-disc"), name: "linear-disc", projectScope: "all" as const, projectIds: [], healthState: "disconnected" as const },
      { id: libraryItemIdSchema.parse("c-changed"), name: "sentry-changed", projectScope: "all" as const, projectIds: [], healthState: "tools_changed" as const },
    ];

    // Under `any` (default): `tools_changed` warns but keeps running; `needs_reauth`, `disconnected` and Client B are omitted.
    const underAny = filterConnectorsForProject(items, projectAcme, "any");
    expect(underAny.allowed.map((i) => i.name)).toEqual(["notion-acme", "sentry-changed"]);
    expect(underAny.warned.map((i) => i.name)).toEqual(["sentry-changed"]);
    expect(underAny.omitted.map((o) => [o.item.name, o.reason])).toEqual([
      ["notion-globex", "project-not-allowed"],
      ["docs-reauth", "needs-reauth"],
      ["linear-disc", "disconnected"],
    ]);

    // Under `listed`: `tools_changed` is held out of new dispatches until an admin accepts (Q407).
    const underListed = filterConnectorsForProject(items, projectAcme, "listed");
    expect(underListed.allowed.map((i) => i.name)).toEqual(["notion-acme"]);
    expect(underListed.warned).toEqual([]);
    expect(underListed.omitted.map((o) => [o.item.name, o.reason])).toEqual([
      ["notion-globex", "project-not-allowed"],
      ["docs-reauth", "needs-reauth"],
      ["linear-disc", "disconnected"],
      ["sentry-changed", "tools-changed-held"],
    ]);

    // Project scope check takes precedence over health state so cross-client isolation never leaks health info.
    expect(
      connectorOmitReason(
        { projectScope: "selected", projectIds: [projectGlobex], healthState: "needs_reauth" },
        projectAcme,
        "any",
      ),
    ).toBe("project-not-allowed");

    expect(isConnectorRunnable({ healthState: "active" }, "any")).toBe(true);
    expect(isConnectorRunnable({ healthState: "active" }, "listed")).toBe(true);
    expect(isConnectorRunnable({ healthState: "needs_reauth" }, "any")).toBe(false);
    expect(isConnectorRunnable({ healthState: "disconnected" }, "any")).toBe(false);
    expect(isConnectorRunnable({ healthState: "tools_changed" }, "any")).toBe(true);
    expect(isConnectorRunnable({ healthState: "tools_changed" }, "listed")).toBe(false);
  });

  it("F-176/c4: defaults Notion and Google Docs to read-only, gates writes on explicit writeEnabled opt-in, and keeps plan/refine/review read-only", () => {
    const notionReadOnly = { gallerySlug: "notion", readOnly: true, writeEnabled: false };
    const notionWriteOptIn = { gallerySlug: "notion", readOnly: false, writeEnabled: true };
    const docsReadOnly = { gallerySlug: "google-docs", readOnly: true, writeEnabled: false };
    const docsWriteOptIn = { gallerySlug: "google-docs", readOnly: false, writeEnabled: true };

    expect(connectorAllowsWriteTools(notionReadOnly, "work")).toBe(false);
    expect(effectiveConnectorReadOnly(notionReadOnly, "work")).toBe(true);

    expect(connectorAllowsWriteTools(notionWriteOptIn, "work")).toBe(true);
    expect(effectiveConnectorReadOnly(notionWriteOptIn, "work")).toBe(false);
    expect(connectorAllowsWriteTools(notionWriteOptIn, "plan")).toBe(false);
    expect(effectiveConnectorReadOnly(notionWriteOptIn, "plan")).toBe(true);
    expect(connectorAllowsWriteTools(notionWriteOptIn, "refine")).toBe(false);
    expect(connectorAllowsWriteTools(notionWriteOptIn, "review")).toBe(false);

    expect(connectorAllowsWriteTools(docsReadOnly, "work")).toBe(false);
    expect(connectorAllowsWriteTools(docsWriteOptIn, "work")).toBe(true);
    expect(connectorAllowsWriteTools(docsWriteOptIn, "plan")).toBe(false);
  });

  it("registers all milestone 16 connector audit actions on existing AuditEntityKinds", () => {
    const expectedActions = [
      "library.connector_connected",
      "library.connector_oauth_granted",
      "library.connector_refresh_failed",
      "library.connector_scope_needed",
      "library.connector_scope_changed",
      "library.connector_write_changed",
      "library.connector_tools_changed",
      "library.connector_tools_accepted",
      "library.connector_tools_dismissed",
      "library.connector_credentials_refused",
      "library.connector_disconnected",
    ] as const;
    for (const action of expectedActions) {
      expect(isAuditAction(action), action).toBe(true);
      expect(auditActions[action]).toBe("library-item");
    }
    expect(Object.values(connectorAuditActions).sort()).toEqual([...expectedActions].sort());
  });
});
