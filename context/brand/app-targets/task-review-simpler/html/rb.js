// A simpler task page's parts and scenes (../README.md). Loaded after milestone 10's
// `../../m10-thread/html/m10.js`, before `m10.mount()`: it adds this set's scenes to `m10.scenes`
// and exposes `RB` with the parts the phone and the state boards reuse.
// CALC-192 is milestone 10's task a little later: PR #483 is open on acme/calculator-web. Sam Rivera
// started it and drives it; Alex Kim and Priya Shah review it. CALC-205 is the two-repo task.
// The words are a product manager's first and a developer's second. All data is demo data.
window.RB = (() => {
  const { ic } = m9;
  const { mono, dot, av, sep, um, prose, fold, live, composer, prop, group } = m10.parts;

  // ── Marks: GitHub's (the panel's components/github/github-mark.tsx) and Linear's (milestone 11) ──
  const GH = "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z";
  const LIN = "M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z";
  const gh = (size = 16, cls = "gh") => `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="${GH}"/></svg>`;
  const lin = (size = 14) => `<svg class="lin" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="#5E6AD2" d="${LIN}"/></svg>`;
  const teal = (x) => `<span class="teal">${x}</span>`;
  const ext = (x) => `<span class="teal">${x}${ic("arrow-up-right")}</span>`;
  const f = (x) => `<span class="f">${x}</span>`;
  const cls = (icon, c) => ic(icon).replace("<i ", `<i class="${c}" `);

  // ── The pull request bar: one line above the composer, a summary under its chevron ──────────────
  // The state's mark: a machine at work spins, a person we wait for is a still ring, the viewer's turn
  // is an amber dot, done is a green check, a problem is red, merged is the merge mark.
  const MARK = {
    run: '<span class="spin"></span>',
    wait: ic("circle-dot"),
    you: '<span class="dot amber"></span>',
    done: ic("circle-check"),
    bad: ic("circle-x"),
    merged: ic("git-merge"),
  };
  const mark = (state) => `<span class="si ${state}">${MARK[state]}</span>`;
  const diff = (a, d) => `<span class="diff"><span class="a">+${a}</span><span class="d">−${d}</span></span>`;
  /** The one action whose label follows the state. Always names GitHub when it goes there. */
  const GO = {
    open: `<span class="btn sm primary" role="link">Open on GitHub${ic("arrow-up-right")}</span>`,
    review: `<span class="btn sm primary" role="link">Review on GitHub${ic("arrow-up-right")}</span>`,
    merge: `<span class="btn sm primary" role="link">Merge on GitHub${ic("arrow-up-right")}</span>`,
    ask: `<span class="btn sm primary" role="button" aria-haspopup="menu">${ic("user-plus")}Ask for a review</span>`,
    why: `<span class="btn sm primary" role="link">See why on GitHub${ic("arrow-up-right")}</span>`,
    pick: `<span class="btn sm primary" role="button" aria-haspopup="menu">Open on GitHub${ic("chevron-down")}</span>`,
  };
  const more = (open = false) => `<span class="ib more${open ? " on" : ""}" role="button" aria-haspopup="menu" aria-expanded="${open}" title="More">${ic("ellipsis-vertical")}</span>`;

  /**
   * The bar. Closed: the pull request, its size, the headline and the one action. Open: the head
   * names the pull request's title instead, and the summary says the headline with one sentence,
   * the meters, the reviewers and the one quiet rule.
   */
  const bar = ({ n = 483, title = "Add a history panel", plus = 214, minus = 18, state = "wait", headline, go = "open", open = false, body = "", menu = "", moreOpen = false, focus = false, label = `Pull request #${n}`, extra = "" }) =>
    `<section class="prb${open ? " open" : ""}" role="region" aria-label="${label}">
      <div class="prb-bar">
        <span class="prb-tg${focus ? " focus" : ""}" role="button" aria-expanded="${open}" aria-label="${open ? "Hide" : "Show"} the review summary">${cls("chevron-right", "cv")}${gh()}<b>${label === `Pull request #${n}` ? `<span class="lg">Pull request</span><span class="sh">PR</span> #${n}` : label}</b>${diff(plus, minus)}${open ? `<span class="sep">·</span><span class="tt">${title}</span>` : `<span class="hl" title="${headline.replace(/<[^>]+>/g, "")}">${mark(state)}<span class="tx">${headline}</span></span>`}</span>
        <span class="prb-go">${GO[go]}${menu}</span>${more(moreOpen)}
      </div>${open ? `<div class="prb-body">${body}</div>` : ""}${extra}
    </section>`;

  // The summary's parts: GitHub's Overview, distilled to the panel's tokens.
  const sum = (state, headline, sentence) => `<div class="prb-sum">${mark(state)}<div><div class="h">${headline}</div><div class="s">${sentence}</div></div></div>`;
  /** A meter: its name, its words, where it goes (› in ostra, ↗ on GitHub), and its bar's parts. */
  const meter = (name, words, parts, to = "gh") =>
    `<div class="mt" role="link"><div class="ml"><b>${name}</b><span>${words}</span>${to === "gh" ? ic("arrow-up-right") : ic("chevron-right")}</div><div class="mb">${parts.map(([w, c]) => `<i class="${c}" style="width:${w}%"></i>`).join("")}</div></div>`;
  const meters = (...list) => `<div class="prb-meters">${list.join("")}</div>`;
  const M = {
    checksOk: () => meter("Checks", "Passed", [[100, "g"]], "in"),
    checksRun: () => meter("Checks", "Running", [[50, "g"], [50, "r0"]], "in"),
    checksBad: () => meter("Checks", "1 failed", [[75, "g"], [25, "x"]], "in"),
    approvals: (got, of) => meter("Approvals", `${got} of ${of}`, [[(got / of) * 100, "g"], ...(got < of ? [[100 - (got / of) * 100, "r0"]] : [])]),
    comments: (n) => meter("Comments", `${n} unresolved`, [[100, "a"]]),
  };
  /** A reviewer: who, and their state on the right. */
  const R = {
    wait: () => `<span class="rs">${dot("grey")}Waiting</span>`,
    you: () => `<span class="rs you">${dot("amber")}Waiting for you</span>`,
    ok: () => `<span class="rs ok">${ic("check")}Approved</span>`,
    changes: () => `<span class="rs ch">${ic("file-diff")}Asked for changes</span>`,
  };
  const rr = (who, name, state, { note = "", act = "" } = {}) => `<div class="rr">${who}<span class="nm">${name}${note ? f(note) : ""}</span>${act}${state}</div>`;
  const aiRow = (words, { again = false } = {}) => `<div class="rr ai"><span class="av ai">${ic("scan-search")}</span><span class="nm">AI review</span>${again ? `<span class="lnk" role="button">Review again</span>` : ""}<span class="rs">${words}</span></div>`;
  const reviewers = (rows, { ask = true } = {}) =>
    `<div class="prb-rv"><div class="rh"><span>Reviewers</span>${ask ? `<span class="lnk" role="button">${ic("user-plus")}Ask someone</span>` : ""}</div>${rows.join("")}</div>`;
  const NOTE = "OpenCode never merges. You or a teammate merge on GitHub.";
  const note = (x = NOTE) => `<div class="prb-note">${x}</div>`;
  const AK = av("AK"), PS = av("PS"), SR = av("SR");

  /** The ⋮ menu: the quiet secondary actions. */
  const moreMenu = (items) => `<div class="prb-menu right" role="menu" aria-label="More">${items.map(([icon, label, hint]) => `<div class="mi" role="menuitem">${ic(icon)}<span>${label}</span>${hint ? `<span class="lg">${hint}</span>` : ""}</div>`).join("")}</div>`;

  // The Ask for a review menu: the project's members with a linked GitHub account, the driver left out.
  const askMenu = () => `
    <div class="prb-menu right" role="menu" aria-label="Ask for a review">
      <div class="ml">Ask for a review on GitHub</div>
      <div class="fld focus">${ic("search")}Find a member</div>
      <div class="mi on" role="menuitem">${av("AK")}Alex Kim<span class="lg">alexkim</span></div>
      <div class="mi" role="menuitem">${av("PS")}Priya Shah<span class="lg">priya-shah</span></div>
      <div class="mi" role="menuitem">${av("DW")}Dana Wu<span class="lg">danawu</span></div>
      <div class="mi" role="menuitem">${av("MB")}Marco Bianchi<span class="lg">mbianchi</span></div>
      <div class="mn">Members who linked GitHub. You're not listed: the approval has to come from someone else.</div>
    </div>`;

  // The bar when the pull request is merged or closed: one line, no summary, and it stays.
  const done = ({ n = 483, by = "Alex Kim", at = "16:40", closed = false } = {}) =>
    `<section class="prb one" role="region" aria-label="Pull request #${n}"><div class="prb-bar"><span class="prb-tg">${gh()}<b>Pull request #${n}</b><span class="sep">·</span><span class="hl">${closed ? `${mark("bad").replace("si bad", "si shut")}<span class="tx">Closed on GitHub without merging <span class="mono">· ${at}</span></span>` : `${mark("merged")}<span class="tx">Merged by ${by} on GitHub <span class="mono">· ${at}</span></span>`}</span></span><span class="prb-go"><span class="btn sm" role="link">Open on GitHub${ic("arrow-up-right")}</span></span></div></section>`;

  // ── The thread's history lines ───────────────────────────────────────────────────────────────
  const hist = (icon, html, { chev = false } = {}) =>
    `<div class="fold result" role="${chev ? "button" : "note"}">${ic(icon)}<span class="tx">${html}</span>${chev ? '<i data-lucide="chevron-right" class="chev"></i>' : ""}</div>`;
  const opened = () => `
    ${um("Sam Rivera", "14:37", "<p>Set the expressions in the mono font, like the display.</p>")}
    ${fold("Worked for 1m 52s", { at: "14:37" })}
    ${prose("<p>The expressions are in Plex Mono now, at the display's size.</p>")}
    ${um("Sam Rivera", "14:44", "<p>Looks right. Open the PR.</p>")}
    ${fold("Worked for 2m 10s", { at: "14:44" })}
    ${prose("<p>Done. The pull request adds the store, the panel and 14 tests, and the whole suite passes:</p><ul><li><b>Desktop:</b> the panel sits beside the keypad, newest result first.</li><li><b>Phones:</b> a sheet behind the <b>History</b> button.</li><li><b>Use:</b> replaces the display, as you chose.</li></ul>")}
    ${hist("git-pull-request", `Opened ${teal("pull request #483")}`)}`;
  const reviewed = () => `
    ${hist("scan-search", `AI review: nothing to fix, 1 suggestion ${sep} ${teal("Open the review")}`)}`;
  const priya = () => hist("circle-check", "Priya Shah approved on GitHub");
  const alexAsks = () => um("Alex Kim", "16:04", `<p><b>Asked for changes</b> on pull request #483</p><div class="q"><div class="l">src/history/panel.tsx · line 42</div><div class="c">Keep the panel open after Use: people pick several results in a row.</div></div><div class="q"><div class="c">Please add a test for the empty history on phones.</div></div>`, { auto: true, tag: "on GitHub" });
  const fixed = () => `
    ${fold("Worked for 3m 05s", { at: "16:04" })}
    ${prose("<p>Both are done: the panel stays open after <b>Use</b>, and a new test covers the empty history on phones.</p>")}
    ${hist("git-commit-horizontal", "Pushed the changes to pull request #483", { chev: true })}
    ${hist("circle-check", "Alex Kim approved on GitHub")}`;

  // ── The properties panel, simplified ─────────────────────────────────────────────────────────
  const multiProp = (k, lines) => `<div class="prop multi"><span class="k">${k}</span><span class="v">${lines.map((l) => `<span>${l}</span>`).join("")}</span></div>`;
  const pr = (n, state = "Open", merged = false) => `${ext(`#${n}`)}<span class="${merged ? "mrg" : "f"}">· ${state}</span>`;
  const person = (initials, name, you = false) => `${av(initials)}<span>${name}</span>${you ? f("· you") : ""}`;
  const agentRow = (agent = "OpenCode", model = "Sonnet 5.5") => `${agent}<span class="tag">${model}</span>`;
  const near = (spent, cap) => `<span class="near">${mono(spent)}<span>of ${cap}</span></span>`;
  /** The rows a member reads: five at most, and Cost only near the budget. */
  const rows = ({ ticket = null, prs = [pr(483)], driven = person("SR", "Sam Rivera", true), agent = "OpenCode", model = "Sonnet 5.5", time = "49 min", cost = null } = {}) => [
    ticket === null ? "" : prop("Ticket", ticket),
    prs.length === 1 ? prop("Pull request", prs[0]) : multiProp("Pull requests", prs),
    prop("Driven by", driven),
    prop("Agent", agentRow(agent, model)),
    prop("Time", mono(time)),
    cost === null ? "" : prop("Cost", near(...cost)),
  ].join("");
  const ck = `<span class="ck">${ic("circle-check")}</span>`;
  const bar100 = (pct) => `<span class="meter"><i style="width:${pct}%"></i></span>`;
  const of = (a, b, unit = "") => `${mono(a)}<span class="muted">of ${b}${unit}</span>`;
  /** Details: today's rows under one disclosure, in plainer groups. */
  const detailGroups = ({ started = person("SR", "Sam Rivera"), spend = "$2.14" } = {}) => [
    group("Task", [prop("Started by", started), prop("Model", "Claude Sonnet 5.5"), prop("Effort", "High"), prop("Profile", `Default<span class="chip sm">Built-in</span>`), prop("Plan", "Approved"), prop("Rules", "3 from the profile")]),
    group("Cost", [prop("Spend", `${mono(spend)}<span class="muted">of $25.00</span>`), prop("Tokens", mono("168k in · 24.1k out")), prop("Reasoning", mono("6.2k")), prop("Cache", mono("1.31M read · 92k write")), prop("Agent time", mono("31 min"))]),
    group("Code", [prop("Repo", mono("acme/calculator-web")), prop("Branch", mono("ostra/calc-192-history-panel")), prop("Checks", `${ck}Passed<span class="faint">· 4 jobs on GitHub</span>`), prop("Before push", `${ck}3 of 3 passed`)]),
    group("Runner", [prop("Runs on", mono("build-fleet-03")), prop("Kind", `Pool<span class="faint">· Docker</span>`), prop("Box", `Idle<span class="faint">· stops in 9 min</span>`), prop("Context", `${bar100(31)}${mono("61k / 200k")}`), prop("Saved work", `After turn 4<span class="faint mono">· 193 kB</span>`), prop("Turns", mono("4"))]),
    group("Tries", [prop("Checks", of("0", "2")), prop("AI review", of("0", "2")), prop("On its own", of("0", "4", " turns"))], "since 15:29"),
  ].join("");
  const details = ({ open = false, focus = false, groups = detailGroups() } = {}) =>
    `<div class="tp-details"><div class="tp-dt${open ? " open" : ""}${focus ? " focus" : ""}" role="button" aria-expanded="${open}">${ic("chevron-right")}Details</div>${open ? `<div class="tp-db">${groups}</div>` : ""}</div>`;
  const panel = (opts = {}, { open = false, focus = false, extra = "", groups } = {}) =>
    `${rows(opts)}${extra}${details({ open, focus, ...(groups === undefined ? {} : { groups }) })}`;

  // ── The page around it ───────────────────────────────────────────────────────────────────────
  const seg = `<span class="seg"><span>${ic("app-window")} Preview</span><span class="on">${ic("panel-right")} Properties</span></span><span class="ib">${ic("link")}</span>`;
  const top = (n = "PR #483") => `${seg}<span class="btn sm">${ic("git-pull-request")} ${n}</span><span class="btn sm">${ic("square-terminal")} Take it local</span>`;
  const status = (tone, words) => `<span class="st">${dot(tone)}<span>${words}</span></span>`;
  const PH = "Ask for a change. It goes to PR #483.";
  const idle = (ph = PH) => composer({ ph, hint: "OpenCode is idle. Send a message to continue." });
  const watcher = () => `<div class="wbar"><b>Sam Rivera is driving.</b><span class="faint">Take over to send OpenCode messages.</span><span class="btn sm">Take over</span></div>`;
  const tabs = (changes = "6", events = "192") => [["Activity", ""], ["Changes", changes], ["Checks", "", `<span class="ok-i">${ic("circle-check")}</span>`], ["Event log", events]];
  const base = { key: "CALC-192 · from a prompt", title: "Add a history panel", viewer: "SR", bar: top(), tabs: tabs() };
  const liveRow = (doing, tone = "green") => ({ key: "CALC-192", doing: `CALC-192 · ${doing}`, dot: tone });

  // The main screen's summary: one of two approved, the AI review ran.
  const waitingBody = () => `${sum("wait", "Waiting for Alex Kim to review on GitHub", "Priya Shah approved. Once Alex Kim approves, it's ready to merge.")}
    ${meters(M.checksOk(), M.approvals(1, 2))}
    ${reviewers([rr(AK, "Alex Kim", R.wait()), rr(PS, "Priya Shah", R.ok()), aiRow(`Nothing to fix ${f("· 1 suggestion")}`, { again: true })])}
    ${note()}`;

  const scenes = {
    // 1. Checks running on GitHub. AI review is off for this project, so there's no AI step.
    ci: () => ({ ...base,
      status: status("green", "In review · checks running on GitHub"),
      tabs: [["Activity", ""], ["Changes", "6"], ["Checks", "", '<span class="spin"></span>'], ["Event log", "186"]],
      thread: opened(),
      composer: `${bar({ state: "run", headline: "Checks running on GitHub" })}${idle()}`,
      props: panel({ time: "36 min" }),
      live: liveRow("Checks running"),
    }),
    // 2. The main screen: waiting for a person on GitHub, the summary closed.
    waiting: () => ({ ...base,
      status: status("green", "In review · waiting for Alex Kim on GitHub"),
      thread: `${opened()}${reviewed()}${priya()}`,
      composer: `${bar({ headline: "Waiting for Alex Kim to review on GitHub" })}${idle()}`,
      props: panel(),
      live: liveRow("Waiting for Alex Kim"),
    }),
    // 2b. The same, the summary open.
    open: () => ({ ...scenes.waiting(),
      composer: `${bar({ open: true, body: waitingBody() })}${idle()}`,
    }),
    // 3. No one asked: Ask for a review is the action, its menu open.
    ask: () => ({ ...base,
      status: status("green", "In review · no one asked to review yet"),
      thread: opened(),
      composer: `${bar({ state: "wait", headline: "No one is asked to review yet", go: "ask", menu: askMenu() })}${idle()}`,
      props: panel({ time: "41 min" }),
      live: liveRow("No reviewer yet"),
    }),
    // 4. You're the one asked: Alex Kim views the page; ⋮ holds the quiet actions.
    you: () => ({ ...base, viewer: "AK",
      status: `<span class="st">${dot("amber")}<span>Waiting for your review on GitHub</span></span>`,
      thread: `${opened()}${reviewed()}`,
      composer: `${bar({ state: "you", headline: "Waiting for your review on GitHub", go: "review", moreOpen: true,
        extra: moreMenu([["file-diff", "Read the changes", "in ostra"], ["scan-search", "Review again with AI", ""], ["arrow-up-right", "Open on GitHub", ""], ["link", "Copy link", ""]]) })}${watcher()}`,
      props: panel({ driven: person("SR", "Sam Rivera") }),
      live: liveRow("Waiting for your review", "amber"),
    }),
    // 5. Changes asked for on GitHub: the task runs again; the summary open shows the comments.
    changes: () => ({ ...base,
      status: status("teal", "Running · working on the changes Alex Kim asked for on GitHub"),
      thread: `${opened()}${reviewed()}${priya()}${alexAsks()}${live(`Editing ${mono("src/history/panel.tsx")}`, `${sep} 3 steps done ${sep} ${mono("1:12")}`)}`,
      composer: `${bar({ open: true, body: `${sum("run", "Working on the changes Alex Kim asked for", "OpenCode is answering his 2 comments. When it pushes, the checks run again.")}
        ${meters(M.checksOk(), M.approvals(1, 2), M.comments(2))}
        ${reviewers([rr(AK, "Alex Kim", R.changes()), rr(PS, "Priya Shah", R.ok()), aiRow(`Nothing to fix ${f("· 1 suggestion")}`)])}
        ${note()}` })}${composer({ ph: PH, interrupt: true, hint: "Send reaches OpenCode at its next step." })}`,
      props: panel({ time: "1 h 21 min" }),
      live: liveRow("Fixing Alex Kim's comments", "teal"),
    }),
    // 6. Approved: Merge on GitHub is the action.
    approved: () => ({ ...base,
      status: status("green", "In review · ready to merge on GitHub"),
      thread: `${opened()}${reviewed()}${priya()}${alexAsks()}${fixed()}`,
      composer: `${bar({ plus: 236, minus: 21, state: "done", headline: "Approved · ready to merge on GitHub", go: "merge" })}${idle()}`,
      props: panel({ time: "1 h 49 min" }),
      live: liveRow("Ready to merge"),
    }),
    // 7. Merged: one line.
    merged: () => ({ ...base,
      status: status("green", "Merged · by Alex Kim on GitHub"),
      thread: `${opened()}${reviewed()}${priya()}${alexAsks()}${fixed()}`,
      composer: `${done()}<p class="mhint">Its pull request is merged. Start a new task to change it again.</p>`,
      props: panel({ prs: [pr(483, "Merged", true)], time: "1 h 58 min" }),
      live: liveRow("Merged"),
    }),
    // 9. The panel with Details open.
    details: () => ({ ...scenes.waiting(), props: panel({}, { open: true }) }),
  };

  // 8. Two repos, two pull requests: CALC-205, from Linear. Priya Shah drives it; Sam Rivera is asked on the API's.
  const threadTwo = () => `
    <div class="um"><div class="by"><b>What the agent got</b><span class="mono">10:12</span></div><div class="bubble got"><div class="src">${lin(13)}<span class="mono">CALC-205</span> · from Linear</div><div class="tt">Show the app version in Settings</div><p>Under About, from the build. The API should say which version is deployed.</p></div></div>
    ${fold("Worked for 6m 40s", { at: "10:14" })}
    ${prose("<p>Both changes are in. The web app shows the version under <b>About</b>, and the API returns the deployed version, so the two always agree.</p>")}
    ${hist("git-pull-request", `Opened ${teal("pull request #512")} on calculator-web and ${teal("#96")} on calculator-api`)}
    ${hist("circle-check", "Alex Kim approved #512 on GitHub")}`;
  const prLine = (state, repo, n, words, { act = "" } = {}) =>
    `<div class="prb-pr">${mark(state)}<span class="repo">${repo}</span><span class="num">#${n}${ic("arrow-up-right")}</span><span class="tx">${words}</span>${act}</div>`;
  const twoBody = () => `${sum("wait", "Waiting for Sam Rivera to review on GitHub", "One pull request is approved. Both have to merge for the change to be whole.")}
    <div class="prb-prs">${prLine("done", "calculator-web", 512, "Approved by Alex Kim · ready to merge")}${prLine("wait", "calculator-api", 96, `Waiting for <b>Sam Rivera</b> to review`)}</div>
    ${note()}`;
  scenes.two = () => ({
    key: `<span style="display:inline-flex;align-items:center;gap:7px">${lin(13)}CALC-205 · from Linear</span>`, crumb: "CALC-205", title: "Show the app version in Settings", viewer: "PS",
    status: status("green", "In review · waiting for Sam Rivera on GitHub"),
    bar: top("2 PRs"), tabs: tabs("5", "141"),
    thread: threadTwo(),
    composer: `${bar({ label: "2 pull requests", title: "Show the app version in Settings", plus: 262, minus: 31, open: true, go: "pick", body: twoBody() })}${idle("Ask for a change. It goes to the task's 2 pull requests.")}`,
    props: panel({ ticket: `${lin()}${ext("CALC-205")}`, driven: person("PS", "Priya Shah", true), prs: [`${ext("#512")}${f("calculator-web")}`, `${ext("#96")}${f("calculator-api")}`], time: "1 h 2 min" }),
    live: { key: "CALC-170", title: "Show the app version in Settings", doing: "CALC-205 · Waiting for Sam Rivera", dot: "green" },
  });

  Object.assign(m10.scenes, scenes);
  return { ic, gh, lin, f, ext, mark, MARK, GO, bar, done, sum, meter, meters, M, R, rr, aiRow, reviewers, note, NOTE, moreMenu, askMenu, AK, PS, SR, hist, opened, reviewed, priya, alexAsks, fixed, rows, panel, details, detailGroups, person, pr, near, multiProp, agentRow, watcher, idle, waitingBody, twoBody, prLine, PH };
})();
