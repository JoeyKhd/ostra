import { defineConfig } from "vitest/config";

// The contract suite starts the scripted fake Claude Code as a process for each case, so cases get room.
export default defineConfig({ test: { testTimeout: 120_000, hookTimeout: 60_000 } });
