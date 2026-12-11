import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { AppRouter } from "@ostra/api";
import { builtInTicketTemplate, ticketTemplateVocabulary } from "@ostra/domain/ticket-template";
import {
  agentProfileIdSchema,
  memberIdSchema,
  modelIdSchema,
  organizationIdSchema,
  projectIdSchema,
  repoIdSchema,
  userIdSchema,
} from "@ostra/protocol";

import { WhatHappensNext } from "@/components/tasks/new-task-view";
import { TRPCProvider } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { ReviewSettingsView } from "./review-settings-view";
import { TicketTemplateView } from "./ticket-template-view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/projects/01900000-0000-7000-8000-000000000010/settings/review",
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

const projectId = projectIdSchema.parse("01900000-0000-7000-8000-000000000010");
const organizationId = organizationIdSchema.parse("01900000-0000-7000-8000-000000000011");
const memberId = memberIdSchema.parse("01900000-0000-7000-8000-000000000012");
const userId = userIdSchema.parse("01900000-0000-7000-8000-000000000014");
const repoId = repoIdSchema.parse("01900000-0000-7000-8000-000000000013");
const reviewProfileId = agentProfileIdSchema.parse("01900000-0000-7000-8000-000000000021");
const refineProfileId = agentProfileIdSchema.parse("01900000-0000-7000-8000-000000000022");
const modelId = modelIdSchema.parse("01900000-0000-7000-8000-000000000031");

const renderWithTrpc = (
  node: ReactElement,
  seed: (queryClient: QueryClient, trpc: ReturnType<typeof createTRPCOptionsProxy<AppRouter>>) => void,
): string => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  const trpcClient = createTRPCClient({
    router: routerType<AppRouter>(),
    links: [httpBatchLink({ url: "http://127.0.0.1:9/api/trpc" })],
  });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });
  seed(queryClient, trpc);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        {node}
      </TRPCProvider>
    </QueryClientProvider>,
  ).replaceAll("&#x27;", "'");
};

const baseProject: RouterOutputs["projects"]["get"] = {
  id: projectId,
  name: "Calculator",
  slug: "calculator",
  access: "open",
  role: "admin",
  environmentStatus: "saved",
  pools: [],
  defaultCodeProfile: null,
  defaultProfiles: {
    code: null,
    review: {
      id: reviewProfileId,
      name: "Review",
      role: "review",
      adapter: "opencode",
      agentName: "OpenCode",
      model: { id: modelId, name: "Claude Sonnet 5.5", imageInput: "yes" },
      builtInKind: "review",
      mcpServers: [],
    },
    refine: {
      id: refineProfileId,
      name: "Refine",
      role: "refine",
      adapter: "opencode",
      agentName: "OpenCode",
      model: { id: modelId, name: "Claude Sonnet 5.5", imageInput: "yes" },
      builtInKind: "refine",
      mcpServers: [],
    },
  },
  repoSkills: true,
  promptTicketBoardId: null,
  promptTicketBoard: null,
  needsYouCount: 0,
  runningCount: 0,
  activeCount: 0,
  inboxCount: 0,
  createdAt: 0,
  repos: [
    {
      repoId,
      fullName: "acme/calculator",
      defaultBranch: "main",
      private: true,
      checkedAt: null,
      defaultBranchProtected: { result: "unknown" },
      signedCommitsRequired: { result: "unknown" },
      installation: null,
    },
  ],
};

const baseMe: RouterOutputs["me"]["get"] = {
  userId,
  memberId,
  name: "Alex",
  username: "alex",
  email: "alex@acme.dev",
  instanceAdmin: false,
  passwordChange: "none",
  theme: "light",
  organization: {
    id: organizationId,
    name: "Acme",
    slug: "acme",
    role: "admin",
  },
  noMembership: null,
};

describe("plain-language ticket drafting UX & settings IA (Milestone 4C)", () => {
  it("ReviewSettingsView renders review profile only and omits kind=refine", () => {
    const html = renderWithTrpc(<ReviewSettingsView projectId={projectId} />, (queryClient, trpc) => {
      queryClient.setQueryData(trpc.projects.get.queryKey({ projectId }), baseProject);
      queryClient.setQueryData(trpc.me.get.queryKey(), baseMe);
      queryClient.setQueryData(trpc.tasks.needsApproval.queryKey({ projectId }), {
        tasks: [],
        outsideApproval: { projectId, on: true, changedByName: null },
      });
      queryClient.setQueryData(trpc.projects.reviewSettings.queryKey({ projectId }), {
        aiReview: true,
        canChange: true,
        reviewProfile: baseProject.defaultProfiles.review,
        refineProfile: baseProject.defaultProfiles.refine,
        reviewProfiles: [
          {
            profileId: reviewProfileId,
            name: "Review",
            builtIn: true,
            agentName: "OpenCode",
            modelName: "Claude Sonnet 5.5",
            isDefault: true,
          },
        ],
        limits: { ciRounds: 2, reviewRounds: 2, automaticTurns: 4 },
        repos: [{ repoId, fullName: "acme/calculator", ci: null }],
        codeHost: { ciResults: true, reviewComments: true },
      });
      queryClient.setQueryData(
        trpc.agentProfiles.forStart.queryKey({ projectId, kind: "review", role: "review" }),
        [
          {
            profileId: reviewProfileId,
            name: "Review",
            role: "review",
            builtIn: true,
            planFirst: false,
            ruleCount: 0,
            isDefault: true,
            agentName: "OpenCode",
            modelName: "Claude Sonnet 5.5",
            paidBy: "key",
            providerName: "Anthropic",
            automationRefusal: null,
          },
        ],
      );
    });

    expect(html).toContain('data-profile-kind="review"');
    expect(html).not.toContain('data-profile-kind="refine"');
    expect(html).toContain("Review profile");
    expect(html).toContain("Code review");
    expect(html).toContain("Read-only: fetches the code to review pull requests and never pushes. Manual AI reviews use this profile too.");
  });

  it("TicketTemplateView renders Ticket drafting profile picker (kind=refine)", () => {
    const html = renderWithTrpc(<TicketTemplateView projectId={projectId} tickets={[]} />, (queryClient, trpc) => {
      queryClient.setQueryData(trpc.projects.get.queryKey({ projectId }), baseProject);
      queryClient.setQueryData(trpc.projects.getTicketTemplate.queryKey({ projectId }), {
        saved: null,
        builtIn: true,
        builtInTemplate: builtInTicketTemplate,
        vocabulary: Object.fromEntries(
          Object.entries(ticketTemplateVocabulary).map(([scope, words]) => [
            scope,
            { placeholders: [...words.placeholders], sections: [...words.sections] },
          ]),
        ),
        maxChars: 20_000,
      });
      queryClient.setQueryData(
        trpc.agentProfiles.forStart.queryKey({ projectId, kind: "refine", role: "refine" }),
        [
          {
            profileId: refineProfileId,
            name: "Refine",
            role: "refine",
            builtIn: true,
            planFirst: false,
            ruleCount: 0,
            isDefault: true,
            agentName: "OpenCode",
            modelName: "Claude Sonnet 5.5",
            paidBy: "key",
            providerName: "Anthropic",
            automationRefusal: null,
          },
        ],
      );
    });

    expect(html).toContain('data-profile-kind="refine"');
    expect(html).toContain("Ticket drafting profile");
    expect(html).toContain("Ticket drafting");
    expect(html).toContain("Runs read-only when drafting or fleshing out tickets from prompts, the Inbox, or meetings.");
  });

  it("NewTaskView WhatHappensNext adapts copy for kind=refine vs kind=code", () => {
    const projectSummary: RouterOutputs["projects"]["list"][number] = {
      id: projectId,
      name: "Calculator",
      slug: "calculator",
      access: "open",
      repos: [
        {
          repoId,
          fullName: "acme/calculator",
          defaultBranch: "main",
        },
      ],
      needsYouCount: 0,
      runningCount: 0,
      activeCount: 0,
      inboxCount: 0,
      createdAt: 0,
    };

    const refineHtml = renderToStaticMarkup(
      <WhatHappensNext
        project={projectSummary}
        kind="refine"
        agentName="OpenCode"
        runner={null}
        slug="scope-feature"
        files={[]}
        ticketBoard={null}
        claudeLine={null}
      />,
    ).replaceAll("&#x27;", "'");
    expect(refineHtml).toContain("OpenCode");
    expect(refineHtml).toContain("acme/calculator");
    expect(refineHtml).toContain("read-only (pushes nothing and opens no pull request)");
    expect(refineHtml).toContain("hands in a structured ticket draft with acceptance criteria");
    expect(refineHtml).not.toContain("works on its own branch");
    expect(refineHtml).not.toContain("opens a pull request.");

    const codeHtml = renderToStaticMarkup(
      <WhatHappensNext
        project={projectSummary}
        kind="code"
        agentName="OpenCode"
        runner={null}
        slug="scope-feature"
        files={[]}
        ticketBoard={null}
        claudeLine={null}
      />,
    ).replaceAll("&#x27;", "'");
    expect(codeHtml).toContain("works on its own branch");
    expect(codeHtml).toContain("opens a pull request.");
  });
});
