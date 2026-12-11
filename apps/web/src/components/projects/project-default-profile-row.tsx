"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { profileRoleOfTaskKind } from "@ostra/protocol";
import type { AgentProfileId, AgentProfileRole, ProjectId } from "@ostra/protocol";

import { profileDisplayName } from "@/components/agent-profiles/profile-words";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Chip } from "@/components/ui/status";
import { errorText } from "@/lib/errors";
import { t } from "@/lib/messages";
import { useTRPC } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";

type ReviewFallbackProfile = RouterOutputs["projects"]["reviewSettings"]["reviewProfiles"][number];

/** Filters profile candidates strictly to the role matching `kind` (`review` or `refine`). */
export const filterProfilesForKind = <T extends { readonly role: AgentProfileRole },>(
  profiles: readonly T[],
  kind: "review" | "refine",
): readonly T[] => {
  const expected = profileRoleOfTaskKind(kind);
  return profiles.filter((profile) => profile.role === expected);
};

export const ProjectDefaultProfileRow = ({ label, kind, projectId, current, fallbackReviewProfiles, canEdit }: {
  readonly label: string;
  readonly kind: "review" | "refine";
  readonly projectId: ProjectId;
  readonly current: {
    readonly id: AgentProfileId;
    readonly name: string;
    readonly role: AgentProfileRole;
    readonly builtIn?: boolean;
    readonly builtInKind: "refine" | "review" | null;
  } | null;
  readonly fallbackReviewProfiles?: readonly ReviewFallbackProfile[];
  readonly canEdit: boolean;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const expectedRole = profileRoleOfTaskKind(kind);
  const options = useQuery(trpc.agentProfiles.forStart.queryOptions({ projectId, kind, role: expectedRole }));
  const set = useMutation(
    trpc.projects.setDefaultProfile.mutationOptions({
      onSettled: async () => {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.projects.get.queryKey({ projectId }) }),
          queryClient.invalidateQueries({ queryKey: trpc.projects.reviewSettings.queryKey({ projectId }) }),
        ]);
      },
    }),
  );
  const candidates =
    options.data !== undefined
      ? filterProfilesForKind(options.data, kind).map((option) => ({
          profileId: option.profileId,
          displayName: profileDisplayName({
            name: option.name,
            role: option.role,
            builtIn: option.builtIn,
          }),
        }))
      : kind === "review" && fallbackReviewProfiles !== undefined
        ? fallbackReviewProfiles.map((option) => ({
            profileId: option.profileId,
            displayName: profileDisplayName({
              name: option.name,
              role: expectedRole,
              builtIn: option.builtIn,
            }),
          }))
        : [];
  const currentDisplayName = current === null ? null : profileDisplayName(current);
  const currentFallback =
    current !== null &&
    currentDisplayName !== null &&
    current.role === expectedRole &&
    !candidates.some((option) => option.profileId === current.id)
      ? { id: current.id, displayName: currentDisplayName }
      : null;
  return (
    <div className="border-b border-line last:border-b-0" data-profile-kind={kind}>
      <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-3 sm:grid-cols-[228px_minmax(0,1fr)]">
        <span className="text-ui text-muted">{label}</span>
        <span className="flex min-w-0 items-center gap-2">
          <Select
            value={current?.id ?? ""}
            disabled={!canEdit || set.isPending}
            onValueChange={(value) => {
              const picked = candidates.find((option) => option.profileId === value);
              if (picked !== undefined) set.mutate({ projectId, kind, profileId: picked.profileId });
            }}
          >
            {/* The select takes the row, its built-in chip inside it after the name (review-settings.webp). */}
            <SelectTrigger className="h-[34px] w-full" aria-label={label}>
              <span className="flex min-w-0 items-center gap-2">
                <SelectValue placeholder={currentDisplayName ?? "–"}>{currentDisplayName}</SelectValue>
                {(current?.builtInKind ?? null) === null ? null : (
                  <Chip className="h-5 shrink-0 px-1.5 font-mono text-[11px]">{t("draft.builtIn")}</Chip>
                )}
              </span>
            </SelectTrigger>
            <SelectContent>
              {candidates.map((option) => (
                <SelectItem key={option.profileId} value={option.profileId} data-profile={option.displayName}>
                  {option.displayName}
                </SelectItem>
              ))}
              {currentFallback === null ? null : (
                <SelectItem value={currentFallback.id} data-profile={currentFallback.displayName}>
                  {currentFallback.displayName}
                </SelectItem>
              )}
            </SelectContent>
          </Select>
        </span>
      </div>
      {set.error === null ? null : <p role="alert" className="pb-2 text-xs text-red">{errorText(set.error)}</p>}
    </div>
  );
};
