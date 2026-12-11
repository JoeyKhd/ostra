// Milestone 15's targets (../README.md): Talking to ostra in Slack.
// Shared Slack SVG marks, shell helpers and demo fixtures. Loaded after m11's tr.js, m13's gi.js
// and m14's m14.js. All data is demo data: Acme Corp, Globex Client Slack, calculator,
// Alex Kim, Sam Rivera, Ana Ruiz, Priya Shah. Today is Friday 11 December 2026.
window.S = (() => {
  const { ic } = T;

  /**
   * Slack's 4-colour octothorpe mark (brand) or monochrome currentColor variant (for quiet tags,
   * dividers and eyebrows).
   */
  const slack = (size = 18, mono = false) => {
    const a = `class="slm${mono ? " mono" : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="Slack"`;
    const c1 = mono ? "currentColor" : "#E01E5A";
    const c2 = mono ? "currentColor" : "#36C5F0";
    const c3 = mono ? "currentColor" : "#2EB67D";
    const c4 = mono ? "currentColor" : "#ECB22E";
    return `<svg ${a} fill="none">
      <path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313z" fill="${c1}"/>
      <path d="M8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312z" fill="${c2}"/>
      <path d="M18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312z" fill="${c3}"/>
      <path d="M15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z" fill="${c4}"/>
    </svg>`;
  };

  /** Patch the Organization sidebar panel to add Trackers (m11) and Slack after Email (ticket 09). */
  const patchOrgNav = () => {
    T.orgNav();
    const d = document.body.dataset;
    for (const el of document.querySelectorAll("aside.ctx .nav")) {
      if (el.textContent.trim() === "Email") {
        el.insertAdjacentHTML(
          "afterend",
          `<div class="nav${d.active === "slack" ? " on" : ""}">${ic("message-square")}<span>Slack</span><span class="end"><span class="n">2</span></span></div>`
        );
      }
    }
  };

  /** Replace contextual panel with the Account sidebar (for Account › Slack and Account › Notifications). */
  const accountNav = (active) => {
    const ctx = document.querySelector("aside.ctx");
    if (!ctx) return;
    const item = (id, icon, label, end = "") =>
      `<div class="nav${id === active ? " on" : ""}">${ic(icon)}<span>${label}</span>${end ? `<span class="end">${end}</span>` : ""}</div>`;
    ctx.innerHTML = `
      <div class="head"><h2>Account</h2><span class="acts"><span class="ib" title="Hide the sidebar ([)">${ic("panel-left-close")}</span></span></div>
      <div class="body">
        ${item("profile", "user-round", "Profile & GitHub")}
        ${item("slack", "message-square", "Slack", '<span class="n">1/2</span>')}
        ${item("notifications", "bell", "Notifications")}
        <div class="sec">Preferences</div>
        ${item("appearance", "contrast", "Appearance")}
        ${item("cli", "terminal", "CLI sessions", '<span class="n">2</span>')}
      </div>
      <span class="resize"></span>`;
  };

  /** Standard 10 notification moments (matches apps/web/src/components/account/notification-words.ts). */
  const MOMENTS = [
    { k: "approval", name: "Approvals", desc: "The agent wants to do something its rules hold back", email: true, slack: true },
    { k: "question", name: "Questions", desc: "The agent asks the driver something", email: true, slack: true },
    { k: "plan", name: "Plans", desc: "A plan is ready to approve", email: true, slack: false },
    { k: "pr_ready", name: "Pull requests ready", desc: "A draft pull request waits for review", email: true, slack: false },
    { k: "crashed", name: "Crashed", desc: "The agent stopped with an error", email: true, slack: false },
    { k: "spend_cap", name: "Spend cap reached", desc: "The task used its whole spend cap", email: true, slack: false },
    { k: "stalled", name: "Stalled", desc: "No progress for a while", email: false, slack: false },
    { k: "no_changes", name: "Finished without changes", desc: "The agent ended and changed nothing", email: false, slack: false },
    { k: "setup_failed", name: "Setup failed", desc: "A setup command failed on the box", email: false, slack: false },
    { k: "ticket_closed", name: "Ticket closed", desc: "The ticket closed while the task ran", email: false, slack: false },
  ];

  const cbx = (state) => {
    if (state === "locked") return `<span class="sl-cbx locked">${ic("check")}</span>`;
    if (state === "on") return `<span class="sl-cbx on">${ic("check")}</span>`;
    if (state === "dis") return `<span class="sl-cbx dis"></span>`;
    return `<span class="sl-cbx"></span>`;
  };

  const manifestSnippet = (mode = "socket") => mode === "socket"
    ? `<span class="mk">display_information</span>: { <span class="mk">name</span>: <span class="mv">"ostra"</span> }
<span class="mk">features</span>:
  <span class="mk">agent_view</span>: { <span class="mk">is_enabled</span>: <span class="mv">true</span> }   <span class="mk">user_connections</span>: { <span class="mk">is_enabled</span>: <span class="mv">true</span> }
  <span class="mk">app_home</span>: { <span class="mk">messages_tab_enabled</span>: <span class="mv">true</span>, <span class="mk">agent_tasks_enabled</span>: <span class="mv">false</span> }
<span class="mk">oauth_config</span>: { <span class="mk">scopes</span>: {
  <span class="mk">bot</span>: [<span class="mv">chat:write</span>, <span class="mv">app_mentions:read</span>, <span class="mv">im:history</span>,
        <span class="mv">users:read</span>, <span class="mv">users:read.email</span>, <span class="mv">assistant:write</span>],
  <span class="mk">bot_optional</span>: [<span class="mv">channels:history</span>, <span class="mv">groups:history</span>] } }  <span class="mc"># optional replies</span>
<span class="mk">settings</span>: { <span class="mk">socket_mode_enabled</span>: <span class="mv">true</span>, <span class="mk">interactivity</span>: { <span class="mk">is_enabled</span>: <span class="mv">true</span> } }`
    : `<span class="mk">settings</span>:
  <span class="mk">socket_mode_enabled</span>: <span class="mv">false</span>
  <span class="mk">event_subscriptions</span>:
    <span class="mk">request_url</span>: <span class="mv">"https://ostra.acme.dev/webhooks/slack/sl_9k2m/events"</span>
  <span class="mk">interactivity</span>:
    <span class="mk">is_enabled</span>: <span class="mv">true</span>
    <span class="mk">request_url</span>: <span class="mv">"https://ostra.acme.dev/webhooks/slack/sl_9k2m/interactivity"</span>`;

  /** Block Kit app header for slack-thread-cards. */
  const bkHead = (ts, edited = false) => `
    <div class="bk-head">
      <span class="bk-appicon"><span class="mk"></span></span>
      <span class="bk-who"><b>ostra</b><span class="bk-app">app</span><span class="bk-ts">${ts}</span>${edited ? '<span class="bk-ed">(edited)</span>' : ""}</span>
    </div>`;

  return { slack, patchOrgNav, accountNav, MOMENTS, cbx, manifestSnippet, bkHead };
})();
