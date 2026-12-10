import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/messages";

import { RulesSection, presetOrder } from "./rules-section";

// F-026/c1: the profile editor's approval rule presets. A preset's rules come from the API, so a
// press before they load added nothing and opened nothing (the e2e run of 2026-12-10 caught it).

const render = (presetsReady: boolean): string =>
  renderToStaticMarkup(
    <RulesSection rules={[]} openKey={null} readOnly={false} coverage={undefined} onChange={() => undefined} onOpen={() => undefined} onPreset={() => undefined} presetsReady={presetsReady} onCustom={() => undefined} />,
  );

/** Each preset button's words and whether it's disabled, in the order the section draws them. */
const presetButtons = (html: string): { readonly words: string; readonly disabled: boolean }[] => {
  const row = /data-testid="rule-presets"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  return [...row.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].map((match) => ({
    words: (match[2] ?? "").replace(/<[^>]+>/g, "").trim(),
    disabled: (match[1] ?? "").includes(" disabled=\"\""),
  }));
};

describe("the approval rule presets", () => {
  it("F-026/c1: each preset waits, disabled, until its rules have loaded", () => {
    const waiting = presetButtons(render(false));
    expect(waiting.map((button) => button.words)).toEqual(presetOrder.map((preset) => t(`agentProfiles.presets.${preset}`)));
    expect(waiting.every((button) => button.disabled)).toBe(true);
  });

  it("F-026/c1: once they have, each preset not in the profile can be pressed", () => {
    const ready = presetButtons(render(true));
    expect(ready).toHaveLength(presetOrder.length);
    expect(ready.some((button) => button.disabled)).toBe(false);
  });
});
