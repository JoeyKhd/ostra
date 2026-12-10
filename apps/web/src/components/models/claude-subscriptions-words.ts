import { plural, t } from "@/lib/messages";

// The words of Models › Keys' `Claude subscriptions` (milestone 12, F-018/c10, c11; ticket 18).

/**
 * What the switch does when it's turned (F-018/c10): turning it off asks first, since the profiles
 * paid by subscriptions stop starting tasks; turning it on saves at once.
 */
export const switchMove = (next: boolean): "ask" | "save" => (next ? "save" : "ask");

/**
 * The turn-off dialog's body: the profiles paid by members' subscriptions, the tasks on them
 * running now (each finishes its current step, then waits), and that members stay connected.
 */
export const turnOffBody = (profiles: number, running: number): string => {
  const profilesLine = profiles === 0 ? t("models.subscriptions.confirmProfilesNone") : plural(profiles, "models.subscriptions.confirmProfilesOne", "models.subscriptions.confirmProfilesMany");
  const runningLine =
    profiles === 0 && running === 0
      ? null
      : running === 0
        ? t("models.subscriptions.confirmRunningNone")
        : plural(running, "models.subscriptions.confirmRunningOne", "models.subscriptions.confirmRunningMany");
  return [profilesLine, runningLine, t("models.subscriptions.confirmStay")].filter((line) => line !== null).join(" ");
};

/** The panel's Profiles: the first profile paid by subscriptions, and how many more. `null`: none. */
export const profilesLine = (names: readonly string[]): { readonly first: string; readonly more: number } | null => {
  const sorted = [...names].sort((a, b) => a.localeCompare(b));
  const [first] = sorted;
  return first === undefined ? null : { first, more: sorted.length - 1 };
};
