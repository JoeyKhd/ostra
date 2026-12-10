// Milestone 12's targets (../README.md): the parts as HTML, shared by every page here. Loaded before
// `../../m8/html/shell.js`; `CC.settingsNav()` runs after it. All data is demo data: Acme Corp,
// calculator, CALC-…, Sam Rivera (the member who views), Alex Kim (an admin), Priya Shah, Dana Wu.
window.CC = (() => {
  const ic = (name, cls = "") => `<i data-lucide="${name}"${cls ? ` class="${cls}"` : ""}></i>`;
  const m = (t) => `<span class="mono">${t}</span>`;

  // ── The Claude mark ──────────────────────────────────────────────────────────────────────
  // Simple Icons 16.30.0, `claude` (source: claude.ai), brand colour #D97757. Anthropic's trademark,
  // used only to name the integration: unaltered, in its own colour or in the current colour.
  const CLAUDE = "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z";
  // Anthropic's own mark, Simple Icons 16.30.0 `anthropic`, for its provider's key row.
  const ANTHROPIC = "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z";
  const mark = (size = 16, mono = false) =>
    `<svg class="cm${mono ? " mono" : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="Claude"><path fill="${mono ? "currentColor" : "#D97757"}" d="${CLAUDE}"/></svg>`;
  const anthropic = (size = 16) =>
    `<svg class="cm mono" width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="Anthropic" style="color:var(--text)"><path fill="currentColor" d="${ANTHROPIC}"/></svg>`;

  // ── The shell: the Settings space's panel, with Claude as its third row ─────────────────
  /** The viewer is Sam Rivera: the rail's avatar shows their initials. Runs after shell.js. */
  const me = (initials = "SR") => { for (const el of document.querySelectorAll(".rail .me")) el.textContent = initials; };
  const settingsNav = (active = "claude") => {
    me();
    for (const el of document.querySelectorAll("aside.ctx")) {
      const row = (id, icon, label) => `<div class="nav${id === active ? " on" : ""}">${icon}<span>${label}</span></div>`;
      el.innerHTML = `
        <div class="head"><h2>Settings</h2><span class="acts"><span class="ib">${ic("panel-left-close")}</span></span></div>
        <div class="body">
          ${row("account", ic("user"), "Account")}
          ${row("notifications", ic("bell"), "Notifications")}
          ${row("claude", mark(16, true), "Claude")}
          ${row("device", ic("monitor-smartphone"), "Approve a runner")}
        </div><span class="resize"></span>`;
    }
  };

  // ── Account › Claude ─────────────────────────────────────────────────────────────────────
  const head = (eyebrow, { several = false } = {}) => `
    <div class="cpage-head">${mark(36)}<div><div class="eyebrow">${eyebrow}</div><h1>Claude</h1></div></div>
    <p class="lede" style="margin-top:10px">${several
      ? "Your own Claude subscriptions pay for the Claude Code tasks you start. Only you see this page."
      : "Your own Claude subscription pays for the Claude Code tasks you start. Only you see this page."}</p>`;

  /**
   * The connection's one row: whose account, the plan when Claude names it, the state, one action.
   * The sign-in's token exchange returns the account's email; a token with only `user:inference`
   * can't read the profile, so the plan is usually unknown and the row says "Claude subscription".
   * A pasted token carries no email: the row says "Pasted token" instead.
   */
  const connRow = ({ state = "ok", plan = null, pasted = false } = {}) => {
    const who = pasted
      ? `${mark(16, true)}<span class="who2">Claude subscription<span class="faint">· pasted token, no account shown</span></span>`
      : `${mark(16, true)}<span class="who">sam.rivera@acme.dev</span>${plan === null ? `<span class="plan0">Claude subscription</span>` : `<span class="chip plan">${plan}</span>`}`;
    switch (state) {
      case "ok": return `<div class="conn-row">${who}<span class="st"><span class="dot green"></span>Connected</span><span class="btn sm ghost">Disconnect</span></div>`;
      case "expiring": return `<div class="conn-row">${who}<span class="st"><span class="redi">${ic("triangle-alert")}</span>Token ends 23 Dec</span><span class="btn sm">${mark(14, true)}Renew</span></div>`;
      case "expired": return `<div class="conn-row">${who}<span class="st"><span class="dot red"></span>Token ended 9 Dec</span><span class="btn sm primary">${mark(14, true)}Sign in with Claude</span></div>`;
      case "off": return `<div class="conn-row">${who}<span class="st"><span class="dot grey"></span>Turned off by Acme Corp</span><span class="btn sm ghost">Disconnect</span></div>`;
      default: throw new Error(state);
    }
  };

  const bar = (pct, full = false) => `<span class="bar6${full ? " full" : ""}"><i style="width:${pct}%"></i></span>`;
  const urow = (label, pct, reset, { full = false } = {}) =>
    `<div class="urow${full ? " full" : ""}"><span class="lb">${label}</span>${bar(pct, full)}<span class="pc">${pct}%</span><span class="rs">${reset}</span></div>`;
  /**
   * The two windows Claude reports on every reply to a task (`anthropic-ratelimit-unified-5h-*` and
   * `-7d-*`), then whether extra usage is being used (`-overage-*`). No Opus-only window: that one
   * is only in `/api/oauth/usage`, which ostra's token can't read.
   */
  const usageRows = ({ session = 62, week = 38, extra = "no" } = {}) => `
    <div class="urows">
      ${urow("5-hour session", session, session >= 100 ? `Limit reached · resets ${m("15:40")}` : `resets ${m("15:40")}`, { full: session >= 100 })}
      ${urow("This week (all models)", week, `resets Mon 14 Dec, ${m("09:00")}`)}
      <div class="urow ext"><span class="lb">Extra usage</span><span class="v">${extra === "using"
        ? `<span class="on"><span class="dot grey"></span>Using extra usage</span><span class="ex">You're past the 5-hour limit, so Claude bills you for what you use, ostra's tasks included, and they don't pause. You turn it off at claude.ai.</span>`
        : `<span class="on"><span class="dot grey"></span>Not in use</span><span class="ex">Past a limit, your tasks pause until the window resets. If you turn extra usage on at claude.ai, Claude bills you for that use instead.</span>`}</span></div>
    </div>`;
  const asOf = () => `<span class="asof">${ic("clock")}<span>As of ${m("14:32")}, from your last ostra task</span></span>`;
  const usageSection = ({ fresh = false, ...opts } = {}) => `
    <div class="section">
      <div class="shead"><h3>Usage</h3><span class="sec-note">your plan's limits</span>${fresh ? "" : asOf()}</div>
      ${fresh ? `<div class="urows"><div class="nousage">${ic("gauge")}<span>Usage shows after your first task on this subscription.</span></div></div>` : usageRows(opts)}
      <div class="foot-note">${ic("lock")}<span>Claude reports these with each reply to one of your ostra tasks, so they change only while your tasks run. They count your use of Claude everywhere, not only ostra's, so only you see them. Admins see ostra's turns and tokens, never these.</span></div>
    </div>`;
  const shareSection = () => `
    <div class="section">
      <div class="shead"><h3>ostra in this week's window</h3><span class="sec-note">since Mon 7 Dec, 09:00</span></div>
      <div class="fig2"><span class="n">41</span><span class="u">turns</span><span class="sep faint">·</span><span class="n">3.2M</span><span class="u">tokens, across 13 tasks you started</span></div>
      <table class="t top">
        <colgroup><col><col style="width:150px"><col style="width:80px"><col style="width:96px"></colgroup>
        <thead><tr><th>The tasks that used the most</th><th>Project</th><th class="num">Turns</th><th class="num">Tokens</th></tr></thead>
        <tbody>
          <tr><td class="tt"><span class="k">CALC-204</span>Search the history panel</td><td><span class="pj"><span class="psq" style="background:#6FB8AA"></span>calculator</span></td><td class="num">14</td><td class="num">1.4M</td></tr>
          <tr><td class="tt"><span class="k">BIL-88</span>Prorate seat changes</td><td><span class="pj"><span class="psq" style="background:#8C7CF0"></span>billing-platform</span></td><td class="num">9</td><td class="num">820k</td></tr>
          <tr><td class="tt"><span class="k">WEB-311</span>Fix cart badge count</td><td><span class="pj"><span class="psq" style="background:#D9826B"></span>web-storefront</span></td><td class="num">6</td><td class="num">410k</td></tr>
        </tbody>
      </table>
      <div class="more2">and 10 more tasks · 12 turns · 570k tokens<span class="teal">All your tasks →</span></div>
    </div>`;

  const acctPanel = () => `
    <div class="group">
      <h5>Your subscription</h5>
      <div class="prop k96"><span class="k">Account</span><span class="v mono">sam.rivera@acme.dev</span></div>
      <div class="prop k96"><span class="k">Plan</span><span class="v faint">Claude doesn't share it</span></div>
      <div class="prop k96"><span class="k">Connected</span><span class="v">9 Dec<span class="faint">· Sign in with Claude</span></span></div>
      <div class="prop k96"><span class="k">Token</span><span class="v">until 9 Dec 2027</span></div>
      <div class="prop k96"><span class="k">Profiles</span><span class="v">2 are paid by it</span></div>
    </div>
    <div class="group">
      <h5>Running on it now</h5>
      <div class="prop k96"><span class="k">Tasks</span><span class="v"><span class="mono">2</span><span class="muted">running</span><span class="faint">· CALC-204, BIL-88</span></span></div>
    </div>
    <div class="group">
      <h5>Where the token goes</h5>
      <ul class="plist2">
        <li>${ic("lock")}<span>Encrypted in ostra's secret store, as model keys are. Nobody can read it back, admins included.</span></li>
        <li>${ic("server")}<span>Only the runner of a task you started gets it, for its key proxy. The agent sees a placeholder.</span></li>
        <li>${ic("refresh-cw")}<span>It lasts about a year. ostra reminds you two weeks before it ends.</span></li>
      </ul>
    </div>`;

  const connectPanel = () => `
    <div class="group">
      <h5>What it's for</h5>
      <p class="pnote">At Acme Corp, the profiles <span style="color:var(--text-2)">Claude Code</span> and <span style="color:var(--text-2)">Claude Code · plan first</span> run on each member's own Claude subscription. Connect yours to start tasks on them.</p>
    </div>
    <div class="group">
      <h5>What ostra sees</h5>
      <ul class="plist2">
        <li>${ic("at-sign")}<span>Your Claude account's email</span></li>
        <li>${ic("gauge")}<span>How much of your 5-hour and weekly limits is used, while your tasks run</span></li>
        <li>${ic("calendar")}<span>When your sign-in needs renewing, about a year from now</span></li>
      </ul>
    </div>
    ${whoSees()}
    ${panelDetails()}`;

  // The two connect steps: Claude's own sign-in in a new tab, then the code it shows.
  const step1 = (look) => look === "done"
    ? `<div class="stp settled"><span class="tick done">${ic("check")}</span><div><div class="st1">Sign in with Claude<span class="r">Open it again ${ic("arrow-up-right")}</span></div><div class="sb">claude.ai's sign-in opened in a new tab at ${m("13:02")}.</div></div></div>`
    : `<div class="stp"><span class="tick cur">1</span><div>
        <div class="st1">Sign in with Claude</div>
        <div class="sb">Claude's sign-in opens in a new tab. ostra never sees your password.</div>
        <div class="hand"><span class="btn primary">${mark(15, true)}Sign in with Claude${ic("arrow-up-right")}</span><span class="or">or</span><span class="teal">paste a token instead</span></div>
      </div></div>`;
  const step2 = (look, { refused = false, dup = false } = {}) => look === "later"
    ? `<div class="stp"><span class="tick later">2</span><div><div class="st1" style="color:var(--muted)">Paste the code Claude shows</div></div></div>`
    : `<div class="stp"><span class="tick ${refused || dup ? "fail" : "cur"}">2</span><div>
        <div class="st1">Paste the code Claude shows</div>
        <div class="sb">Approve ostra at claude.ai, then copy the code Claude shows. It works once.</div>
        <div class="form codefield">
          <div class="fl"><span class="lb">Code</span><span class="inp ${refused || dup ? "err" : "focus"}"><span class="val">Vt8kQ2mZr4pLx7NwHc3BfY9sKd2qR6tJ0uMeXa5Wg1#a91c7e4f0b6d2c8e1f5a3b7d9c0e4f2a6b8d</span>${refused || dup ? "" : '<span class="caret"></span>'}</span></div>
          ${refused ? `<div class="redline">${ic("circle-x")}<span>Claude didn't accept the code: it was used already, or it expired. Sign in with Claude again for a new one.</span></div>` : ""}
          ${dup ? `<div class="redline">${ic("circle-x")}<span>This Claude account is already connected as <b>Work</b>. To add another, sign out at claude.ai, then sign in with Claude again.</span></div>` : ""}
          <div class="acts-row"><span class="btn ${refused || dup ? "" : "primary"}">Connect</span></div>
        </div>
      </div></div>`;
  const pasteStep = () => `<div class="stp"><span class="tick cur">1</span><div>
        <div class="st1">Paste a token from <code style="font:500 13.5px var(--mono)">claude setup-token</code><span class="r">Sign in with Claude instead</span></div>
        <div class="sb">Run <code>claude setup-token</code> where Claude Code is installed, sign in, and paste the token it prints. It starts <code>sk-ant-oat01-</code>.</div>
        <div class="form">
          <div class="fl"><span class="lb">Token<span class="f">shown once by <code>claude setup-token</code></span></span><span class="inp focus">••••••••••••••••••••••••••••••••••••••<span class="end">${ic("eye-off")}</span></span></div>
          <div class="acts-row"><span class="btn primary">Connect</span><span class="help">ostra checks it with Claude before it keeps it. A pasted token doesn't say whose account it is.</span></div>
        </div>
      </div></div>`;

  // ── New task: the line under the box, by state ─────────────────────────────────────────────
  const subLine = (state = "ok") => {
    switch (state) {
      case "ok": return `<div class="subl">${mark(14, true)}<span><span class="w" style="font-weight:400;color:var(--text-2)">Your Claude:</span> 62% of this session used<span class="sep faint"> · </span>resets ${m("15:40")}</span></div>`;
      case "near": return `<div class="subl warn">${ic("gauge")}<span><span class="w">Nearly used:</span> this task may pause until ${m("15:40")}<span class="faint"> · 94% of this session</span></span></div>`;
      case "limit": return `<div class="subl hold">${ic("pause")}<span><span class="w">Limit reached:</span> the task starts at ${m("15:40")}, when this session resets.</span></div>`;
      case "week": return `<div class="subl hold">${ic("pause")}<span><span class="w">Weekly limit reached:</span> the task starts on Monday 14 Dec at ${m("09:00")}.</span></div>`;
      case "none": return `<div class="subl">${mark(14, true)}<span>Connect your Claude subscription to use this profile.</span><span class="teal">Connect it →</span></div>`;
      case "expired": return `<div class="subl">${mark(14, true)}<span>Your Claude sign-in ended on 9 Dec. Sign in again to use this profile.</span><span class="teal">Renew it →</span></div>`;
      case "off": return `<div class="subl">${ic("ban")}<span>Acme Corp turned members' Claude subscriptions off. Pick a profile paid by a key.</span></div>`;
      default: throw new Error(state);
    }
  };
  /** The panel's row that says what pays: a member's subscription, or a provider's key. */
  /**
   * The panel's row that says what pays: a member's subscription, or a provider's key. With several,
   * `mode` is "Automatic" or the pinned one's name, and `edit` adds the chevron of a row that opens a menu.
   */
  const paidBy = (who = "you", { k = "Paid by", mode = null, edit = false, order = false } = {}) => {
    // Revised 2026-12-10: to anyone but the payer, the payer's name only (ticket 16): "Automatic"
    // told them nothing they could act on.
    if (mode !== null && who !== "key" && who !== "you") {
      return `<div class="prop"><span class="k">${k}</span><span class="v">${mark(15)}<span title="Sam Rivera's Claude subscriptions">${who}'s Claude subscriptions</span></span></div>`;
    }
    if (mode !== null && who !== "key") {
      // Several: the payer on the first line; Automatic (and the order) or the pinned one under it.
      // The task page's panel leaves about 180px for a value, so the first line drops "Claude": the mark carries it.
      const whose = who === "you" ? "Your subscriptions" : `<span title="Sam Rivera's Claude subscriptions">${who}'s subscriptions</span>`;
      const how = mode === "Automatic" ? `Automatic${order ? `<span class="faint">· Work, then Personal</span>` : ""}` : `${mode}<span class="faint">· pinned</span>`;
      return `<div class="prop two"><span class="k">${k}</span><span class="v2"><span class="v">${mark(15)}${whose}</span><span class="v how${edit ? " pv" : ""}">${how}${edit ? ic("chevron-down", "pchev") : ""}</span></span></div>`;
    }
    return `<div class="prop"><span class="k">${k}</span><span class="v">${
      who === "you" ? `${mark(15)}Your Claude subscription`
      : who === "key" ? `${anthropic(14)}<span class="mono">Anthropic</span><span class="faint">· key</span>`
      : `${mark(15)}<span title="Sam Rivera's Claude subscription">${who}'s Claude subscription</span>`}</span></div>`;
  };

  // ── Agent profiles: what pays, two rows ───────────────────────────────────────────────────
  const payRows = ({ chosen = "sub", off = false, connected = "5 of 24" } = {}) => `
    <div class="pays" role="radiogroup" aria-label="Paid by">
      <div class="pay${chosen === "sub" ? " on" : ""}${off ? " dis" : ""}"><span class="rdo"></span><div>
        <div class="t1">${mark(16, off)}Each member's own Claude subscriptions</div>
        <div class="t2">Whoever starts a task pays with their own Claude plan. Members connect theirs in <b style="white-space:nowrap">Account › Claude</b>.</div>
        ${off
          ? `<div class="t3">${ic("ban")}<span>Off for Acme Corp: an admin turns members' subscriptions on in <span class="teal">Models</span>.</span></div>`
          : `<div class="t3">${ic("users")}${connected} members have connected one</div>`}
      </div></div>
      <div class="pay${chosen === "key" ? " on" : ""}"><span class="rdo"></span><div>
        <div class="t1">${ic("key-round", "i15")}A provider's key</div>
        <div class="t2">One of your providers pays, as for any profile: Anthropic or Acme gateway. It counts toward spend and budgets.</div>
      </div></div>
    </div>`;

  // ── Several subscriptions per member (the maintainer, 2026-12-09) ──────────────────────────
  // Sam's three, in the order tasks try them. Each is its own Claude account, so each has its own
  // windows, resets and "As of". Northwind is a client's seat, kept to that client's project.
  const PJ = { calculator: "#6FB8AA", "billing-platform": "#8C7CF0", "web-storefront": "#D9826B", "mobile-app": "#5FA8E8" };
  const pj = (name) => `<span class="pj2"><span class="psq" style="background:${PJ[name]}"></span>${name}</span>`;
  const SUBS = {
    northwind: { name: "Northwind", email: "sam@northwind.example", until: "2 Dec 2027", asOf: "13:48", s: 24, sr: "16:50", w: 51, wrD: "Thu 10 Dec", wrT: "08:00", use: ["billing-platform"], turns: "9", tok: "820k" },
    work: { name: "Work", email: "sam.rivera@acme.dev", until: "9 Dec 2027", asOf: "14:32", s: 62, sr: "15:40", w: 38, wrD: "Mon 14 Dec", wrT: "09:00", use: "all", turns: "26", tok: "1.97M" },
    personal: { name: "Personal", email: "sam.rivera@mail.example", until: "9 Dec 2027", asOf: "12:40", s: 18, sr: "17:10", w: 22, wrD: "Fri 11 Dec", wrT: "18:00", use: "all", turns: "6", tok: "410k" },
  };
  const useLabel = (use) => use === "all" ? "All projects" : use.map(pj).join('<span class="faint">,</span>');
  /** A subscription's state, on its first line: ready, at a limit, its token ending or ended, off. */
  const subState = (state, sub) => {
    switch (state) {
      case "ready": return `<span class="sst"><span class="dot green"></span>Ready</span>`;
      case "limit": return `<span class="sst">${ic("circle-pause")}At its limit until ${m(sub.sr)}</span>`;
      case "week": return `<span class="sst">${ic("circle-pause")}At its weekly limit until ${sub.wrD}</span>`;
      case "extra": return `<span class="sst"><span class="dot grey"></span>Using extra usage</span>`;
      case "expiring": return `<span class="sst"><span class="redi">${ic("triangle-alert")}</span>Sign-in ends 23 Dec</span>`;
      case "expired": return `<span class="sst"><span class="dot red"></span>Sign-in ended 9 Dec</span>`;
      case "off": return `<span class="sst"><span class="dot grey"></span>Turned off by Acme Corp</span>`;
      default: throw new Error(state);
    }
  };
  const subAct = (state) => state === "expiring" ? `<span class="btn sm">${mark(14, true)}Renew</span>`
    : state === "expired" ? `<span class="btn sm primary">${mark(14, true)}Sign in with Claude</span>`
    : `<span class="btn sm ghost">Disconnect</span>`;
  /**
   * One subscription: its handle and place in the order, its name (the account's email until the
   * member names it), the account, its own two windows, what it's used for, ostra's share of its week.
   * `pos` null: the only one, so no handle and no number. `msg` replaces the meters (an ended token,
   * subscriptions turned off). `naming`: just connected, the name field open.
   */
  const subRow = (key, o = {}) => {
    const sub = { ...SUBS[key], ...(o.sub ?? {}) };
    const state = o.state ?? "ready";
    const pos = o.pos === undefined ? null : o.pos;
    const named = o.unnamed !== true && !o.naming;
    const head = pos === null ? "" : `<div class="sgrip"><span class="grip${o.lifted ? " lifted" : ""}" role="button" aria-label="Move ${sub.name}" aria-roledescription="sortable" title="Drag to change the order, or press Space, then ↑ or ↓">${ic("grip-vertical")}</span><span class="pos">${pos}</span></div>`;
    const title = o.naming
      ? `<span class="nmf"><span class="inp focus"><span class="selx">${sub.email}</span><span class="caret"></span></span></span><span class="btn sm">Save</span>`
      : o.pasted ? `<span class="nm">${sub.name}</span><span class="ren" title="Rename">${ic("pencil")}</span>`
      : named ? `<span class="nm">${sub.name}</span><span class="ren" title="Rename">${ic("pencil")}</span>`
      : `<span class="nm em">${sub.email}</span><span class="ren" title="Name it">${ic("pencil")}</span>`;
    // Revised 2026-12-10 for product people: the account and the plan only when Claude names it. The
    // page is about Claude subscriptions, so "Claude subscription" on every row said nothing, and the
    // sign-in's end shows only when it's near (the row's state, `Sign-in ends 23 Dec`).
    const facts = (o.pasted ? ["no account shown"] : [
      named || o.naming ? m(sub.email) : null,
      o.plan ? `<span class="chip plan">${o.plan}</span>` : null,
    ]).filter((x) => x !== null).join('<span class="sep">·</span>');
    const showMeters = o.msg === undefined && !o.fresh && !o.compact;
    const wk = sub.w >= 100 ? `Limit reached · resets ${sub.wrD}, ${m(sub.wrT)}` : `resets ${sub.wrD}, ${m(sub.wrT)}`;
    const meters = o.compact ? "" : o.fresh
      ? `<div class="snone">${ic("gauge")}<span>Usage shows after its first task.</span></div>`
      : showMeters ? `<div class="smeters">
        ${urow("5-hour session", sub.s, sub.s >= 100 ? `Limit reached · resets ${m(sub.sr)}` : `resets ${m(sub.sr)}`, { full: sub.s >= 100 })}
        ${urow("This week", sub.w, wk, { full: sub.w >= 100 })}
        ${state === "extra" ? `<div class="urow ext"><span class="lb">Extra usage</span><span class="v"><span class="ex">Past its 5-hour limit, Claude bills you for extra use on it, ostra's tasks included. Tasks stay on it. You turn it off at claude.ai.</span></span></div>` : ""}
      </div>` : `<p class="smsg">${o.msg}</p>`;
    // ostra's share of this one's week, in turns; the tokens on hover (an engineer's figure).
    const share = o.share === false ? "" : `<span class="share" title="${sub.tok} tokens since this week's window began">ostra this week<span class="mono">${sub.turns}</span>turns</span>`;
    const l5 = o.compact ? "" : o.naming ? `<div class="l5"><span class="help">Name it, such as <span class="q">Personal</span>. Until then, it shows as its email.</span></div>`
      : `<div class="l5"><span class="lb">Use for</span><span class="select${o.useOpen ? " open" : ""}">${useLabel(o.use ?? sub.use)}<i data-lucide="${o.useOpen ? "chevron-up" : "chevron-down"}" class="chev"></i></span>${share}</div>`;
    return `<div class="srow${pos === null ? " solo" : ""}${o.lifted ? " lifted" : ""}${o.dim ? " dim" : ""}">${head}<div class="sb2">
      <div class="l1">${title}${o.naming ? "" : subState(state, sub)}${o.naming ? "" : subAct(state)}</div>
      ${facts === "" && !showMeters ? "" : `<div class="l2">${facts}${showMeters ? `<span class="asof">${ic("clock")}As of ${m(sub.asOf)}</span>` : ""}</div>`}
      ${meters}
      ${l5}
    </div></div>`;
  };
  /** The list under its head, then the way to add one and what the order means. */
  const subsSection = (rows, { n = rows.length, add = true } = {}) => `
    <div class="section first">
      <div class="shead"><h3>Subscriptions</h3><span class="n">${n}</span><span class="sec-note">in the order tasks try them</span></div>
      <div class="subs">${rows.join("")}</div>
      ${add ? `<div class="addsub"><span class="btn sm">${ic("plus")}Connect another subscription</span><span class="help">Sign in with another Claude account.</span></div>
      <p class="ohint">Tasks try them from the top, and move down at a limit. Drag a handle to change the order.</p>` : ""}
    </div>`;
  /** The Use for menu: every project, or the ones chosen. */
  const useMenu = () => `
    <div class="menu usemenu">
      <div class="mi rdi"><span class="rdo"></span>All projects</div>
      <div class="mi rdi on"><span class="rdo"></span>Chosen projects</div>
      <div class="ulist">
        <div class="mi"><span class="cbx on">${ic("check")}</span>${pj("billing-platform")}</div>
        <div class="mi"><span class="cbx"></span>${pj("calculator")}</div>
        <div class="mi"><span class="cbx"></span>${pj("web-storefront")}</div>
        <div class="mi"><span class="cbx"></span>${pj("mobile-app")}</div>
      </div>
      <div class="mnote">Tasks in other projects never use Northwind, even when your others are at their limits.</div>
    </div>`;

  // Revised 2026-12-10 for product people: the panel says how a task picks one and who sees what,
  // in plain words; how ostra keeps a sign-in (the secret store, the runner's key proxy) is under a
  // folded Details, as the task page keeps its internals. The counts and "Running on them now" went:
  // the list's head counts them, and the Disconnect dialog names the tasks when it matters.
  const whoSees = () => `
    <div class="group">
      <h5>Who sees what</h5>
      <ul class="plist2">
        <li>${ic("eye")}<span>Only you see this page: your limits, and your subscriptions' names and accounts.</span></li>
        <li>${ic("users")}<span>Admins see how much ostra used, never your limits or your sign-in.</span></li>
      </ul>
    </div>`;
  /** The panel's Details, folded by default; open, how ostra keeps a sign-in. */
  const panelDetails = (open = false) => `
    <div class="group pdet${open ? " open" : ""}">
      <span class="pdt" role="button" aria-expanded="${open}">${ic("chevron-right")}Details</span>
      ${open ? `<ul class="plist2">
        <li>${ic("lock")}<span>Each sign-in is a token, encrypted in ostra's secret store as model keys are. Nobody can read it back, admins included.</span></li>
        <li>${ic("server")}<span>Only the runner of a task you started gets the token paying for it, for its key proxy. The agent sees a placeholder.</span></li>
        <li>${ic("refresh-cw")}<span>A token lasts about a year. ostra reminds you two weeks before one ends.</span></li>
      </ul>` : ""}
    </div>`;
  const acctPanelMulti = ({ details = false } = {}) => `
    <div class="group">
      <h5>How a task picks one</h5>
      <ul class="plist2">
        <li>${ic("list-ordered")}<span>It starts on the first one in your list that its project may use.</span></li>
        <li>${ic("circle-arrow-right")}<span>At a limit, it moves to the next one.</span></li>
        <li>${ic("circle-pause")}<span>When all of them are at a limit, it waits for the first to reset.</span></li>
        <li>${ic("pin")}<span>Pinned to one in New task, it uses only that one.</span></li>
      </ul>
    </div>
    ${whoSees()}
    ${panelDetails(details)}`;

  /** New task's Paid by, in the box: Automatic in the list's order, or one pinned. */
  const payTrig = (mode = "auto", { open = false } = {}) => `<span class="trig payt${open ? " open" : ""}">${mark(15, true)}${
    mode === "auto" ? `Automatic<span class="faint">· Work, then Personal</span>` : `${mode}<span class="faint">· pinned</span>`}<i data-lucide="${open ? "chevron-up" : "chevron-down"}" class="chev"></i></span>`;
  /** The menu it opens: the order, each one's nearer window, and why one isn't offered. */
  const payMenu = ({ chosen = "auto", note = "project" } = {}) => `
    <div class="menu paymenu">
      <div class="ml">Paid by</div>
      <div class="po${chosen === "auto" ? " on" : ""}"><span class="rdo"></span><div>
        <div class="n1">Automatic<span class="faint">Work, then Personal</span>${chosen === "auto" ? `<span class="ck">${ic("check")}</span>` : ""}</div>
        <div class="n2">At a limit, the next turn moves to the next one.</div></div></div>
      <div class="po${chosen === "Work" ? " on" : ""}"><span class="rdo"></span><div>
        <div class="n1">Work<span class="faint">62% of this session</span></div>
        <div class="n2">Only Work: the task waits at its limit.</div></div></div>
      <div class="po${chosen === "Personal" ? " on" : ""}"><span class="rdo"></span><div>
        <div class="n1">Personal<span class="faint">18% of this session</span></div>
        <div class="n2">Only Personal: the task waits at its limit.</div></div></div>
      <div class="menu-sep"></div>
      ${note === "project"
        ? `<div class="mnote">Northwind isn't used for calculator. <span class="teal">Change the order in Account › Claude</span></div>`
        : `<div class="mnote">Applies from the next turn. The turn running now stays on Personal.</div>`}
    </div>`;
  /** The line under the box with several subscriptions: who pays now, and its nearer window. */
  const subLine2 = (state = "auto") => {
    switch (state) {
      case "auto": return `<div class="subl">${mark(14, true)}<span><span class="w" style="font-weight:400;color:var(--text-2)">Starts on Work:</span> 62% of this session used<span class="sep faint"> · </span>resets ${m("15:40")}</span></div>`;
      case "next": return `<div class="subl">${mark(14, true)}<span><span class="w" style="font-weight:400;color:var(--text-2)">Starts on Personal:</span> 18% of this session used<span class="sep faint"> · </span>resets ${m("17:10")}<span class="faint"> · Work is at its limit until ${m("15:40")}</span></span></div>`;
      case "near-auto": return `<div class="subl">${mark(14, true)}<span><span class="w" style="font-weight:400;color:var(--text-2)">Starts on Work:</span> 94% of this session used<span class="faint"> · moves to Personal at the limit</span></span></div>`;
      case "pin": return `<div class="subl">${mark(14, true)}<span><span class="w" style="font-weight:400;color:var(--text-2)">Pinned to Personal:</span> 18% of this session used<span class="sep faint"> · </span>resets ${m("17:10")}</span></div>`;
      case "near-pin": return `<div class="subl warn">${ic("gauge")}<span><span class="w">Nearly used:</span> pinned to Work, this task may pause until ${m("15:40")}<span class="faint"> · 94% of this session</span></span></div>`;
      case "pin-limit": return `<div class="subl hold">${ic("pause")}<span><span class="w">Personal is at its limit:</span> the task starts at ${m("17:10")}.<span class="faint"> Automatic would start it now, on Work.</span></span></div>`;
      case "all": return `<div class="subl hold">${ic("pause")}<span><span class="w">All at their limits:</span> the task starts at ${m("15:40")}, when Work's session resets.</span></div>`;
      case "none-here": return `<div class="subl">${ic("ban")}<span>None of your Claude subscriptions is used for mobile-app.</span><span class="teal">Choose one in Account › Claude →</span></div>`;
      default: throw new Error(state);
    }
  };

  return { ic, m, mark, anthropic, me, settingsNav, head, connRow, usageRows, asOf, usageSection, shareSection, acctPanel, connectPanel, step1, step2, pasteStep, whoSees, panelDetails, subLine, paidBy, payRows, bar,
    SUBS, pj, subRow, subsSection, useMenu, acctPanelMulti, payTrig, payMenu, subLine2 };
})();
