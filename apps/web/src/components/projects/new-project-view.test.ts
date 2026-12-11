import { connectionIdSchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { groupWord } from "@/components/boards/attach-picker";

import { attachableConnectionsOf, filterRepos, slugOf } from "./new-project-view";

describe("Create a project", () => {
  it("makes a slug of lowercase letters, digits and inner hyphens", () => {
    expect(slugOf("Payments API")).toBe("payments-api");
    expect(slugOf("--Café 2--")).toBe("cafe-2");
    expect(slugOf("")).toBe("");
  });

  it("filters the listed repos by name, ignoring case, and lists them all for an empty filter", () => {
    const repos = [{ fullName: "acme/payments-api" }, { fullName: "acme/calculator-web" }, { fullName: "acme/docs" }];
    expect(filterRepos(repos, "CALC").map((repo) => repo.fullName)).toEqual(["acme/calculator-web"]);
    expect(filterRepos(repos, "  ")).toBe(repos);
    expect(filterRepos(repos, "zzz")).toEqual([]);
  });

  it("shapes Linear, Jira and GitHub Issues connections for BoardGroups with matching group labels", () => {
    const shaped = attachableConnectionsOf([
      { id: connectionIdSchema.parse("01900000-0000-7000-8000-000000000001"), kind: "linear", name: "Acme Linear", state: "active", error: null, items: [{ externalId: "t1", key: "CALC", name: "Calculator" }] },
      { id: connectionIdSchema.parse("01900000-0000-7000-8000-000000000002"), kind: "jira", name: "Globex Jira", state: "active", error: null, items: [{ externalId: "j1", key: "OPS", name: "Ops" }] },
      { id: connectionIdSchema.parse("01900000-0000-7000-8000-000000000003"), kind: "github_issues", name: "Acme GitHub", state: "active", error: null, items: [{ externalId: "r1", key: "acme/web", name: "web" }] },
    ]);
    expect(shaped.map(groupWord)).toEqual(["teams", "projects", "repos"]);
  });
});
