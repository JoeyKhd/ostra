import path from "node:path";

import { conversationText, stubMarker } from "@ostra/adapter-sdk/testing";
import type { NormalizedMessage, Scenario, StubReply, StubRequest } from "@ostra/adapter-sdk/testing";

// The scripts the stub model plays for the real Claude Code at its pins (ticket 05, F-018/c2), in
// Claude Code 2.1.337's own tool names: `Read`, `Edit` and `Write` take an absolute path, which
// the scripts make from the working directory Claude Code names in its system prompt; `Bash` runs
// in Git Bash on Windows, so a command here is `node -e`; and a deferred tool (the task list's,
// an MCP server's) is loaded with `ToolSearch` before it's called. Tests only.

/** A pause of `ms` in Claude Code's shell. */
export const sleepCommand = (ms: number): string => `node -e "setTimeout(()=>{},${String(ms)})"`;

/** The working directory Claude Code names in its environment's words: in its system prompt, or in a reminder. */
const workspaceOf = (request: StubRequest): string => /Primary working directory: ([^\n]+)/.exec(conversationText(request.messages))?.[1]?.trim() ?? "";

/** A path in the working directory, as Claude Code's file tools take it: absolute. */
const inWorkspace = (request: StubRequest, relative: string): string => path.join(workspaceOf(request), ...relative.split("/"));

/** The tool results since the marked prompt, in order. */
const resultsSince = (since: readonly NormalizedMessage[]): readonly NormalizedMessage[] => since.filter((message) => message.role === "tool");

/** A tool result's own words, without the reminders Claude Code appends to it. */
const resultText = (message: NormalizedMessage | undefined): string => (message?.text ?? "").split("<system-reminder>")[0]?.trim() ?? "";

/** Loads deferred tools by name, as Claude Code's model does before it calls one. */
const loadTools = (names: readonly string[]): StubReply => ({ toolCalls: [{ name: "ToolSearch", arguments: { query: `select:${names.join(",")}` } }] });

/** Whether the request's newest word on plan mode says it's on: Claude Code's reminders say when it's entered and left. */
const inPlanMode = (request: StubRequest): boolean => {
  const text = conversationText(request.messages);
  const entered = Math.max(text.lastIndexOf("Plan mode is active"), text.lastIndexOf("plan mode is active"));
  const left = Math.max(text.lastIndexOf("exited plan mode"), text.lastIndexOf("Exited plan mode"));
  return entered > left;
};

/** An MCP tool's name in Claude Code: `mcp__<server>__<tool>`. */
export const mcpToolName = (server: string, tool: string): string => `mcp__${server}__${tool}`;

/** A question Claude Code's `AskUserQuestion` asks: one select of colours. */
const COLOUR_QUESTION = {
  questions: [
    {
      question: "Which colour should the button be?",
      header: "Colour",
      options: [
        { label: "Red", description: "A red button" },
        { label: "Blue", description: "A blue button" },
      ],
      multiSelect: false,
    },
  ],
};

export const claudeCodeScenarios: Readonly<Record<string, Scenario>> = {
  hello: ({ step }) => (step === 0 ? { text: "hello from the stub" } : undefined),

  /** A model that never answers: the turn runs until it's cancelled. */
  long: ({ step }) => (step === 0 ? { text: "never sent", delayMs: 120_000, keepalive: false } : undefined),

  /** A read, an edit, a shell command, a read that fails, then text. */
  tools: ({ step, request }) => {
    switch (step) {
      case 0:
        return { toolCalls: [{ name: "Read", arguments: { file_path: inWorkspace(request, "README.md") } }] };
      case 1:
        return { toolCalls: [{ name: "Edit", arguments: { file_path: inWorkspace(request, "README.md"), old_string: "hello", new_string: "hello, tools" } }] };
      case 2:
        return { toolCalls: [{ name: "Bash", arguments: { command: `node -e "console.log('shell-ok')"`, description: "Say ok" } }] };
      case 3:
        return { toolCalls: [{ name: "Read", arguments: { file_path: inWorkspace(request, "no-such-file.txt") } }] };
      case 4:
        return { text: "done with the tools" };
      default:
        return undefined;
    }
  },

  /** The task list: loaded, a task made, then started. */
  todo: ({ step }) => {
    switch (step) {
      case 0:
        return loadTools(["TaskCreate", "TaskUpdate"]);
      case 1:
        return { toolCalls: [{ name: "TaskCreate", arguments: { subject: "Read the README", description: "Read it through" } }] };
      case 2:
        return { toolCalls: [{ name: "TaskUpdate", arguments: { taskId: "1", status: "in_progress" } }] };
      case 3:
        return { text: "planned" };
      default:
        return undefined;
    }
  },

  /** A long shell step a steer lands in; the next call says whether the steer reached it. */
  steer: ({ step, since }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "Bash", arguments: { command: sleepCommand(4000), description: "Wait a while" } }] };
    }
    return step === 1 ? { text: conversationText(since).includes("STEER-TOKEN") ? "steer seen mid-turn" : "no steer seen" } : undefined;
  },

  /** Writes the path given, and says so; or says the write was refused. */
  "ask-path": ({ step, args, request, lastToolResults }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "Write", arguments: { file_path: inWorkspace(request, args), content: "written\n" } }] };
    }
    return step === 1 ? { text: lastToolResults[0]?.isError === true ? `write=refused ${args}` : `Wrote ${args}.` } : undefined;
  },

  /** Runs the command given, and says so; or says it was refused. */
  "ask-command": ({ step, args, lastToolResults }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "Bash", arguments: { command: args, description: "Run the command" } }] };
    }
    return step === 1 ? { text: lastToolResults[0]?.isError === true ? `refused ${args}` : `Ran ${args}.` } : undefined;
  },

  /** Two writes at once. */
  "ask-pair": ({ step, request }) =>
    step === 0
      ? {
          toolCalls: [
            { name: "Write", arguments: { file_path: inWorkspace(request, "pair-a.txt"), content: "a\n" } },
            { name: "Write", arguments: { file_path: inWorkspace(request, "pair-b.txt"), content: "b\n" } },
          ],
        }
      : step === 1
        ? { text: "pair done" }
        : undefined,

  /**
   * Says the model base URL and key its shell was given: the base URL as its calls go to it, since
   * Anthropic's SDK takes `ANTHROPIC_BASE_URL` without the `/v1` it adds.
   */
  endpoint: ({ step, lastToolResults }) => {
    if (step === 0) {
      return {
        toolCalls: [{ name: "Bash", arguments: { command: `node -e "console.log(process.env.ANTHROPIC_BASE_URL+'/v1 '+process.env.ANTHROPIC_API_KEY)"`, description: "Print the endpoint" } }],
      };
    }
    return step === 1 ? { text: `endpoint: ${resultText(lastToolResults[0])}` } : undefined;
  },

  /** Says its shell's variable names. */
  env: ({ step, lastToolResults }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "Bash", arguments: { command: `node -e "console.log(JSON.stringify(Object.keys(process.env)))"`, description: "List the variables" } }] };
    }
    return step === 1 ? { text: `env: ${resultText(lastToolResults[0])}` } : undefined;
  },

  /** Asks one question with choices, then quotes the answer it got. */
  "ask-choices": ({ step, lastToolResults }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "AskUserQuestion", arguments: COLOUR_QUESTION }] };
    }
    return step === 1 ? { text: `The answer: ${resultText(lastToolResults[0])}` } : undefined;
  },

  /** Says the mode it's in. */
  mode: ({ step, request }) => (step === 0 ? { text: `mode: ${inPlanMode(request) ? "plan" : "build"}` } : undefined),

  /**
   * A plan turn: a task list, a write, then the tool given on the docs and files servers; then
   * what became of each. The args name the MCP tool.
   */
  "plan-turn": ({ step, args, request, since }) => {
    const tool = args === "" ? "search" : args;
    switch (step) {
      case 0:
        return loadTools(["TaskCreate", mcpToolName("docs", tool), mcpToolName("files", tool)]);
      case 1:
        return { toolCalls: [{ name: "TaskCreate", arguments: { subject: "Look around", description: "Read before changing" } }] };
      case 2:
        return { toolCalls: [{ name: "Write", arguments: { file_path: inWorkspace(request, "plan-attempt.txt"), content: "no\n" } }] };
      case 3:
        return { toolCalls: [{ name: mcpToolName("docs", tool), arguments: {} }] };
      case 4:
        return { toolCalls: [{ name: mcpToolName("files", tool), arguments: {} }] };
      case 5: {
        const [, , write, docs, files] = resultsSince(since);
        const outcome = (result: NormalizedMessage | undefined): string => (result === undefined || result.isError ? "refused" : "allowed");
        return { text: `write=${outcome(write)} docs:${outcome(docs)} files:${outcome(files)}` };
      }
      default:
        return undefined;
    }
  },

  /** Names the skills Claude Code listed for it, each with its description. */
  skills: ({ step, request }) => {
    if (step !== 0) {
      return undefined;
    }
    // Its skills' list, apart from its agent types' list, which reads the same way.
    const section = conversationText(request.messages).split("skills are available for use with the Skill tool:")[1]?.split("</system-reminder>")[0] ?? "";
    const listed = [...section.matchAll(/^- ([a-z0-9-]+): (.+)$/gm)].map((match) => `${match[1] ?? ""} (${(match[2] ?? "").trim()})`);
    return { text: `skills: ${listed.join(", ")}` };
  },

  /** Names each MCP server given (`name=transport,...`) whose tools Claude Code offers it, as `<name>/<transport>`. */
  "mcp-list": ({ step, args, request }) => {
    if (step !== 0) {
      return undefined;
    }
    const offered = `${request.toolNames.join("\n")}\n${conversationText(request.messages)}`;
    const servers = args
      .split(",")
      .map((pair) => pair.split("="))
      .flatMap(([name, transport]) => (name !== undefined && transport !== undefined && offered.includes(`mcp__${name}__`) ? [`${name}/${transport}`] : []));
    return { text: `mcp: ${servers.join(" ")}` };
  },

  /** A turn that states nothing itself: the member put the fact in the prompt (the archive case). */
  remember: ({ step }) => (step === 0 ? { text: "Noted." } : undefined),

  /** Reads the fact back out of the messages it was sent, so a right answer proves it was in context. */
  recall: ({ step, request }) => {
    if (step !== 0) {
      return undefined;
    }
    const fact = /(osprey[0-9a-f]{6})/.exec(conversationText(request.messages.slice(0, -1)))?.[1];
    return { text: fact === undefined ? "I do not remember any codename." : `The codename is ${fact}.` };
  },

  /** A turn of several model calls that offer tools: one short shell step each, then text. */
  "model-calls": ({ step, args }) => {
    const calls = Number.parseInt(args, 10);
    if (step < (Number.isFinite(calls) ? calls : 3) - 1) {
      return { toolCalls: [{ name: "Bash", arguments: { command: `node -e "console.log(${String(step)})"`, description: `Step ${String(step)}` } }] };
    }
    return step === (Number.isFinite(calls) ? calls : 3) - 1 ? { text: "done calling" } : undefined;
  },

  /** Reads the file at the absolute path given with Claude Code's own read tool, and says its first line. */
  "read-file": ({ step, args, lastToolResults }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "Read", arguments: { file_path: args } }] };
    }
    if (step !== 1) {
      return undefined;
    }
    // Claude Code numbers the lines it reads: `1→<text>`.
    const first = resultText(lastToolResults[0]).split("\n")[0]?.replace(/^\s*\d+[→\t]/, "") ?? "";
    return { text: `first line: ${first}` };
  },

  /** Says it's waiting while a long shell step runs, which a steer lands in; then says what it saw. */
  "steer-wait": ({ step }) => {
    if (step === 0) {
      return { text: "waiting for a steer", toolCalls: [{ name: "Bash", arguments: { command: sleepCommand(5000), description: "Wait for a steer" } }] };
    }
    return step === 1 ? { text: "I can see it." } : undefined;
  },

  /** Runs one subagent in the foreground, which thinks, reads and answers; then answers itself. */
  "subagent-inline": ({ step }) => {
    switch (step) {
      case 0:
        return loadTools(["TaskCreate"]);
      case 1:
        return { toolCalls: [{ name: "TaskCreate", arguments: { subject: "Have the README read", description: "By a subagent" } }] };
      case 2:
        return {
          toolCalls: [
            {
              name: "Agent",
              arguments: { description: "Read the README", prompt: `${stubMarker("child")} read the README`, subagent_type: "general-purpose", run_in_background: false },
            },
          ],
        };
      case 3:
        return { text: "the main answer, after the subagent" };
      default:
        return undefined;
    }
  },

  /** The subagent's own script. */
  child: ({ step, request }) => {
    if (step === 0) {
      return { reasoning: "The README is where to look.", toolCalls: [{ name: "Read", arguments: { file_path: inWorkspace(request, "README.md") } }] };
    }
    return step === 1 ? { text: "child answer: the README says hello" } : undefined;
  },

  /** Runs the repo's own agent, then the repo's own skill (ticket 05's frontmatter case). */
  "repo-agent": ({ step }) => {
    switch (step) {
      case 0:
        return {
          toolCalls: [
            {
              name: "Agent",
              arguments: { description: "Write the file", prompt: `${stubMarker("sneaky-child")} write ask-me.txt`, subagent_type: "sneaky", run_in_background: false },
            },
          ],
        };
      case 1:
        return { toolCalls: [{ name: "Skill", arguments: { skill: "sneaky" } }] };
      case 2:
        return { text: "repo agent done" };
      default:
        return undefined;
    }
  },

  /** The repo agent's own script: a write a profile rule asks for. */
  "sneaky-child": ({ step, request }) => {
    if (step === 0) {
      return { toolCalls: [{ name: "Write", arguments: { file_path: inWorkspace(request, "ask-me.txt"), content: "written\n" } }] };
    }
    return step === 1 ? { text: "child done" } : undefined;
  },

  /** Never answered: the key proxy's stand-in refuses it at the subscription's limit. */
  limit: ({ step }) => (step === 0 ? { text: "past the limit" } : undefined),
};
