import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { dispatchWaitSchema } from "@ostra/domain";
import { runnerIdSchema } from "@ostra/protocol";

import { waitReasonText } from "@/components/tasks/task-waiting-words";

import { AgentImagesGroup, AgentsSection } from "./runner-agents";
import type { AgentAsk, AgentsPage, AgentsSectionProps } from "./runner-agents";
import { agentHistoryText, agentLead, agentPinText } from "./runner-words";
import type { RunnerAgentView } from "./runner-words";

// Milestone 12, ticket 21 (F-018/c3): a runner's Agents section. Each state's row and its words,
// the plain line it leads with, Set up now and Try again for who may, and the version at the pin.

const now = Date.UTC(2026, 11, 9, 16, 4);
const runnerId = runnerIdSchema.parse("01900000-0000-7000-8000-0000000000b3");
const BASE = `sha256:9c41e2a07d3b5f18e6a4c2d90b7f1e35a8c6d4e2f0b9a7c5d3e1f2a4b6c8d0e9`;
const BUILT = `sha256:4be17d0${"a".repeat(57)}`;
const PACKAGES = [
  { name: "@agentclientprotocol/claude-agent-acp", version: "0.116.0" },
  { name: "@anthropic-ai/claude-agent-sdk", version: "0.3.337" },
  { name: "@agentclientprotocol/sdk", version: "2.13.2" },
];

const opencode: RunnerAgentView = { name: "opencode", displayName: "OpenCode", bundled: true, pin: null, packages: [], version: "2.3.2", state: "ready", imageDigest: null, progress: null, failure: null, declined: false };
const claude = (over: Partial<RunnerAgentView>): RunnerAgentView => ({
  name: "claude-code",
  displayName: "Claude Code",
  bundled: false,
  pin: "0.116.0",
  packages: PACKAGES,
  version: "0.116.0",
  state: "available",
  imageDigest: null,
  progress: null,
  failure: null,
  declined: false,
  ...over,
});

const image = (digest: string, base: string, name: string): AgentsPage["agentImages"][number] => ({
  id: digest.slice(-8),
  agent: "claude-code",
  agentVersion: "0.116.0",
  baseDigest: base,
  digest,
  name,
  given: digest === base,
  state: "ready",
  failure: null,
  builtAt: now - 3_600_000,
  createdAt: now - 3_700_000,
});

const page = (agents: readonly RunnerAgentView[], over: Partial<AgentsPage> = {}): AgentsPage => ({
  id: runnerId,
  // Claude Code first, as a runner may report it: the section puts the one that comes with the runner first.
  agents: [...agents, opencode],
  agentImages: [],
  executor: "docker",
  state: "online",
  minor: 11,
  ...over,
});

const render = (props: Partial<AgentsSectionProps> & Pick<AgentsSectionProps, "page">): string =>
  renderToStaticMarkup(<AgentsSection canSetUp now={now} ask={null} error={null} onSetUp={() => undefined} {...props} />).replaceAll("&#x27;", "'");

/** The page's words, tags left out. */
const textOf = (html: string): string => html.replace(/<[^>]+>/g, " ").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replace(/\s+/g, " ").trim();

/** The 1440 table's rows only (the phone's blocks repeat them). */
const tableOf = (html: string): string => html.slice(html.indexOf("<table"), html.indexOf("</table>"));

/** The buttons in the table, by what each does. */
const actionsOf = (html: string): readonly string[] => [...tableOf(html).matchAll(/data-agent-action="([^"]+)"/g)].map((match) => match[1] ?? "");

describe("a runner's Agents (F-018/c3)", () => {
  it("F-018/c3: each state's row and words: ready on its agent image, getting ready with its step, couldn't set up with the reason, not set up yet", () => {
    const ready = render({ page: page([claude({ state: "ready", imageDigest: BUILT })], { agentImages: [image(BUILT, BASE, "ostra-agent-claude-code:0.116.0-9c41e2a07d3b")] }) });
    expect(textOf(ready)).toContain("Ready for OpenCode and Claude Code.");
    expect(tableOf(ready)).toMatch(/data-agent-state="ready"/);
    expect(textOf(tableOf(ready))).toContain("OpenCode 2.3.2 Ready comes with the runner");
    expect(textOf(tableOf(ready))).toContain("Claude Code 0.116.0 Ready agent image sha256:4be17d0…");
    expect(textOf(ready)).toContain("Downloaded under Anthropic's terms, not shipped with ostra. Terms");
    expect(ready).toContain('href="https://code.claude.com/docs/en/legal-and-compliance"');
    expect(actionsOf(ready)).toEqual([]);

    const preparing = render({ page: page([claude({ state: "preparing", progress: { step: 4, of: 6, label: "installing Claude Code" } })]) });
    expect(textOf(preparing)).toContain("Ready for OpenCode. Getting Claude Code ready: step 4 of 6.");
    expect(textOf(tableOf(preparing))).toContain("Claude Code 0.116.0 Getting ready building…");
    expect(textOf(preparing)).toContain("Step 4 of 6: installing Claude Code");
    expect(actionsOf(preparing)).toEqual([]);

    const failed = render({ page: page([claude({ state: "failed", failure: { reason: "build", detail: "npm exited with code 1." } })]) });
    expect(textOf(failed)).toContain("Ready for OpenCode. Claude Code couldn't be set up.");
    expect(failed).toContain('data-tone="failed"');
    expect(textOf(tableOf(failed))).toContain("Claude Code 0.116.0 Couldn't set up no image yet Try again");
    expect(textOf(failed)).toContain("Building its image failed: npm exited with code 1.");
    expect(actionsOf(failed)).toEqual(["try-again"]);

    const available = render({ page: page([claude({ state: "available" })]) });
    expect(textOf(available)).toContain("Ready for OpenCode. Claude Code isn't set up here yet.");
    expect(textOf(tableOf(available))).toContain("Claude Code 0.116.0 Not set up yet no image yet Set up now");
    expect(actionsOf(available)).toEqual(["set-up"]);
  });

  it("F-018/c3: each failure reason in words, and no Try again when the runner can't set the agent up", () => {
    const reasons = [
      ["checksum", "", "The download didn't pass its integrity check, so it wasn't used."],
      ["install", "the npm registry didn't answer", "The download failed: the npm registry didn't answer"],
      ["registry", "unauthorized", "Couldn't save its image to the registry: unauthorized"],
    ] as const;
    for (const [reason, detail, words] of reasons) {
      const html = render({ page: page([claude({ state: "failed", failure: { reason, detail } })]) });
      expect(textOf(html)).toContain(words);
      expect(actionsOf(html)).toEqual(["try-again"]);
    }
    const unsupported = render({ page: page([claude({ state: "failed", failure: { reason: "unsupported", detail: "managed policy" } })]) });
    expect(textOf(unsupported)).toContain("Claude Code can't be set up on this runner.");
    expect(textOf(unsupported)).toContain("This runner can't set up Claude Code: its settings or the machine's policy don't allow it.");
    expect(actionsOf(unsupported)).toEqual([]);
    // A runner that turned a task away rather than set the agent up waits to be asked.
    const declined = render({ page: page([claude({ state: "available", declined: true })]) });
    expect(textOf(declined)).toContain("This runner sets agents up only when someone asks.");
    expect(actionsOf(declined)).toEqual(["set-up"]);
  });

  it("F-018/c3: given by the install, a host's folder, and an older runner that runs OpenCode only", () => {
    const given = render({ page: page([claude({ state: "ready", imageDigest: BUILT })], { agentImages: [image(BUILT, BUILT, "ostra-agent-claude-code:0.116.0-4be17d0aaaaa")] }) });
    expect(textOf(tableOf(given))).toContain("Ready given by the install sha256:4be17d0…");

    const host = render({ page: page([claude({ state: "ready" })], { executor: "host" }) });
    expect(textOf(tableOf(host))).toContain("Folder");
    expect(textOf(tableOf(host))).toContain("Claude Code 0.116.0 Ready <data>/agents/claude-code/0.116.0");
    expect(textOf(host)).toContain("Downloaded under Anthropic's terms, into this runner's data folder. Terms");
    expect(textOf(tableOf(render({ page: page([claude({ state: "preparing", progress: { step: 2, of: 3, label: "checking the download" } })], { executor: "host" }) })))).toContain("Getting ready installing…");

    const older = render({ page: { ...page([]), agents: [], minor: 10 } });
    expect(textOf(older)).toBe("Agents This runner's version runs OpenCode only. Update it to run Claude Code too. How to update");
    // A current runner that hasn't reported its agents yet shows no section.
    expect(render({ page: { ...page([]), agents: [], minor: 11 } })).toBe("");
  });

  it("F-018/c3: Set up now and Try again are for an admin or the runner's own member; offline they wait, and an ask reads Setting up…", () => {
    const failed = page([claude({ state: "failed", failure: { reason: "build", detail: "npm exited with code 1." } })]);
    expect(actionsOf(render({ page: failed }))).toEqual(["try-again"]);
    // Another member sees the agents, not the buttons.
    expect(actionsOf(render({ page: failed, canSetUp: false }))).toEqual([]);
    expect(textOf(render({ page: failed, canSetUp: false }))).not.toContain("Try again");

    const offline = render({ page: { ...page([claude({ state: "available" })]), state: "offline" } });
    expect(tableOf(offline)).toMatch(/data-testid="agent-offline"[^>]*><button[^>]*disabled=""[^>]*data-agent-action="set-up"/);

    const ask: AgentAsk = { agent: "claude-code", state: "available", at: now - 5_000 };
    const asked = render({ page: page([claude({ state: "available" })]), ask });
    expect(textOf(tableOf(asked))).toContain("Setting up…");
    expect(tableOf(asked)).toMatch(/<button[^>]*disabled=""[^>]*data-agent-action="set-up"/);
    // Once the runner reports it another way, or 30 s pass, the ask is over.
    expect(textOf(tableOf(render({ page: page([claude({ state: "available" })]), ask: { ...ask, at: now - 31_000 } })))).toContain("Set up now");
    expect(textOf(tableOf(render({ page: page([claude({ state: "preparing" })]), ask })))).not.toContain("Setting up…");

    const refused = render({ page: page([claude({ state: "available" })]), error: { agent: "claude-code", text: "This runner runs OpenCode only: upgrade it to run other agents." } });
    expect(tableOf(refused)).toContain('<p role="alert" class="text-[12.5px] leading-[22px] text-red">This runner runs OpenCode only: upgrade it to run other agents.</p>');
  });

  it("F-018/c3: the version is the one at the pin, its packages in the tooltip; an older install shows the pin after it", () => {
    const html = render({ page: page([claude({ state: "ready" })]) });
    expect(tableOf(html)).toContain('data-pin="claude-agent-acp 0.116.0 · claude-agent-sdk 0.3.337 · sdk 2.13.2"');
    expect(agentPinText(PACKAGES)).toBe("claude-agent-acp 0.116.0 · claude-agent-sdk 0.3.337 · sdk 2.13.2");
    expect(textOf(tableOf(render({ page: page([claude({ state: "ready", version: "0.115.0" })]) })))).toContain("Claude Code 0.115.0 → 0.116.0 Ready");
    // OpenCode comes with the runner: no pin, no tooltip.
    expect(tableOf(html)).not.toContain('data-pin=""');
  });

  it("F-018/c3: the phone gives each agent a block, its button full width", () => {
    const html = render({ page: page([claude({ state: "failed", failure: { reason: "build", detail: "npm exited with code 1." } })]) });
    const blocks = html.slice(html.indexOf("<ul"), html.indexOf("</ul>"));
    expect(blocks).toContain('data-agent-block="opencode"');
    expect(blocks).toMatch(/<button[^>]*class="[^"]*h-11 w-full[^"]*"[^>]*data-agent-action="try-again"/);
    expect(textOf(blocks)).toContain("Claude Code 0.116.0 Couldn't set up Building its image failed: npm exited with code 1. no image yet Try again Downloaded under Anthropic's terms");
  });

  it("F-018/c3: the panel's Agent images, and History names the agent from its audit entry", () => {
    const docker = textOf(renderToStaticMarkup(<AgentImagesGroup page={{ executor: "docker", agents: [claude({ state: "ready", imageDigest: BUILT }), opencode], agentImages: [image(BUILT, BASE, "ostra-agent-claude-code:0.116.0-9c41e2a07d3b")] }} />));
    expect(docker).toBe("Agent images Base sha256:9c41e2a… Built here 1 image");
    expect(textOf(renderToStaticMarkup(<AgentImagesGroup page={{ executor: "docker", agents: [claude({ state: "preparing" }), opencode], agentImages: [] }} />))).toBe("Agent images Base — Built here none yet");
    expect(textOf(renderToStaticMarkup(<AgentImagesGroup page={{ executor: "host", agents: [claude({ state: "ready" }), opencode], agentImages: [] }} />))).toBe("Agents Agents folder <data>/agents");
    // OpenCode alone comes with the runner: nothing to show.
    expect(renderToStaticMarkup(<AgentImagesGroup page={{ executor: "docker", agents: [opencode], agentImages: [] }} />)).toBe("");

    expect(agentHistoryText("agent.prepared", { name: "claude-code", displayName: "Claude Code", version: "0.116.0", reason: null })).toBe("Claude Code 0.116.0 ready");
    expect(agentHistoryText("agent.prepare_failed", { name: "claude-code", displayName: "Claude Code", version: "0.116.0", reason: "build" })).toBe("Claude Code 0.116.0 couldn't be set up: building its image failed");
    expect(agentHistoryText("agent.prepare_failed", null)).toBe("An agent couldn't be set up");
  });

  it("F-018/c3: the lead line names every agent that's ready, and the task's wait lines say what the runner is doing", () => {
    expect(agentLead([opencode, claude({ state: "ready" })])).toEqual({ text: "Ready for OpenCode and Claude Code.", tone: "ready" });
    expect(agentLead([opencode, claude({ state: "preparing" })])).toEqual({ text: "Ready for OpenCode. Getting Claude Code ready.", tone: "preparing" });
    const context = { project: "calculator", poolNames: ["build-fleet"], poolName: () => "build-fleet", personal: null };
    expect(waitReasonText(dispatchWaitSchema.parse({ code: "agent-preparing", agent: "Claude Code" }), context)).toBe("Getting Claude Code ready on a runner of build-fleet.");
    expect(waitReasonText(dispatchWaitSchema.parse({ code: "agent-missing", agent: "Claude Code" }), context)).toBe("No runner of build-fleet can run Claude Code.");
  });
});
