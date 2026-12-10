// Milestone 12's task-page scenes (../README.md, screen 3), added to milestone 10's `m10.scenes`
// before `m10.mount()`. CALC-204, a prompt task Sam Rivera started on the "Claude Code" profile,
// paid by Sam's own Claude subscriptions, Automatic: Work, then Personal (Account › Claude's order;
// Northwind is kept to billing-platform). Scenes:
//   moveon  task-claude-limit: Work reached its 5-hour limit; the task continues on Personal.
//   all     task-claude-wait: every subscription it may use is at a limit; it waits for 15:40.
//   limit, week  the same wait with one subscription, as approved (not rendered on their own).
// Exposes `CCT` with the pieces the state board and the phone reuse. Loaded after
// `../../m10-thread/html/m10.js` and `cc.js`. All data is demo data.
window.CCT = (() => {
  const { mono, faint, dot, av, add, del, sep, recovered, um, prose, fold, step, steps, gfoot, composer, prop, group, prCard, live } = m10.parts;
  const { ic, mark } = CC;

  // ── The thread's new parts ──────────────────────────────────────────────────────────────
  /** A subscription turn's footer: its tokens, and what paid instead of a cost. */
  const subFoot = (turn, inTok, outTok, reason, who = "your", name = null) =>
    gfoot([`Turn ${turn}`, "High", `${inTok} in`, `${outTok} out`, `${reason} reasoning`, name === null ? `on ${who} Claude subscription` : `on ${who} Claude subscription · ${name}`]);
  /** The line at the limit: a stop that isn't an error, as the budget hold's line is, with Stop. */
  const limitLine = ({ week = false, stop = true } = {}) =>
    `<div class="notice limit">${ic("circle-pause")}<span>${week
      ? `Claude's weekly limit is reached. Continues on Monday 14 Dec at ${mono("09:00")}.`
      : `Claude's usage limit is reached. Continues at ${mono("15:40")}.`}</span>${week ? "" : '<span class="m">· 5-hour session</span>'}${stop ? `<span class="btn xs">${ic("square")}Stop</span>` : ""}</div>`;
  /** After the window reset: the same line, past tense, then the turn carries on. */
  const resumedLine = (held = "1h 4m") =>
    `<div class="notice">${ic("circle-play")}<span>Continued at ${mono("15:40")}, when the 5-hour session reset.</span><span class="m">· waited ${held}</span></div>`;
  /** Q366: the payer's subscription is gone; the task needs that member, in amber. */
  const goneNy = ({ last = false } = {}) => last
    ? `<div class="ny" role="group" aria-label="Needs you"><div class="t">${ic("key-round")}Needs you</div>
      <div class="q">Claude Code can't continue: none of your Claude subscriptions can be used for calculator now.</div>
      <div class="acts"><span class="btn sm amber">${mark(14, true)}Connect one in Account › Claude</span><span class="btn sm">Reopen on another profile</span></div>
      <div class="foot">The work so far is saved. It continues once you connect one for calculator.</div></div>`
    : `<div class="ny" role="group" aria-label="Needs you"><div class="t">${ic("key-round")}Needs you</div>
      <div class="q">Claude Code can't continue: your Claude subscription was disconnected.</div>
      <div class="acts"><span class="btn sm amber">${mark(14, true)}Connect it in Account › Claude</span><span class="btn sm">Reopen on another profile</span></div>
      <div class="foot">The work so far is saved. It continues once you connect it again.</div></div>`;

  // ── Several subscriptions (the maintainer, 2026-12-09) ──────────────────────────────────
  /** The common case: one reached a limit, and the next turn moves down the list. Nothing waits. */
  const switchLine = ({ from = "Work", to = "Personal", at = "14:52", others = false, ended = false } = {}) =>
    `<div class="notice">${ic("circle-arrow-right")}<span>${others
      ? "Reached a 5-hour limit; continuing on another of Sam's Claude subscriptions."
      : ended ? `${from}'s sign-in ended; continuing on ${to}.` : `${from} reached its 5-hour limit; continuing on ${to}.`}</span><span class="m">· ${mono(at)}</span></div>`;
  /** It waits only when every one it may use is at a limit: until the earliest reset, with Stop. */
  const allLine = ({ week = false, stop = true } = {}) =>
    `<div class="notice limit">${ic("circle-pause")}<span>${week
      ? `All your Claude subscriptions are at their limits. Continues on Friday 11 Dec at ${mono("18:00")} on Personal.`
      : `All your Claude subscriptions are at their limits. Continues at ${mono("15:40")} on Work.`}</span>${stop ? `<span class="btn xs">${ic("square")}Stop</span>` : ""}</div>`;
  /** A task pinned to one waits at that one's limit, and can be let go to Automatic. */
  const pinnedLine = () =>
    `<div class="notice limit">${ic("circle-pause")}<span>Pinned to Personal, at its 5-hour limit. Continues at ${mono("17:10")}.</span><span class="btn xs">${ic("square")}Stop</span><span class="btn xs">Switch to Automatic</span></div>`;
  const resumedOn = () =>
    `<div class="notice">${ic("circle-play")}<span>Continued at ${mono("15:40")} on Work, when its 5-hour session reset.</span><span class="m">· waited 39 min</span></div>`;

  // ── CALC-204: the search box, 14 turns in ───────────────────────────────────────────────
  const ask = "<p>Add a search box to the history panel: filter past results by expression or value as you type, highlight the match, and show “No results” when nothing matches. Keyboard-first: <b>/</b> focuses it.</p>";
  const run14 = steps([
    step({ icon: "pencil", verb: "Edited", sub: "src/history/highlight.tsx", res: add(34), go: "diff" }),
    step({ icon: "pencil", verb: "Edited", sub: "src/history/panel.tsx", res: add(8) + del(3), go: "diff" }),
  ], subFoot(14, "118k", "8.9k", "2.4k"));
  /** The same turn when several pay: the footer names the one that paid. */
  const run14w = steps([
    step({ icon: "pencil", verb: "Edited", sub: "src/history/highlight.tsx", res: add(34), go: "diff" }),
    step({ icon: "pencil", verb: "Edited", sub: "src/history/panel.tsx", res: add(8) + del(3), go: "diff" }),
  ], subFoot(14, "118k", "8.9k", "2.4k", "your", "Work"));
  const run15p = steps([
    step({ icon: "terminal", verb: "Ran", sub: "pnpm test history", res: `<span class="r ok">${ic("check")}exit 0</span>` }),
    step({ icon: "pencil", verb: "Edited", sub: "src/history/panel.tsx", res: add(6), go: "diff" }),
  ], subFoot(15, "64.2k", "3.1k", "0.9k", "your", "Personal"));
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
  // ── The panel (revised 2026-12-10 for product people) ─────────────────────────────────────
  // The simpler task panel of `../../task-review-simpler/` (approved 2026-12-10): Pull request,
  // Driven by, Agent with its model as a tag, Time, then a folded Details. Paid by sits after Time,
  // in the slot Cost takes on a key's task near its budget: a task on members' subscriptions costs
  // the organization nothing, so Cost never shows there, and Paid by is the payer's one control on
  // it. A task on a key has no Paid by row: its key is in Details, beside the model, as today.
  // Everything the old panel's Usage and Session groups said moved to Details' Cost and Runner.
  const tokensOf = { limit: "1.31M in · 92.4k out", moveon: "1.35M in · 94.1k out", all: "1.37M in · 95.5k out" };
  /**
   * Details' groups for a task on subscriptions. `pay`: what the payer reads under Cost: the one
   * paying now, a wait, or nothing (to anyone else, or with one subscription and no wait).
   */
  const subGroups = ({ figures = "moveon", pay = null, several = true, viewer = "you", box = "Running · turn 15", saved = "After turn 14 · 211 kB", turns = "15" } = {}) => [
    group("Task", [prop("Started by", `${av("SR")}Sam Rivera`), prop("Model", "Claude Opus 5.5"), prop("Effort", "High"), prop("Profile", "Claude Code")]),
    group("Cost", [
      prop("So far", `None<span class="faint">· ${several ? "subscriptions" : "a subscription"}</span>`),
      ...(viewer === "you" && pay !== null ? [pay] : []),
      prop("Tokens", mono(tokensOf[figures])), prop("Reasoning", mono("22.6k")), prop("Agent time", mono("41 min")),
    ]),
    group("Code", [prop("Repo", mono("acme/calculator-web")), prop("Branch", mono("ostra/calc-204-history-search"))]),
    group("Runner", [
      prop("Runs on", mono("build-fleet-03")), prop("Kind", `Pool<span class="faint">· Docker</span>`),
      prop("Box", `${box.split(" · ")[0]}<span class="faint">· ${box.split(" · ")[1]}</span>`),
      prop("Saved work", `${saved.split(" · ")[0]}<span class="faint mono">· ${saved.split(" · ")[1]}</span>`), prop("Turns", mono(turns)),
    ]),
  ].join("");
  const payingNow = () => prop("Paying now", `${CC.mark(14, true)}Personal<span class="faint">· since ${mono("14:52")}</span>`);
  const waitsUntil = (note = "Work resets first") => prop("Waits until", `${mono("15:40")}${note ? `<span class="faint">· ${note}</span>` : ""}`);
  /** The rows, Paid by, and Details (folded unless `open`). */
  const subPanel = ({ viewer = "you", several = true, mode = "Automatic", time = "54 min", open = false, groups = {} } = {}) => {
    const paid = several
      ? CC.paidBy(viewer === "you" ? "you" : "Sam", { mode, edit: viewer === "you" })
      : CC.paidBy(viewer === "you" ? "you" : "Sam");
    return RB.panel(
      { prs: ['<span class="f">None yet</span>'], driven: RB.person("SR", "Sam Rivera", viewer === "you"), agent: "Claude Code", model: "Opus 5.5", time },
      { extra: paid, open, groups: subGroups({ several, viewer, ...groups }) },
    );
  };
  const props = ({ week = false, viewer = "you" } = {}) =>
    subPanel({ viewer, several: false, time: "52 min", groups: { figures: "limit", pay: prop("Waits until", week ? `Mon 14 Dec, ${mono("09:00")}` : mono("15:40")), box: "Idle · stops in 11 min", turns: "14" } });
  // The header says what's happening, as the simpler page's does; when it started and where it
  // runs are the panel's (Time, and Details' Runner).
  const status = ({ week = false } = {}) =>
    `<span class="st">${dot("grey")}Waiting · usage limit</span><span class="sep">·</span><span class="muted">${week ? `continues Monday 14 Dec at <span class="mono">09:00</span>` : `continues at <span class="mono">15:40</span>`}</span>`;
  const theComposer = ({ week = false } = {}) => composer({
    ph: "Message Claude Code…", model: "Claude Opus 5.5",
    hint: week ? "Claude's weekly limit is reached. Send holds your message until Monday, 09:00." : `Claude's limit is reached. Send holds your message until ${"15:40"}.`,
  });

  const scene = ({ week = false } = {}) => () => ({
    key: "CALC-204 · from a prompt", title: "Search the history panel", viewer: "SR",
    status: status({ week }),
    tabs: [["Activity", ""], ["Changes", "4"], ["Checks", ""]],
    bar: `${seg}<span class="btn sm">${ic("square-terminal")} Take it local</span><span class="btn sm">${ic("square")} Stop</span>`,
    thread: thread({ week }),
    composer: theComposer({ week }),
    props: props({ week }),
    live: { key: "CALC-192", title: "Search the history panel", doing: "CALC-204 · Waiting · usage limit", dot: "grey" },
  });
  m10.scenes.limit = scene();
  m10.scenes.week = scene({ week: true });

  // ── Several subscriptions: the task moves on, or waits when every one is at a limit ───────
  const head5 = () => `
    ${um("Sam Rivera", "14:20", ask)}
    ${fold("Read 6 files, searched the code twice", { at: "14:20" })}
    ${prose("<p>The panel renders straight from the store's list, so the filter can live in the panel: a <code>useHistorySearch</code> hook, the box above the list, and tests beside the store's.</p>")}
    ${fold("Edited 3 files, ran 2 commands", { tail: recovered() })}
    ${prose("<p>The search box filters as you type, <b>/</b> focuses it, and an empty match shows “No results”. <code>pnpm test history</code> passes.</p>")}
    ${um("Sam Rivera", "14:41", "<p>Highlight the matched part of the expression too, not only the row.</p>")}
    ${fold("Edited 2 files", { at: "14:41", open: true })}
    ${run14w}
    ${switchLine()}`;
  const moveonThread = () => `${head5()}
    ${live(`Running ${mono("pnpm test history")}`, `${sep} 3 steps done ${sep} ${mono("1:12")}`)}`;
  const allThread = () => `${head5()}
    ${fold("Ran 1 command, edited 1 file", { at: "14:52", open: true })}
    ${run15p}
    ${allLine()}
    ${um("Sam Rivera", "15:02", "<p>When it continues, also clear the search on Esc.</p>", { tag: "held until 15:40" })}`;
  const props2 = ({ waiting = false, viewer = "you", open = false } = {}) => subPanel({
    viewer, time: waiting ? "61 min" : "54 min", open,
    groups: waiting
      ? { figures: "all", pay: waitsUntil(), box: "Idle · stops in 11 min", saved: "After turn 15 · 214 kB" }
      : { figures: "moveon", pay: payingNow() },
  });
  const tabs3 = [["Activity", ""], ["Changes", "4"], ["Checks", ""]];
  m10.scenes.moveon = () => ({
    key: "CALC-204 · from a prompt", title: "Search the history panel", viewer: "SR",
    status: `<span class="st">${dot("teal")}Running</span><span class="sep">·</span><span class="muted">Running <span class="mono">pnpm test history</span></span>`,
    tabs: tabs3,
    bar: `${seg}<span class="btn sm">${ic("square-terminal")} Take it local</span><span class="btn sm">${ic("square")} Stop</span>`,
    thread: moveonThread(), bottom: true,
    composer: composer({ ph: "Message Claude Code…", model: "Claude Opus 5.5", interrupt: true, hint: "Send reaches Claude Code at its next step. Interrupt and send stops the turn first." }),
    props: props2(),
    live: { key: "CALC-192", title: "Search the history panel", doing: "CALC-204 · Running pnpm test history", dot: "teal" },
  });
  m10.scenes.all = () => ({
    key: "CALC-204 · from a prompt", title: "Search the history panel", viewer: "SR",
    status: `<span class="st">${dot("grey")}Waiting · usage limit</span><span class="sep">·</span><span class="muted">continues at <span class="mono">15:40</span> on Work</span>`,
    tabs: tabs3,
    bar: `${seg}<span class="btn sm">${ic("square-terminal")} Take it local</span><span class="btn sm">${ic("square")} Stop</span>`,
    thread: allThread(),
    composer: composer({ ph: "Message Claude Code…", model: "Claude Opus 5.5", hint: "Your Claude subscriptions are at their limits. Send holds your message until 15:40." }),
    props: props2({ waiting: true }),
    live: { key: "CALC-192", title: "Search the history panel", doing: "CALC-204 · Waiting · usage limit", dot: "grey" },
  });

  return { subFoot, limitLine, resumedLine, goneNy, run14, run14w, run15p, thread, props, props2, status, ask, prCard, sep,
    switchLine, allLine, pinnedLine, resumedOn, subPanel, subGroups, payingNow, waitsUntil };
})();
