import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { modelNameSchema } from "@ostra/domain";
import { agentProfileIdSchema, providerIdSchema } from "@ostra/protocol";

import { t } from "@/lib/messages";

import { RoleSection } from "./agent-profile-editor";
import { ProfilePanel, ProfilesTable, RoleFilterTabs } from "./agent-profiles-view";
import { draftFromDetail, newDraft, saveInputOf } from "./editor-draft";
import { EditorPanel } from "./profile-editor-panel";
import type { ProfileDetail, ProfileRow } from "./profile-types";
import { filterProfilesByRole, narrowFacts, phoneFacts, profileDisplayName, roleLabel } from "./profile-words";
import { defaultChoices } from "./project-defaults";
import { filterProfilesForKind } from "../projects/review-settings-view";

const renderToStaticMarkup = (node: ReactElement): string => renderMarkup(node).replaceAll("&#x27;", "'");

const model = modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-sonnet-5-5" });
const providerId = providerIdSchema.parse("01900000-0000-7000-8000-0000000000c1");

const makeRow = (idSuffix: string, name: string, role: ProfileRow["role"], builtIn = false): ProfileRow => ({
  id: agentProfileIdSchema.parse(`01900000-0000-7000-8000-${idSuffix.padStart(12, "0")}`),
  name,
  role,
  adapter: "opencode",
  agentName: "OpenCode",
  builtIn,
  model: null,
  modelName: model,
  provider: { providerId, name: "Anthropic" },
  effort: "default",
  paidBy: "key",
  agentOptions: {},
  planFirst: false,
  closingTurn: false,
  runnerLabels: [],
  access: { kind: "everyone" },
  archivedAt: null,
  createdAt: 0,
  rules: [],
  skills: [],
  mcpServers: [],
  defaults: [],
  lastEdit: null,
});

const makeDetail = (role: ProfileDetail["role"], builtIn = false): ProfileDetail => ({
  ...makeRow("1", "Reviewer", role, builtIn),
  instructions: null,
  skills: [],
  mcpServers: [],
  usedBy: 0,
  createdBy: { name: "Alex", at: 0 },
  archivedBy: null,
  canEdit: true,
  effortOptions: { levels: [], runsAt: "default", adjusted: false, reasoningSource: null, customModel: false, agentTakesEffort: true },
  library: { attached: [], inherited: [] },
  memberSubscriptions: null,
});

describe("agent profile roles UI (F-184/c1)", () => {
  it("F-184/c1: AgentProfilesView renders Role filter tabs, Role badges in the table without amber, and Role in the panel", () => {
    const coding = makeRow("1", "OpenCode", "coding", true);
    const review = makeRow("2", "Security Reviewer", "review", false);
    const refine = makeRow("3", "Refine", "refine", true);
    const all = [coding, review, refine];

    const tabsHtml = renderToStaticMarkup(<RoleFilterTabs profiles={all} selected="review" loading={false} onSelect={() => undefined} />);
    expect(tabsHtml).toContain('role="tablist"');
    expect(tabsHtml).toContain(t("agentProfiles.role.all"));
    expect(tabsHtml).toContain(t("agentProfiles.role.coding"));
    expect(tabsHtml).toContain(t("agentProfiles.role.review"));
    expect(tabsHtml).toContain(t("agentProfiles.role.refine"));
    expect(tabsHtml).toMatch(/aria-selected="true"[^>]*data-tab="review"/);

    expect(filterProfilesByRole(all, "all").map((p) => p.id)).toEqual([coding.id, review.id, refine.id]);
    expect(filterProfilesByRole(all, "coding").map((p) => p.id)).toEqual([coding.id]);
    expect(filterProfilesByRole(all, "review").map((p) => p.id)).toEqual([review.id]);
    expect(filterProfilesByRole(all, "refine").map((p) => p.id)).toEqual([refine.id]);

    const tableHtml = renderToStaticMarkup(
      <ProfilesTable profiles={all} modelTextOf={() => "Claude Sonnet 5.5"} selectedId={review.id} onSelect={() => undefined} onOpen={() => undefined} />,
    );
    expect(tableHtml).toContain(t("agentProfiles.column.role"));
    expect(tableHtml).toContain('data-role="coding"');
    expect(tableHtml).toContain('data-role="review"');
    expect(tableHtml).toContain('data-role="refine"');
    expect(tableHtml).not.toContain("amber");

    const panelHtml = renderToStaticMarkup(<ProfilePanel profile={review} admin={true} modelText="Claude Sonnet 5.5" />);
    expect(panelHtml).toContain(t("agentProfiles.panel.role"));
    expect(panelHtml).toContain('data-role="review"');
    expect(panelHtml).toContain(roleLabel("review"));

    expect(narrowFacts(review)).toContain(t("agentProfiles.role.review"));
    expect(phoneFacts(review, "Claude Sonnet 5.5")).toContain(t("agentProfiles.role.review"));
  });

  it("F-184/c1: Profile editor Role selector locks built-in profiles, explains read-only review tools, and persists role", () => {
    const customCoding = renderToStaticMarkup(<RoleSection role="coding" readOnly={false} builtIn={false} onChange={() => undefined} />);
    expect(customCoding).toContain('data-testid="profile-role"');
    expect(customCoding).toContain('data-role="coding"');
    expect(customCoding).not.toContain('data-testid="profile-role-locked"');
    expect(customCoding).not.toContain('data-testid="profile-role-review-note"');

    const customReview = renderToStaticMarkup(<RoleSection role="review" readOnly={false} builtIn={false} onChange={() => undefined} />);
    expect(customReview).toContain('data-role="review"');
    expect(customReview).toContain('data-testid="profile-role-review-note"');
    expect(customReview).toContain("read-only");
    expect(customReview).toContain("submit_review");
    expect(customReview).toContain("memory");

    const builtInReview = renderToStaticMarkup(<RoleSection role="review" readOnly={false} builtIn={true} onChange={() => undefined} />);
    expect(builtInReview).toContain('data-testid="profile-role-locked"');
    expect(builtInReview).toContain(t("agentProfiles.role.builtInLocked"));
    expect(builtInReview).toContain("disabled");
    expect(builtInReview).toContain('data-testid="profile-role-review-note"');

    const readOnlyView = renderToStaticMarkup(<RoleSection role="refine" readOnly={true} builtIn={false} onChange={() => undefined} />);
    expect(readOnlyView).toContain('data-testid="profile-role-read"');
    expect(readOnlyView).toContain(t("agentProfiles.role.refine"));

    const editorPanelHtml = renderToStaticMarkup(
      <EditorPanel
        detail={makeDetail("review")}
        loading={false}
        draft={{ ...newDraft("opencode", model, providerId, "review"), name: "Reviewer" }}
        readOnly={false}
        builtIn={false}
        members={[]}
        onChange={() => undefined}
        onArchive={null}
      />,
    );
    expect(editorPanelHtml).toContain('data-testid="panel-role"');
    expect(editorPanelHtml).toContain(t("agentProfiles.role.review"));

    const roundTripped = draftFromDetail(makeDetail("refine"));
    expect(roundTripped.role).toBe("refine");
    expect(saveInputOf(roundTripped, null, () => "id").role).toBe("refine");
  });

  it("F-184/c1: ProjectDefaults and ReviewSettings filter default candidates strictly by matching role", () => {
    const coding = makeRow("1", "Coding Profile", "coding");
    const review = makeRow("2", "Review Profile", "review");
    const refine = makeRow("3", "Refine Profile", "refine");
    const all = [coding, review, refine];

    expect(defaultChoices(all, null, null, "coding").map((p) => p.name)).toEqual(["Coding Profile"]);
    expect(defaultChoices(all, null, null, "review").map((p) => p.name)).toEqual(["Review Profile"]);
    expect(defaultChoices(all, null, null, "refine").map((p) => p.name)).toEqual(["Refine Profile"]);

    expect(filterProfilesForKind(all, "review").map((p) => p.name)).toEqual(["Review Profile"]);
    expect(filterProfilesForKind(all, "refine").map((p) => p.name)).toEqual(["Refine Profile"]);
  });

  it("maps legacy built-in profile display names while keeping custom names intact", () => {
    expect(profileDisplayName({ name: "Refine", role: "refine", builtIn: true })).toBe("Ticket drafting");
    expect(profileDisplayName({ name: "Refine", builtInKind: "refine" })).toBe("Ticket drafting");
    expect(profileDisplayName({ name: "Review", role: "review", builtIn: true })).toBe("Code review");
    expect(profileDisplayName({ name: "Review", builtInKind: "review" })).toBe("Code review");
    expect(profileDisplayName({ name: "Security Reviewer", role: "review", builtIn: false })).toBe("Security Reviewer");
    expect(profileDisplayName({ name: "My Custom Refiner", role: "refine", builtIn: true })).toBe("My Custom Refiner");
    expect(profileDisplayName({ name: "Refine", role: "refine", builtIn: false })).toBe("Refine");
    expect(roleLabel("review")).toBe("Code review");
    expect(roleLabel("refine")).toBe("Ticket drafting");
  });
});
