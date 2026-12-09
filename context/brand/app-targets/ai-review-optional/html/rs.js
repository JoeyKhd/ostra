// A project's Review settings with the AI review optional (../README.md, screen 2): the parts as HTML
// strings, for `settings.html` and the state board. Drawn on the live review-settings-view.tsx and
// `reviewSettings.*` in apps/web/messages/en.json; what's new is the switch's title, its words, the
// Rounds row's note and the panel's step 2. Calculator, Sam Rivera a project admin of it. Demo data.
window.RS = (() => {
  const ic = (name, cls = "") => `<i data-lucide="${name}"${cls ? ` class="${cls}"` : ""}></i>`;
  const sw = ({ on = false, dis = false, focus = false } = {}) => `<span class="sw${on ? " on" : ""}${dis ? " dis" : ""}${focus ? " focus" : ""}" role="switch" aria-checked="${on}"></span>`;

  /** The switch's section. `note`: the line the switch leaves for 6 seconds after a change. */
  const aiSection = ({ on = false, note = null, admin = true, focus = false } = {}) => `
    <section class="rsec first">
      <div class="hd">
        <div class="tx">
          <h2>Automatic AI review</h2>
          <div class="ds">
            <p>When it's on, a read-only agent reviews every task's pull request after CI passes, posts its findings on GitHub as comments, and sends the blocking ones back to the agent. It never approves.</p>
            <p>Off by default. While it's off, a review runs only when a member who can drive the task asks for one on the task's page, with <b>Review with AI</b>.</p>
            ${note === "on" ? '<p class="said" role="status">On. The next push on an open pull request gets a review.</p>' : ""}
            ${note === "off" ? '<p class="said" role="status">Off. Open pull requests go straight to their reviewers after CI, and a review runs only when a member asks for one. A review already running finishes.</p>' : ""}
          </div>
        </div>
        ${sw({ on, dis: !admin, focus })}
      </div>
    </section>`;

  const profiles = () => `
    <section class="rsec">
      <h2>Profiles</h2>
      <div class="rows">
        <div class="row prof"><span class="k">Review</span><span class="select">Review<span class="chip">built-in</span>${ic("chevron-down", "chev")}</span></div>
        <div class="row prof"><span class="k">Refine</span><span class="select">Refine<span class="chip">built-in</span>${ic("chevron-down", "chev")}</span></div>
      </div>
      <p class="foot">Both are read-only: they fetch the code and never push. A review a member asks for runs on the review profile too.</p>
    </section>`;

  const rounds = ({ on = false } = {}) => `
    <section class="rsec">
      <h2>Rounds <span class="lk">${ic("lock")}set by the install</span></h2>
      <div class="rows">
        <div class="row lim"><span class="k">CI rounds</span><span class="v">2</span><span class="s">OSTRA_CI_ROUNDS</span></div>
        <div class="row lim"><span class="k">Review rounds</span><span class="v${on ? "" : " off"}">2</span>${on ? '<span class="s">OSTRA_REVIEW_ROUNDS</span>' : '<span class="s note">used only by automatic review</span>'}</div>
        <div class="row lim"><span class="k">Automatic turns</span><span class="v">4</span><span class="s">OSTRA_AUTOMATIC_TURNS</span></div>
      </div>
      <p class="foot">Counted since a person last acted on the task. At a limit, the driver decides.</p>
    </section>`;

  const outside = () => `
    <section class="rsec">
      <div class="hd">
        <div class="tx">
          <h2>Outside tasks need approval</h2>
          <div class="ds">
            <p>A task someone starts in Linear who isn't a member of calculator waits until a member approves it.</p>
            <p class="note lock">${ic("lock")}Only an organization admin can turn this off.</p>
          </div>
        </div>
        ${sw({ on: true, dis: true })}
      </div>
    </section>`;

  const ci = () => `
    <section class="rsec">
      <h2>CI as ostra last saw it</h2>
      <div class="rows">
        <div class="row ci"><span class="repo">acme/calculator-web</span><span class="verdict">${ic("circle-check")}Passed</span><span class="det"><span class="mono">build, test, e2e</span> · on <span class="mono">4be21c0</span> · 2 h ago</span></div>
        <div class="row ci"><span class="repo">acme/calculator-docs</span><span class="verdict" style="color:var(--muted)">${ic("circle-dashed")}No CI</span><span class="det">nothing reported within 2 minutes of a push</span></div>
      </div>
      <p class="foot info">${ic("info")}ostra counts each job and commit status GitHub reports on a pull request's head as a CI job, leaving out its own.</p>
    </section>`;

  /** The panel: how a pull request goes, and this project's settings. */
  const how = ({ on = false } = {}) => `
    <div class="group"><h5>How a pull request goes</h5>
      <ol class="how">
        <li><span class="n">1</span><span>CI runs. A failure goes back to the agent with its logs.</span></li>
        <li><span class="n">2</span><span>${on ? "The AI review posts findings. Blocking ones go back to the agent." : "An AI review runs when a member asks for one on the task's page."}</span></li>
        <li><span class="n">3</span><span>At a limit, the task needs its driver.</span></li>
        <li><span class="n">4</span><span>The reviewers approve on GitHub.</span></li>
      </ol>
    </div>`;
  const prop = (k, v) => `<div class="prop k140"><span class="k">${k}</span><span class="v">${v}</span></div>`;
  const project = ({ on = false } = {}) => `
    <div class="group"><h5>This project</h5>
      ${prop("Automatic AI review", on ? "On" : "Off")}
      ${prop("Review", "Review")}
      ${prop("Model", "Claude Sonnet 5.5")}
      ${prop("Outside tasks", "Need approval")}
    </div>`;

  return { ic, sw, aiSection, profiles, rounds, outside, ci, how, project };
})();
