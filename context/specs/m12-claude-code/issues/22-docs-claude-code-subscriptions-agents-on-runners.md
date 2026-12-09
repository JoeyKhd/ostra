# 22: Docs: Claude Code, subscriptions and agents on runners

Status: ready-for-agent
Builder: core
Blocked by: 12, 13
Features: F-018, F-058
Packages: `apps/docs`, `docs/configuration.md`
Spec: `../spec.md`, sections 1, 5 and 5.9; ADR 0062; milestone 7's ticket 23 (`done`, the OpenCode pages it wrote the shape)

## What to build

In the docs' voice, as the pages are now; the panel's words where a page names a screen:
- **`agents-and-models/claude-code.mdx`** (new, after `opencode` in `meta.json`, the section's description naming it): what it is and how ostra runs it (over ACP, at a pinned version, prepared on a runner the first time a task needs it); the two ways a profile pays (an Anthropic-format provider's key, or each member's own Claude subscription); what works and what doesn't, from ADR 0062's capability table; the files it reads from a repo and the ones ostra writes.
- **A member's Claude subscriptions** (on that page, or `using-ostra/claude-subscriptions.mdx` if it reads better on its own): connecting one or more in Account › Claude, both ways, and why an account can't be added twice; names, order and Use for; who pays (the member who started the task, for its whole life) and which of their subscriptions (the first allowed, not at a limit, before each turn); Automatic or pinned on New task and in Properties; the usage figures and that only the member sees them; at a limit, moving on to the next, and the wait when all are at their limits; each token's end and renewing it; Disconnect and where its tasks go; what admins see; the organization's switch. Facts only.
- **`agents-and-models/agent-profiles.mdx`:** Paid by; Claude's models on a subscription; automations can't pick a subscription profile.
- **`using-ostra/budgets.mdx`:** subscription turns are tokens outside spend and budgets; the spend cap counts tokens.
- **`using-ostra/reopening.mdx`:** reopening on another agent's profile starts a fresh box from the rebuild template.
- **`runners/`:** a runner's agents (where Claude Code is installed on each executor, the agent image, the checksum, Prepare now, `OSTRA_AGENT_PREPARE`, a host with a managed Claude Code policy).
- **`security/proxies.mdx`:** a member's token at the key proxy (the placeholder, the bearer swap, only the token in use and one at a time, `credentials.changed` on a move, where the tokens live).
- **`install/setup.mdx`:** Home's model step done by a subscription.
- **`reference/configuration.mdx` and `docs/configuration.md`:** the four runner settings with their defaults; **`reference/cli.mdx`:** `ostra agents list` and `ostra agents install`; **`reference/runner-protocol.mdx`:** minor 11, `credentials.changed` among it; **`contributing/adapters.mdx`:** `optionsSchema`, `requires`, `install`, `memberSubscription`, `readSubscriptionReply`, `subagents: "inline"`.

## Done when

- [ ] The pages build, their links resolve, and the docs' command checks pass.
- [ ] Every setting in spec section 5.9 is in both configuration references with its default.
- [ ] Every capability in ADR 0062's table is on the Claude Code page as it stands.
- [ ] Committed as `📝 document Claude Code and subscriptions`.

## Comments
