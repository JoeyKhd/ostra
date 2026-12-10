// Milestone 14's targets (../README.md): GitHub Issues, complete. The parts as HTML, on milestone
// 13's GitHub Issues parts (`../../m13-github-issues/html/gi.js`, window.G) and milestone 11's
// (`../../m11-trackers/html/tr.js`, window.T). Loaded after both, never copied from them.
// All data is demo data: Acme Corp, calculator, acme/calculator (public, on GitHub's statuses),
// the members Alex Kim, Marcus Lee, Ana Ruiz, Sam Rivera and Priya Shah, jdoe (a collaborator) and
// octo-reader (outside the repo). Today is Friday 11 December 2026.
window.H = (() => {
  const { ic, m, logo } = T;
  const { gh, tkey, ldot, outside } = G;

  // ── People ─────────────────────────────────────────────────────────────────────────────────
  const PEOPLE = {
    ak: { name: "Alex Kim", ini: "AK", login: "alex-kim" },
    ml: { name: "Marcus Lee", ini: "ML", login: "mlee" },
    ar: { name: "Ana Ruiz", ini: "AR", login: "anaruiz" },
    sr: { name: "Sam Rivera", ini: "SR", login: "srivera" },
    ps: { name: "Priya Shah", ini: "PS", login: null },
    jd: { name: "jdoe", ini: "j", login: "jdoe", outsider: true },
    dk: { name: "dkato", ini: "d", login: "dkato", outsider: true },
  };
  /** A person's avatar: a member's initials, or a GitHub login's first letter. */
  const pa = (id, cls = "") => {
    const p = PEOPLE[id];
    return `<span class="pa${p.outsider ? " gh" : ""}${cls ? ` ${cls}` : ""}" title="${p.name}">${p.ini}</span>`;
  };
  /** Up to three avatars, then "+n". */
  const pas = (ids, max = 3) => ids.length === 0
    ? '<span class="none">–</span>'
    : `<span class="pas">${ids.slice(0, max).map((id) => pa(id)).join("")}${ids.length > max ? `<span class="more">+${ids.length - max}</span>` : ""}</span>`;

  // ── Marks: the live panel's ticket icons (`components/inbox/ticket-icons.tsx`) ───────────────
  const SV = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
  /** ostra's priority: a square with ! for Urgent (1), three, two or one lit bars, dots for none. */
  const pmk = (p) => {
    if (p === 1) return `<span class="pmk" title="Urgent"><svg ${SV}><rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M12 8v5M12 16.5v.01"/></svg></span>`;
    if (p >= 2 && p <= 4) {
      const lit = 5 - p;
      return `<span class="pmk" title="${PRIO[p]}"><svg ${SV}>${[0, 1, 2].map((i) => `<path d="M${6 + i * 6} 19V${14 - i * 4}" stroke-width="2.5" stroke="${i < lit ? "currentColor" : "var(--line-2)"}"/>`).join("")}</svg></span>`;
    }
    return `<span class="pmk" title="No priority"><svg ${SV}><path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="3"/></svg></span>`;
  };
  const PRIO = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };
  /** A status's mark by its category: open, half filled, checked, crossed; dashed when unknown. */
  const sti = (cat) => `<svg ${SV}><circle cx="12" cy="12" r="8.5"${cat === null ? ' stroke-dasharray="2.5 3"' : ""}/>${cat === "started" ? '<path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>' : ""}${cat === "done" ? '<path d="m8.5 12 2.5 2.5 4.5-5"/>' : ""}${cat === "cancelled" ? '<path d="m9.5 9.5 5 5m0-5-5 5"/>' : ""}</svg>`;
  // GitHub's statuses on acme/calculator, in GitHub's order, by category (ADR 0077 section 1).
  const STATUSES = [
    { name: "Draft", cat: "open", gh: "none documented", ostra: "Open", note: "a category ostra doesn't know: open, shown by its name" },
    { name: "Backlog", cat: "open", gh: "backlog", ostra: "Open" },
    { name: "Todo", cat: "open", gh: "planned", ostra: "Open" },
    { name: "In progress", cat: "started", gh: "started", ostra: "Started" },
    { name: "In review", cat: "started", gh: "started", ostra: "Started" },
    { name: "Done", cat: "done", gh: "completed", ostra: "Done" },
    { name: "Not planned", cat: "cancelled", gh: "not_planned", ostra: "Cancelled" },
    { name: "Duplicate", cat: "cancelled", gh: "duplicate", ostra: "Cancelled" },
  ];
  const CAT = Object.fromEntries(STATUSES.map((s) => [s.name, s.cat]));
  /** A status with its mark: GitHub's name, ostra's category. */
  const st = (name, { note = "" } = {}) => `<span class="stc">${sti(CAT[name] ?? "open")}<span>${name}</span>${note ? `<span class="f">${note}</span>` : ""}</span>`;

  // GitHub's issue types (acme's: the three defaults and its own Epic). Their colours are data: a dot.
  const TYPES = { Bug: "#D1242F", Feature: "#0969DA", Task: "#8B8E93", Epic: "#8250DF" };
  const ttype = (name) => (name ? `<span class="ttype"><span class="ldot" style="background:${TYPES[name]}"></span>${name}</span>` : '<span class="ttype"></span>');
  // The options of acme's Priority field, with GitHub's own colours (data, a dot).
  const PFIELD = [
    { name: "Urgent", color: "#CF222E", p: 1 },
    { name: "High", color: "#BC4C00", p: 2 },
    { name: "Medium", color: "#4D7EBF", p: 3 },
    { name: "Low", color: "#6E7781", p: 4 },
  ];
  const opt = (name, color) => `<span class="ldot" style="background:${color}"></span>${name}`;

  /** A parent's sub-issue progress: a ring and "done / total". */
  const prog = (done, total) => {
    const r = 5, c = 2 * Math.PI * r, f = (done / total) * c;
    return `<span class="prog" title="${done} of ${total} sub-issues done"><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="${r}" fill="none" stroke="var(--line-3)" stroke-width="2"/><circle cx="7" cy="7" r="${r}" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="${f.toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 7 7)"/></svg>${done} / ${total}</span>`;
  };

  // ── The Inbox ──────────────────────────────────────────────────────────────────────────────
  // Ordered as the Inbox orders now: by priority (Urgent first), then the latest change.
  const ROWS = [
    { kind: "github", key: "acme/calculator#42", type: "Bug", p: 1, title: "Percent key rounds 0.5 the wrong way", st: "In progress", who: ["ar"], age: "1h" },
    { kind: "github", key: "acme/calculator#39", type: "Bug", p: 2, title: "Crash when pasting a 40-digit number", st: "Todo", who: ["ak", "ml"], age: "3h", on: true },
    { kind: "linear", key: "CALC-174", type: null, p: 2, title: "Support keyboard input for operators", st: "Todo", who: ["ps"], age: "3m" },
    { kind: "github", key: "acme/calculator#61", type: "Epic", p: 3, title: "Scientific mode: sin, cos and tan", prog: [3, 11], st: "In progress", who: ["ak", "ml", "ar", "sr", "jd"], age: "40m" },
    { kind: "linear", key: "CALC-170", type: null, p: 3, title: "Copy the result to the clipboard on click", st: "Backlog", who: ["sr"], age: "1h" },
    { kind: "github", key: "acme/calculator#47", type: "Feature", p: 3, title: "Show the last result in the window title", st: "Backlog", who: [], age: "5h" },
    { kind: "github", key: "acme/calculator#33", type: "Task", p: 4, title: "Document the build steps for Windows", st: "Draft", who: ["jd"], age: "4d" },
    { kind: "github", key: "acme/calculator#57", type: "Feature", p: null, title: "Add a keyboard shortcut to clear the history", out: true, st: "Backlog", who: [], age: "12m" },
    { kind: "github", key: "acme/calculator#64", type: "Task", p: null, title: "History list is hard to read in the dark theme", out: true, st: "Backlog", who: [], age: "2h" },
  ];
  const irow = (r, { selected = true, phone = false } = {}) => phone
    ? `<div class="ir${r.on && selected ? " on" : ""}"><span class="cb"></span>${pmk(r.p)}<span class="l1">${tkey(r.kind, r.key)}${ttype(r.type)}<span class="ag2">${r.age}</span></span>${pas(r.who)}<span class="tt"><span class="tx">${r.title}</span>${r.out ? outside() : ""}${r.prog ? prog(...r.prog) : ""}</span></div>`
    : `<div class="ir${r.on && selected ? " on" : ""}"><span class="cb"></span>${pmk(r.p)}${tkey(r.kind, r.key)}${ttype(r.type)}<span class="tt"><span class="tx">${r.title}</span>${r.out ? outside() : ""}${r.prog ? prog(...r.prog) : ""}</span>${st(r.st)}${pas(r.who)}<span class="ag">${r.age}</span></div>`;
  const inboxList = (rows = ROWS, opts = {}) => `<div class="ibx14">${rows.map((r) => irow(r, opts)).join("")}</div>`;
  const filterBar = ({ mine = false } = {}) => `
    <div class="fbar">
      <span class="fsearch narrow">${ic("search")}Filter by title or key</span>
      <span class="chipf${mine ? " on" : ""}" role="switch" aria-checked="${mine}">${ic(mine ? "user-round-check" : "user-round")}Assigned to me</span>
      <span class="btn sm">Type${ic("chevron-down")}</span>
      <span class="btn sm">Priority${ic("chevron-down")}</span>
      <span class="btn sm">Status${ic("chevron-down")}</span>
      <span class="btn sm">Label${ic("chevron-down")}</span>
      <span class="tot">${mine ? "3 of 9 tickets" : "9 tickets"}</span>
    </div>`;
  /** The fields an issue's Details holds: the board's picked fields, then its Projects' fields. */
  const fieldRows = ({ hidden = false } = {}) => `
    <div class="fieldrows">
      <div class="fr"><span class="k">Effort</span><span class="v">${opt("Medium", "#4D7EBF")}</span></div>
      <div class="fr"><span class="k">Target date</span><span class="v">Fri 18 Dec</span></div>
      <div class="fr"><span class="k">Customer</span><span class="v${hidden ? " hid" : ""}">${hidden ? "Hidden on this public repo" : "Globex"}</span></div>
      <div class="sub">${ic("square-kanban")}Calculator roadmap</div>
      <div class="fr"><span class="k">Status</span><span class="v">${opt("Ready", "#1A7F37")}</span></div>
      <div class="fr"><span class="k">Iteration</span><span class="v">Iteration 14 <span class="faint" style="font-size:12.5px">· 7 to 18 Dec</span></span></div>
      <div class="sub" style="margin-top:9px">${ic("info")}On GitHub</div>
      <div class="fr"><span class="k">Milestone</span><span class="v">v2.15</span></div>
      <div class="fr"><span class="k">Author</span><span class="v"><span class="mono">mlee</span><span class="faint" style="font-size:12.5px">· Marcus Lee</span></span></div>
    </div>`;
  /** The Inbox's panel for acme/calculator#39: its facts, its Details open, then Start a task. */
  const issuePanel = ({ detailsOpen = true } = {}) => `
    <div class="tp-head">${tkey("github", "acme/calculator#39")}<span class="link">Open on GitHub ${ic("arrow-up-right")}</span></div>
    <div class="tp-title">Crash when pasting a 40-digit number</div>
    <div class="prop"><span class="k">Type</span><span class="v">${ttype("Bug")}</span></div>
    <div class="prop"><span class="k">Priority</span><span class="v">${pmk(2)}High</span></div>
    <div class="prop"><span class="k">Status</span><span class="v">${st("Todo")}</span></div>
    <div class="prop ppl"><span class="k">Assignees</span><span class="v">${pas(["ak", "ml"])}Alex Kim, Marcus Lee</span></div>
    <div class="prop"><span class="k">Labels</span><span class="v"><span class="chip">${ldot("bug")}bug</span><span class="chip">${ldot("ostra")}ostra</span></span></div>
    <div class="prop"><span class="k">Updated</span><span class="v mono">3h ago</span></div>
    ${G.details({ open: detailsOpen, what: detailsOpen ? "" : "Effort, Target date and 5 more", body: fieldRows() })}
    <div class="hr2"></div>
    <h5 style="font:500 12px var(--sans);color:var(--faint);margin-bottom:8px">Start a task</h5>
    <div class="startrow"><span class="k">Kind</span>Code${ic("chevron-down", "chev")}</div>
    <div class="startrow"><span class="k">Run on</span>${ic("server")}The project's pools${ic("chevron-down", "chev")}</div>
    <p class="sline">${ic("info")}<span>The agent gets the title, the description, the type, the priority, every field and 3 comments.</span></p>
    <span class="btn primary full">${ic("arrow-up")}Start task</span>`;

  // ── A board's settings ─────────────────────────────────────────────────────────────────────
  const boardsList = ({ source = "statuses" } = {}) => [
    { kind: "linear", name: "Calculator", via: "Acme Linear · team", key: "CALC", open: 38, act: `<span class="dot green"></span>Last event ${m("2m ago")}` },
    { kind: "github", name: "acme/calculator", via: `Acme Issues · <span class="vis">${G.vis("public")}</span> · ${source === "statuses" ? "GitHub statuses" : "step labels"} · 7 conditions`, key: "", open: 9, act: `<span class="dot green"></span>Last event ${m("40s ago")}` },
  ];
  const TABS = [["statuses", "Statuses"], ["filter", "Filter"], ["fields", "Priority and fields"], ["projects", "Projects"], ["people", "People"]];
  const boardTabs = (on, list = TABS) => `<div class="tabs btabs" role="tablist">${list.map(([id, word]) => `<span class="tab${id === on ? " on" : ""}" role="tab" aria-selected="${id === on}">${word}</span>`).join("")}</div>`;
  /** The select of a mapping row. */
  const sel = (inner, w = 300) => `<div class="ctl" style="max-width:${w}px">${inner}${ic("chevron-down", "chev")}</div>`;
  const effect = (t) => G.effect(t);

  /** Statuses: the source, then started, in review and done mapped to GitHub's statuses. */
  const statusesTab = () => `
    <div class="sub-h" style="margin-top:2px"><h4>Status source</h4><span class="f">how ostra moves acme/calculator's issues</span></div>
    <div class="srcs" role="radiogroup" aria-label="Status source">
      <div class="srco on" role="radio" aria-checked="true"><span class="srad"></span><div><div class="t1">GitHub statuses</div><div class="t2">ostra sets the issue's status, such as <b style="font-weight:500;color:var(--text)">In progress</b>, as people do on GitHub.</div></div></div>
      <div class="srco" role="radio" aria-checked="false"><span class="srad"></span><div><div class="t1">Step labels</div><div class="t2">ostra adds a label for each step, such as <span class="mono">ostra: in progress</span>, and closes the issue when the work merges.</div></div></div>
    </div>
    <p class="srcnote">${ic("info")}<span>GitHub's statuses are still a preview on GitHub. If they go away on this repo, the board switches to step labels by itself and says so here.</span></p>
    <div class="sub-h"><h4>Steps</h4><span class="f">each of ostra's steps, as a status on GitHub</span></div>
    <div class="mrows m14">
      <div class="mrow"><div><div class="n">Open</div><div class="h">Issues the Inbox shows</div></div>
        <div class="ctl" style="padding-left:5px;max-width:400px;gap:5px"><span class="chipst">${st("Draft")}<span class="x">${ic("x")}</span></span><span class="chipst">${st("Backlog")}<span class="x">${ic("x")}</span></span><span class="chipst">${st("Todo")}<span class="x">${ic("x")}</span></span>${ic("chevron-down", "chev")}</div></div>
      <div class="mrow tr"><div><div class="n">Started</div><div class="h">When the task starts</div></div><div>${sel(st("In progress"))}${effect("sets the issue's status to In progress")}</div></div>
      <div class="mrow tr"><div><div class="n">In review</div><div class="h">At the task's first PR</div></div><div>${sel(st("In review"))}${effect("sets In review")}</div></div>
      <div class="mrow tr"><div><div class="n">Done</div><div class="h">When the last PR merges</div></div><div>${sel(st("Done"))}${effect("sets Done, and GitHub closes the issue as completed")}</div></div>
    </div>
    ${G.details({ what: "who closes the issue, and the line each PR carries" })}`;

  /** Statuses after the fallback: GitHub's statuses gone, step labels back, one of them archived. */
  const fallbackTab = () => `
    <div class="noteb" style="margin-top:2px">${ic("history")}<span><b>This board went back to step labels.</b> GitHub stopped offering its statuses on acme/calculator <span class="when">on 10 Dec at 16:40</span>. Nothing failed: ostra moves issues with the step labels below, and you can choose GitHub statuses again here once GitHub offers them.</span></div>
    <div class="sub-h"><h4>Status source</h4><span class="f">how ostra moves acme/calculator's issues</span></div>
    <div class="srcs"><div class="srco on"><span class="srad"></span><div><div class="t1">Step labels <span class="tag">the only source acme/calculator has now</span></div><div class="t2">ostra adds a label for each step, such as <span class="mono">ostra: in progress</span>, and closes the issue when the work merges.</div></div></div></div>
    <div class="sub-h"><h4>Steps</h4><span class="f">each of ostra's steps, as a label on GitHub</span></div>
    <div class="mrows m14">
      <div class="mrow"><div><div class="n">Open</div><div class="h">Issues the Inbox shows</div></div>
        <div class="ctl" style="padding-left:5px;max-width:300px"><span class="chipst">${ic("circle-dot", "i13")}Open<span class="x">${ic("x")}</span></span>${ic("chevron-down", "chev")}</div></div>
      <div class="mrow tr"><div><div class="n">Started</div><div class="h">When the task starts</div></div><div>${sel(G.label("ostra: in progress"))}${effect("adds the label, and takes off the board's other step label")}</div></div>
      <div class="mrow tr"><div><div class="n">In review</div><div class="h">At the task's first PR</div></div><div>${sel(`${ldot("ostra: in review")}<span class="lname" style="color:var(--muted)">ostra: in review</span><span class="lkind">archived</span>`)}
        <div class="warnl arch">${ic("archive")}<span><b style="font-weight:500;color:var(--text)">ostra: in review</b> is archived on acme/calculator, and GitHub won't add an archived label. Unarchive it on GitHub, or pick another label here. <span class="teal">Labels on GitHub ↗</span></span></div></div></div>
      <div class="mrow tr"><div><div class="n">Done</div><div class="h">When the last PR merges</div></div><div>${sel(`${ic("circle-check")}Closed as completed`)}${effect("closes the issue as completed, and takes off its step labels")}</div></div>
    </div>`;

  // A condition row: the field, the operator, the values, the remove button.
  const csel = (inner, of = "") => `<span class="csel">${inner}${of ? `<span class="of">${of}</span>` : ""}${ic("chevron-down", "chev")}</span>`;
  const vchip = (inner) => `<span class="vchip">${inner}<span class="x">${ic("x")}</span></span>`;
  const cond = (field, op, vals, add = "", { of = "", fic = "" } = {}) => `
    <div class="cond">${csel(`${fic ? ic(fic) : ""}${field}`, of)}${csel(op)}<span class="cvals">${vals.map(vchip).join("")}${add ? `<span class="cadd">${ic("plus")}${add}</span>` : ""}</span><span class="cx">${ic("x")}</span></div>`;
  /** The board's filter: GitHub's search pasted, then the conditions it reads as. */
  const filterConds = () => `
    <div class="conds">
      ${cond("Labels", "all of", [`${ldot("ostra")}ostra`], "label")}
      ${cond("Labels", "none of", [`${ldot("blocked")}blocked`, `${ldot("wontfix")}wontfix`], "label")}
      ${cond("Type", "any of", [ttype("Bug"), ttype("Feature")], "type")}
      ${cond("Milestone", "any of", ["v2.15", '<span class="muted">No milestone</span>'], "milestone")}
      ${cond("Assignee", "any of", ['<span class="muted">Nobody</span>', `${pa("ar")}Ana Ruiz`], "assignee")}
      ${cond("Effort", "is any of", [opt("Low", "#1A7F37"), opt("Medium", "#4D7EBF")], "", { of: "field" })}
      ${cond("Status", "is", [opt("Ready", "#1A7F37")], "", { of: "Calculator roadmap" })}
      ${cond("Authors", "are", ["People with access to the repo"], "")}
    </div>`;
  const pasteBox = ({ state = "refused" } = {}) => `
    <div class="paste">
      <div class="pl">${gh(15)}Paste a GitHub search<span class="f">the words you'd type in GitHub's issue search</span></div>
      <div class="pin">
        <span class="pfld${state === "refused" ? " err" : ""}">${ic("search")}<span>is:open label:ostra -label:blocked type:Bug,Feature${state === "refused" ? ' <span class="bad">sort:updated</span>' : ""}</span></span>
        <span class="btn">Fill the filter</span>
      </div>
      ${state === "refused"
        ? `<p class="perr">${ic("circle-x")}<span><span class="mono">sort:</span> isn't something a board's filter can take, so nothing was filled. Take it out and fill again: the board keeps the Inbox's order.</span></p>`
        : `<p class="pok">${ic("check")}<span>Filled 4 conditions from your search. <span class="mono">is:open</span> changes nothing: a board takes open issues.</span></p>`}
    </div>`;
  const filterTab = ({ state = "refused" } = {}) => `
    <p class="tlede" style="margin-top:2px">Which of acme/calculator's open issues come to calculator's Inbox. An issue that stops matching leaves it.</p>
    <div style="margin-top:12px">${pasteBox({ state })}</div>
    <div class="orl">the filter now</div>
    ${filterConds()}
    <div class="cfoot"><span class="addc">${ic("plus")}Condition</span><span class="r"><b style="font-weight:600;color:var(--text)">9</b> of acme/calculator's 23 open issues match now</span></div>`;
  const matchPanel = () => `
    <div class="group">
      <h5>Matching now <span class="n">9</span></h5>
      <div class="mlist">
        <div class="ml">${pmk(1)}<span class="t"><span class="k">#42</span><span class="x">Percent key rounds 0.5 the wrong way</span></span></div>
        <div class="ml">${pmk(2)}<span class="t"><span class="k">#39</span><span class="x">Crash when pasting a 40-digit number</span></span></div>
        <div class="ml">${pmk(3)}<span class="t"><span class="k">#47</span><span class="x">Show the last result in the window title</span></span></div>
        <div class="ml">${pmk(4)}<span class="t"><span class="k">#33</span><span class="x">Document the build steps for Windows</span></span></div>
        <div class="ml">${pmk(null)}<span class="t"><span class="k">#57</span><span class="x">Add a keyboard shortcut to clear the history</span></span></div>
        <span class="more">and 4 more in the Inbox ${ic("arrow-right")}</span>
      </div>
    </div>
    <div class="group">
      <h5>Left out now <span class="n">14</span></h5>
      <div class="mlist">
        <div class="ml">${pmk(3)}<span class="t"><span class="k">#71</span><span class="x">Unit converter</span></span></div>
        <div class="ml">${pmk(null)}<span class="t"><span class="k">#68</span><span class="x">Crash on startup with a corrupt history</span></span></div>
      </div>
      <p class="help" style="margin-top:4px;line-height:1.5">#71 is an Epic, and #68 is labelled blocked.</p>
    </div>`;

  /** Priority and fields. */
  const fieldsTab = () => `
    <div class="sub-h" style="margin-top:2px"><h4>Priority</h4><span class="f">orders the Inbox and matches automations, as a Linear ticket's does</span></div>
    <div class="mrows m14">
      <div class="mrow"><div><div class="n">Priority field</div><div class="h">A single select on the issue</div></div><div style="display:flex;align-items:center;gap:12px">${sel(`${ic("list")}Priority`, 240)}<span class="help">on 18 of the 23 open issues</span></div></div>
      <div class="mrow" style="align-items:start;padding:10px 0"><div><div class="n">Its options</div><div class="h">Each as one of ostra's four</div></div>
        <div class="pmap">
          <span class="hd">On GitHub</span><span></span><span class="hd">In ostra</span>
          ${PFIELD.map((o) => `<span class="go">${opt(o.name, o.color)}</span><span class="ar">${ic("arrow-right")}</span>${csel(`${pmk(o.p)}${PRIO[o.p]}`)}`).join("")}
        </div></div>
    </div>
    <div class="sub-h"><h4>Fields the Inbox shows</h4><span class="f">under an issue's Details</span></div>
    <div class="fpicks">
      <span class="fpick on"><span class="cbx2">${ic("check")}</span>Effort<span class="f">single select</span></span>
      <span class="fpick on"><span class="cbx2">${ic("check")}</span>Target date<span class="f">date</span></span>
      <span class="fpick on"><span class="cbx2">${ic("check")}</span>Customer<span class="f">text</span></span>
      <span class="fpick off"><span class="cbx2"></span>Start date<span class="f">date</span></span>
    </div>
    <p class="fhelp">The agent reads every field, shown here or not.</p>
    <div class="sub-h"><h4>Child type</h4><span class="f">for the sub-issues a refine task creates</span></div>
    <div style="display:flex;align-items:center;gap:12px"><span class="csel" style="width:220px;flex:none">${ttype("Task")}${ic("chevron-down", "chev")}</span><span class="help" style="max-width:440px;line-height:1.45">Each new sub-issue gets this type, and the Priority its plan gives it.</span></div>
    <div class="noteb" style="margin-top:16px">${ic("list-plus")}<span>These are the fields seen on acme/calculator's issues. To pick from all of acme's fields and their options, allow <b>Issue fields: Read-only</b> for ostra-acme on GitHub. Nothing needs it. <span class="teal">Show me how</span></span></div>`;
  const fieldsPanel = () => `
    <div class="group">
      <h5>Fields seen on acme/calculator <span class="n">5</span></h5>
      <div class="fseen">
        <div class="fs"><span>Priority</span><span class="f">single select · 4 options</span></div>
        <div class="fs"><span>Effort</span><span class="f">single select · 3 options</span></div>
        <div class="fs"><span>Start date</span><span class="f">date</span></div>
        <div class="fs"><span>Target date</span><span class="f">date</span></div>
        <div class="fs"><span>Customer</span><span class="f">text</span></div>
      </div>
      <p class="help" style="margin-top:6px;line-height:1.5">Read from its 23 open issues, every poll.</p>
    </div>
    <div class="group">
      <h5>Types on acme/calculator <span class="n">4</span></h5>
      <div class="fseen">
        <div class="fs">${ttype("Bug")}<span class="f">8 open</span></div>
        <div class="fs">${ttype("Feature")}<span class="f">7 open</span></div>
        <div class="fs">${ttype("Task")}<span class="f">5 open</span></div>
        <div class="fs">${ttype("Epic")}<span class="f">3 open</span></div>
      </div>
    </div>`;

  /** Projects: the ones ostra reads, then milestone 13's Status write, and the status sync line. */
  const projectsTab = () => `
    <div class="sub-h" style="margin-top:2px"><h4>Projects to read</h4><span class="f">optional</span></div>
    <p class="tlede">ostra can read fields from acme's GitHub Projects, such as an issue's Iteration, to show them on its issues and to filter by them.</p>
    <div class="preads" style="margin-top:10px">
      <div class="pread on"><span class="cbx2">${ic("check")}</span><span class="pn"><span class="nm">${ic("square-kanban")}Calculator roadmap<span class="mono">#3</span></span><span class="d">21 of acme/calculator's issues are on it</span></span>
        <span class="pf">${vchip("Status")}${vchip("Iteration")}${vchip("Estimate")}<span class="cadd">${ic("plus")}field</span></span></div>
      <div class="pread on"><span class="cbx2">${ic("check")}</span><span class="pn"><span class="nm">${ic("square-kanban")}Q1 planning<span class="mono">#7</span></span><span class="d">6 of its issues are on it</span></span>
        <span class="pf">${vchip("Team")}<span class="cadd">${ic("plus")}field</span></span></div>
      <div class="pread off"><span class="cbx2"></span><span class="pn"><span class="nm">${ic("square-kanban")}Support queue<span class="mono">#12</span></span><span class="d">none of its issues are on it</span></span><span></span></div>
    </div>
    <div class="okline2" style="margin-top:10px">${ic("check")}<span>ostra can read acme's projects. Checked 2 min ago.</span></div>
    <div class="sub-h" style="margin-top:22px"><h4>Set a project's Status as the task moves</h4><span class="f">optional</span></div>
    <div class="pwset">${G.sel ? "" : ""}<span class="select">${ic("square-kanban")}Calculator roadmap<span class="mono">#3</span>${ic("chevron-down", "chev")}</span><span>its</span><span class="select">${ic("list")}Status${ic("chevron-down", "chev")}</span><span class="teal">Stop setting a Status</span></div>
    <div class="pwrite">
      <div class="pw"><span class="k">When the task starts</span><span class="v">${opt("In progress", "#0969DA")}</span></div>
      <div class="pw"><span class="k">At the task's first PR</span><span class="v">${opt("In review", "#8250DF")}</span></div>
      <div class="pw"><span class="k">When the last PR merges</span><span class="v">${opt("Done", "#1A7F37")}</span></div>
    </div>
    <div class="noteb" style="margin-top:12px">${ic("refresh-cw")}<span>If Calculator roadmap keeps its Status in step with issue statuses on GitHub, the two agree: ostra sets <b>In progress</b>, <b>In review</b> and <b>Done</b> on the issue and on the project alike.</span></div>`;
  const projectsPanel = () => `
    <div class="group">
      <h5>Projects</h5>
      <div class="prop ppl"><span class="k">Reads</span><span class="v">Calculator roadmap, Q1 planning</span></div>
      <div class="prop"><span class="k">Sets Status on</span><span class="v">Calculator roadmap</span></div>
      <div class="prop"><span class="k">Access</span><span class="v"><span class="okc green" style="display:inline-flex">${ic("check", "i14")}</span>Can read and update</span></div>
      <div class="prop"><span class="k">Last read</span><span class="v"><span class="mono">40s ago</span><span class="faint">· every 5 min</span></span></div>
      <p class="help" style="margin-top:6px;line-height:1.5">GitHub doesn't tell ostra when a project changes, so ostra reads each one every 5 minutes.</p>
    </div>`;

  /** People: assigning the driver, the /ostra line, comments from anyone. */
  const peopleTab = ({ linked = false } = {}) => `
    <div class="sub-h" style="margin-top:2px"><h4>Assignees</h4></div>
    <div class="pset2"><span class="sw on" role="switch" aria-checked="true"></span><div><div class="lb">Assign the ticket to whoever drives the task</div>
      <div class="ex"><b>On:</b> when a task starts, or someone takes it over, ostra adds that person to the issue's assignees on GitHub. Nobody already assigned is removed.</div></div></div>
    <div class="sub-h" style="margin-top:20px"><h4>Commands on GitHub</h4></div>
    <p class="tlede">Members can type <span class="slashc">/ostra</span> in an issue's comment to start or steer its task.</p>
    <div class="cmdbox">${pa("ar", "s24")}<div><div class="h"><span class="mono">anaruiz</span>commented on acme/calculator#42</div><div class="b"><span class="sl">/ostra</span> fix it, and add a test for 0.5</div><span class="rx"><span class="e">👀</span>1</span></div></div>
    <div class="cmdways">
      <div class="w"><span class="k">On an issue with no task</span><span class="v">starts one, driven by whoever asked. <span class="slashc">/ostra refine</span> starts a refine task.</span></div>
      <div class="w"><span class="k">While its task runs</span><span class="v">the words go to the task as a message.</span></div>
      <div class="w"><span class="k">Once its task is done</span><span class="v">reopens the task with the words.</span></div>
    </div>
    ${linked
      ? `<div class="okline2" style="margin-top:12px">${ic("check")}<span>Your GitHub account is linked: <span class="mono">alex-kim</span>.</span></div>`
      : `<div class="linkme">${ic("link-2")}<span><b>Your GitHub account isn't linked,</b> so ostra wouldn't know a comment is yours.</span><span class="btn sm">${gh(14)}Link your GitHub account</span></div>`}
    <div class="sub-h" style="margin-top:20px"><h4>Comments from anyone</h4><span class="f">a public repo only</span></div>
    <div class="pset2"><span class="sw" role="switch" aria-checked="false"></span><div><div class="ex" style="margin-top:0"><b>Off:</b> the agent doesn't read comments from people outside acme/calculator, and their <span class="slashc">/ostra</span> starts nothing. Their issues still show in the Inbox, marked Outside.</div></div></div>`;
  const peoplePanel = ({ viewer = "ps" } = {}) => `
    <div class="group">
      <h5>Members on GitHub <span class="n">4 of 5 linked</span></h5>
      <div class="mems">
        ${["ak", "ml", "ar", "sr", "ps"].map((id) => `<div class="mm">${pa(id, "s22")}<span class="nm">${PEOPLE[id].name}${id === viewer ? '<span class="f"> · you</span>' : ""}</span>${PEOPLE[id].login ? `<span class="lg">${PEOPLE[id].login}</span>` : '<span class="lg no">not linked</span>'}</div>`).join("")}
      </div>
      <p class="help" style="margin-top:8px;line-height:1.5">ostra assigns and mentions members by their linked account. Someone who isn't linked is named in ostra's comment without an @.</p>
    </div>`;

  const boardPanel = (tab, { source = "statuses" } = {}) => `
    <div class="group">
      <h5>Board</h5>
      <div class="prop"><span class="k">Repo</span><span class="v mono">acme/calculator</span></div>
      <div class="prop"><span class="k">Visibility</span><span class="v">${ic("globe", "i14")}Public</span></div>
      <div class="prop"><span class="k">Tracker</span><span class="v">${gh(16)}Acme Issues</span></div>
      <div class="prop"><span class="k">Statuses</span><span class="v">${source === "statuses" ? "GitHub statuses" : "Step labels"}</span></div>
      <div class="prop"><span class="k">Issues</span><span class="v"><span class="mono">9</span> of 23 open match</span></div>
    </div>
    ${tab === "statuses" ? statusesGroup({ source }) : ""}
    ${tab === "filter" ? matchPanel() : ""}
    ${tab === "fields" ? fieldsPanel() : ""}
    ${tab === "projects" ? projectsPanel() : ""}
    ${tab === "people" ? peoplePanel() : ""}`;
  const statusesGroup = ({ source = "statuses" } = {}) => source === "statuses" ? `
    <div class="group">
      <h5>GitHub's statuses on acme/calculator <span class="n">8</span></h5>
      ${STATUSES.map((s) => `<div class="wf2">${sti(s.cat)}<span>${s.name}</span><span class="f">${s.ostra}</span></div>`).join("")}
      <p class="help" style="margin-top:6px;line-height:1.5">ostra goes by each status's kind, never its name, so a renamed status keeps working. Draft has no kind yet, so it counts as open.</p>
    </div>
    <div class="group">
      <h5>What GitHub Issues does here</h5>
      <div class="prop"><span class="k">Moves status</span><span class="v">One update</span></div>
      <div class="prop"><span class="k">Types</span><span class="v">Bug, Feature, Task, Epic</span></div>
      <div class="prop"><span class="k">Commands</span><span class="v"><span class="slashc">/ostra</span><span class="faint">in a comment</span></span></div>
      <div class="prop"><span class="k">Agent mode</span><span class="v faint">– not in GitHub Issues</span></div>
    </div>` : `
    <div class="group">
      <h5>Statuses on acme/calculator</h5>
      <div class="wf2">${ic("circle-dot")}<span>Open</span><span class="f">Open</span></div>
      <div class="wf2">${ldot("ostra: in progress")}<span>ostra: in progress</span><span class="f">Started · label</span></div>
      <div class="wf2 dim">${ldot("ostra: in review")}<span>ostra: in review</span><span class="f">archived</span></div>
      <div class="wf2">${ic("circle-check")}<span>Closed as completed</span><span class="f">Done</span></div>
      <div class="wf2">${ic("circle-slash")}<span>Closed as not planned</span><span class="f">Cancelled</span></div>
    </div>
    <div class="group">
      <h5>Recorded</h5>
      <p class="help" style="line-height:1.5">The switch is in the audit log: <span class="mono" style="font-size:12px">tracker.status-source-fallback</span>, 10 Dec, 16:40.</p>
    </div>`;

  // ── The task page ──────────────────────────────────────────────────────────────────────────
  const barRight = () => `<span class="seg"><span>${ic("app-window")} Preview</span><span class="on">${ic("panel-right")} Properties</span></span><span class="ib">${ic("link")}</span><span class="btn sm">${ic("square-terminal")} Take it local</span><span class="btn sm">${ic("square")} Stop</span>`;
  const composer = (ph, under) => `
    <div class="dockcol"><div class="cbox"><span class="clip" title="Attach files">${ic("paperclip")}</span><span class="fld">${ph}</span><span class="go"><span class="sendb dis" title="Send (↵)">${ic("arrow-up")}</span></span></div>
    <div class="cunder"><span>${under}</span><span class="r" title="The next turn's model and effort">Claude Sonnet 5.5<span class="sep">·</span>High${ic("chevron-down")}</span></div></div>`;
  /** The project panel's live list, with the GitHub tasks of these targets. */
  const liveTasks = (open) => {
    const liveEls = document.querySelectorAll("aside.ctx .live");
    const set = (el, id, mark, title, key, doing) => {
      el.className = `live${id === open ? " on" : ""}`;
      el.innerHTML = `<span class="st">${mark}</span><span class="t">${title}</span><span class="d" style="display:flex;align-items:center;gap:5px;min-width:0">${gh(12, true)}<span style="overflow:hidden;text-overflow:ellipsis">${key} · ${doing}</span></span>`;
    };
    if (liveEls[3]) set(liveEls[3], "gh-42", '<span class="dot green"></span>', "Percent key rounds 0.5 the…", "#42", "Running pnpm test");
    if (liveEls[4]) set(liveEls[4], "gh-39", '<span class="dot green"></span>', "Crash when pasting a 40-di…", "#39", "Running pnpm test");
  };
  const me = (initials) => { for (const el of document.querySelectorAll(".rail .me")) el.textContent = initials; };

  return { PEOPLE, pa, pas, pmk, PRIO, sti, STATUSES, st, TYPES, ttype, PFIELD, opt, prog, ROWS, irow, inboxList, filterBar, fieldRows, issuePanel, boardsList, TABS, boardTabs, sel, statusesTab, fallbackTab, csel, vchip, cond, filterConds, pasteBox, filterTab, matchPanel, fieldsTab, fieldsPanel, projectsTab, projectsPanel, peopleTab, peoplePanel, boardPanel, statusesGroup, barRight, composer, liveTasks, me };
})();
