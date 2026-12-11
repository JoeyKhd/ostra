// Milestone 16 shared helpers, 24 bundled local SVG connector logos (ADR 0021, Q408),
// custom local monogram generator, and demo fixtures. Zero third-party image loads.
window.M16 = (() => {
  const svg = (inner, size = 18) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">${inner}</svg>`;

  // 24 curated official remote MCP connector marks — all local, light/dark safe.
  const ICONS = {
    notion: (s) => svg(
      `<rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke="currentColor" stroke-width="1.8"/>
       <path d="M8.5 16.5V7.8l7 8.4V7.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`, s),
    "google-docs": (s) => svg(
      `<path d="M6 3.5h8.2L19 8.3V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5A1.5 1.5 0 0 1 6.5 3.5Z" fill="#4285F4"/>
       <path d="M14.2 3.5V8.3H19" fill="#A1C2FA"/>
       <path d="M8.5 12h7M8.5 14.8h7M8.5 17.4h4.5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>`, s),
    "google-drive": (s) => svg(
      `<path d="M8.6 4h6.8l5.2 9.2h-6.8L8.6 4Z" fill="#F4B400"/>
       <path d="M3.4 13.2L8.6 4l3.4 6-5.2 9.2-3.4-6Z" fill="#0F9D58"/>
       <path d="M6.8 19.2h10.4l3.4-6H10.2l-3.4 6Z" fill="#4285F4"/>`, s),
    linear: (s) => svg(
      `<circle cx="12" cy="12" r="8.5" stroke="#5E6AD2" stroke-width="1.8"/>
       <path d="M5.2 14.5l4.3 4.3M4.4 10.6l9 9M7.2 6.8l10 10" stroke="#5E6AD2" stroke-width="1.6" stroke-linecap="round"/>`, s),
    atlassian: (s) => svg(
      `<path d="M9.6 11.4c-.4-.6-1.3-.5-1.6.1L4.2 19.1a.9.9 0 0 0 .8 1.3h5.3c.4 0 .7-.2.9-.6 1.1-2.3.5-5.7-1.6-8.4Z" fill="#2684FF"/>
       <path d="M12.1 4.1a.9.9 0 0 0-1.6 0c-1.8 3.2-1.7 7.1.3 10.6l2.5 5.1c.2.4.5.6.9.6h5.1a.9.9 0 0 0 .8-1.3L12.1 4.1Z" fill="#2684FF"/>`, s),
    asana: (s) => svg(
      `<circle cx="12" cy="7.5" r="3.4" fill="#F06A6A"/>
       <circle cx="7.2" cy="16" r="3.4" fill="#F06A6A"/>
       <circle cx="16.8" cy="16" r="3.4" fill="#F06A6A"/>`, s),
    monday: (s) => svg(
      `<path d="M5.5 16.8l3.2-8.2" stroke="#FF3D57" stroke-width="3.2" stroke-linecap="round"/>
       <path d="M11.6 16.8l3.2-8.2" stroke="#FFCB00" stroke-width="3.2" stroke-linecap="round"/>
       <circle cx="18.2" cy="16.4" r="2.1" fill="#00CA72"/>`, s),
    github: (s) => svg(
      `<path d="M12 3.2a8.8 8.8 0 0 0-2.78 17.15c.44.08.6-.19.6-.42v-1.5c-2.44.53-2.96-1.17-2.96-1.17-.4-1.01-.98-1.28-.98-1.28-.8-.55.06-.54.06-.54.89.06 1.35.91 1.35.91.79 1.35 2.07.96 2.57.73.08-.57.31-.96.56-1.18-1.95-.22-4-.97-4-4.34 0-.96.34-1.74.91-2.36-.09-.22-.39-1.12.09-2.33 0 0 .74-.24 2.42.9a8.4 8.4 0 0 1 4.4 0c1.68-1.14 2.42-.9 2.42-.9.48 1.21.18 2.11.09 2.33.57.62.91 1.4.91 2.36 0 3.38-2.06 4.12-4.02 4.34.32.27.6.81.6 1.64v2.43c0 .23.16.51.61.42A8.8 8.8 0 0 0 12 3.2Z" fill="currentColor"/>`, s),
    figma: (s) => svg(
      `<path d="M9.5 3.5H12v5H9.5a2.5 2.5 0 0 1 0-5Z" fill="#F24E1E"/>
       <path d="M12 3.5h2.5a2.5 2.5 0 0 1 0 5H12v-5Z" fill="#FF7262"/>
       <path d="M9.5 8.5H12v5H9.5a2.5 2.5 0 0 1 0-5Z" fill="#A259FF"/>
       <circle cx="14.5" cy="11" r="2.5" fill="#1ABCFE"/>
       <path d="M9.5 13.5H12V16a2.5 2.5 0 1 1-2.5-2.5Z" fill="#0ACF83"/>`, s),
    sentry: (s) => svg(
      `<path d="M12.9 4.7a1.1 1.1 0 0 0-1.9 0L4.4 16.2a1.1 1.1 0 0 0 .95 1.65H8.5a6.8 6.8 0 0 0-1.6-3.7l1.7-2.9a9.7 9.7 0 0 1 3.7 6.6h3.2a12.5 12.5 0 0 0-5.1-9.4l1.55-2.65 5.45 9.45h-2.1v2.6h3.25a1.1 1.1 0 0 0 .95-1.65L12.9 4.7Z" fill="#7553FF"/>`, s),
    posthog: (s) => svg(
      `<path d="M4 17.5h16" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
       <rect x="5.5" y="11" width="3" height="6.5" rx="1" fill="#F54E00"/>
       <rect x="10.5" y="7.5" width="3" height="10" rx="1" fill="#F9BD2B"/>
       <rect x="15.5" y="5" width="3" height="12.5" rx="1" fill="#1D4AFF"/>`, s),
    honeycomb: (s) => svg(
      `<polygon points="12,3.5 15.8,5.7 15.8,10.1 12,12.3 8.2,10.1 8.2,5.7" fill="#F5A623"/>
       <polygon points="8.2,11.5 12,13.7 12,18.1 8.2,20.3 4.4,18.1 4.4,13.7" fill="#20B2AA"/>
       <polygon points="15.8,11.5 19.6,13.7 19.6,18.1 15.8,20.3 12,18.1 12,13.7" fill="#F5A623" opacity="0.72"/>`, s),
    pagerduty: (s) => svg(
      `<path d="M7.5 4.5h5.2c3.2 0 5.3 1.7 5.3 4.5s-2.1 4.5-5.3 4.5H10v6H7.5v-15Zm2.5 2.2v4.6h2.5c1.8 0 2.9-.8 2.9-2.3s-1.1-2.3-2.9-2.3H10Z" fill="#06AC38"/>`, s),
    vercel: (s) => svg(
      `<path d="M12 4.5l8.5 14.8H3.5L12 4.5Z" fill="currentColor"/>`, s),
    cloudflare: (s) => svg(
      `<path d="M16.8 16.5H7.2a3.3 3.3 0 0 1-.4-6.58A5 5 0 0 1 16.4 9.5a3.5 3.5 0 0 1 .4 7Z" fill="#F38020"/>`, s),
    supabase: (s) => svg(
      `<path d="M13.2 19.6c-.45.57-1.38.25-1.38-.48V13h6.4a.8.8 0 0 1 .64 1.28l-5.66 5.32Z" fill="#3ECF8E"/>
       <path d="M10.8 4.4c.45-.57 1.38-.25 1.38.48V11H5.78a.8.8 0 0 1-.64-1.28L10.8 4.4Z" fill="#249361"/>`, s),
    neon: (s) => svg(
      `<rect x="4" y="4" width="16" height="16" rx="3.5" stroke="#00B87A" stroke-width="2"/>
       <path d="M8.5 16V8.5l7 7V8.5" stroke="#00B87A" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`, s),
    stripe: (s) => svg(
      `<rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="#635BFF"/>
       <path d="M14.7 9.6c0-.8-.7-1.2-1.9-1.2-1.3 0-2.5.4-3.3.9V7.1c1-.4 2.1-.7 3.4-.7 2.5 0 4.3 1.1 4.3 3.3 0 3.4-4.7 2.8-4.7 4.4 0 .7.7 1.1 1.8 1.1 1.3 0 2.7-.5 3.6-1v2.2c-1 .5-2.2.8-3.6.8-2.6 0-4.4-1.2-4.4-3.3 0-3.5 4.8-2.9 4.8-4.3Z" fill="#fff"/>`, s),
    square: (s) => svg(
      `<rect x="4" y="4" width="16" height="16" rx="3.5" stroke="currentColor" stroke-width="2"/>
       <rect x="9.5" y="9.5" width="5" height="5" rx="1" fill="currentColor"/>`, s),
    intercom: (s) => svg(
      `<rect x="3.5" y="3.5" width="17" height="17" rx="4" fill="#286EFA"/>
       <path d="M7.5 8.5v5M10.5 7.5v6.5M13.5 7.5v6.5M16.5 8.5v5" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/>
       <path d="M7.8 16.2c1.2.9 2.6 1.3 4.2 1.3s3-.4 4.2-1.3" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>`, s),
    hubspot: (s) => svg(
      `<circle cx="13.5" cy="12" r="3.2" stroke="#FF7A59" stroke-width="2"/>
       <circle cx="13.5" cy="5.5" r="1.5" fill="#FF7A59"/>
       <circle cx="18.8" cy="16.2" r="1.6" fill="#FF7A59"/>
       <circle cx="6.8" cy="14.5" r="2.1" stroke="#FF7A59" stroke-width="1.8"/>
       <path d="M13.5 7v1.8M16 14l1.6 1.3M10.5 13l-1.8.8" stroke="#FF7A59" stroke-width="1.8" stroke-linecap="round"/>`, s),
    box: (s) => svg(
      `<rect x="3.5" y="4.5" width="17" height="15" rx="3.5" fill="#0061D5"/>
       <path d="M7 9.5v5M7 12.2a1.7 1.7 0 1 1 0 2.3M12 12a1.8 1.8 0 1 0 0 .1M15.4 10.5l2.6 3.5M18 10.5l-2.6 3.5" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`, s),
    webflow: (s) => svg(
      `<path d="M19.8 6.8l-3.4 10.4h-3.1l1.4-4.7h-.1c-1.1 2.2-3 3.9-5.4 4.7V13.8s2.1-.1 3.3-1.4H8.6V6.8h4.5v3.7l1.2-3.7h2.7v3.7l1.3-3.7h1.5Z" fill="#146EF5"/>`, s),
    context7: (s) => svg(
      `<rect x="4" y="4" width="16" height="16" rx="3.5" stroke="currentColor" stroke-width="1.8"/>
       <path d="M11.2 9.2a3 3 0 1 0 0 5.6M13.5 9h4l-2.5 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`, s),
  };

  const icon = (slug, size = 18) => (ICONS[slug] ? ICONS[slug](size) : ICONS.context7(size));
  const box = (slug, cls = "", size = 18) => `<span class="cn-ico ${cls}">${icon(slug, size)}</span>`;
  const mono = (letters, cls = "") => `<span class="cn-mono-tile ${cls}">${letters}</span>`;
  const cb = (on = false) => `<span class="cn-cb${on ? " on" : ""}">${on ? '<i data-lucide="check"></i>' : ""}</span>`;

  // All 24 verified curated connectors (ADR 0079, research/mcp-connectors-gallery.md §5).
  const CONNECTORS = [
    { slug: "notion", name: "Notion", cat: "Docs & knowledge", desc: "Search pages, read linked specs and comments across team workspaces.", auth: "OAuth · Token", connected: 2, feat: true },
    { slug: "google-docs", name: "Google Docs", cat: "Docs & knowledge", desc: "Read multi-tab Docs, Shared Drives and comments via built-in MCP.", auth: "Service Account · OAuth", connected: 1, feat: true },
    { slug: "google-drive", name: "Google Drive", cat: "Docs & knowledge", desc: "Search files and Shared Drives alongside Google Docs.", auth: "OAuth", companion: "Docs companion", feat: true },
    { slug: "linear", name: "Linear", cat: "Issues & work", desc: "Read and update issues, projects and cycles with read-only preset.", auth: "OAuth · Token", connected: 1 },
    { slug: "atlassian", name: "Atlassian Rovo", cat: "Issues & work", desc: "Search Confluence pages and Jira issues with OAuth or service account.", auth: "OAuth · Service acct" },
    { slug: "asana", name: "Asana", cat: "Issues & work", desc: "Read project tasks, portfolios and goals over Streamable HTTP.", auth: "OAuth" },
    { slug: "monday", name: "monday.com", cat: "Issues & work", desc: "Inspect boards, items and updates with OAuth or API token.", auth: "OAuth · Token" },
    { slug: "github", name: "GitHub", cat: "Code & design", desc: "Search repositories, pull requests and code alerts via Copilot MCP.", auth: "OAuth · PAT" },
    { slug: "figma", name: "Figma", cat: "Code & design", desc: "Inspect frames, variables and design tokens from linked Figma URLs.", auth: "OAuth" },
    { slug: "sentry", name: "Sentry", cat: "Observability", desc: "Pull stack traces, error groups and releases scoped by project.", auth: "OAuth", connected: 1, warn: "Needs reconnect" },
    { slug: "posthog", name: "PostHog", cat: "Observability", desc: "Query feature flags, product analytics and session insights.", auth: "OAuth" },
    { slug: "honeycomb", name: "Honeycomb", cat: "Observability", desc: "Query distributed traces and SLOs on US or EU endpoints.", auth: "OAuth · US/EU" },
    { slug: "pagerduty", name: "PagerDuty", cat: "Observability", desc: "Read incidents, schedules and services with read-only tool group.", auth: "OAuth · US/EU" },
    { slug: "vercel", name: "Vercel", cat: "Cloud & data", desc: "Check deployments, build logs and preview domains.", auth: "OAuth" },
    { slug: "cloudflare", name: "Cloudflare", cat: "Cloud & data", desc: "Inspect Workers, DNS, KV and logs over MCP 2026-07-28.", auth: "OAuth · Token" },
    { slug: "supabase", name: "Supabase", cat: "Cloud & data", desc: "Read schemas, migrations and logs pinned to a project ref.", auth: "OAuth · Read-only" },
    { slug: "neon", name: "Neon", cat: "Cloud & data", desc: "Inspect Postgres branches and schemas with read-only query mode.", auth: "OAuth · Token" },
    { slug: "stripe", name: "Stripe", cat: "Payments & CRM", desc: "Inspect customers, invoices and webhooks using Agent API keys.", auth: "OAuth · Agent key" },
    { slug: "square", name: "Square", cat: "Payments & CRM", desc: "Read catalog, orders and payments via Square remote MCP.", auth: "OAuth" },
    { slug: "intercom", name: "Intercom", cat: "Payments & CRM", desc: "Search customer conversations and help articles on US or EU.", auth: "OAuth · Token" },
    { slug: "hubspot", name: "HubSpot", cat: "Payments & CRM", desc: "Read CRM records, tickets and company context via OAuth client.", auth: "OAuth" },
    { slug: "box", name: "Box", cat: "Docs & knowledge", desc: "Search and read team files through Box MCP integration.", auth: "OAuth" },
    { slug: "webflow", name: "Webflow", cat: "Code & design", desc: "Inspect CMS collections, pages and site config on US or EU.", auth: "OAuth · US/EU" },
    { slug: "context7", name: "Context7", cat: "Docs & knowledge", desc: "Fetch up-to-date, versioned library documentation for agents.", auth: "API key · OAuth" },
  ];

  // Shared dimmed gallery backdrop behind right Connect sheets.
  const galleryBackdrop = () => `
    <div class="bar">
      <span>Organization</span><i data-lucide="chevron-right" class="chev"></i><b>Skills and MCP</b>
      <div class="right">
        <span class="btn"><i data-lucide="store"></i> Browse marketplace</span>
        <span class="btn"><i data-lucide="plus"></i> Add from a source</span>
      </div>
    </div>
    <div class="content">
      <div class="page">
        <h1 style="margin-top:0">Skills and MCP</h1>
        <p class="lede">Team-shared connectors, skills and MCP servers for Acme Corp. Scoped to all projects or one client's projects.</p>
        <div class="tabs" style="margin-top:14px">
          <span class="tab on">Connectors <span class="n">24</span></span>
          <span class="tab">Skills <span class="n">9</span></span>
          <span class="tab">MCP servers <span class="n">5</span></span>
          <span class="tab">Updates <span class="n">2</span></span>
        </div>
        <div class="cn-tools">
          <span class="field"><i data-lucide="search"></i>Search 24 connectors…</span>
          <div class="cn-cats">
            <span class="cn-cat on">All</span>
            <span class="cn-cat">Docs</span>
            <span class="cn-cat">Issues</span>
            <span class="cn-cat">Code</span>
            <span class="cn-cat">Observability</span>
            <span class="cn-cat">Cloud</span>
          </div>
        </div>
        <div class="cn-grid">
          ${CONNECTORS.slice(0, 12).map((c) => `
            <div class="cn-card${c.feat ? " feat" : ""}">
              <div class="top">
                ${box(c.slug, "", 18)}
                <div class="meta"><span class="nm">${c.name}</span><span class="cat">${c.cat}</span></div>
              </div>
              <div class="desc">${c.desc}</div>
              <div class="foot">
                ${c.connected ? `<span class="cn-conn-badge"><span class="dot ${c.warn ? "amber" : "green"}"></span>${c.connected} connected</span>` : `<span class="cn-auth">${c.auth}</span>`}
                <span class="btn xs">${c.connected ? "Add another" : "Connect"}</span>
              </div>
            </div>`).join("")}
        </div>
      </div>
      <aside class="props">
        <div class="group">
          <h5>Connected <span class="n">5</span></h5>
          <div class="cn-inst-row">${box("notion", "sm", 14)}<div style="min-width:0"><div class="t1">Notion — Acme</div><div class="t2">2 projects · read-only</div></div><span class="st-pill"><span class="dot green"></span></span></div>
          <div class="cn-inst-row">${box("notion", "sm", 14)}<div style="min-width:0"><div class="t1">Notion — Globex</div><div class="t2">1 project · read-only</div></div><span class="st-pill"><span class="dot green"></span></span></div>
          <div class="cn-inst-row">${box("google-docs", "sm", 14)}<div style="min-width:0"><div class="t1">Google Docs — Acme</div><div class="t2">All projects · Service Account</div></div><span class="st-pill"><span class="dot green"></span></span></div>
        </div>
      </aside>
    </div>`;

  return { icon, box, mono, cb, CONNECTORS, galleryBackdrop };
})();
