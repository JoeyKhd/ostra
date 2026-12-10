// The services the end-to-end specs fake: the stub model endpoints and the fake GitHub. `stack.ts`
// starts them with its own stack. Run alone (`node e2e/fakes.ts`), they serve a stack someone else
// started, such as `docker compose up` on deploy/compose.yaml (F-076, ticket 22, `compose-e2e.sh`):
// the stack file the specs read is written as usual, and `.fakes.env` holds the fake GitHub's
// address for the server's OSTRA_GITHUB_API_URL. Both stop on SIGTERM or SIGINT.

import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import path from "node:path";

import { createFakeGitHub } from "@ostra/adapter-github/testing";
import type { FakeGitHub } from "@ostra/adapter-github/testing";
import { createFakeJira, createFakeLinear, createFakeRepoTrees, createScenarioBrain, movedSkillTree, startAnthropicStub, startFakeResendApi, startOpenAiStub } from "@ostra/adapter-sdk/testing";
import { repoFullNameSchema } from "@ostra/protocol";
import { z } from "zod";
import type { FakeJira, FakeLinear, FakeResendApi } from "@ostra/adapter-sdk/testing";

import { e2eChangesHeads, e2eFakeControlPort, e2eGitHubMember, e2eGitHubOrgB, e2eIssuesRepo, e2eModelToken, e2eOpenAiStubPort, e2eRepo, e2eSkillsRepo, e2eStubModels, e2eStubPort } from "./settings.ts";

/** `POST /github/app-events`'s body: the events the fake App subscribes to. */
const appEventsSchema = z.strictObject({ events: z.array(z.string().min(1).max(64)).max(64) });

/** `POST /github/issues`' body (milestone 13). */
const issuesControlSchema = z.strictObject({ action: z.enum(["world", "reset", "grant-issues", "grant-projects"]) });

/** What `world` made: the issues by title, with their numbers, and the Project. */
export type IssuesWorld = {
  readonly issues: readonly { readonly id: number; readonly number: number; readonly title: string; readonly labels: readonly string[]; readonly author: { readonly id: string; readonly login: string; readonly outside: boolean } }[];
  readonly project: { readonly number: number; readonly title: string };
};

/**
 * The public repo's issues as the GitHub Issues spec and the targets draw them: each labelled
 * `ostra` (the board's label filter), two opened by `octo-reader`, who has no access to the repo,
 * one with two outside comments among its four; and the organization's `Calculator roadmap` Project.
 */
const seedIssuesWorld = (github: FakeGitHub): IssuesWorld => {
  const repo = `${e2eRepo.owner}/${e2eIssuesRepo}`;
  const user = (id: number, login: string) => ({ id, login, type: "User" as const });
  const outsider = user(6_001, "octo-reader");
  const dana = user(6_002, "dana-ortiz");
  const marcus = user(6_003, "mlee-gh");
  const stranger = user(6_004, "passer-by");
  github.issues.addLabels(repo, ["bug", "enhancement", "feature", "design", "documentation", "ostra"]);
  const seeds = [
    { title: "Document the build steps for Windows", labels: ["documentation"], author: dana, association: "MEMBER" as const },
    { title: "Crash when pasting a 40-digit number", labels: ["bug"], author: marcus, association: "COLLABORATOR" as const },
    { title: "History list is hard to read in the dark theme", labels: ["design"], author: outsider, association: "NONE" as const },
    { title: "Percent key rounds 0.5 the wrong way", labels: ["bug"], author: dana, association: "MEMBER" as const },
    { title: "Scientific mode: sin, cos and tan", labels: ["feature"], author: marcus, association: "MEMBER" as const },
    {
      title: "Add a keyboard shortcut to clear the history",
      labels: ["enhancement"],
      author: outsider,
      association: "NONE" as const,
      body: "Pressing Esc twice could clear the history list, the way most desktop calculators do. Right now the only way is the trash icon, which needs the mouse.",
      comments: [
        { body: "Esc is already taken by the dialog.", author: dana, association: "MEMBER" as const },
        { body: "+1, I'd use this every day.", author: stranger, association: "NONE" as const },
        { body: "Ctrl+L, like a terminal?", author: marcus, association: "MEMBER" as const },
        { body: "Any update on this?", author: stranger, association: "NONE" as const },
      ],
    },
  ];
  const issues = seeds.map((seed) => {
    const labels = [...seed.labels, "ostra"];
    const made = github.issues.seed({ repo, ...seed, labels });
    // Outside, as the adapter reads it on a public repo: no owner's, member's or collaborator's association.
    return { id: made.id, number: made.number, title: seed.title, labels, author: { id: String(seed.author.id), login: seed.author.login, outside: seed.association === "NONE" } };
  });
  const project = github.projects.add({ org: e2eRepo.owner, title: "Calculator roadmap", statuses: ["Todo", "In progress", "In review", "Done", "Later"] });
  return { issues, project: { number: project.number, title: "Calculator roadmap" } };
};

/** A control request's JSON body; `null` when it isn't JSON. */
const readJson = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(z.instanceof(Uint8Array).parse(chunk)));
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
};

export type E2eFakes = {
  readonly github: FakeGitHub;
  /** Milestone 6 (ticket 34): the fake Linear the panel and core reach through OSTRA_LINEAR_API_URL. */
  readonly linear: FakeLinear;
  /** Milestone 11 (F-152, F-008): the fake Jira the panel and core reach through OSTRA_JIRA_API_URL. */
  readonly jira: FakeJira;
  /** Milestone 3 (ticket 45): the fake Resend API the panel and core send mail through (OSTRA_RESEND_API_URL). */
  readonly resend: FakeResendApi;
  readonly close: () => Promise<void>;
};

/** Starts the two stub model endpoints and the fake GitHub, all on loopback. */
export const startFakes = async (): Promise<E2eFakes> => {
  // A stub model endpoint in Anthropic's format, for "Add a model provider" (spec section 8).
  const stub = await startAnthropicStub({
    realKey: e2eModelToken,
    models: e2eStubModels,
    brain: createScenarioBrain({}),
    host: "127.0.0.1",
    port: e2eStubPort,
  });
  // And one in the OpenAI-compatible format, so a provider is added in each format the form offers (F-088).
  const openAiStub = await startOpenAiStub({
    realKey: e2eModelToken,
    models: e2eStubModels,
    brain: createScenarioBrain({}),
    host: "127.0.0.1",
    port: e2eOpenAiStubPort,
  });

  // Milestone 8 (F-145, ticket 31): a public repo of skills on an account no installation covers,
  // read at a commit anonymously, as an admin installs `skills-org/skills@pdf` by reference.
  const trees = createFakeRepoTrees(e2eSkillsRepo.owner);

  // A fake GitHub the panel and core talk to through OSTRA_GITHUB_API_URL (ticket 37): one org with
  // one repo, and an App whose key and webhook secret the setup spec types into the panel.
  const github = await createFakeGitHub({
    trees,
    // F-136: a second account with the App installed, waiting to be linked, and a second App another account owns.
    otherAccounts: [{ login: e2eGitHubOrgB.login, id: e2eGitHubOrgB.id, type: "Organization", installationId: e2eGitHubOrgB.installationId }],
    secondApp: { slug: "client-c-ostra", owner: { login: "client-c", id: 6_003, type: "Organization", installationId: 9 } },
    repos: [
      { id: 4_002, owner: e2eGitHubOrgB.login, name: e2eGitHubOrgB.repo, defaultBranch: "main", branches: ["main"], files: { "README.md": "# billing\n" } },
      {
        id: 4_001,
        owner: e2eRepo.owner,
        name: e2eRepo.name,
        defaultBranch: "main",
        branches: ["main"],
        files: {
          "package.json": JSON.stringify({ name: "test1", scripts: { test: "vitest run" }, packageManager: "pnpm@11.0.0" }),
          "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
          ".nvmrc": "24\n",
          "README.md": "# test1\n",
        },
        // Milestone 3's ticket 46 (F-027, F-072): a task branch's two heads against main, two commits behind.
        compares: [
          ...[e2eChangesHeads.first, e2eChangesHeads.second].map((head, i) => ({
            base: "main",
            head,
            aheadBy: i + 1,
            behindBy: 2,
            mergeBase: "b".repeat(40),
            files: [
              {
                path: "src/calc.ts",
                previousPath: "src/calculator.ts",
                status: "renamed",
                additions: 1,
                deletions: 1,
                patch: ["@@ -1,3 +1,3 @@", " export const add = (a: number, b: number): number => a + b;", '-export const name = "calculator";', '+export const name = "calc";', " export const version = 1;"].join("\n"),
              },
              { path: "assets/logo.png", status: "added", additions: 0, deletions: 0 },
              { path: "README.md", status: "modified", additions: 2, deletions: 0, patch: ["@@ -1 +1,3 @@", " # test1", "+", i === 0 ? "+A calculator." : "+A small calculator, with a name."].join("\n") },
            ],
          })),
          // A diff taller than its box: one added 300-line file.
          {
            base: "main",
            head: e2eChangesHeads.long,
            aheadBy: 1,
            behindBy: 0,
            mergeBase: "b".repeat(40),
            files: [
              {
                path: "src/table.ts",
                status: "added",
                additions: 300,
                deletions: 0,
                patch: ["@@ -0,0 +1,300 @@", ...Array.from({ length: 300 }, (_, n) => `+export const row${String(n + 1)} = ${String(n + 1)};`)].join("\n"),
              },
            ],
          },
        ],
      },
      // F-098 (ticket 39): a second repo of the same installation, for a project with several repos.
      { id: 4_003, owner: e2eRepo.owner, name: "test2", defaultBranch: "main", branches: ["main"], files: { "README.md": "# test2\n" } },
      // Milestone 13 (F-154, `33-github-issues.spec.ts`): a public repo whose issues a board takes,
      // some opened by people outside it. Its issues are added by `POST /github/issues`.
      { id: 4_004, owner: e2eRepo.owner, name: e2eIssuesRepo, defaultBranch: "main", branches: ["main"], files: { "README.md": "# calculator\n" }, visibility: "public" },
      // F-145 (ticket 31): the skills repos the trees above hold, public and private.
      { id: 4_010, owner: e2eSkillsRepo.owner, name: e2eSkillsRepo.name, defaultBranch: "main", branches: ["main"], files: {}, private: false },
      { id: 4_011, owner: e2eSkillsRepo.owner, name: "private-skills", defaultBranch: "main", branches: ["main"], files: {} },
    ],
  });

  // Milestone 6 (ticket 34): a fake Linear (team `OST`, Linear's default states), which a spec
  // reaches with the admin's API key the stack file names: it seeds tickets and reads back what
  // core wrote, as the refine draft's "Update ticket" and "Mark ready" do.
  const linear = await createFakeLinear();

  // Milestone 11 (F-152, F-008): a fake Jira, its site and gateway on loopback, a service account's
  // scoped token, and PROJ's workflow: a board's transitions, its unreachable statuses, and the
  // "not readable" answer for a token without `read:workflow:jira`.
  const jira = await createFakeJira();

  // Milestone 3 (ticket 45): a fake Resend API, whose key the email settings spec types into the panel.
  const resend = await startFakeResendApi();

  let issuesWorld: IssuesWorld | undefined;

  // F-145 (ticket 31): the fakes' control, on loopback: `POST /skills/push` moves the skills repo's
  // `main` on (`movedSkillTree`: the PDF skill changed and a file added), as a push upstream would,
  // so core's update check finds it. F-006/c4: `POST /github/app-events` sets the events the App
  // subscribes to, as an admin ticks them in its settings on GitHub (`GET /app` then lists them).
  const control: Server = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/skills/push") {
      const sha = trees.commit(repoFullNameSchema.parse(`${e2eSkillsRepo.owner}/${e2eSkillsRepo.name}`), "main", movedSkillTree);
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ sha }));
      return;
    }
    // Milestone 13 (F-154): `world` gives the public repo its labels, issues and comments (once) and
    // the organization a Project; `reset` is the App's owner dropping Issues write, its events and
    // organization Projects again, and the repo's step labels deleted, so a run on a reused stack
    // starts from the walk and the step labels' offer; `grant-issues`
    // and `grant-projects` are the App's owner asking for Issues write (and its events) or
    // organization Projects, and the installation's owner accepting: they answer the body of the
    // `installation.new_permissions_accepted` delivery GitHub then sends, for the spec to deliver.
    if (request.method === "POST" && request.url === "/github/issues") {
      void readJson(request).then((body) => {
        const parsed = issuesControlSchema.safeParse(body);
        if (!parsed.success) {
          response.writeHead(400).end();
          return;
        }
        switch (parsed.data.action) {
          case "world":
            issuesWorld ??= seedIssuesWorld(github);
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(issuesWorld));
            return;
          case "reset":
            github.revokeIssuesWrite();
            github.revokeProjectsWrite();
            // The step labels an earlier run's Create step labels made (the domain's `ostraStepLabels`).
            github.issues.removeLabels(`${e2eRepo.owner}/${e2eIssuesRepo}`, ["ostra: in progress", "ostra: in review"]);
            response.writeHead(204).end();
            return;
          case "grant-issues":
            github.requestIssuesWrite();
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ delivery: github.approvePermissions() }));
            return;
          case "grant-projects":
            github.requestProjectsWrite();
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ delivery: github.approvePermissions() }));
            return;
          default:
            parsed.data.action satisfies never;
        }
      });
      return;
    }
    if (request.method === "POST" && request.url === "/github/app-events") {
      void readJson(request).then((body) => {
        const parsed = appEventsSchema.safeParse(body);
        if (!parsed.success) {
          response.writeHead(400).end();
          return;
        }
        github.setAppEvents(parsed.data.events);
        response.writeHead(204).end();
      });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    control.once("error", reject);
    control.listen(e2eFakeControlPort, "127.0.0.1", resolve);
  });

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => { control.close(() => { resolve(); }); });
    await resend.close().catch(() => undefined);
    await jira.close().catch(() => undefined);
    await linear.close().catch(() => undefined);
    await github.close().catch(() => undefined);
    await stub.close().catch(() => undefined);
    await openAiStub.close().catch(() => undefined);
  };
  return { github, linear, jira, resend, close };
};

/**
 * The stack file the specs read (`readStack` in helpers.ts, gitignored): the database's address and
 * the fake GitHub's two Apps.
 */
export const writeStackFile = async (file: string, databaseUrl: string, github: FakeGitHub, linear: FakeLinear, jira: FakeJira, resend: FakeResendApi, dataDir: string | null = null): Promise<void> => {
  await writeFile(
    file,
    JSON.stringify({
      databaseUrl,
      // The server's data folder (its secrets key), for a seed that stores a secret; `null` for an outside stack.
      dataDir,
      linear: { apiUrl: linear.apiUrl, apiKey: linear.adminApiKey, teamId: linear.team.id, teamKey: linear.team.key },
      // Milestone 11 (F-152, F-008): the fake Jira's site, its service account's token and PROJ.
      jira: { gatewayUrl: jira.gatewayUrl, siteUrl: jira.siteUrl, siteHost: jira.siteHost, cloudId: jira.cloudId, token: jira.token, serviceAccountId: jira.serviceAccount.accountId, serviceAccountEmail: jira.serviceAccount.email, projectId: jira.project.id, projectKey: jira.project.key, projectName: jira.project.name },
      resend: { apiUrl: resend.url, apiKey: resend.apiKey },
      github: {
        appId: github.appId,
        privateKey: github.privateKey,
        webhookSecret: github.webhookSecret,
        slug: github.appSlug,
        // F-119 (ticket 47): the App's OAuth client secret, and a sign-in's code for `e2eGitHubMember`
        // that the fake trades for that account as often as it is sent, as GitHub's sign-in would give one.
        clientSecret: github.oauthClient.clientSecret,
        linkCode: github.issueUserCode(e2eGitHubMember),
      },
      githubB: {
        login: e2eGitHubOrgB.login,
        repo: e2eGitHubOrgB.repo,
        appId: github.secondApp?.appId ?? "",
        privateKey: github.secondApp?.privateKey ?? "",
        slug: github.secondApp?.appSlug ?? "",
      },
    }),
  );
};

const main = async (): Promise<void> => {
  const fakes = await startFakes();
  // An outside stack's database is its own; a spec that seeds rows needs OSTRA_E2E_DATABASE_URL.
  await writeStackFile(path.join(import.meta.dirname, ".stack.json"), process.env["OSTRA_E2E_DATABASE_URL"] ?? "", fakes.github, fakes.linear, fakes.jira, fakes.resend);
  await writeFile(path.join(import.meta.dirname, ".fakes.env"), `OSTRA_GITHUB_API_URL=${fakes.github.apiUrl}\nOSTRA_LINEAR_API_URL=${fakes.linear.apiUrl}\nOSTRA_JIRA_API_URL=${fakes.jira.gatewayUrl}\nOSTRA_RESEND_API_URL=${fakes.resend.url}\n`);
  console.log(`the fakes are up: GitHub at ${fakes.github.apiUrl}, the model stubs on ports ${String(e2eStubPort)} and ${String(e2eOpenAiStubPort)}`);
  const stop = (): void => {
    void fakes.close().then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
};

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
  await main();
}
