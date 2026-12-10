import type { AgentLaunch } from "@ostra/adapter-sdk";

// The launch record (F-018, milestone 12's ticket 06): in development and test, a log line of how
// an agent was started, so a launch the agent refuses can be read without a debugger: the agent,
// its command and arguments, and its environment's variable names, sorted. Never a value: the
// values hold the task's fake key and the proxies' addresses, and the line is the same on every run.

export type LaunchRecord = {
  readonly agent: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly envNames: readonly string[];
};

export const launchRecordOf = (agent: string, launch: Pick<AgentLaunch, "command" | "args" | "env">): LaunchRecord => ({
  agent,
  command: launch.command,
  args: [...launch.args],
  envNames: Object.keys(launch.env).sort(),
});
