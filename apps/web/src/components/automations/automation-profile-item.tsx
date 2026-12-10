import { SelectItem } from "@/components/ui/select";
import type { RouterOutputs } from "@/lib/trpc";

// An automation's profile picker (milestone 12, F-018/c9, Q366): a task no member started can't use
// a profile paid by members' Claude subscriptions, so the picker shows that profile disabled, with
// the reason in `agentProfiles.forStart`'s own words (`automationRefusal`).

export type AutomationProfile = RouterOutputs["agentProfiles"]["forStart"][number];

/** The option's words: the name, and under it the reason it can't be picked. */
export const AutomationProfileText = ({ profile }: { readonly profile: AutomationProfile }) =>
  profile.automationRefusal === null ? (
    <>{profile.name}</>
  ) : (
    <span className="flex min-w-0 flex-col py-0.5" data-refused="true">
      <span className="truncate text-muted">{profile.name}</span>
      <span className="whitespace-normal text-[12.5px] leading-snug text-faint">{profile.automationRefusal}</span>
    </span>
  );

/** One profile in the picker: disabled, at full contrast, when an automation can't use it. */
export const AutomationProfileItem = ({ profile }: { readonly profile: AutomationProfile }) => (
  <SelectItem
    value={profile.profileId}
    disabled={profile.automationRefusal !== null}
    data-profile={profile.name}
    className={profile.automationRefusal === null ? undefined : "h-auto max-w-[340px] items-start py-1 data-[disabled]:opacity-100"}
  >
    <AutomationProfileText profile={profile} />
  </SelectItem>
);
