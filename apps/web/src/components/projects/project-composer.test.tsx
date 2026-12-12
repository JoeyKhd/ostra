import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, routerType } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AppRouter } from "@ostra/api";
import { agentProfileIdSchema, claudeSubscriptionIdSchema, projectIdSchema, runnerIdSchema } from "@ostra/protocol";

import { TRPCProvider } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

import { ProjectComposer } from "./project-composer";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
}));

const projectId = projectIdSchema.parse("01900000-0000-7000-8000-0000000000a1");
const profileId = agentProfileIdSchema.parse("01900000-0000-7000-8000-0000000000b1");
const runnerId = runnerIdSchema.parse("01900000-0000-7000-8000-0000000000c1");
const subId = claudeSubscriptionIdSchema.parse("01900000-0000-7000-8000-0000000000d1");

describe("ProjectComposer parity with NewTaskView", () => {
  it("renders Code/Draft ticket toggle, ProfilePicker, RunOnPicker, Claude quota line, host isolation note, and Start task button", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
    const trpcClient = createTRPCClient({ router: routerType<AppRouter>(), links: [httpBatchLink({ url: "http://127.0.0.1:9/api/trpc" })] });
    const trpc = createTRPCOptionsProxy<AppRouter>({ client: trpcClient, queryClient });

    const profiles: RouterOutputs["agentProfiles"]["forStart"] = [
      {
        profileId,
        name: "Claude Code",
        role: "coding",
        builtIn: true,
        planFirst: false,
        ruleCount: 0,
        isDefault: true,
        agentName: "Claude Code",
        modelName: "Claude Opus 5.5",
        paidBy: "member-subscription",
        providerName: null,
        automationRefusal: null,
      },
    ];
    const runners: RouterOutputs["runners"]["mine"] = [
      {
        id: runnerId,
        name: "local-personal",
        kind: "personal",
        executor: "host",
        isolated: false,
        processContainment: null,
        state: "online",
        capacity: 1,
        labels: [],
        version: "0.0.0",
        os: null,
        lastSeenAt: Date.now(),
        busy: 0,
      },
    ];
    const claudeLine: RouterOutputs["newTask"]["claudeLine"] = {
      state: "ready",
      projectName: "arc-unpacker",
      pin: null,
      showPaidBy: false,
      notAllowed: [],
      starts: { kind: "now", on: subId, nearlyUsed: false, amber: false, next: null, passed: [] },
      allowed: [
        {
          id: subId,
          name: "Work Claude",
          nearer: { window: "five_hour", used: 0.52, resetAt: Date.now() + 60 * 60 * 1000 },
          limit: null,
        },
      ],
    };

    queryClient.setQueryData(trpc.agentProfiles.forStart.queryKey({ projectId, kind: "code" }), profiles);
    queryClient.setQueryData(trpc.runners.mine.queryKey(), runners);
    queryClient.setQueryData(trpc.newTask.claudeLine.queryKey({ projectId, profileId, pin: null }), claudeLine);
    queryClient.setQueryData(trpc.tasks.startCheck.queryKey({ projectId, profileId }), { kind: "open", providerName: "" });
    queryClient.setQueryData(trpc.meetings.notes.list.queryKey({ projectId, limit: 50 }), { notes: [], nextCursor: null, total: 0 });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
          <ProjectComposer projectId={projectId} projectName="arc-unpacker" repos={[]} />
        </TRPCProvider>
      </QueryClientProvider>,
    );

    expect(html).toContain('data-testid="new-task"');
    expect(html).toContain('data-testid="pick-kind"');
    expect(html).toContain("Code");
    expect(html).toContain("Draft ticket");
    expect(html).toContain("Claude Code");
    expect(html).toContain('data-testid="run-on"');
    expect(html).toContain("local-personal");
    expect(html).toContain("52%");
    expect(html).toContain('data-testid="host-help"');
    expect(html).toContain('data-action="start-task"');
    expect(html).toContain("Start task");
    expect(html).not.toContain("Start the task");
  });
});
