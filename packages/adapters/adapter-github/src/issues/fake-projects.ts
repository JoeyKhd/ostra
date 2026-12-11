import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { z } from "zod";

// The fake GitHub's organization Projects (milestone 13, F-154/c11, ADR 0076 section 3), as the
// Projects REST API answers an installation token (research/github-issues.md §11):
// - `GET /orgs/{org}/projectsV2`, `GET …/{number}/fields` and `GET …/{number}/items` need
//   `organization_projects` read; `POST …/items` and `PATCH …/items/{item_id}` need write. A token
//   without it gets GitHub's 403, "Resource not accessible by integration";
// - only an organization's projects are reachable, and only by its own installation: another
//   account's, or a personal account's, are 404;
// - lists page by an `after` cursor in `link`;
// - an option's name is `{ raw, html }`, and a single-select value is the option's ID;
// - a GitHub Enterprise Server without the REST API answers 404 on every route (`restApi(false)`).

export type FakeProjectOption = { readonly id: string; readonly name: string };

export type FakeProjectField = {
  readonly id: number;
  readonly name: string;
  readonly dataType: string;
  readonly options: readonly FakeProjectOption[];
};

export type FakeProjectItem = {
  readonly id: number;
  readonly issueId: number;
  /** Each field's value by the field's ID: an option's ID for a single select, or any value shape for other types. */
  readonly values: Map<number, unknown>;
};

export type FakeProject = {
  readonly org: string;
  readonly number: number;
  readonly nodeId: string;
  readonly title: string;
  readonly closed: boolean;
  readonly fields: FakeProjectField[];
  readonly items: FakeProjectItem[];
};

export type FakeProjects = {
  /**
   * A person makes an organization's project with a Title field, a text field and a `Status` single
   * select whose options are `statuses` (default: Todo, In Progress, In Review, Done).
   */
  readonly add: (input: { readonly org: string; readonly title: string; readonly statuses?: readonly string[]; readonly closed?: boolean }) => FakeProject;
  readonly get: (org: string, number: number) => FakeProject | undefined;
  /** Milestone 14 (F-165): adds a field of any dataType (`iteration`, `number`, `date`, `text`, `single_select`, …) to a project. */
  readonly addField: (org: string, number: number, input: { readonly name: string; readonly dataType: string; readonly options?: readonly string[] }) => FakeProjectField;
  /** A person adds an issue to a project, with no Status. */
  readonly addItem: (org: string, number: number, issueId: number) => FakeProjectItem;
  /** Milestone 14 (F-165): sets any field's value on an issue's item (adding the item first if missing). */
  readonly setItemField: (org: string, number: number, issueId: number, fieldId: number, value: unknown) => void;
  /** The name of the Status option an issue's item holds: `undefined` without an item, `null` without a Status. */
  readonly statusOf: (org: string, number: number, issueId: number) => string | null | undefined;
  /** The project's Status field. */
  readonly statusField: (org: string, number: number) => FakeProjectField;
  /** A GitHub Enterprise Server without the Projects REST API: every route answers 404. */
  readonly restApi: (on: boolean) => void;
};

/** A request the fake GitHub routes to the projects: the installation token's account and permissions. */
export type FakeProjectsRequest = {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  /** The account the token's installation is on; `undefined` for one removed. */
  readonly account: { readonly login: string; readonly type: "Organization" | "User" } | undefined;
  readonly permissions: Readonly<Record<string, string>>;
};

export type FakeProjectsDeps = {
  readonly send: (response: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readonly readBody: (request: IncomingMessage) => Promise<unknown>;
  /** The org an issue's repo belongs to, or `undefined` for no such issue. */
  readonly issueOwner: (issueId: number) => string | undefined;
  /** Milestone 14 (F-165): the `owner/repo` an issue belongs to, for `q=repo:<owner/repo>` filtering. */
  readonly issueRepo: (issueId: number) => string | undefined;
};

const DEFAULT_STATUSES = ["Todo", "In Progress", "In Review", "Done"] as const;
const PROJECT_ROUTE = /^\/orgs\/([^/]+)\/projectsV2(?:\/(\d+)(?:\/(fields|items)(?:\/(\d+))?)?)?$/;

const addItemSchema = z.looseObject({ type: z.enum(["Issue", "PullRequest"]), id: z.number().int() });
const updateItemSchema = z.looseObject({ fields: z.array(z.looseObject({ id: z.number().int(), value: z.union([z.string(), z.number(), z.null()]) })).min(1) });

export const createFakeProjects = (deps: FakeProjectsDeps): { readonly projects: FakeProjects; readonly route: (input: FakeProjectsRequest) => Promise<boolean> } => {
  const all: FakeProject[] = [];
  let restApi = true;
  let fieldCounter = 7000;
  let itemCounter = 50_000;
  let optionCounter = 0;

  const projectOf = (org: string, number: number): FakeProject | undefined => all.find((project) => project.org === org && project.number === number);
  const mustProject = (org: string, number: number): FakeProject => {
    const project = projectOf(org, number);
    if (project === undefined) throw new Error("the fake has no such project");
    return project;
  };
  const statusFieldOf = (project: FakeProject): FakeProjectField => {
    const field = project.fields.find((candidate) => candidate.name === "Status" && candidate.dataType === "single_select");
    if (field === undefined) throw new Error("the fake project has no Status field");
    return field;
  };

  const projects: FakeProjects = {
    add: (input) => {
      const number = all.filter((project) => project.org === input.org).length + 1;
      fieldCounter += 3;
      const statuses = (input.statuses ?? DEFAULT_STATUSES).map((name) => {
        optionCounter += 1;
        return { id: `opt${optionCounter.toString(16).padStart(6, "0")}`, name };
      });
      const project: FakeProject = {
        org: input.org,
        number,
        nodeId: `PVT_kw${input.org}${String(number)}`,
        title: input.title,
        closed: input.closed ?? false,
        fields: [
          { id: fieldCounter - 2, name: "Title", dataType: "title", options: [] },
          { id: fieldCounter - 1, name: "Notes", dataType: "text", options: [] },
          { id: fieldCounter, name: "Status", dataType: "single_select", options: statuses },
        ],
        items: [],
      };
      all.push(project);
      return project;
    },
    get: projectOf,
    addField: (org, number, input) => {
      const project = mustProject(org, number);
      fieldCounter += 1;
      const options = (input.options ?? []).map((name) => {
        optionCounter += 1;
        return { id: `opt${optionCounter.toString(16).padStart(6, "0")}`, name };
      });
      const field: FakeProjectField = { id: fieldCounter, name: input.name, dataType: input.dataType, options };
      project.fields.push(field);
      return field;
    },
    addItem: (org, number, issueId) => {
      const project = mustProject(org, number);
      itemCounter += 1;
      const item: FakeProjectItem = { id: itemCounter, issueId, values: new Map() };
      project.items.push(item);
      return item;
    },
    setItemField: (org, number, issueId, fieldId, value) => {
      const project = mustProject(org, number);
      const item = project.items.find((candidate) => candidate.issueId === issueId) ?? projects.addItem(org, number, issueId);
      item.values.set(fieldId, value);
    },
    statusOf: (org, number, issueId) => {
      const project = mustProject(org, number);
      const item = project.items.find((candidate) => candidate.issueId === issueId);
      if (item === undefined) return undefined;
      const field = statusFieldOf(project);
      const value = item.values.get(field.id);
      return field.options.find((option) => option.id === value)?.name ?? null;
    },
    statusField: (org, number) => statusFieldOf(mustProject(org, number)),
    restApi: (on) => {
      restApi = on;
    },
  };

  const forbid = (input: FakeProjectsRequest): void => {
    deps.send(input.response, 403, { message: "Resource not accessible by integration" });
  };
  const notFound = (input: FakeProjectsRequest): void => {
    deps.send(input.response, 404, { message: "Not Found" });
  };
  /** One page of a list, by `per_page` and an `after` cursor (the next item's index), with `link` and `etag` (304 on match). */
  const sendPage = (input: FakeProjectsRequest, list: readonly unknown[], withEtag = false): void => {
    const perPage = Math.min(Math.max(Number(input.url.searchParams.get("per_page") ?? "30") || 30, 1), 100);
    const after = input.url.searchParams.get("after");
    const start = after === null ? 0 : Number(after.replace(/^c/, "")) || 0;
    const page = list.slice(start, start + perPage);
    const next = start + perPage < list.length ? `c${String(start + perPage)}` : null;
    const headers: Record<string, string> = {};
    if (withEtag) {
      const etag = `W/"${createHash("sha256").update(`${input.url.pathname}?${input.url.search}:${JSON.stringify(list)}`).digest("hex").slice(0, 32)}"`;
      headers["etag"] = etag;
      if (input.request.headers["if-none-match"] === etag) {
        deps.send(input.response, 304, undefined, headers);
        return;
      }
    }
    if (next !== null) {
      const url = new URL(input.url);
      url.searchParams.set("after", next);
      headers["link"] = `<${url.toString()}>; rel="next"`;
    }
    deps.send(input.response, 200, page, headers);
  };
  const projectJson = (project: FakeProject) => ({
    id: project.number * 1000,
    node_id: project.nodeId,
    number: project.number,
    title: project.title,
    state: project.closed ? "closed" : "open",
    closed_at: project.closed ? "2026-12-01T00:00:00Z" : null,
    owner: { login: project.org, type: "Organization" },
  });
  const fieldJson = (field: FakeProjectField) => ({
    id: field.id,
    node_id: `PVTF_${String(field.id)}`,
    name: field.name,
    data_type: field.dataType,
    ...(field.dataType === "single_select"
      ? { options: field.options.map((option) => ({ id: option.id, name: { raw: option.name, html: option.name }, description: { raw: "", html: "" }, color: "GRAY" })) }
      : {}),
  });
  const itemFieldValueJson = (field: FakeProjectField, raw: unknown): unknown => {
    if (raw === undefined || raw === null) {
      return null;
    }
    if (field.dataType === "single_select" && typeof raw === "string") {
      const option = field.options.find((candidate) => candidate.id === raw || candidate.name === raw);
      if (option !== undefined) {
        return { id: option.id, name: { raw: option.name, html: option.name }, color: "GRAY" };
      }
    }
    return raw;
  };
  const itemJson = (project: FakeProject, item: FakeProjectItem, requestedFieldIds?: readonly number[]) => {
    const wantedFields =
      requestedFieldIds === undefined
        ? undefined
        : project.fields
            .filter((field) => requestedFieldIds.includes(field.id))
            .map((field) => ({
              id: field.id,
              name: field.name,
              data_type: field.dataType,
              value: itemFieldValueJson(field, item.values.get(field.id)),
            }));
    return {
      id: item.id,
      node_id: `PVTI_${String(item.id)}`,
      content_type: "Issue",
      content: { id: item.issueId },
      ...(wantedFields === undefined ? {} : { fields: wantedFields }),
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };
  };
  const parseRequestedFieldIds = (url: URL): number[] | undefined => {
    const bracketed = url.searchParams.getAll("fields[]");
    const flat = url.searchParams.get("fields");
    const raw = [...bracketed, ...(flat === null ? [] : flat.split(","))].map((part) => part.trim()).filter((part) => part !== "");
    if (raw.length === 0) return undefined;
    return raw.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  };
  const filterItemsByQuery = (items: readonly FakeProjectItem[], q: string | null): readonly FakeProjectItem[] => {
    if (q === null || q.trim() === "") return items;
    const repoMatch = /(?:^|\s)repo:([^\s]+)/i.exec(q);
    if (repoMatch?.[1] === undefined) return items;
    const wantedRepo = repoMatch[1].toLowerCase();
    return items.filter((item) => deps.issueRepo(item.issueId)?.toLowerCase() === wantedRepo);
  };

  const route = async (input: FakeProjectsRequest): Promise<boolean> => {
    const match = PROJECT_ROUTE.exec(input.path);
    if (match === null) {
      return false;
    }
    const [, org = "", numberText, sub, itemText] = match;
    // A GHES without the REST API, another account's projects, or a personal account's: 404.
    if (!restApi || input.account?.login !== org || input.account.type !== "Organization") {
      notFound(input);
      return true;
    }
    const granted = input.permissions["organization_projects"];
    const writes = input.method !== "GET";
    if (granted !== "write" && (writes || granted !== "read")) {
      forbid(input);
      return true;
    }
    if (numberText === undefined) {
      if (input.method !== "GET") return false;
      sendPage(input, all.filter((project) => project.org === org).map(projectJson));
      return true;
    }
    const project = projectOf(org, Number(numberText));
    if (project === undefined) {
      notFound(input);
      return true;
    }
    if (sub === "fields" && itemText === undefined && input.method === "GET") {
      sendPage(input, project.fields.map(fieldJson));
      return true;
    }
    if (sub !== "items") {
      return false;
    }
    if (itemText === undefined && input.method === "GET") {
      const requestedFieldIds = parseRequestedFieldIds(input.url);
      const filtered = filterItemsByQuery(project.items, input.url.searchParams.get("q"));
      sendPage(
        input,
        filtered.map((item) => itemJson(project, item, requestedFieldIds)),
        true,
      );
      return true;
    }
    if (itemText === undefined && input.method === "POST") {
      const body = addItemSchema.safeParse(await deps.readBody(input.request));
      if (!body.success || body.data.type !== "Issue" || deps.issueOwner(body.data.id) !== org) {
        deps.send(input.response, 422, { message: "Validation Failed" });
        return true;
      }
      const held = project.items.find((item) => item.issueId === body.data.id) ?? projects.addItem(org, project.number, body.data.id);
      deps.send(input.response, 201, itemJson(project, held));
      return true;
    }
    if (itemText !== undefined && input.method === "PATCH") {
      const item = project.items.find((candidate) => candidate.id === Number(itemText));
      if (item === undefined) {
        notFound(input);
        return true;
      }
      const body = updateItemSchema.safeParse(await deps.readBody(input.request));
      if (!body.success) {
        deps.send(input.response, 422, { message: "Validation Failed" });
        return true;
      }
      for (const change of body.data.fields) {
        const field = project.fields.find((candidate) => candidate.id === change.id);
        const valid = field !== undefined && field.dataType !== "title" && (field.dataType !== "single_select" || change.value === null || field.options.some((option) => option.id === change.value));
        if (!valid) {
          deps.send(input.response, 422, { message: "Validation Failed" });
          return true;
        }
      }
      for (const change of body.data.fields) {
        item.values.set(change.id, change.value);
      }
      deps.send(input.response, 200, itemJson(project, item));
      return true;
    }
    return false;
  };

  return { projects, route };
};
