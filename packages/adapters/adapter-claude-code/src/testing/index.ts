// The Claude Code adapter's test fakes (spec section 8).
export { claudeCodeOnFake, installFakeClaudeCode } from "./fake-claude-code.ts";
export type { FakeClaudeCode } from "./fake-claude-code.ts";
export { createFakeClaudeSignIn, FAKE_CLAUDE_ACCOUNTS } from "./fake-claude-account.ts";
export type { FakeAccountRequest, FakeClaudeAccountProfile, FakeClaudeSignIn, FakeProfileAnswer } from "./fake-claude-account.ts";
