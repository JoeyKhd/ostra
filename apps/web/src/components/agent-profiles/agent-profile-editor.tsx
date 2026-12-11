"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, LockIcon, ShieldCheckIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { libraryItemIdSchema, modelIdSchema, profileRoleOfTaskKind } from "@ostra/protocol";
import type { AgentProfileId, AgentProfileRole, ApprovalRulePreset } from "@ostra/protocol";

import { PageFrame, pageKeyLine, pageTitleGap } from "@/components/shell/page-frame";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Chip } from "@/components/ui/status";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/errors";
import { formatAge } from "@/lib/format";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";

import { AgentModelFields } from "./agent-model-fields";
import type { ProviderOption } from "./agent-model-fields";
import { EditorSection } from "./editor-section";
import { effortChoiceOf } from "./effort-field";
import type { EffortChoice } from "./effort-field";
import { draftFromDetail, draftProblem, isDirty, modelsOfProvider, newDraft, nextKey, sameModel, saveInputOf } from "./editor-draft";
import type { ProfileDraft, SkillDraft } from "./editor-draft";
import { McpSection } from "./mcp-section";
import { ModelInProjects } from "./model-picker";
import type { ModelOption } from "./model-picker";
import { showsPaidBy, subscriptionModelOf } from "./paid-by";
import type { MemberSubscriptionsLine } from "./paid-by-field";
import { EditorPanel } from "./profile-editor-panel";
import type { ProfileDetail } from "./profile-types";
import { dayText, modelName, profileDisplayName, ROLE_ORDER, roleLabel } from "./profile-words";
import { draftToRules, emptyRule, groupRules } from "./rule-drafts";
import { RulesSection } from "./rules-section";
import { RunnerLabelsSection } from "./runner-labels-section";
import type { Coverage } from "./rules-section";
import { SkillsSection } from "./skills-section";
import type { SectionLibrary } from "./skills-section";
import { libraryChanges, limitRefusal, PROFILE_LIMITS, profileCounts } from "@/components/library/library-model";
import type { ItemKind, LibraryItem, Pickability, ProfileCounts, ProfileLibrary } from "@/components/library/library-model";
import { AttachPicker, CountOfLimit, LibraryCountsGroup, LibraryGroups, LimitRefusal } from "./profile-library";

// One agent profile's editor (F-021, F-026, F-063; agent-profile.md): the main column holds the
// agent and model, instructions, skills, MCP servers and approval rules; the panel holds plan
// first, who may use it, the defaults and archive. "Save profile" saves it all at once.

const newId = (): string => crypto.randomUUID();

/** The typed name, or `fallback` while it's empty. */
const nameOr = (name: string | undefined, fallback: string): string => {
  const typed = name?.trim() ?? "";
  return typed === "" ? fallback : typed;
};

/** The value after `ms` without a change: the coverage line waits 300ms. */
const useDebounced = <T,>(value: T, ms: number): T => {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => { setSettled(value); }, ms);
    return () => { clearTimeout(timer); };
  }, [value, ms]);
  return settled;
};

/** Leaving the page with unsaved changes asks first: links in the page and the browser's own leave. */
const useLeaveGuard = (dirty: boolean, onLeaveAttempt: (href: string) => void): void => {
  useEffect(() => {
    if (!dirty) return undefined;
    const beforeUnload = (event: BeforeUnloadEvent): void => { event.preventDefault(); };
    const click = (event: MouseEvent): void => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank") return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopPropagation();
      onLeaveAttempt(`${url.pathname}${url.search}`);
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty, onLeaveAttempt]);
};

/** The instructions box: Plex Mono, at least three lines, growing with its text. */
const Instructions = ({ value, readOnly, onChange }: { readonly value: string; readonly readOnly: boolean; readonly onChange: (value: string) => void }) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = ref.current;
    if (box === null) return;
    box.style.height = "auto";
    box.style.height = `${String(box.scrollHeight + 2)}px`;
  }, [value]);
  return (
    <Textarea
      ref={ref}
      value={value}
      readOnly={readOnly}
      aria-label={t("agentProfiles.editor.instructions")}
      placeholder={t("agentProfiles.editor.instructionsPlaceholder")}
      rows={2}
      spellCheck={false}
      onChange={(event) => { onChange(event.target.value); }}
      className="min-h-[64px] resize-none overflow-hidden rounded-lg px-3.5 py-2.5 font-mono text-ui leading-[1.75]"
    />
  );
};

/**
 * Agent and model, with the editor's queries: the agents (`agents.list`), the effort levels of the
 * chosen model on its provider's row, and what the fields render (`AgentModelFields`).
 */
const AgentAndModel = ({ draft, readOnly, detail, options, providers, onChange, onHighlight }: {
  readonly draft: ProfileDraft;
  readonly readOnly: boolean;
  readonly detail: ProfileDetail | null;
  readonly options: readonly ModelOption[] | undefined;
  /** The organization's providers, by name (`agentProfiles.providerOptions`); `undefined` while they load. */
  readonly providers: readonly ProviderOption[] | undefined;
  readonly onChange: (draft: ProfileDraft) => void;
  readonly onHighlight: (option: ModelOption | null) => void;
}) => {
  const trpc = useTRPC();
  const agents = useQuery(trpc.agents.list.queryOptions());
  const agent = agents.data?.find((entry) => entry.adapter === draft.adapter);
  const agentName = agent?.name ?? detail?.agentName ?? draft.adapter;
  const bySubscription = showsPaidBy(agent) && draft.paidBy === "member-subscription";
  // Paid by's line: the saved profile's own, or, for a new one, the switch from Models › Keys.
  const me = useQuery(trpc.me.get.queryOptions());
  const switchView = useQuery(trpc.models.subscriptions.get.queryOptions(undefined, { enabled: detail === null && !readOnly && showsPaidBy(agent) }));
  const line: MemberSubscriptionsLine | null =
    detail?.memberSubscriptions ??
    (switchView.data === undefined
      ? null
      : { on: switchView.data.on, membersConnected: switchView.data.membersConnected, members: switchView.data.members, organizationName: me.data?.organization?.name ?? "" });
  const chosen = useMemo(
    () => (options === undefined ? undefined : modelsOfProvider(options, draft.providerId).find((option) => sameModel(option.name, draft.model))),
    [options, draft.providerId, draft.model],
  );
  // F-137: the levels the agent offers on the chosen model (key-paid row or subscription model), rebuilt as either changes.
  const subscriptionModel = subscriptionModelOf(agent, draft);
  const effortModelId = bySubscription ? null : (chosen?.providers[0]?.modelId ?? detail?.model?.id ?? null);
  const effort = useQuery(
    trpc.agentProfiles.effortLevels.queryOptions(
      bySubscription
        ? subscriptionModel === undefined
          ? skipToken
          : { adapter: draft.adapter, subscriptionModel: subscriptionModel.name }
        : effortModelId === null
          ? skipToken
          : { adapter: draft.adapter, modelId: modelIdSchema.parse(effortModelId) },
    ),
  );
  const modelWords = bySubscription ? (subscriptionModel?.displayName ?? "") : chosen === undefined ? (detail?.model === null || detail?.model === undefined ? "" : modelName(detail.model)) : chosen.displayName;
  const effortChoice: EffortChoice = effortChoiceOf(
    effort.data,
    { model: modelWords, agent: agentName },
    readOnly || bySubscription || effortModelId === null ? null : `/organization/models?model=${effortModelId}`,
  );
  return (
    <AgentModelFields
      draft={draft}
      readOnly={readOnly}
      detail={detail}
      agents={agents.data}
      options={options}
      providers={providers}
      memberSubscriptions={line}
      effort={effortChoice}
      onChange={onChange}
      onHighlight={onHighlight}
    />
  );
};

/** The coverage of the open rule, from `agentProfiles.ruleCoverage`, 300ms after the last change. */
const useCoverage = (draft: ProfileDraft, openKey: string | null): Coverage | undefined => {
  const trpc = useTRPC();
  const open = draft.rules.find((rule) => rule.key === openKey);
  const rules = useMemo(() => {
    if (open === undefined) return null;
    try {
      return [...draftToRules(open, () => "01900000-0000-7000-8000-000000000000")];
    } catch {
      return null;
    }
  }, [open]);
  const servers = useMemo(() => draft.servers.map((server) => ({ name: server.name, readOnly: server.readOnly })), [draft.servers]);
  const input = useDebounced(rules === null || rules.length === 0 ? null : { rules, mcpServers: servers }, 300);
  const coverage = useQuery(trpc.agentProfiles.ruleCoverage.queryOptions(input ?? skipToken, { placeholderData: (previous) => previous }));
  if (coverage.data === undefined || open === undefined) return undefined;
  const value = (subject: { readonly value: string }): string => subject.value;
  const matched = coverage.data.flatMap((entry) => entry.matched.map(value));
  const unmatched = coverage.data
    .flatMap((entry) => entry.unmatched.map(value))
    .filter((subject, index, all) => all.indexOf(subject) === index && !matched.includes(subject));
  return { matched: matched[0] ?? null, unmatched: unmatched[0] ?? null };
};

const Heading = ({ eyebrow, title, builtIn, loading }: { readonly eyebrow: string; readonly title: string; readonly builtIn: boolean; readonly loading: boolean }) => (
  <div>
    <div className={pageKeyLine} data-testid="profile-eyebrow">{loading ? <Skeleton className="w-[160px]" /> : eyebrow}</div>
    <div className={cn("flex min-w-0 items-center gap-2.5", pageTitleGap(true))}>
      {loading ? <Skeleton className="h-7 w-[180px]" /> : <h1 className="page-title break-words">{title}</h1>}
      {builtIn ? <Chip className="shrink-0">{t("agentProfiles.builtIn")}</Chip> : null}
    </div>
    <p className="max-w-[760px] text-lede text-muted">{t("agentProfiles.editor.lede")}</p>
  </div>
);

/** `Agent profile · saved 2h ago`, `New agent profile`, `Archived 3 Nov`. */
const eyebrowOf = (detail: ProfileDetail | null, savedAt: number | null): string => {
  if (detail === null) return t("agentProfiles.editor.eyebrowNew");
  if (detail.archivedAt !== null) return t("agentProfiles.editor.eyebrowArchived", { date: dayText(detail.archivedAt) });
  const at = savedAt ?? detail.lastEdit?.at ?? detail.createdAt;
  const age = formatAge(at);
  return t("agentProfiles.editor.eyebrow", { age: age === "now" ? t("agentProfiles.editor.justNow") : t("agentProfiles.editor.eyebrowAgo", { age }) });
};

const NO_LIBRARY: ProfileLibrary = { attached: [], inherited: [] };

/**
 * The profile's Role (`Coding`, `Review`, `Refine`). Built-in profiles keep a fixed role; review
 * profiles show a plain-language note explaining they always run read-only with review tools.
 */
export const RoleSection = ({ role, readOnly, builtIn, onChange }: {
  readonly role: AgentProfileRole;
  readonly readOnly: boolean;
  readonly builtIn: boolean;
  readonly onChange: (role: AgentProfileRole) => void;
}) => {
  const id = useId();
  const locked = readOnly || builtIn;
  return (
    <EditorSection title={t("agentProfiles.role.label")} note={t("agentProfiles.role.hint")}>
      {readOnly ? (
        <p className="flex h-8 items-center gap-2 text-body" data-testid="profile-role-read" data-role={role}>
          <Chip>{roleLabel(role)}</Chip>
        </p>
      ) : (
        <ToggleGroup
          type="single"
          value={role}
          disabled={locked}
          aria-label={t("agentProfiles.role.label")}
          aria-describedby={builtIn ? `${id}-locked` : undefined}
          data-testid="profile-role"
          data-role={role}
          onValueChange={(value) => {
            if (value === "coding" || value === "review" || value === "refine") {
              onChange(value);
            }
          }}
        >
          {ROLE_ORDER.map((option) => (
            <ToggleGroupItem key={option} value={option} data-role-option={option}>
              {roleLabel(option)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      {builtIn ? (
        <p id={`${id}-locked`} className="mt-1.5 flex items-center gap-1.5 text-[12.5px] text-faint" data-testid="profile-role-locked">
          <LockIcon aria-hidden className="size-[13px] shrink-0 stroke-[1.75]" />
          {t("agentProfiles.role.builtInLocked")}
        </p>
      ) : null}
      {role === "review" ? (
        <p className="mt-2 flex items-start gap-1.5 text-[13px] text-muted" data-testid="profile-role-review-note">
          <ShieldCheckIcon aria-hidden className="mt-[3px] size-[13px] shrink-0 stroke-[1.75] text-faint" />
          {t("agentProfiles.role.reviewNote")}
        </p>
      ) : null}
    </EditorSection>
  );
};

/**
 * Milestone 8 (F-145; agent-profile-library.md): a profile's library items in its editor. The
 * draft's attached IDs start from what's saved; a pick or a detach changes only the draft, and
 * "Save profile" applies it. The section's count, the picker and the refusal at a limit.
 */
const useProfileLibrary = (input: {
  readonly saved: ProfileLibrary;
  readonly loaded: boolean;
  readonly items: readonly LibraryItem[];
  readonly own: { readonly skills: readonly { readonly name: string }[]; readonly servers: readonly { readonly name: string }[] };
  readonly profileName: string;
  readonly readOnly: boolean;
  readonly admin: boolean;
}) => {
  const savedIds = useMemo(() => input.saved.attached.map((entry): string => entry.itemId), [input.saved]);
  const [draft, setDraft] = useState<readonly string[] | null>(null);
  const [refusal, setRefusal] = useState<{ readonly kind: ItemKind; readonly text: string; readonly at: number } | null>(null);
  useEffect(() => {
    if (input.loaded && draft === null) setDraft(savedIds);
  }, [input.loaded, draft, savedIds]);
  const current = draft ?? savedIds;
  const byId = useMemo(() => new Map<string, LibraryItem>(input.items.map((item) => [item.itemId, item])), [input.items]);
  const kindOf = (id: string): ItemKind | null => byId.get(id)?.kind ?? input.saved.attached.find((entry) => entry.itemId === id)?.kind ?? input.saved.inherited.find((entry) => entry.itemId === id)?.kind ?? null;
  const inherited = input.saved.inherited.map((entry): string => entry.itemId);
  const counts: ProfileCounts = profileCounts({ skills: input.own.skills.length, servers: input.own.servers.length }, { attached: current, inherited }, kindOf);
  const changes = libraryChanges(savedIds, current);
  const dirty = changes.attach.length > 0 || changes.detach.length > 0;
  // The refusal stays until the section's count changes.
  const total = (kind: ItemKind): number => (kind === "skill" ? counts.skills.total : counts.servers.total);
  const shownRefusal = refusal !== null && total(refusal.kind) === refusal.at ? refusal : null;
  const profile = { ownSkillNames: input.own.skills.map((skill) => skill.name), ownServerNames: input.own.servers.map((server) => server.name), draft: { attached: current, inherited }, counts };
  const onPick = (item: LibraryItem, pickability: Pickability): void => {
    switch (pickability.kind) {
      case "attachable":
        setDraft([...current, item.itemId]);
        return;
      case "attached":
        setDraft(current.filter((id) => id !== item.itemId));
        return;
      case "at-limit":
        setRefusal({ kind: item.kind, text: limitRefusal(item.kind, item.name, input.profileName, counts), at: total(item.kind) });
        return;
      case "every-profile":
      case "name-taken":
      case "needs-sign-in":
      case "source-not-allowed":
        return;
      default:
        pickability satisfies never;
    }
  };
  const section = (kind: ItemKind): SectionLibrary => {
    const hasRows = current.some((id) => kindOf(id) === kind) || savedIds.some((id) => kindOf(id) === kind) || input.saved.inherited.some((entry) => entry.kind === kind);
    return {
      count: <CountOfLimit n={kind === "skill" ? counts.skills.total : counts.servers.total} limit={kind === "skill" ? PROFILE_LIMITS.skills : PROFILE_LIMITS.servers} />,
      hasRows,
      groups: <LibraryGroups kind={kind} saved={input.saved} draft={current} items={byId} readOnly={input.readOnly} onChange={setDraft} />,
      picker: input.readOnly ? null : <AttachPicker first={kind} items={input.items} profileName={input.profileName} profile={profile} admin={input.admin} onPick={onPick} />,
      refusal: shownRefusal?.kind === kind ? <LimitRefusal text={shownRefusal.text} /> : null,
    };
  };
  return { counts, changes, dirty, section, reset: () => { setDraft(null); setRefusal(null); } };
};

/** Organization › Agent profiles › one profile, or `new` (F-021). */
export const AgentProfileEditor = ({ profileId }: { readonly profileId: AgentProfileId | null }) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const router = useRouter();
  const me = useQuery(trpc.me.get.queryOptions());
  const admin = me.data?.organization?.role === "admin";
  const detail = useQuery(trpc.agentProfiles.get.queryOptions(profileId === null ? skipToken : { profileId }));
  const list = useQuery(trpc.agentProfiles.list.queryOptions({ includeArchived: false }, { enabled: profileId === null || admin }));
  const members = useQuery(trpc.organization.members.queryOptions(undefined, { enabled: admin }));
  const presets = useQuery(trpc.agentProfiles.presets.queryOptions(undefined, { enabled: admin }));

  const loaded = profileId === null ? (list.data === undefined ? null : "new") : (detail.data ?? null);
  const [saved, setSaved] = useState<ProfileDraft | null>(null);
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [highlighted, setHighlighted] = useState<ModelOption | null>(null);
  const modelOptions = useQuery(trpc.agentProfiles.modelOptions.queryOptions(undefined, { enabled: admin }));
  const providerOptions = useQuery(trpc.agentProfiles.providerOptions.queryOptions(undefined, { enabled: admin }));
  // After a save, where its tasks can't start: no key for the name, or a project that doesn't allow its provider.
  const savedProvider = providerOptions.data?.find((provider) => provider.providerId === saved?.providerId);
  const savedNoKey = (modelOptions.data?.find((option) => sameModel(option.name, saved?.model ?? null))?.projectsWithout ?? []).map((project) => project.name);
  const savedNotAllowed = (savedProvider?.projects ?? []).filter((project) => !project.allowed).map((project) => project.name);

  const [openKey, setOpenKey] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  // The draft starts from what loaded, once; a save resets it from the saved profile.
  useEffect(() => {
    if (loaded === null || saved !== null) return;
    const builtIn = list.data?.find((profile) => profile.builtIn && profile.role === "coding") ?? list.data?.find((profile) => profile.builtIn);
    const first = loaded === "new" ? newDraft("opencode", builtIn?.modelName ?? null, builtIn?.provider?.providerId ?? null) : draftFromDetail(loaded);
    setSaved(first);
    setDraft(first);
  }, [loaded, saved, list.data]);

  const data = detail.data ?? null;
  const builtIn = data?.builtIn ?? false;
  const readOnly = !admin || (data !== null && !data.canEdit);
  // Milestone 8 (F-145): the profile's library items, and the library to attach from.
  const libraryItems = useQuery(trpc.library.list.queryOptions());
  const library = useProfileLibrary({
    saved: data?.library ?? NO_LIBRARY,
    loaded: profileId === null ? loaded !== null : data !== null,
    items: libraryItems.data ?? [],
    own: { skills: draft?.skills ?? [], servers: draft?.servers ?? [] },
    profileName: nameOr(draft?.name, data?.name ?? t("agentProfiles.editor.newTitle")),
    readOnly,
    admin,
  });
  const attach = useMutation(trpc.library.attach.mutationOptions());
  const detach = useMutation(trpc.library.detach.mutationOptions());
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const ownDirty = draft !== null && saved !== null && isDirty(draft, saved);
  const dirty = ownDirty || library.dirty;
  const problem = draft === null ? null : draftProblem(draft);
  useLeaveGuard(dirty && !readOnly, setLeaving);

  const coverage = useCoverage(draft ?? newDraft("opencode", null), openKey);

  /** The library items the draft attaches and detaches, applied once the profile is saved: detaches first, to make room. */
  const applyLibrary = async (target: AgentProfileId): Promise<boolean> => {
    setLibraryError(null);
    try {
      for (const itemId of library.changes.detach) await detach.mutateAsync({ profileId: target, itemId: libraryItemIdSchema.parse(itemId) });
      for (const itemId of library.changes.attach) await attach.mutateAsync({ profileId: target, itemId: libraryItemIdSchema.parse(itemId) });
      return true;
    } catch (error) {
      setLibraryError(error instanceof Error ? error.message : t("errors.unknown"));
      return false;
    } finally {
      // The draft starts again from what's saved, once the profile's own answer has it.
      await Promise.all([queryClient.invalidateQueries({ queryKey: trpc.library.pathKey() }), queryClient.invalidateQueries({ queryKey: trpc.agentProfiles.get.queryKey({ profileId: target }) })]);
      library.reset();
    }
  };
  const save = useMutation(
    trpc.agentProfiles.save.mutationOptions({
      onSuccess: async (result) => {
        await applyLibrary(result.profileId);
        setSavedAt(Date.now());
        await queryClient.invalidateQueries({ queryKey: trpc.agentProfiles.list.queryKey() });
        if (profileId === null) {
          setSaved(draft);
          router.replace(`/organization/agent-profiles/${result.profileId}?saved=1`);
          return;
        }
        await queryClient.invalidateQueries({ queryKey: trpc.agentProfiles.get.queryKey({ profileId }) });
        setSaved(draft);
      },
    }),
  );
  const archive = useMutation(
    trpc.agentProfiles.archive.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: trpc.agentProfiles.list.queryKey() });
        router.push(`/organization/agent-profiles?profile=${profileId ?? ""}`);
      },
    }),
  );

  // Arriving from a first save (`?saved=1`) shows "Saved." once.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("saved") === "1") {
      setSavedAt(Date.now());
      params.delete("saved");
      const rest = params.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${rest === "" ? "" : `?${rest}`}`);
    }
  }, []);

  const loadedDisplayName = data === null ? "" : profileDisplayName(data);
  const shownName = draft === null ? loadedDisplayName : data !== null && draft.name === data.name ? loadedDisplayName : draft.name;
  const crumbs = [
    { label: me.data?.organization?.name ?? t("shell.organization") },
    { label: t("agentProfiles.title"), href: "/organization/agent-profiles" },
    { label: nameOr(shownName, profileId === null ? t("agentProfiles.editor.newTitle") : loadedDisplayName) },
  ];

  if (profileId !== null && detail.error !== null) {
    const notFound = detail.error.data?.code === "NOT_FOUND";
    return (
      <PageFrame crumbs={[crumbs[0] ?? { label: "" }, { label: t("agentProfiles.title"), href: "/organization/agent-profiles" }]}>
        {notFound ? (
          <div className="py-10" data-testid="profile-not-found">
            <h1 className="page-title">{t("agentProfiles.editor.noSuchProfile")}</h1>
            <Link href="/organization/agent-profiles" className="mt-2 inline-block text-teal hover:underline">{t("agentProfiles.editor.allProfiles")}</Link>
          </div>
        ) : (
          <p role="alert" className="text-sm text-red">{errorText(detail.error)}</p>
        )}
      </PageFrame>
    );
  }

  const loading = draft === null;
  const current = draft ?? newDraft("opencode", null);
  const update = (next: ProfileDraft): void => {
    setDraft(next);
    if (savedAt !== null) setSavedAt(null);
  };
  const addPreset = (preset: ApprovalRulePreset): void => {
    const rules = presets.data?.find((entry) => entry.preset === preset)?.rules ?? [];
    const added = groupRules(rules).map((rule) => ({ ...rule, key: nextKey("rule"), ruleIds: [] }));
    update({ ...current, rules: [...current.rules, ...added] });
    setOpenKey(added[0]?.key ?? null);
  };
  const addCustom = (): void => {
    const rule = emptyRule(nextKey("rule"));
    update({ ...current, rules: [...current.rules, rule] });
    setOpenKey(rule.key);
  };
  const submit = (): void => {
    // Only library items changed: the profile itself needn't be saved again.
    if (profileId !== null && !ownDirty) {
      void applyLibrary(profileId).then(async (applied) => {
        await queryClient.invalidateQueries({ queryKey: trpc.agentProfiles.get.queryKey({ profileId }) });
        if (applied) setSavedAt(Date.now());
      });
      return;
    }
    save.mutate(saveInputOf(current, profileId, newId, saved?.effort ?? "default"));
  };
  const saving = save.isPending || attach.isPending || detach.isPending;
  const newSkill = (): SkillDraft => ({ key: nextKey("skill"), name: "", body: "", files: [] });
  const title =
    current.name.trim() === ""
      ? profileId === null
        ? t("agentProfiles.editor.newTitle")
        : loadedDisplayName
      : data !== null && current.name === data.name
        ? loadedDisplayName
        : current.name;
  // A removed member can be granted nothing (ADR 0053): the list keeps them for history only.
  const memberList = (members.data ?? []).filter((member) => member.state !== "removed").map((member) => ({ memberId: member.memberId, name: member.name, email: member.email }));

  return (
    <PageFrame
      crumbs={crumbs}
      wideProperties
      actions={
        readOnly ? undefined : (
          <Button variant="primary" onClick={submit} disabled={!dirty || (ownDirty && problem !== null) || saving} data-action="save-profile">
            {saving ? t("agentProfiles.editor.saving") : t("agentProfiles.editor.save")}
          </Button>
        )
      }
      properties={
        <EditorPanel
          detail={data}
          loading={loading}
          draft={current}
          readOnly={readOnly}
          builtIn={builtIn}
          members={memberList}
          onChange={update}
          onArchive={readOnly || builtIn ? null : () => { setConfirmArchive(true); }}
          libraryGroup={loading ? undefined : <LibraryCountsGroup counts={library.counts} />}
          modelGroup={
            // A profile paid by members' subscriptions uses no project's key: no group.
            current.paidBy === "member-subscription" ? undefined : current.providerId === null ? (
              <ModelInProjects option={highlighted ?? modelOptions.data?.find((option) => sameModel(option.name, current.model))} organizationAdmin={admin} />
            ) : (
              <ModelInProjects option={undefined} organizationAdmin={admin} provider={providerOptions.data?.find((provider) => provider.providerId === current.providerId)} />
            )
          }
        />
      }
    >
      <div className="max-w-[760px]" data-testid="profile-editor">
        <Heading eyebrow={eyebrowOf(data, savedAt)} title={title} builtIn={builtIn} loading={loading} />
        {savedAt !== null && !dirty ? (
          <p role="status" className="mt-2 flex items-center gap-1.5 text-ui text-green"><CheckIcon aria-hidden className="size-[14px]" /> {saved?.paidBy === "member-subscription"
            ? t("agentProfiles.editor.saved")
            : saved?.providerId !== null && saved?.providerId !== undefined
              ? savedNotAllowed.length === 0 || savedProvider === undefined
                ? t("agentProfiles.editor.saved")
                : t("agentProfiles.editor.modelPicker.savedNotAllowed", { projects: savedNotAllowed.join(", "), provider: savedProvider.name })
              : savedNoKey.length === 0
                ? t("agentProfiles.editor.saved")
                : t("agentProfiles.editor.modelPicker.savedNoKey", { projects: savedNoKey.join(", ") })}</p>
        ) : null}
        {save.error === null ? null : <p role="alert" className="mt-2 text-ui text-red">{errorText(save.error)}</p>}
        {libraryError === null ? null : <p role="alert" className="mt-2 text-ui text-red" data-testid="library-save-error">{libraryError}</p>}
        {archive.error === null ? null : <p role="alert" className="mt-2 text-ui text-red">{errorText(archive.error)}</p>}

        {loading ? (
          <div aria-busy>
            {[t("agentProfiles.editor.agentAndModel"), t("agentProfiles.editor.instructions"), t("agentProfiles.editor.skills")].map((section) => (
              <EditorSection key={section} title={section}>
                <Skeleton className="mb-3 h-8 w-full" />
                <Skeleton className="h-8 w-2/3" />
              </EditorSection>
            ))}
          </div>
        ) : (
          <>
            <RoleSection role={current.role} readOnly={readOnly} builtIn={builtIn} onChange={(role) => { update({ ...current, role }); }} />
            <AgentAndModel draft={current} readOnly={readOnly} detail={data} options={modelOptions.data} providers={providerOptions.data} onChange={update} onHighlight={setHighlighted} />
            <EditorSection title={t("agentProfiles.editor.instructions")} note={t("agentProfiles.editor.instructionsNote")}>
              {readOnly && current.instructions === "" ? (
                <p className="text-ui text-faint">{t("agentProfiles.none")}</p>
              ) : (
                <Instructions value={current.instructions} readOnly={readOnly} onChange={(instructions) => { update({ ...current, instructions }); }} />
              )}
            </EditorSection>
            <SkillsSection skills={current.skills} readOnly={readOnly} newSkill={newSkill} onChange={(skills) => { update({ ...current, skills }); }} library={library.section("skill")} />
            <McpSection servers={current.servers} readOnly={readOnly} onChange={(servers) => { update({ ...current, servers }); }} library={library.section("mcp_server")} />
            <RunnerLabelsSection profileId={profileId} labels={data?.runnerLabels ?? []} readOnly={readOnly} />
            <RulesSection
              rules={current.rules}
              openKey={openKey}
              readOnly={readOnly}
              coverage={coverage}
              onChange={(rules) => { update({ ...current, rules }); }}
              onOpen={setOpenKey}
              onPreset={addPreset}
              presetsReady={presets.data !== undefined}
              onCustom={addCustom}
            />
            <p className="mt-[22px] flex items-start gap-2 text-ui text-muted">
              <ShieldCheckIcon aria-hidden className="mt-[3px] size-[13px] shrink-0 text-faint" />
              {t("agentProfiles.editor.footnote")}
            </p>
          </>
        )}
      </div>

      <AlertDialog open={leaving !== null} onOpenChange={(open) => { if (!open) setLeaving(null); }}>
        <AlertDialogContent
          title={t("agentProfiles.editor.leaveTitle")}
          body={t("agentProfiles.editor.leaveBody", { name: title })}
          cancel={t("agentProfiles.editor.stay")}
          action={t("agentProfiles.editor.leave")}
          onAction={() => {
            const href = leaving;
            setSaved(draft);
            setLeaving(null);
            if (href !== null) router.push(href);
          }}
        />
      </AlertDialog>

      <AlertDialog open={confirmArchive} onOpenChange={setConfirmArchive}>
        <AlertDialogContent
          title={t("agentProfiles.props.archiveTitle", { name: data?.name ?? "" })}
          body={
            <>
              {t("agentProfiles.props.archiveBody")}
              {(data?.defaults ?? []).map((entry) => {
                const expectedRole = profileRoleOfTaskKind(entry.kind);
                const fallbackProfile = list.data?.find((profile) => profile.builtIn && profile.role === expectedRole);
                const fallbackName =
                  fallbackProfile === undefined
                    ? expectedRole === "review"
                      ? t("agentProfiles.builtInName.review")
                      : expectedRole === "refine"
                        ? t("agentProfiles.builtInName.refine")
                        : "OpenCode"
                    : profileDisplayName(fallbackProfile);
                return (
                  <span key={`${entry.projectId}-${entry.kind}`} className="mt-2 block">
                    {t("agentProfiles.props.archiveMoves", { project: entry.projectName, kind: t(`agentProfiles.kindTasks.${entry.kind}`), builtIn: fallbackName })}
                  </span>
                );
              })}
            </>
          }
          cancel={t("common.cancel")}
          action={archive.isPending ? t("agentProfiles.props.archiving") : t("agentProfiles.props.archiveProfile")}
          onAction={() => { if (profileId !== null) archive.mutate({ profileId }); }}
        />
      </AlertDialog>
    </PageFrame>
  );
};
