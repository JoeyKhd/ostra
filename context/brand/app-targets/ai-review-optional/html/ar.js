// Optional AI review's parts and task-page scenes (../README.md). Loaded after milestone 10's
// `../../m10-thread/html/m10.js`, before `m10.mount()`: it adds the scenes `offer` and `again` to
// `m10.scenes` and exposes `AR` with the parts the state board and the phone reuse. CALC-192 is
// milestone 10's S2 a little later: PR #483 is open, CI passed, and calculator's automatic AI review
// is off. Sam Rivera drives and is the one viewing. All data is demo data.
window.AR = (() => {
  const { ic } = m9;
  const { mono, faint, dot, av, sep, um, prose, fold, result, prCard, composer, prop, group } = m10.parts;

  // ── The line ───────────────────────────────────────────────────────────────────────────────
  const btn = (label, { focus = false } = {}) => `<span class="btn xs${focus ? " focus" : ""}" role="button">${label}</span>`;
  const link = (label) => `<span class="teal">${label}</span>`;
  /**
   * The AI review's line at the end of a code task's thread. `offer`: no review ran on the PR yet;
   * `waiting` and `running`: a review a member asked for (`asker`) or the automatic one (`asker`
   * null); `result`: the newest round's result, the pushes since it, and Review again.
   */
  const line = (state, { prs = "PR #483", n = 1, outcome = "nothing blocking", since = 0, asker = "Sam Rivera", canDrive = true, again = true, focus = false } = {}) => {
    const who = asker === null ? "" : `<span class="f">, asked by ${asker}</span>`;
    switch (state) {
      case "offer":
        return `<div class="arl" data-state="offer">${ic("scan-search")}<span>No AI review of ${prs} yet.</span>${canDrive ? btn("Review with AI", { focus }) : ""}</div>`;
      case "waiting":
        return `<div class="arl" data-state="waiting">${ic("hourglass")}<span>AI review: waiting for a runner${who}</span>${sep}${link("Open the review task")}</div>`;
      case "running":
        return `<div class="arl" data-state="running"><span class="spin"></span><span>AI review: running${who}</span>${sep}${link("Open the review task")}</div>`;
      case "result":
        return `<div class="arl" data-state="result">${ic("scan-search")}<span>AI review round ${n}: ${outcome}</span>${since > 0 ? `${sep}<span class="f">${since === 1 ? "1 push since" : `${since} pushes since`}</span>` : ""}${sep}${link("Open the review task")}${canDrive && again ? btn("Review again", { focus }) : ""}</div>`;
      default:
        throw new Error(state);
    }
  };
  /** The button's tooltip, on hover or keyboard focus. */
  const tip = `<div class="arl-tip">Starts a read-only review of PR #483 on the <b style="font-weight:500;color:var(--text)">Review</b> profile, Claude Sonnet 5.5. It posts its findings on GitHub, and the blocking ones go to OpenCode.</div>`;

  // ── The PR card's CI line, in the live words (task.ci.*) ────────────────────────────────────
  const ciPassed = "CI on GitHub passed · 4 jobs";
  const ciRunning = (auto) => `<span class="spin"></span>CI on GitHub: running, 2 of 4 jobs done${auto ? '<span class="faint">· then the AI review</span>' : ""}`;
  const pr = (ci) => prCard({ n: 483, title: "Add a history panel", a: 214, d: 18, ci });

  // ── CALC-192, past milestone 10's S2: the PR is open and CI passed ───────────────────────────
  const opened = () => `
    ${um("Sam Rivera", "14:37", "<p>Set the expressions in the mono font, like the display.</p>")}
    ${fold("Edited 1 file, ran 1 command", { at: "14:37" })}
    ${prose("<p>The expressions are in Plex Mono now, at the display's size.</p>")}
    ${um("Sam Rivera", "14:44", "<p>Looks right. Open the PR.</p>")}
    ${fold("Ran 2 commands", { at: "14:44" })}
    ${prose("<p>Done. The pull request adds the store, the panel and 14 tests, and the whole suite passes:</p><ul><li><b>Desktop:</b> the panel sits beside the keypad, newest result first.</li><li><b>Phones:</b> a sheet behind the <b>History</b> button.</li><li><b>Use:</b> replaces the display, as you chose.</li></ul>")}
    ${result("git-commit-horizontal", `Pushed ${mono("ostra/calc-192-history-panel")} ${sep} 3 checks passed in the box`)}
    ${pr(ciPassed)}`;
  // After an asked-for round 1 (nothing blocking, one nit), Sam acts on the nit and the agent pushes.
  const later = () => `
    ${um("Sam Rivera", "15:31", "<p>The review's nit is right: handle Enter in the panel, so it does what the README says.</p>")}
    ${fold("Edited 2 files, ran 1 command", { at: "15:31" })}
    ${prose("<p>Enter now puts the selected result back in the display, as <b>Use</b> does, and a test covers it.</p>")}
    ${result("git-commit-horizontal", `Pushed ${mono("ostra/calc-192-history-panel")} ${sep} 3 checks passed in the box`)}`;

  const seg = `<span class="seg"><span>${ic("app-window")} Preview</span><span class="on">${ic("panel-right")} Properties</span></span><span class="ib">${ic("link")}</span>`;
  const bar = `${seg}<span class="btn sm">${ic("git-pull-request")} PR #483</span><span class="btn sm">${ic("square-terminal")} Take it local</span>`;
  const status = (sub, box) => `<span class="st">${dot("green")}In review · ${sub}</span><span class="sep">·</span><span class="muted">PR #483</span><span class="sep">·</span><span class="muted">${box}</span>`;
  const count = (used, limit) => `${mono(String(used))}<span class="muted">of ${limit}</span>`;
  // The Rounds group's labels are 124px wide, as task-rounds.tsx draws them.
  const rprop = (k, v) => prop(k, v).replace('class="prop"', 'class="prop k124"');
  // The status wraps, as task-properties.tsx lets it (`break-words`), at its ` · ` when it can.
  const sprop = (k, v) => prop(k, v).replace('class="prop"', 'class="prop wrap"');
  const props = ({ again = false } = {}) => [
    group("Properties", [sprop("Status", `${dot("green")}<span>In review · <span class="nw">waiting for a reviewer</span></span>`), prop("Driver", `${av("SR")}Sam Rivera<span class="faint">· you</span>`), prop("Agent", "OpenCode"), prop("Model", "Claude Sonnet 5.5"), prop("Effort", "High"), prop("Runner", mono("build-fleet-03"))]),
    group("Usage", [prop("Tokens", mono(again ? "212k in · 29.8k out" : "168k in · 24.1k out")), prop("Reasoning", mono(again ? "7.4k" : "6.2k")), prop("Spend", `${mono(again ? "$2.71" : "$2.14")}<span class="muted" style="margin-left:-2px">of $25.00</span>`), prop("Time", mono(again ? "61 min" : "48 min"))]),
    group("Code", [prop("Repo", mono("acme/calculator-web")), prop("Branch", mono("ostra/calc-192-history-panel")), prop("PR", `<span class="teal">#483</span><span class="muted">· open</span>`), prop("Checks", `<span class="ck">${ic("circle-check")}</span>3 of 3 passed<span class="faint">· in the box</span>`), prop("CI", `<span class="ck">${ic("circle-check")}</span>Passed<span class="faint">· 4 jobs</span>`)]),
    group("Rounds", again
      ? [rprop("CI", count(0, 2)), rprop("Findings", count(0, 2)), rprop("Automatic turns", count(0, 4))]
      : [rprop("CI", count(0, 2)), rprop("Automatic turns", count(0, 4))], again ? "since 15:31" : "since the task started"),
    group("Session", [prop("Box", `Idle<span class="faint">· stops in ${again ? "13" : "9"} min</span>`), prop("Saved work", `After turn ${again ? "5" : "4"}<span class="faint mono">· ${again ? "201" : "193"} kB</span>`), prop("Turns", mono(again ? "5" : "4"))]),
  ].join("");

  const scene = ({ again = false } = {}) => () => ({
    key: "CALC-192 · from a prompt", title: "Add a history panel", viewer: "SR",
    status: status("waiting for a reviewer", `box idle, stops in ${again ? "13" : "9"} min`),
    tabs: [["Activity", ""], ["Changes", again ? "7" : "6"], ["Checks", ""], ["Event log", again ? "231" : "192"]],
    bar, thread: again ? `${opened()}${later()}${line("result", { since: 1 })}` : `${opened()}${line("offer")}`,
    composer: composer({ ph: "Message OpenCode…", hint: "The box is idle. Send starts the next turn in it." }),
    props: props({ again }),
    live: { key: "CALC-192", doing: "CALC-192 · In review · PR #483", dot: "green" },
  });
  m10.scenes.offer = scene();
  m10.scenes.again = scene({ again: true });

  return { line, tip, btn, pr, ciPassed, ciRunning, opened, later, status };
})();
