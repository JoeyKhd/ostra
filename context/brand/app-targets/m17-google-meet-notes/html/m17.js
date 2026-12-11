// Milestone 17 shared helpers, local Google Meet / Docs / Drive SVG marks (ADR 0021),
// project sidebar injection for "Meetings", and demo fixtures. Zero third-party image loads.
window.M17 = (() => {
  const svg = (inner, size = 18) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" style="display:block;flex:none">${inner}</svg>`;

  // Local inline Google Meet mark (classic 4-color camera geometry) + Docs & Drive companions.
  const meet = (s = 18) => svg(
    `<path d="M3.5 7.5A2 2 0 0 1 5.5 5.5H13v4.5H3.5V7.5Z" fill="#00832D"/>
     <path d="M13 5.5h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2V5.5Z" fill="#00AC47"/>
     <path d="M3.5 10h9.5v8.5H5.5a2 2 0 0 1-2-2V10Z" fill="#0066DA"/>
     <path d="M3.5 14.5H8v4H5.5a2 2 0 0 1-2-2v-2Z" fill="#2684FC"/>
     <path d="M17 9.4l3.5-2.6c.6-.45 1.5-.02 1.5.73v8.94c0 .75-.9 1.18-1.5.73L17 14.6V9.4Z" fill="#00AC47"/>
     <path d="M13 5.5h2a2 2 0 0 1 2 2V10h-4V5.5Z" fill="#FFBA00"/>
     <path d="M3.5 5.5H8v4.5H3.5V7.5a2 2 0 0 1 0-2Z" fill="#EA4335"/>`, s);

  const gdoc = (s = 16) => svg(
    `<path d="M6 3.5h8.2L19 8.3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5A1.5 1.5 0 0 1 6.5 3.5Z" fill="#4285F4"/>
     <path d="M14.2 3.5V8.3H19" fill="#A1C2FA"/>
     <path d="M8.5 12h7M8.5 14.8h7M8.5 17.4h4.5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`, s);

  const gdrive = (s = 16) => svg(
    `<path d="M8.6 4h6.8l5.2 9.2h-6.8L8.6 4Z" fill="#F4B400"/>
     <path d="M3.4 13.2L8.6 4l3.4 6-5.2 9.2-3.4-6Z" fill="#0F9D58"/>
     <path d="M6.8 19.2h10.4l3.4-6H10.2l-3.4 6Z" fill="#4285F4"/>`, s);

  const mbox = (kind, cls = "", size = 16) => {
    const fn = kind === "gdoc" ? gdoc : kind === "gdrive" ? gdrive : meet;
    return `<span class="cn-ico ${cls}">${fn(size)}</span>`;
  };

  const outsideBadge = (lg = false) =>
    `<span class="mt-outside${lg ? " lg" : ""}"><i data-lucide="users"></i>Outside attendees</span>`;

  const kindChip = (kind) =>
    kind === "transcript"
      ? `<span class="mt-kind"><i data-lucide="file-text"></i>Transcript</span>`
      : `<span class="mt-kind"><i data-lucide="notebook-text"></i>Gemini notes</span>`;

  const cb = (on = false) =>
    `<span class="cn-cb${on ? " on" : ""}">${on ? '<i data-lucide="check"></i>' : ""}</span>`;

  const tchip = (kind, key, extra = "") => {
    const mark = kind === "github"
      ? G.gh(12, true)
      : T.logo(kind, 12, true);
    return `<span class="mt-tchip${extra ? ` ${extra}` : ""}">${mark}<span>${key}</span></span>`;
  };

  // Injects "Meetings" right after "Memory" in the project context sidebar (F-147, F-180).
  const projectNav = (count = 5) => {
    const active = document.body.dataset.active;
    for (const el of document.querySelectorAll("aside.ctx .nav")) {
      const label = el.querySelector("span")?.textContent?.trim();
      if (label === "Memory") {
        el.insertAdjacentHTML(
          "afterend",
          `<div class="nav${active === "meetings" ? " on" : ""}"><i data-lucide="video"></i><span>Meetings</span><span class="end"><span class="n">${count}</span></span></div>`
        );
      }
    }
  };

  // Demo meeting notes for calculator (Friday 11 December 2026).
  const MEETINGS = [
    {
      id: "mtg_01",
      title: "Q1 Checkout & Rounding Kickoff",
      when: "Today · 10:00",
      dur: "42 min",
      kind: "gemini",
      outside: false,
      source: "Drive folder · Calculator Meet Notes",
      tickets: [["linear", "CALC-204"], ["github", "acme/calculator#42"]],
      drafts: "3 draft tickets",
      draftsTeal: true,
      attendees: "4 internal",
      selected: true,
    },
    {
      id: "mtg_02",
      title: "Globex Billing Handoff",
      when: "Yesterday · 15:30",
      dur: "45 min",
      kind: "gemini",
      outside: true,
      source: "Drive folder · Calculator Meet Notes",
      tickets: [["jira", "PROJ-14"], ["linear", "CALC-204"]],
      drafts: "Auto-draft paused",
      draftsTeal: false,
      attendees: "3 internal · 2 outside",
    },
    {
      id: "mtg_03",
      title: "API Rate Limits & Retry Standup",
      when: "9 Dec · 09:30",
      dur: "14 min",
      kind: "transcript",
      outside: false,
      source: "Meet code · abc-defg-hij",
      tickets: [["linear", "CALC-174"]],
      drafts: "1 ticket created",
      draftsTeal: false,
      attendees: "5 internal",
    },
    {
      id: "mtg_04",
      title: "Mobile Offline Cache Review",
      when: "4 Dec · 14:00",
      dur: "38 min",
      kind: "gemini",
      outside: false,
      source: "Pasted Google Doc URL",
      tickets: [["linear", "CALC-161"]],
      drafts: "2 tickets created",
      draftsTeal: false,
      attendees: "Attendance unknown",
    },
    {
      id: "mtg_05",
      title: "November Architecture Sync",
      when: "8 Nov · 11:00",
      dur: "55 min",
      kind: "gemini",
      outside: false,
      snapshot30: true,
      source: "Meet code · abc-defg-hij",
      tickets: [["linear", "CALC-142"]],
      drafts: "Snapshot preserved",
      draftsTeal: false,
      attendees: "4 internal · 30d archived",
    },
  ];

  // Shared list HTML so meeting-import.html can reuse it as backdrop.
  const meetingsListContent = () => {
    const { ic } = T;
    const rows = MEETINGS.map((m) => `
      <div class="mt-row${m.selected ? " on" : ""}">
        <span class="ico">${mbox("meet", "sm", 14)}</span>
        <div class="main">
          <div class="l1">
            <span class="title">${m.title}</span>
            ${kindChip(m.kind)}
            ${m.outside ? outsideBadge() : ""}
            ${m.snapshot30 ? `<span class="mt-kind snap">${ic("archive")}30d snapshot</span>` : ""}
          </div>
          <div class="l2">
            ${m.tickets.map(([k, key]) => tchip(k, key)).join("")}
            <span class="sep">·</span>
            <span>${m.source}</span>
          </div>
        </div>
        <div class="right">
          <span class="when">${m.when}</span>
          <span class="sub${m.draftsTeal ? " teal" : ""}">${m.drafts}</span>
        </div>
      </div>`).join("");

    const page = `
      <div class="mt-head-row">
        <div>
          <h1 style="margin-top:0">Meetings</h1>
          <p class="lede">Google Meet notes synced for <b>calculator</b>. Attached to tasks as untrusted data and ready to draft tickets.</p>
        </div>
        <div class="mt-head-acts">
          <span class="btn sm">${ic("sliders-horizontal")} Sources <span class="mono faint" style="font-size:12px">2</span></span>
          <span class="btn primary sm">${ic("plus")} Import from Google Meet</span>
        </div>
      </div>

      <div class="cn-tools" style="margin-top:16px">
        <span class="field" style="width:248px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${ic("search")}Search meetings or decisions…</span>
        <div class="cn-cats">
          <span class="cn-cat on">All</span>
          <span class="cn-cat">Gemini notes</span>
          <span class="cn-cat">Transcript</span>
          <span class="cn-cat">Outside attendees</span>
        </div>
        <span class="faint" style="margin-left:auto;font-size:13px;white-space:nowrap">5 meetings</span>
      </div>

      <div class="mt-list">${rows}</div>

      <div class="mt-sep-note">
        ${ic("shield")}
        <span><b>Separate from project memory.</b> Synced meeting notes stay in Meetings and are fenced as untrusted data for agents. Only aligned decisions you explicitly propose enter <span class="teal">Memory</span> for review.</span>
      </div>`;

    const props = `
      <div class="chead">${mbox("meet", "", 18)}<div><div class="t1">Q1 Checkout &amp; Rounding Kickoff</div><div class="t2">Today · 10:00–10:42 · Gemini notes</div></div></div>
      <div class="group" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line)">
        <h5>Meeting</h5>
        <div class="prop"><span class="k">Attendance</span><span class="v"><span class="dot green"></span>Internal only <span class="faint">· 4 people</span></span></div>
        <div class="prop"><span class="k">Source</span><span class="v">Calculator Meet Notes</span></div>
        <div class="prop"><span class="k">Tabs read</span><span class="v">Quick notes, Full notes</span></div>
        <div class="prop"><span class="k">Transcript</span><span class="v">Snapshotted <span class="faint">· 58 lines</span></span></div>
      </div>
      <div class="group">
        <h5>Highlights</h5>
        <div class="prop"><span class="k">Decisions</span><span class="v"><span class="green">2 Aligned</span> <span class="faint">· 1 open</span></span></div>
        <div class="prop"><span class="k">Next steps</span><span class="v"><span class="mono">3</span> action items</span></div>
        <div class="prop"><span class="k">Drafts</span><span class="v teal">3 proposed tickets</span></div>
      </div>
      <div class="group">
        <h5>Linked tickets <span class="n">2</span></h5>
        <div class="mt-srow">${tchip("linear", "CALC-204")}<span class="end">Auto-matched</span></div>
        <div class="mt-srow">${tchip("github", "acme/calculator#42")}<span class="end">Auto-matched</span></div>
      </div>
      <div class="group" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line);display:flex;flex-direction:column;gap:8px">
        <span class="btn full" style="width:100%;height:32px">${ic("file-plus-2")} Draft tickets</span>
        <span class="btn ghost full" style="width:100%;height:30px;color:var(--teal)">Open meeting note ${ic("arrow-right")}</span>
      </div>`;

    return { page, props };
  };

  return { meet, gdoc, gdrive, mbox, outsideBadge, kindChip, cb, tchip, projectNav, MEETINGS, meetingsListContent };
})();
