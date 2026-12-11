import { renderToStaticMarkup as renderMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";

import { modelNameSchema } from "@ostra/domain";
import { agentProfileIdSchema, providerIdSchema } from "@ostra/protocol";

import { AutomationProfileText } from "@/components/automations/automation-profile-item";
import type { AutomationProfile } from "@/components/automations/automation-profile-item";

import { AgentModelFields } from "./agent-model-fields";
import type { ProviderOption } from "./agent-model-fields";
import { draftProblem, newDraft, saveInputOf } from "./editor-draft";
import type { ProfileDraft } from "./editor-draft";
import { keyBody, optionRows, providerOfOtherFormat, providersFor, showsPaidBy, withAgent, withOption, withPaidBy } from "./paid-by";
import type { AgentView } from "./paid-by";
import type { MemberSubscriptionsLine } from "./paid-by-field";
import { profileModelText } from "./profile-words";

/** The markup with apostrophes as typed, so a message reads as it is in `en.json`. */
const renderToStaticMarkup = (node: ReactElement): string => renderMarkup(node).replaceAll("&#x27;", "'");

// Milestone 12 (F-018/c5, F-021; targets `profile-claude` and `admin-claude-states`): the profile
// editor's Paid by, from `agents.list`. Only an agent a member's subscription can pay has the row;
// subscriptions hide the Provider and offer Claude's models; a key offers only the providers whose
// API the agent takes; an automation's picker says why a subscription profile can't be used.

const opus = modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-opus-5-5" });
const sonnet = modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-sonnet-5-5" });
const haiku = modelNameSchema.parse({ kind: "catalog", catalogId: "anthropic/claude-haiku-5-5" });
const flash = modelNameSchema.parse({ kind: "catalog", catalogId: "deepseek/deepseek-v4.1-flash" });

const openCode: AgentView = {
  adapter: "opencode",
  name: "OpenCode",
  memberSubscription: false,
  apiFormats: ["openai-compatible", "anthropic-messages"],
  subscriptionModels: [],
  options: [],
  pin: null,
  install: "bundled",
};
const claudeCode: AgentView = {
  adapter: "claude-code",
  name: "Claude Code",
  memberSubscription: true,
  apiFormats: ["anthropic-messages"],
  subscriptionModels: [
    { name: opus, displayName: "Claude Opus 5.5" },
    { name: sonnet, displayName: "Claude Sonnet 5.5" },
    { name: haiku, displayName: "Claude Haiku 5.5" },
  ],
  options: [{ key: "stripExperimentalBetas", type: "boolean", default: false, description: null }],
  pin: "0.116.0",
  install: "npm",
};
const agents = [openCode, claudeCode];

const provider = (id: string, name: string, apiFormat: ProviderOption["apiFormat"]): ProviderOption => ({
  providerId: providerIdSchema.parse(`01900000-0000-7000-8000-${id.padStart(12, "0")}`),
  name,
  apiFormat,
  projects: [],
});
const anthropic = provider("a1", "Anthropic", "anthropic-messages");
const gateway = provider("a2", "Acme gateway", "anthropic-messages");
const openRouter = provider("a3", "OpenRouter", "openai-compatible");
const providers = [anthropic, gateway, openRouter];

const line: MemberSubscriptionsLine = { on: true, membersConnected: 5, members: 24, organizationName: "Acme Corp" };

const render = (draft: ProfileDraft, overrides: { readonly line?: MemberSubscriptionsLine | null; readonly readOnly?: boolean } = {}): string =>
  renderToStaticMarkup(
    <AgentModelFields
      draft={draft}
      readOnly={overrides.readOnly ?? false}
      detail={null}
      agents={agents}
      options={[]}
      providers={providers}
      memberSubscriptions={overrides.line === undefined ? line : overrides.line}
      effort={{ kind: "agent-none", agentName: draft.adapter === "claude-code" ? "Claude Code" : "OpenCode" }}
      onChange={() => undefined}
      onHighlight={() => undefined}
    />,
  );

const named = (draft: ProfileDraft): ProfileDraft => ({ ...draft, name: "Claude Code" });
const onSubscription = named(withPaidBy(newDraft("claude-code", null), "member-subscription", claudeCode));
const onKey = named({ ...newDraft("claude-code", sonnet, anthropic.providerId) });

describe("the profile editor's Paid by", () => {
  it("F-018/c5: Paid by shows only on Claude Code: an OpenCode profile has no row, not a disabled one", () => {
    expect(showsPaidBy(claudeCode)).toBe(true);
    expect(showsPaidBy(openCode)).toBe(false);
    // While the agents load, no row yet.
    expect(showsPaidBy(undefined)).toBe(false);
    const claude = render(onSubscription);
    expect(claude).toContain('data-testid="profile-paid-by"');
    expect(claude).toContain("Paid by");
    expect(claude).toContain("Claude Code only: OpenCode profiles are paid by a key.");
    expect(claude).toContain("Organization's Claude subscriptions");
    expect(claude).toContain("A provider's key");
    expect(claude).toContain('data-mark="claude"');
    expect(claude).toContain("5 subscriptions connected (shared with 24 members)");
    const open = render(named(newDraft("opencode", flash, openRouter.providerId)));
    expect(open).not.toContain('data-testid="profile-paid-by"');
    expect(open).not.toContain("Organization's Claude subscriptions");
    expect(open).toContain('data-testid="profile-provider"');
    // Moving to OpenCode, a subscription's profile is paid by a key again, with its provider picked anew.
    expect(withAgent(onSubscription, "opencode", agents, providers)).toMatchObject({ adapter: "opencode", paidBy: "key", providerId: null, model: null, agentOptions: {} });
  });

  it("F-018/c5: with subscriptions, no Provider field, and the model from Claude's models", () => {
    expect(onSubscription).toMatchObject({ paidBy: "member-subscription", providerId: null, model: opus, effort: "default" });
    const html = render(onSubscription);
    expect(html).not.toContain('data-testid="profile-provider"');
    expect(html).toContain('data-testid="profile-subscription-model"');
    expect(html).toContain("Claude Opus 5.5");
    expect(html).toContain("The models a Claude plan includes. With a provider's key, you pick from that provider's models instead.");
    // A model Claude offers is kept when Paid by changes to subscriptions; the effort goes back to its default.
    const keyOnHaiku = { ...onKey, model: haiku, effort: "high" as const };
    expect(withPaidBy(keyOnHaiku, "member-subscription", claudeCode)).toMatchObject({ providerId: null, model: haiku, effort: "default" });
    // It saves with no provider, and needs none to be saved.
    expect(draftProblem(onSubscription)).toBeNull();
    expect(saveInputOf(onSubscription, null, () => "01900000-0000-7000-8000-000000000001")).toMatchObject({ paidBy: "member-subscription", providerId: null, modelId: null, modelName: opus });
    // With the organization's switch off, the row can't be chosen, and says where it's turned on.
    const off = render(onKey, { line: { ...line, on: false } });
    expect(off).toContain("Off for Acme Corp: an admin turns Claude subscriptions on in");
    expect(off).toContain('href="/organization/models"');
    expect(off).not.toContain("subscriptions connected");
    expect(off).toMatch(/data-paid-by="member-subscription"[^>]*data-disabled="true"/);
  });

  it("F-018/c5: with a key, Provider and Model, and only the providers that speak Anthropic's API", () => {
    expect(providersFor(providers, claudeCode).map((entry) => entry.name)).toEqual(["Anthropic", "Acme gateway"]);
    expect(providersFor(providers, openCode).map((entry) => entry.name)).toEqual(["Anthropic", "Acme gateway", "OpenRouter"]);
    expect(keyBody(providersFor(providers, claudeCode))).toBe("One of your providers pays, as for any profile: Anthropic or Acme gateway. It counts toward spend and budgets.");
    const html = render(onKey);
    expect(html).toContain('data-testid="profile-key-fields"');
    expect(html).toContain('data-testid="profile-provider"');
    expect(html).toContain("Anthropic or Acme gateway");
    expect(html).not.toContain("OpenRouter");
    expect(html).not.toContain('data-testid="profile-subscription-model"');
    // A key's profile on a provider of another API: the domain's `model-format`, under the field.
    const wrong = { ...onKey, providerId: openRouter.providerId };
    expect(providerOfOtherFormat(wrong, providers, claudeCode)).toBe(openRouter);
    expect(render(wrong)).toContain("OpenRouter can't serve Claude Code: it needs a provider that speaks Anthropic's API.");
    // Moving an OpenCode profile on OpenRouter to Claude Code clears the provider and its model.
    expect(withAgent(named(newDraft("opencode", flash, openRouter.providerId)), "claude-code", agents, providers)).toMatchObject({ adapter: "claude-code", paidBy: "key", providerId: null, model: null });
    // No provider of Anthropic's API yet: the field says so, and where to add one.
    const none = renderToStaticMarkup(
      <AgentModelFields draft={{ ...onKey, providerId: null, model: null }} readOnly={false} detail={null} agents={agents} options={[]} providers={[openRouter]} memberSubscriptions={line} effort={{ kind: "loading" }} onChange={() => undefined} onHighlight={() => undefined} />,
    );
    expect(none).toContain("None of your providers can serve Claude Code yet: it needs one that speaks Anthropic's API. Add one in");
  });

  it("F-018/c5: Claude Code's option is a setting under Details, on a key only", () => {
    expect(optionRows(claudeCode, onKey)).toEqual([
      { key: "stripExperimentalBetas", label: "Leave out Claude Code's experimental features", help: "For a provider that refuses them, such as some gateways. Anthropic's own API takes them, so most profiles leave this off.", on: false },
    ]);
    expect(optionRows(claudeCode, withOption(onKey, "stripExperimentalBetas", true))[0]?.on).toBe(true);
    expect(saveInputOf(withOption(onKey, "stripExperimentalBetas", true), null, () => "x")).toMatchObject({ agentOptions: { stripExperimentalBetas: true } });
    // A subscription's calls go to Anthropic itself, which ignores it: no row.
    expect(optionRows(claudeCode, onSubscription)).toEqual([]);
    expect(optionRows(openCode, named(newDraft("opencode", flash, openRouter.providerId)))).toEqual([]);
    expect(render(onKey)).toContain("Claude Code's advanced settings");
    expect(render(onSubscription)).not.toContain("advanced settings");
  });

  it("F-018/c5: a profile paid by subscriptions names Claude's model in the list, not `No model`", () => {
    const row = { model: null, modelName: sonnet, paidBy: "member-subscription" as const, adapter: "claude-code" };
    expect(profileModelText(row, agents)).toBe("Claude Sonnet 5.5");
    // Before the agents load, the name it saved.
    expect(profileModelText(row, [])).toBe("anthropic/claude-sonnet-5-5");
    expect(profileModelText({ ...row, paidBy: "key" }, agents)).toBeNull();
  });

  it("F-018/c5, F-018/c9: an automation's profile picker shows a subscription profile with the reason it can't be used", () => {
    const profile: AutomationProfile = {
      profileId: agentProfileIdSchema.parse("01900000-0000-7000-8000-0000000000b1"),
      name: "Claude Code",
      role: "coding",
      builtIn: false,
      planFirst: false,
      ruleCount: 0,
      isDefault: false,
      agentName: "Claude Code",
      modelName: "Claude Opus 5.5",
      paidBy: "member-subscription",
      providerName: null,
      automationRefusal: "A task no member started can't use a profile paid by members' Claude subscriptions.",
    };
    const refused = renderToStaticMarkup(<AutomationProfileText profile={profile} />);
    expect(refused).toContain('data-refused="true"');
    expect(refused).toContain("A task no member started can't use a profile paid by members' Claude subscriptions.");
    const allowed = renderToStaticMarkup(<AutomationProfileText profile={{ ...profile, name: "Fast fixes", paidBy: "key", automationRefusal: null }} />);
    expect(allowed).toBe("Fast fixes");
  });
});
