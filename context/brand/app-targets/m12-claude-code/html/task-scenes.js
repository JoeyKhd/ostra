// Milestone 12's task-page scenes (../README.md, screen 3), added to milestone 10's `m10.scenes`
// before `m10.mount()`. CALC-204, a prompt task Sam Rivera started on the "Claude Code" profile,
// paid by Sam's own Claude subscription. Exposes `CCT` with the pieces the state board and the
// phone reuse. Loaded after `../../m10-thread/html/m10.js` and `cc.js`. All data is demo data.
window.CCT = (() => {
  const { mono, faint, dot, av, add, del, sep, recovered, um, prose, fold, step, steps, gfoot, composer, prop, group, prCard } = m10.parts;
  const { ic, mark } = CC;

  // ── The thread's new parts ──────────────────────────────────────────────────────────────
  /** A subscription turn's footer: its tokens, and what paid instead of a cost. */
  const subFoot = (turn, inTok, outTok, reason, who = "your") =>
    gfoot([`Turn ${turn}`, "High", `${inTok} in`, `${outTok} out`, `${reason} reasoning`, `on ${who} Claude subscription`]);
  /** The line at the limit: a stop that isn't an error, as the budget hold's line is, with Stop. */
  const limitLine = ({ week = false, stop = true } = {}) =>
    `<div class="notice limit">${ic("circle-pause")}<span>${week
      ? `Claude's weekly limit is reached. Continues on Monday 14 Dec at ${mono("09:00")}.`
      : `Claude's usage limit is reached. Continues at ${mono("15:40")}.`}</span>${week ? "" : '<span class="m">· 5-hour session</span>'}${stop ? `<span class="btn xs">${ic("square")}Stop</span>` : ""}</div>`;
  /** After the window reset: the same line, past tense, then the turn carries on. */
  const resumedLine = (held = "1h 4m") =>
    `<div class="notice">${ic("circle-play")}<span>Continued at ${mono("15:40")}, when the 5-hour session reset.</span><span class="m">· waited ${held}</span></div>`;
  /** Q366: the payer's subscription is gone; the task needs that member, in amber. */
  const goneNy = () =>
    `<div class="ny" role="group" aria-label="Needs you"><div class="t">${ic("key-round")}Needs you · subscription</div>
      <div class="q">Your Claude subscription was disconnected, so Claude Code can't take another turn on this task you started.</div>
      <div class="acts"><span class="btn sm amber">${mark(14, true)}Connect it in Account › Claude</span><span class="btn sm">Reopen on a profile paid by a key</span></div>
      <div class="foot">The work so far is saved. The task continues on your subscription once you connect it again.</div></div>`;

  // ── CALC-204: the search box, 14 turns in ───────────────────────────────────────────────
  const ask = "<p>Add a search box to the history panel: filter past results by expression or value as you type, highlight the match, and show “No results” when nothing matches. Keyboard-first: <b>/</b> focuses it.</p>";
  const run14 = steps([
    step({ icon: "pencil", verb: "Edited", sub: "src/history/highlight.tsx", res: add(34), go: "diff" }),
    step({ icon: "pencil", verb: "Edited", sub: "src/history/panel.tsx", res: add(8) + del(3), go: "diff" }),
  ], subFoot(14, "118k", "8.9k", "2.4k"));
  const thread = ({ week = false } = {}) => `
    ${um("Sam Rivera", "14:20", ask)}
    ${fold("Read 6 files, searched the code twice", { at: "14:20" })}
    ${prose("<p>The panel renders straight from the store's list, so the filter can live in the panel: a <code>useHistorySearch</code> hook, the box above the list, and tests beside the store's.</p>")}
    ${fold("Edited 3 files, ran 2 commands", { tail: recovered() })}
    ${prose("<p>The search box filters as you type, <b>/</b> focuses it, and an empty match shows “No results”. <code>pnpm test history</code> passes.</p>")}
    ${um("Sam Rivera", "14:41", "<p>Highlight the matched part of the expression too, not only the row.</p>")}
    ${fold("Edited 2 files", { at: "14:41", open: true })}
    ${run14}
    ${limitLine({ week })}
    ${um("Sam Rivera", "15:02", "<p>When it continues, also clear the search on Esc.</p>", { tag: week ? "held until Monday" : "held until 15:40" })}`;

  const seg = `<span class="seg"><span>${ic("app-window")} Preview</span><span class="on">${ic("panel-right")} Properties</span></span><span class="ib">${ic("link")}</span>`;
  const driverSR = `${av("SR")}Sam Rivera<span class="faint">· you</span>`;
  const props = ({ week = false, viewer = "you" } = {}) => [
    group("Properties", [
      prop("Status", `${dot("grey")}Waiting · usage limit`),
      prop("Driver", viewer === "you" ? driverSR : `${av("SR")}Sam Rivera`),
      prop("Agent", "Claude Code"), prop("Model", "Claude Opus 5.5"), prop("Profile", "Claude Code"),
      CC.paidBy(viewer === "you" ? "you" : "Sam"),
      prop("Effort", "High"), prop("Runner", mono("build-fleet-03")),
    ]),
    group("Usage", [
      prop("Tokens", mono("1.31M in · 92.4k out")), prop("Reasoning", mono("21.7k")),
      prop("Spend", `None<span class="faint">· a subscription</span>`), prop("Time", mono("52 min")),
    ]),
    group("Code", [prop("Repo", mono("acme/calculator-web")), prop("Branch", mono("ostra/calc-204-history-search")), prop("PR", faint("None yet"))]),
    group("Session", [
      prop("Waits until", week ? `Mon 14 Dec, ${mono("09:00")}` : mono("15:40")),
      prop("Box", `Idle<span class="faint">· stops in 11 min</span>`),
      prop("Saved work", `After turn 14<span class="faint mono">· 211 kB</span>`), prop("Turns", mono("14")),
    ]),
  ].join("");
  const status = ({ week = false } = {}) =>
    `<span class="st">${dot("grey")}Waiting · usage limit</span><span class="sep">·</span><span class="muted">${week ? `continues Monday 14 Dec at <span class="mono">09:00</span>` : `continues at <span class="mono">15:40</span>`}</span><span class="sep">·</span><span class="muted">Started 52 min ago on <span class="mono">build-fleet-03</span></span>`;
  const theComposer = ({ week = false } = {}) => composer({
    ph: "Message Claude Code…", model: "Claude Opus 5.5",
    hint: week ? "Claude's weekly limit is reached. Send holds your message until Monday, 09:00." : `Claude's limit is reached. Send holds your message until ${"15:40"}.`,
  });

  const scene = ({ week = false } = {}) => () => ({
    key: "CALC-204 · from a prompt", title: "Search the history panel", viewer: "SR",
    status: status({ week }),
    tabs: [["Activity", ""], ["Changes", "4"], ["Checks", ""], ["Event log", "212"]],
    bar: `${seg}<span class="btn sm">${ic("square-terminal")} Take it local</span><span class="btn sm">${ic("square")} Stop</span>`,
    thread: thread({ week }),
    composer: theComposer({ week }),
    props: props({ week }),
    live: { key: "CALC-192", title: "Search the history panel", doing: "CALC-204 · Waiting · usage limit", dot: "grey" },
  });
  m10.scenes.limit = scene();
  m10.scenes.week = scene({ week: true });

  return { subFoot, limitLine, resumedLine, goneNy, run14, thread, props, status, ask, prCard, sep };
})();
