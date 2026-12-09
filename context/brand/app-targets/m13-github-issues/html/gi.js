// Milestone 13's GitHub Issues targets (../README.md): the GitHub Issues parts as HTML, on
// milestone 11's tracker targets (`../../m11-trackers/html/tr.js`: the marks, the shell, the steps,
// the settings rows). All data is demo data: Acme Corp and its clients Globex and Northwind, the
// GitHub App ostra-acme, the accounts acme, globex, akim and northwind, acme/calculator and the
// other repos, CALC-…, acme/calculator#…, Alex Kim, Marcus Lee, Priya Shah, and octo-reader, a
// GitHub user outside the repo.
window.G = (() => {
  const { ic, m, logo } = T;

  // ── GitHub's mark ──────────────────────────────────────────────────────────────────────────
  // The panel's own `components/github/github-mark.tsx` (GitHub's Octicons `mark-github`, 16×16).
  // GitHub asks for its mark in black or white only, so it has no brand colour: the text colour
  // where it names GitHub once, and the key's `--faint` where it repeats.
  const GH = "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z";
  const gh = (size = 18, mono = false, style = "") =>
    `<svg class="tl ghm${mono ? " mono" : ""}" width="${size}" height="${size}" viewBox="0 0 16 16" role="img" aria-label="GitHub Issues"${style ? ` style="${style}"` : ""}><path fill="currentColor" d="${GH}"/></svg>`;
  /** Any tracker's mark: GitHub Issues' here, the others' from milestone 11. */
  const mark = (kind, size = 18, mono = false) => (kind === "github" ? gh(size, mono) : logo(kind, size, mono));
  const NAME = { ...T.NAME, github: "GitHub Issues" };
  /** A ticket's key with its tracker's mark, in the key's colour. */
  const tkey = (kind, key, { mono = true, size = 14, cls = "" } = {}) => `<span class="tkey ${cls}" title="${NAME[kind]}">${mark(kind, size, mono)}${key}</span>`;
  /** A GitHub account's avatar: the targets draw its login's first letter. */
  const acct = (login, kind = "org", cls = "") => `<span class="acct${kind === "user" ? " user" : ""}${cls ? ` ${cls}` : ""}" aria-hidden="true">${login[0]}</span>`;
  const projSq = (c) => `<span class="psq" style="background:${c}"></span>`;
  const redi = () => `<span class="redi">${ic("triangle-alert")}</span>`;

  // GitHub labels and their own colours (the repo's, as GitHub returns them).
  const LABELS = {
    ostra: "#1D76DB",
    "ostra: in progress": "#6FB8AA",
    "ostra: in review": "#6FB8AA",
    bug: "#D73A4A",
    enhancement: "#A2EEEF",
    feature: "#A2EEEF",
    design: "#D876E3",
    documentation: "#0075CA",
    "good first issue": "#7057FF",
    "in progress": "#C5DEF5",
    "needs review": "#0E8A16",
  };
  const ldot = (name) => `<span class="ldot" style="background:${LABELS[name] ?? "#8B8E93"}"></span>`;
  const label = (name, { kind = true } = {}) => `${ldot(name)}<span class="lname">${name}</span>${kind ? '<span class="lkind">label</span>' : ""}`;

  // ── Organization › Trackers ────────────────────────────────────────────────────────────────
  const conns = [
    { id: "acme-linear", kind: "linear", name: "Acme Linear", kd: "Linear", site: "acme", mode: "webhooks", last: "2m ago", status: "ok" },
    { id: "globex-jira", kind: "jira", name: "Globex Jira", kd: "Jira Cloud", site: "globex.atlassian.net", mode: "webhooks", last: "6m ago", status: "ok" },
    { id: "acme-issues", kind: "github", name: "Acme Issues", kd: "GitHub Issues", site: "acme", mode: "webhooks", last: "40s ago", status: "ok" },
    { id: "globex-issues", kind: "github", name: "Globex Issues", kd: "GitHub Issues", site: "globex", mode: "webhooks", last: "–", status: "access" },
    { id: "northwind-issues", kind: "github", name: "Northwind Issues", kd: "GitHub Issues", site: "northwind", mode: "polling", last: "1m ago", status: "ok" },
  ];
  const modeCell = (mode) => (mode === "webhooks" ? `<span class="mode">${ic("radio-tower")}Webhooks</span>` : `<span class="mode">${ic("refresh-cw")}Polling</span>`);
  const statusCell = (s) =>
    ({
      ok: `<span class="cst ok"><span class="dot green"></span>Connected</span>`,
      access: `<span class="stack2"><span class="cst pend"><span class="ring"></span>Pending</span><span class="why">Needs Issues access</span></span>`,
      removed: `<span class="stack2"><span class="cst bad"><span class="dot red"></span>Failed</span><span class="why">Installation removed</span></span>`,
      lost: `<span class="stack2"><span class="cst bad"><span class="dot red"></span>Failed</span><span class="why">Issues access lost</span></span>`,
      nogithub: `<span class="stack2"><span class="cst bad"><span class="dot red"></span>Failed</span><span class="why">GitHub disconnected</span></span>`,
    })[s];
  const connTable = ({ selected = "acme-issues", list = conns } = {}) => `
    <table class="t conns" data-testid="tracker-connections">
      <colgroup><col><col style="width:178px"><col style="width:108px"><col style="width:88px"><col style="width:150px"></colgroup>
      <thead><tr><th>Connection</th><th>Workspace, site or account</th><th>Mode</th><th>Last event</th><th>Status</th></tr></thead>
      <tbody>${list.map((c) => `<tr${c.id === selected ? ' class="on"' : ""}>
        <td><span class="cname">${mark(c.kind, 20)}<span class="stack"><span class="nm">${c.name}</span><span class="kd">${c.kd}</span></span></span></td>
        <td><span class="site">${c.site}</span></td>
        <td>${modeCell(c.mode)}</td>
        <td class="when">${c.last === "–" ? '<span class="faint">–</span>' : c.last}</td>
        <td>${statusCell(c.status)}</td>
      </tr>`).join("")}</tbody>
    </table>`;

  /** What GitHub Issues does here: the capability rows every tracker's panel has (choice 11 of m11). */
  const doesRows = () => `
    <div class="prop"><span class="k">Moves status</span><span class="v">Directly, one update</span></div>
    <div class="prop"><span class="k">Sub-issues</span><span class="v">Yes</span></div>
    <div class="prop"><span class="k">Rich text</span><span class="v">Markdown</span></div>
    <div class="prop"><span class="k">Agent mode</span><span class="v faint">– not in GitHub Issues</span></div>`;
  const boardsOn = () => `
    <div class="uline">${projSq("#6FB8AA")}<span class="mono">acme/calculator</span><span class="f">calculator</span></div>
    <div class="uline">${projSq("#8C7CF0")}<span class="mono">acme/billing-platform</span><span class="f">billing</span></div>`;
  /** The list's panel for Acme Issues. */
  const connPanel = () => `
    <div class="chead">${gh(28)}<div><div class="t1">Acme Issues</div><div class="t2">GitHub Issues · ${m("acme")}</div></div></div>
    <div class="group" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
      <h5>Connection</h5>
      <div class="prop"><span class="k">Status</span><span class="v"><span class="dot green"></span>Connected <span class="faint">· since 9 Dec</span></span></div>
      <div class="prop"><span class="k">Mode</span><span class="v">Webhooks <span class="faint">· the App's</span></span></div>
      <div class="prop"><span class="k">Last event</span><span class="v"><span class="mono">issues</span><span class="faint">· #42</span></span></div>
      <div class="prop"><span class="k">Reads through</span><span class="v"><span class="mono">ostra-acme</span><span class="faint">· GitHub App</span></span></div>
      <div class="prop"><span class="k">Token</span><span class="v">None of its own</span></div>
    </div>
    <div class="group">
      <h5>Boards on it <span class="n">2</span></h5>
      ${boardsOn()}
    </div>
    <div class="group">
      <h5>What GitHub Issues does here</h5>
      ${doesRows()}
    </div>
    <span class="plink">Open Acme Issues ${ic("arrow-right")}</span>`;

  // ── "Connect a tracker": three to pick, two coming soon ──────────────────────────────────
  const kinds = ({ selected = "github", stacked = false } = {}) => `
    <div class="kinds${stacked ? "" : " three"}">
      <div class="kind${selected === "linear" ? " on" : ""}"><span class="radio"></span>
        <div class="top">${logo("linear", 32)}<div><div class="nm">Linear</div><div class="sub">Linear's own app, per workspace</div></div></div>
        <div class="d">You create the app in Linear, paste its values and authorize it. Webhooks, or polling without a public address.</div>
        <div class="caps"><span class="chip">Agent mode</span><span class="chip">Sub-issues</span><span class="chip">Magic words</span></div>
      </div>
      <div class="kind${selected === "jira" ? " on" : ""}"><span class="radio"></span>
        <div class="top">${logo("jira", 32)}<div><div class="nm">Jira</div><div class="sub">Jira Cloud, by service account</div></div></div>
        <div class="d">A service account's scoped API token, and an admin webhook signed with a secret ostra makes.</div>
        <div class="caps"><span class="chip">Workflow transitions</span><span class="chip">Sub-tasks</span><span class="chip">JQL filter</span></div>
      </div>
      <div class="kind${selected === "github" ? " on" : ""}"><span class="radio"></span>
        <div class="top">${gh(32)}<div><div class="nm">GitHub Issues</div><div class="sub">Your GitHub App, per account</div></div></div>
        <div class="d">No new credential: ostra reads and writes issues through the organization's GitHub App, on an account it's installed on.</div>
        <div class="caps"><span class="chip">Sub-issues</span><span class="chip">Magic words</span></div>
      </div>
    </div>
    <div class="kinds${stacked ? "" : " three"} later-row" aria-label="Coming soon">
      <div class="kind later" aria-disabled="true">${logo("trello", 22)}<span class="nm">Trello</span><span class="soon">Coming soon</span></div>
      <div class="kind later" aria-disabled="true">${logo("notion", 22)}<span class="nm">Notion</span><span class="soon">Coming soon</span></div>
    </div>`;
  const pickerDialog = ({ selected = "github", style = "" } = {}) => `
    <div class="dlg wide gi-picker" role="dialog" aria-label="Connect a tracker" style="${style}">
      <h4>Connect a tracker</h4>
      <p class="dsub">Each connection is one Linear workspace, one Jira site or one GitHub account. Connect one per client.</p>
      ${kinds({ selected })}
      <div class="acts"><span class="left"><span class="kbd">←</span> <span class="kbd">→</span> to pick</span><span class="btn">Cancel</span><span class="btn primary">Continue with ${NAME[selected]}</span></div>
    </div>`;

  // ── Connecting: the linked installations ─────────────────────────────────────────────────
  const installs = [
    { login: "acme", kind: "org", kd: "Organization · Acme Corp", app: "ostra-acme", repos: "All repositories" },
    { login: "globex", kind: "org", kd: "Organization · Globex", app: "ostra-acme", repos: "6 repositories" },
    { login: "akim", kind: "user", kd: "Personal account · Alex Kim", app: "ostra-acme", repos: "2 repositories" },
    { login: "northwind", kind: "org", kd: "Organization · Northwind", app: "ostra-northwind", repos: "All repositories", held: "Northwind Issues" },
  ];
  const instList = ({ selected = "acme", list = installs } = {}) => `
    <div class="insts" role="radiogroup" aria-label="The account">${list.map((i) => i.held
      ? `<div class="inst held" aria-disabled="true"><span class="irad"></span>${acct(i.login, i.kind)}<span class="who"><span class="lg">${i.login}</span><span class="kd">${i.kd}</span></span><span class="ap">${ic("bot")}${i.app}</span><span class="rp">${i.repos}</span>
          <span class="heldl">Connected already, as <b style="font-weight:500;color:var(--muted)">${i.held}</b>. One connection per account.<span class="teal">Open it →</span></span></div>`
      : `<div class="inst${i.login === selected ? " on" : ""}" role="radio" aria-checked="${i.login === selected}"><span class="irad"></span>${acct(i.login, i.kind)}<span class="who"><span class="lg">${i.login}</span><span class="kd">${i.kd}</span></span><span class="ap">${ic("bot")}${i.app}</span><span class="rp">${i.repos}</span></div>`).join("")}
    </div>
    <div class="insts-note">${ic("info")}<span>Only installations linked in Organization › GitHub show here. A client who installed the App waits there until an admin links it. <span class="teal">Organization › GitHub →</span></span></div>`;
  /** The App needs: a fresh App's manifest asks for these; an existing App gets them by the walk. */
  const needsGroup = () => `
    <div class="group">
      <h5>The App needs</h5>
      <div class="perm">issues<span class="lv">read and write</span></div>
      <div class="perm">metadata<span class="lv">read</span></div>
      <p class="help" style="margin:8px 0 4px">and these events:</p>
      <div class="perm">issues</div><div class="perm">sub_issues</div><div class="perm">issue_comment</div>
    </div>`;
  const connectPanel = () => `
    <div class="chead">${acct("acme", "org", "s32")}<div><div class="t1 mono" style="font-size:14.5px">acme</div><div class="t2">Organization · Acme Corp</div></div></div>
    <div class="group" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
      <h5>Installation</h5>
      <div class="prop"><span class="k">App</span><span class="v mono">ostra-acme</span></div>
      <div class="prop"><span class="k">Repos</span><span class="v">All repositories</span></div>
      <div class="prop"><span class="k">Installed</span><span class="v">12 Nov <span class="faint">· by alex-kim</span></span></div>
      <div class="prop"><span class="k">Linked</span><span class="v">Yes <span class="faint">· the App's owner</span></span></div>
    </div>
    <div class="group">
      <h5>What it uses</h5>
      <div class="prop"><span class="k">Credential</span><span class="v">None of its own</span></div>
      <div class="prop"><span class="k">Events</span><span class="v">ostra-acme's webhook</span></div>
      <div class="prop"><span class="k">Rate limit</span><span class="v">Shared with its PRs</span></div>
      <p class="help" style="margin-top:6px;line-height:1.5">Each call gets an installation token minted from ostra-acme's key, for one repo and only the access it needs. It stays in memory and never reaches an agent.</p>
    </div>
    ${needsGroup()}`;

  // ── The connection's page, ready ─────────────────────────────────────────────────────────
  const readySettings = () => `
    <div class="section first">
      <div class="shead"><h3>Connection</h3></div>
      <div class="conn-row"><span class="dot green"></span><span class="green" style="font-weight:500">Connected</span><span class="mono">acme</span><span class="muted">Acme Corp · organization</span><span class="e">since 9 Dec</span></div>
    </div>
    <div class="section">
      <div class="shead"><h3>Access</h3><span class="sec-note" style="color:var(--faint)">as GitHub reports it</span></div>
      <div class="kv">
        <div class="r"><span class="k">GitHub App</span><span class="v"><span class="mono">ostra-acme</span><span class="muted">· installed on acme, all repositories</span></span><span class="e"><span class="teal">Organization › GitHub</span></span></div>
        <div class="r"><span class="k">Issues</span><span class="v"><span class="okc">${ic("check")}</span>Read and write</span><span class="e"></span></div>
        <div class="r"><span class="k">Events</span><span class="v"><span class="okc">${ic("check")}</span><span class="ev"><span class="chip">issues</span><span class="chip">sub_issues</span><span class="chip">issue_comment</span></span></span><span class="e"></span></div>
        <div class="r"><span class="k">Checked</span><span class="v muted">Read again on each of GitHub's installation events</span><span class="e">2h ago<span class="teal">Check again</span></span></div>
      </div>
    </div>
    <div class="section">
      <div class="shead"><h3>Events</h3></div>
      <div class="kv">
        <div class="r"><span class="k">Mode</span><span class="v">${ic("radio-tower")}Webhooks: through ostra-acme's webhook</span><span class="e"></span></div>
        <div class="r"><span class="k">Last event</span><span class="v"><span class="mono">issues.labeled</span><span class="muted">acme/calculator#42</span></span><span class="e">40 s ago</span></div>
        <div class="r"><span class="k">Backstop</span><span class="v muted">Every attached repo is also polled every 5 min, so a missed delivery is found.</span><span class="e"></span></div>
        <div class="r"><span class="k">Rate limit</span><span class="v"><span class="mono">4,712</span><span class="muted">of 5,000 left this hour · shared with acme's pull requests</span></span><span class="e"></span></div>
      </div>
    </div>
    <div class="section">
      <div class="shead"><h3>Disconnect</h3></div>
      <div class="danger-row"><span>Stops reading acme's issues and pauses its 2 boards. Nothing changes on GitHub: ostra-acme keeps its Issues access, which its pull requests share.</span><span class="btn">Disconnect</span></div>
    </div>`;
  const readyPanel = () => `
    <div class="group">
      <h5>Account</h5>
      <div class="prop"><span class="k">Login</span><span class="v mono">acme</span></div>
      <div class="prop"><span class="k">Kind</span><span class="v">Organization</span></div>
      <div class="prop"><span class="k">Name</span><span class="v">Acme Corp</span></div>
      <div class="prop"><span class="k">Writes as</span><span class="v mono">ostra-acme[bot]</span></div>
      <div class="prop"><span class="k">Server</span><span class="v">github.com</span></div>
    </div>
    <div class="group">
      <h5>Boards on it <span class="n">2</span></h5>
      ${boardsOn()}
    </div>
    <div class="group">
      <h5>What GitHub Issues does here</h5>
      ${doesRows()}
    </div>`;

  // ── Needs Issues access: what's missing, the two steps on GitHub, the wait ───────────────
  const tick = T.tick;
  const missingReadback = ({ eventsOnly = false, at = "14:06" } = {}) => `
    <div class="readback" style="max-width:640px">
      <div class="rbh">What ostra read from GitHub<span class="r">${at}</span></div>
      <div class="rb"><span class="ok">${ic("check")}</span><span>ostra-acme is installed on <span class="mono">acme</span>, all repositories</span></div>
      ${eventsOnly
        ? `<div class="rb"><span class="ok">${ic("check")}</span><span>Issues: <b style="font-weight:500">Read and write</b></span></div>`
        : `<div class="rb warn">${ic("circle-x")}<span>Issues: <b style="font-weight:500">Read-only</b>. ostra moves an issue by its state and labels and writes one comment, so it needs <b style="font-weight:500">Read and write</b>.</span></div>`}
      <div class="rb warn">${ic("circle-x")}<span>Events: not subscribed to <span class="mono">issues</span> or <span class="mono">sub_issues</span>, so ostra wouldn't hear of a new issue.</span></div>
    </div>`;
  const stepApp = (look, { eventsOnly = false } = {}) => look === "done"
    ? `<div class="stp settled">${tick("done")}<div><div class="st1">In ostra-acme's settings<span class="r">Permissions &amp; events ${ic("arrow-up-right")}</span></div><div class="sb">ostra-acme asks for Issues: Read and write, and the Issues and Sub issues events. <span class="faint">Read from GitHub at 14:11.</span></div></div></div>`
    : `<div class="stp">${tick(look, 1)}<div>
        <div class="st1">In ostra-acme's settings<span class="r">Permissions &amp; events ${ic("arrow-up-right")}</span></div>
        <div class="sb">${eventsOnly ? "An admin of the App's owner, <b>acme</b>, opens <b>Permissions &amp; events</b>, ticks these and saves." : "An admin of the App's owner, <b>acme</b>, opens <b>Permissions &amp; events</b>, sets these and saves. GitHub then asks for a note to the owners who must approve."}</div>
        <div class="gset">
          ${eventsOnly ? "" : `<div class="gr"><span class="gk">Repository permissions ${ic("chevron-right")} Issues</span><span class="gv"><span class="gpill">Read and write</span></span></div>`}
          <div class="gr"><span class="gk">Subscribe to events</span><span class="gv"><span class="gpill box">${ic("square-check")}Issues</span><span class="gpill box">${ic("square-check")}Sub issues</span><span class="faint" style="font-size:12.5px">Issue comment stays ticked</span></span></div>
          ${eventsOnly ? "" : `<div class="gr"><span class="gk">Note to the owners</span><span class="gv"><span class="gnote">ostra reads and updates issues: their state, their step labels, and one comment of its own.</span><span class="cpy" title="Copy">${ic("copy")}</span></span></div>`}
        </div>
      </div></div>`;
  const stepOwner = (look, { maybe = false } = {}) => `<div class="stp">${tick(look, 2)}<div>
      <div class="st1"${look === "later" ? ' style="color:var(--text-2)"' : ""}>acme's owner accepts${maybe ? '<span class="faint" style="font-weight:400;font-size:13px;margin-left:6px">if GitHub asks</span>' : ""}<span class="r">acme's installation ${ic("arrow-up-right")}</span></div>
      <div class="sb${look === "later" ? " later-body" : ""}">GitHub emails acme's owners a request to review the new permissions. One of them accepts it on the installation's page. If you're an owner of acme, accept it there yourself.</div>
    </div></div>`;
  const waitLine = ({ who = "acme's owner" } = {}) => `
    <div class="wait"><span class="spin"></span><span>Waiting for GitHub… <span class="f">Acme Issues turns on by itself when ${who} accepts.</span></span><span class="r">Check again</span></div>`;
  const accessBody = ({ step1 = "cur", eventsOnly = false } = {}) => `
    <div class="section first">
      <div class="shead"><h3>Connection</h3></div>
      <div class="conn-row"><span class="ring"></span><span class="pend">Needs Issues access</span><span class="mono">acme</span><span class="muted">Acme Corp · organization</span><span class="e">connected 14:06 by Alex Kim</span></div>
      <div style="margin-top:12px">${missingReadback({ eventsOnly })}</div>
    </div>
    <div class="section">
      <div class="shead"><h3>Grant Issues access</h3><span class="n">${step1 === "done" ? "1" : "0"} of 2</span><span class="sec-note" style="color:var(--faint)">both on GitHub</span></div>
      <div class="steps">${stepApp(step1, { eventsOnly })}${stepOwner(step1 === "done" ? "cur" : "later")}</div>
      ${waitLine()}
    </div>`;
  const accessPanel = () => `
    <div class="group">
      <h5>Granted now <span class="n">read 14:06</span></h5>
      <div class="perm">contents<span class="lv">write</span></div>
      <div class="perm">pull_requests<span class="lv">write</span></div>
      <div class="perm">checks<span class="lv">write</span></div>
      <div class="perm miss">issues<span class="lv">read · needs write</span></div>
      <div class="perm">metadata<span class="lv">read</span></div>
    </div>
    <div class="group">
      <h5>Every account is asked</h5>
      <p class="help" style="line-height:1.55">A new permission on ostra-acme goes to every account it's installed on: <span class="mono" style="color:var(--text-2)">acme</span>, <span class="mono" style="color:var(--text-2)">globex</span> and <span class="mono" style="color:var(--text-2)">akim</span>. Each owner gets GitHub's email, and each installation keeps what it has until they accept. Pull requests work throughout.</p>
    </div>
    <div class="group">
      <h5>Why write</h5>
      <p class="help" style="line-height:1.55">With read alone ostra could list issues but never move one or comment, so the connection waits rather than half-works. ostra never asks for a token or a password.</p>
    </div>`;

  // ── GitHub not connected ─────────────────────────────────────────────────────────────────
  const noGithubBody = () => `
    <div class="section first">
      <div class="shead"><h3>Connect GitHub first</h3></div>
      <div class="firstl">${gh(20)}<span class="t">No GitHub App is connected to Acme Corp yet.</span></div>
      <div class="howto gi" style="margin-top:10px">
        <div class="hs"><span class="num">1</span><span><b>Connect a GitHub App</b> in Organization › GitHub. A new one, made from ostra's manifest, already asks for Issues read and write.</span></div>
        <div class="hs"><span class="num">2</span><span><b>Install it</b> on the accounts whose repos ostra works on, and link a client's installation there.</span></div>
        <div class="hs"><span class="num">3</span><span><b>Come back here</b> and pick the account whose issues to connect.</span></div>
      </div>
      <div class="acts-row" style="margin-top:14px"><span class="btn primary">Connect GitHub ${ic("arrow-right")}</span><span class="help">Nothing is saved here until then.</span></div>
    </div>`;
  const noGithubPanel = () => `
    <div class="group">
      <h5>What GitHub Issues uses</h5>
      <div class="prop"><span class="k">Credential</span><span class="v">None of its own</span></div>
      <div class="prop"><span class="k">Reads through</span><span class="v">A GitHub App</span></div>
      <div class="prop"><span class="k">Events</span><span class="v">The App's webhook</span></div>
      <p class="help" style="margin-top:6px;line-height:1.55">One connection per GitHub account the App is installed on. Each call gets a token for one repo, minted from the App's key.</p>
    </div>
    <div class="group">
      <h5>GitHub</h5>
      <div class="prop"><span class="k">App</span><span class="v faint">Not connected</span></div>
      <span class="plink">Organization › GitHub ${ic("arrow-right")}</span>
    </div>`;

  // ── Boards ───────────────────────────────────────────────────────────────────────────────
  const vis = (v) => ({ public: `${ic("globe")}public`, private: `${ic("lock")}private`, internal: `${ic("building-2")}internal` })[v];
  const boards = [
    { kind: "linear", name: "Calculator", via: "Acme Linear · team", key: "CALC", open: 38, act: `<span class="dot green"></span>Last event ${m("2m ago")}` },
    { kind: "github", name: "acme/calculator", via: `Acme Issues · <span class="vis">${vis("public")}</span> · label <span class="mono">ostra</span>`, key: "", open: 9, act: `<span class="dot green"></span>Last event ${m("40s ago")}` },
  ];
  const boardRows = ({ selected = "acme/calculator", list = boards } = {}) => `
    <div class="brows">${list.map((b) => `
      <div class="brow k${b.kind === "github" ? " gh" : ""}${(b.key || b.name) === selected ? " on" : ""}${b.paused ? " paused" : ""}">${mark(b.kind, 18)}
        <span class="nm2"><span class="nm">${b.name}</span><span class="via">${b.via}</span></span><span class="ky">${b.key}</span>
        <span class="tk">${m(b.open)} open</span><span class="act">${b.act}</span>
        <span class="end2"><span class="btn xs ghost">Detach</span></span>
      </div>`).join("")}
    </div>`;
  /** Attaching a repo: the picker, then the label filter, then the public line. */
  const attachForm = ({ repo = "acme/calculator", open = false, visibility = "public", filter = "ostra", focus = true } = {}) => `
    <div class="attachl">Attach <span class="select${open ? " open" : ""}" style="width:300px">${repo ? `${gh(15)}<span class="mono repo">${repo}</span>` : '<span class="faint">A team, project or repo</span>'}${ic("chevron-down", "chev")}</span><span class="btn sm"${repo ? "" : ' style="opacity:.45"'}>Attach</span></div>
    ${repo ? `<div class="lfline"><span class="pl">Label filter<span class="f">optional</span></span><span class="combo${focus ? " focus" : ""}">${filter ? `${ldot(filter)}${filter}` : '<span class="ph">Every open issue</span>'}${ic("chevron-down", "chev")}</span><span class="phelp">${filter ? `Only open issues labelled <b>${filter}</b> are this board's, so another project can work the same repo by another label.` : "Pick one of the repo's labels, or type a new one."}</span></div>
    ${visibility === "public" ? `<div class="publine">${ic("globe")}<span><span class="mono">${repo}</span> is <b>public</b>: anyone with a GitHub account can open an issue or comment there. ostra marks issues and comments from people outside the repo, leaves their comments out of the agent's context, and automations skip their issues unless a project admin widens them.</span></div>` : ""}` : ""}`;
  const attachMenu = (style) => `
    <div class="menu attach wide" style="${style}">
      <div class="gh">${logo("linear", 14)}Acme Linear<span class="s">teams</span></div>
      <div class="mi">${ic("square-kanban")}Mobile <span class="mono">· MOB</span></div>
      <div class="mi">${ic("square-kanban")}Billing <span class="mono">· BIL</span></div>
      <div class="menu-sep" style="margin:4px -4px"></div>
      <div class="gh">${logo("jira", 14)}Globex Jira<span class="s">projects</span></div>
      <div class="mi">${ic("square-kanban")}Globex Shop <span class="mono">· SHOP</span></div>
      <div class="menu-sep" style="margin:4px -4px"></div>
      <div class="gh">${gh(14)}Acme Issues<span class="s">repos</span></div>
      <div class="mi on">${ic("book-marked")}<span class="repo">acme/calculator</span><span class="vtag">${vis("public")}</span></div>
      <div class="mi">${ic("book-marked")}<span class="repo">acme/billing-platform</span><span class="vtag">${vis("private")}</span></div>
      <div class="mi">${ic("book-marked")}<span class="repo">acme/web-storefront</span><span class="vtag">${vis("private")}</span></div>
      <div class="mi">${ic("book-marked")}<span class="repo">acme/handbook</span><span class="vtag">${vis("internal")}</span></div>
      <div class="mi dim" style="height:26px;font-size:12.5px">and 10 more · type to search</div>
      <div class="menu-sep" style="margin:4px -4px"></div>
      <div class="gh">${gh(14)}Globex Issues<span class="s">pending</span></div>
      <div class="mi dim" style="height:28px;font-size:13px">Needs Issues access: finish it on Trackers first</div>
    </div>`;
  const attachPanel = () => `
    <div class="group">
      <h5>Attach a GitHub repo</h5>
      <div class="prop"><span class="k">Connection</span><span class="v">${gh(16)}Acme Issues</span></div>
      <div class="prop"><span class="k">Repo</span><span class="v mono">acme/calculator</span></div>
      <div class="prop"><span class="k">Visibility</span><span class="v">${ic("globe", "i14")}Public</span></div>
      <div class="prop"><span class="k">Issues</span><span class="v"><span class="mono">23</span> open <span class="faint">· 9 labelled ostra</span></span></div>
      <div class="prop"><span class="k">Labels</span><span class="v"><span class="mono">11</span></span></div>
      <div class="prop"><span class="k">Default branch</span><span class="v mono">main</span></div>
    </div>
    <div class="group">
      <h5>After attaching</h5>
      <p class="help" style="line-height:1.55">Map ostra's steps to Open, Closed and step labels. ostra can create two step labels on the repo for you, and creates nothing without it.</p>
    </div>`;

  // The mapping of a repo board.
  const sel = (inner, w = 300) => `<div class="ctl" style="max-width:${w}px">${inner}${ic("chevron-down", "chev")}</div>`;
  const effect = (t) => `<div class="via-line">${ic("corner-down-right")}<span>${t}</span></div>`;
  const ghMapping = ({ labels = true, doneBy = "ostra", isPublic = true, comments = false } = {}) => `
    <div class="mrows">
      <div class="mrow"><div><div class="n">Open</div><div class="h">Issues the Inbox shows</div></div>
        <div class="ctl" style="padding-left:5px;max-width:300px"><span class="chipst">${ic("circle-dot", "i13")}Open<span class="x">${ic("x")}</span></span>${ic("chevron-down", "chev")}</div></div>
      <div class="mrow tr"><div><div class="n">Started</div><div class="h">When the task starts</div></div><div>${labels ? sel(label("ostra: in progress")) : sel(`${ic("circle-dot")}Open<span class="lkind">no step label</span>`)}${effect(labels ? "adds the label, and takes off the board's other step label" : "the issue stays as it is: open, no label")}</div></div>
      <div class="mrow tr"><div><div class="n">In review</div><div class="h">At the task's first PR</div></div><div>${labels ? sel(label("ostra: in review")) : sel(`${ic("circle-dot")}Open<span class="lkind">no step label</span>`)}${effect(labels ? "swaps <b>ostra: in progress</b> for this one" : "the issue stays as it is: open, no label")}</div></div>
      <div class="mrow tr"><div><div class="n">Done</div><div class="h">When the last PR merges</div></div><div>${sel(`${ic("circle-check")}Closed as completed`)}${effect("closes the issue as completed, and takes off its step labels")}</div></div>
      <div class="mrow"><div><div class="n">Done is moved by</div></div><div style="display:flex;align-items:center;gap:14px"><span class="seg"><span${doneBy === "github" ? ' class="on"' : ""}>GitHub's keyword</span><span${doneBy === "ostra" ? ' class="on"' : ""}>ostra</span></span><span class="help" style="max-width:330px;line-height:1.4">GitHub closes an issue from the PR's <span class="mono">Closes</span> line only when it merges into the default branch.</span></div></div>
      <div class="mrow"><div><div class="n">Magic word</div><div class="h">In each PR's body</div></div><div style="display:flex;align-items:center;gap:16px"><span class="seg"><span class="on pad">Closes</span><span class="pad">Refs</span></span><span class="mono faint" style="font-size:13.5px">Closes acme/calculator#42</span></div></div>
      ${isPublic ? `<div class="mrow tr"><div><div class="n">Comments from anyone</div><div class="h">A public repo only</div></div><div class="swl"><span class="sw${comments ? " on" : ""}" role="switch" aria-checked="${comments}"></span><span class="ex">${comments ? "<b>On:</b> every comment reaches the agent's context, whoever wrote it." : "<b>Off:</b> comments by people outside acme/calculator are left out of the agent's context, and it's told how many. Their issues are marked in the Inbox either way."}</span></div></div>` : ""}
    </div>`;
  const nextTask = ({ labels = true, project = false } = {}) => `
    <div class="nextl" data-testid="next-task">
      <p class="t">What the next task does on the issue</p>
      <ol>
        <li><span class="i">1</span><span>When the task starts, ostra ${labels ? "adds <b>ostra: in progress</b>" : "leaves it <b>Open</b>"}${project ? ", sets its Status to <b>In progress</b> on Calculator roadmap," : ""} and comments once with a link to the task.</span></li>
        <li><span class="i">2</span><span>At the first PR, ostra ${labels ? "swaps it for <b>ostra: in review</b>" : "leaves it <b>Open</b>"}${project ? ", sets <b>In review</b>," : ""} and adds the PR to its comment.</span></li>
        <li><span class="i">3</span><span>When the last PR merges, ostra closes it as <b>completed</b>${labels ? " and takes off the step labels" : ""}${project ? ", and sets <b>Done</b>" : ""}.</span></li>
      </ol>
    </div>`;
  const statusesGroup = () => `
    <div class="group">
      <h5>Statuses on acme/calculator <span class="n">6</span></h5>
      <div class="wf">${ic("circle-dot", "i14")}<span>Open</span><span class="f">To Do</span></div>
      <div class="wf">${ldot("ostra: in progress")}<span>ostra: in progress</span><span class="f">In progress · label</span></div>
      <div class="wf">${ldot("ostra: in review")}<span>ostra: in review</span><span class="f">In progress · label</span></div>
      <div class="wf">${ic("circle-check", "i14")}<span>Closed as completed</span><span class="f">Done</span></div>
      <div class="wf">${ic("circle-slash", "i14")}<span>Closed as not planned</span><span class="f">Cancelled</span></div>
      <div class="wf">${ic("circle-slash", "i14")}<span>Closed as duplicate</span><span class="f">Cancelled</span></div>
      <p class="help" style="margin-top:6px;line-height:1.5">Any of the repo's 11 labels can be a step label. An open issue's status is the furthest step label it carries.</p>
    </div>`;
  const ghBoardPanel = ({ project = false } = {}) => `
    <div class="group">
      <h5>Board</h5>
      <div class="prop"><span class="k">Repo</span><span class="v mono">acme/calculator</span></div>
      <div class="prop"><span class="k">Visibility</span><span class="v">${ic("globe", "i14")}Public</span></div>
      <div class="prop"><span class="k">Label filter</span><span class="v">${ldot("ostra")}ostra</span></div>
      <div class="prop"><span class="k">Tracker</span><span class="v">${gh(16)}Acme Issues</span></div>
      <div class="prop"><span class="k">Issues</span><span class="v"><span class="mono">9</span> open</span></div>
      <div class="prop"><span class="k">Mode</span><span class="v"><span class="dot green"></span>Webhooks</span></div>
      <div class="prop"><span class="k">Last event</span><span class="v mono">40s ago</span></div>
    </div>
    ${project ? `<div class="group">
      <h5>GitHub Project</h5>
      <div class="prop"><span class="k">Project</span><span class="v">Calculator roadmap <span class="faint mono">#3</span></span></div>
      <div class="prop"><span class="k">Owner</span><span class="v"><span class="mono">acme</span><span class="faint">· organization</span></span></div>
      <div class="prop"><span class="k">Field</span><span class="v">Status <span class="faint">· single select</span></span></div>
      <div class="prop"><span class="k">Permission</span><span class="v"><span class="okc green" style="display:inline-flex">${ic("check", "i14")}</span>Projects: write</span></div>
    </div>` : statusesGroup()}
    <div class="group">
      <h5>What GitHub Issues does here</h5>
      <div class="prop"><span class="k">Moves status</span><span class="v">Directly, one update</span></div>
      <div class="prop"><span class="k">Sub-issues</span><span class="v">Yes</span></div>
      <div class="prop"><span class="k">Agent mode</span><span class="v faint">– not in GitHub Issues</span></div>
    </div>`;

  // The optional GitHub Project section.
  const optSel = (dot, name, w = 240) => `<div class="ctl" style="max-width:${w}px"><span class="ldot" style="background:${dot}"></span>${name}${ic("chevron-down", "chev")}</div>`;
  const projectSection = ({ state = "set" } = {}) => {
    const note = `<p class="sec-note" style="margin:0 0 10px;color:var(--muted);font-size:14px;max-width:700px;line-height:1.5">Each move can also set the issue's Status on one of acme's GitHub Projects, adding the issue to the project if it isn't there. ostra writes the Status and never reads it back to decide anything.</p>`;
    if (state === "personal") return `
      <div class="shead"><h3>GitHub Project</h3><span class="sec-note" style="color:var(--faint)">optional</span></div>
      <div class="infol" style="margin-top:4px">${ic("info")}<span><span class="mono">akim</span> is a personal account, and GitHub doesn't let an App reach a personal account's projects. A board on an organization's repo can move one of its Projects.</span></div>`;
    if (state === "missing") return `
      <div class="shead"><h3>GitHub Project</h3><span class="sec-note" style="color:var(--faint)">optional</span></div>
      ${note}
      <div class="readback" style="max-width:700px"><div class="rb warn">${ic("circle-x")}<span>ostra-acme can't reach acme's projects: it needs the organization permission <b style="font-weight:500">Projects: Read and write</b>. Add it in <span class="teal">ostra-acme's Permissions &amp; events ↗</span>, then an owner of acme accepts it on <span class="teal">acme's installation ↗</span>. This page reads it again on its own.</span></div></div>`;
    if (state === "off") return `
      <div class="shead"><h3>GitHub Project</h3><span class="sec-note" style="color:var(--faint)">optional</span></div>
      ${note}
      <div class="mrows"><div class="mrow"><div><div class="n">Project</div><div class="h">One of acme's</div></div>${sel('<span class="faint">None: move no project</span>', 300)}</div></div>`;
    return `
      <div class="shead"><h3>GitHub Project</h3><span class="sec-note" style="color:var(--faint)">optional</span></div>
      ${note}
      <div class="mrows">
        <div class="mrow"><div><div class="n">Project</div><div class="h">One of acme's</div></div><div style="display:flex;align-items:center;gap:14px">${sel(`${ic("square-kanban")}Calculator roadmap<span class="mono faint" style="font-size:12.5px">#3</span>`, 300)}<span class="teal" style="font-size:13.5px">Stop moving a project</span></div></div>
        <div class="mrow"><div><div class="n">Status field</div><div class="h">A single select</div></div><div style="display:flex;align-items:center;gap:12px">${sel(`${ic("list")}Status`, 240)}<span class="help">5 options</span></div></div>
        <div class="mrow"><div><div class="n">Started</div><div class="h">When the task starts</div></div>${optSel("#0969DA", "In progress")}</div>
        <div class="mrow"><div><div class="n">In review</div><div class="h">At the task's first PR</div></div>${optSel("#8250DF", "In review")}</div>
        <div class="mrow"><div><div class="n">Done</div><div class="h">When the last PR merges</div></div><div>${optSel("#1A7F37", "Done")}${effect("the project's own <b>Item closed</b> workflow sets Done too, so the two agree")}</div></div>
      </div>
      <div class="okline2" style="margin-top:10px">${ic("check")}<span>ostra-acme can write acme's projects: <span class="mono" style="font-size:12.5px;color:var(--text-2)">organization_projects: write</span>, checked 2 min ago.</span></div>`;
  };

  // ── Tickets: the Inbox ───────────────────────────────────────────────────────────────────
  const prio = (n) => n === null ? "<span></span>" : `<span class="pr"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">${[0, 1, 2].map((i) => `<path d="M${6 + i * 6} 19V${14 - i * 4}" stroke="${i < n ? "currentColor" : "var(--line-2)"}"/>`).join("")}</svg></span>`;
  const outside = (cls = "") => `<span class="outside${cls ? ` ${cls}` : ""}" title="Outside the repo: no access to acme/calculator">${ic("globe")}Outside</span>`;
  const stIcon = { open: "circle-dot", label: "tag", todo: "circle", backlog: "circle-dashed", progress: "contrast", done: "circle-check" };
  const inboxRows = [
    { kind: "linear", key: "CALC-174", labels: ["feature"], title: "Support keyboard input for operators", chips: [], st: ["todo", "Todo"], age: "3m", p: 2 },
    { kind: "github", key: "acme/calculator#57", labels: ["enhancement"], title: "Add a keyboard shortcut to clear the history", out: true, chips: [], st: ["open", "Open"], age: "12m", p: null, on: true },
    { kind: "github", key: "acme/calculator#61", labels: ["feature"], title: "Scientific mode: sin, cos and tan", chips: [`<span class="chip" title="3 sub-issues">${ic("list-tree")}3 sub-issues</span>`], st: ["open", "Open"], age: "40m", p: null },
    { kind: "github", key: "acme/calculator#42", labels: ["bug"], title: "Percent key rounds 0.5 the wrong way", chips: [], st: ["label", "ostra: in progress"], task: ["teal", "Running", "t-4c1"], age: "1h", p: null },
    { kind: "linear", key: "CALC-170", labels: ["feature"], title: "Copy the result to the clipboard on click", chips: [], st: ["backlog", "Backlog"], age: "1h", p: 2 },
    { kind: "github", key: "acme/calculator#64", labels: ["design"], title: "History list is hard to read in the dark theme", out: true, chips: [], st: ["open", "Open"], age: "2h", p: null },
    { kind: "github", key: "acme/calculator#39", labels: ["bug"], title: "Crash when pasting a 40-digit number", chips: [], st: ["open", "Open"], age: "3h", p: null },
    { kind: "linear", key: "CALC-166", labels: ["design", "ui"], title: "Add a light theme toggle", chips: [], st: ["backlog", "Backlog"], age: "2d", p: 1 },
    { kind: "github", key: "acme/calculator#33", labels: ["documentation"], title: "Document the build steps for Windows", chips: [], st: ["open", "Open"], age: "4d", p: null },
  ];
  const irow = (r, { selected = true } = {}) => `
    <div class="ir${r.on && selected ? " on" : ""}"><span class="cb"></span>${prio(r.p)}${tkey(r.kind, r.key)}<span class="tt"><span class="tx">${r.title}</span>${r.out ? outside() : ""}${r.chips.join("")}</span><span class="lb">${(r.labels ?? []).slice(0, 1).map((l) => `<span class="chip">${l}</span>`).join("")}${(r.labels ?? []).length > 1 ? `<span class="more">+${r.labels.length - 1}</span>` : ""}</span>${r.board ? `<span class="bd">${r.board}</span>` : ""}<span class="ss">${ic(stIcon[r.st[0]])}${r.st[1]}</span><span class="ag">${r.age}</span></div>`;
  const inboxList = (rows = inboxRows, opts = {}) => `<div class="ibx">${rows.map((r) => irow(r, opts)).join("")}</div>`;

  /** The Inbox's panel for an outside author's issue: the ticket, then Start a task. */
  const outsidePanel = () => `
    <div class="tp-head">${tkey("github", "acme/calculator#57")}<span class="link">Open on GitHub ${ic("arrow-up-right")}</span></div>
    <div class="tp-title">Add a keyboard shortcut to clear the history</div>
    <div class="prop"><span class="k">Status</span><span class="v">${ic("circle-dot", "i14")}Open</span></div>
    <div class="prop"><span class="k">Author</span><span class="v"><span class="mono">octo-reader</span>${outside()}</span></div>
    <div class="prop"><span class="k">Labels</span><span class="v"><span class="chip">enhancement</span><span class="chip">ostra</span></span></div>
    <div class="prop"><span class="k">Assignee</span><span class="v muted">Unassigned</span></div>
    <div class="prop"><span class="k">Comments</span><span class="v"><span class="mono">4</span><span class="faint">· 2 from outside the repo</span></span></div>
    <div class="prop"><span class="k">Updated</span><span class="v mono">12m ago</span></div>
    <div class="hr2"></div>
    <p class="desc2">Pressing Esc twice could clear the history list, the way most desktop calculators do. Right now the only way is the trash icon, which needs the mouse. <span class="more">Show more</span></p>
    <div class="hr2"></div>
    <h5 style="font:500 12px var(--sans);color:var(--faint);margin-bottom:8px">Start a task</h5>
    <div class="startrow"><span class="k">Kind</span>Code${ic("chevron-down", "chev")}</div>
    <div class="startrow"><span class="k">Agent profile</span>${ic("bot")}Careful<span class="faint">· Claude Opus 5.5</span>${ic("chevron-down", "chev")}</div>
    <div class="startrow"><span class="k">Run on</span>${ic("server")}The project's pools${ic("chevron-down", "chev")}</div>
    <p class="sline">${ic("info")}<span>The agent gets the title, the description, the labels and 2 comments. 2 comments from outside the repo are left out.</span></p>
    <p class="sline out">${ic("globe")}<span><b>Its text came from outside the repo.</b> <span class="mono" style="font-size:12.5px">octo-reader</span> has no access to acme/calculator and isn't linked to a member. The agent reads it as data, as it reads every ticket.</span></p>
    <span class="btn primary full">${ic("arrow-up")}Start task</span>`;

  return { gh, mark, NAME, tkey, acct, projSq, redi, ldot, label, LABELS, conns, connTable, statusCell, modeCell, connPanel, doesRows, kinds, pickerDialog, installs, instList, connectPanel, needsGroup, readySettings, readyPanel, missingReadback, stepApp, stepOwner, waitLine, accessBody, accessPanel, noGithubBody, noGithubPanel, vis, boards, boardRows, attachForm, attachMenu, attachPanel, sel, effect, ghMapping, nextTask, statusesGroup, ghBoardPanel, projectSection, prio, outside, stIcon, inboxRows, irow, inboxList, outsidePanel };
})();
