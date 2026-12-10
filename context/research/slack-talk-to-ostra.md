# Slack: talking to ostra

**Read:** 2026-12-11, for the maintainer's "add support for Slack so we can talk to Ostra" (2026-12-10). The ask is two-way: start a task by mentioning or DMing ostra in a project, follow it in a thread, steer it with replies, answer its needs-you items with buttons, get the PR link, and maybe ask ostra about its tasks. ADR 0074 and `specs/post-v1-slack/` (F-057) cover one-way DMs only and rule out everything that comes back from Slack.
**Sources:** Slack's developer docs (docs.slack.dev: guides, method, event, scope and Block Kit references, and the changelog), Slack's API Terms of Service (slack.com/terms-of-service/api, effective 2025-10-10), Slack's Help Center (slack.com/help) and Slack's own blogs (slack.com/blog, slack.dev). The Slack Marketplace guidelines are quoted as Slack's stated expectations, though they bind only listed apps. Nothing here rests on a community or third-party source. **Unverified** means no primary source settles it; section 11 says how ostra could handle each.

The question: can a self-hosted ostra, possibly behind NAT, hold a two-way conversation in an organization's own Slack, and what do Slack's features, plans, terms and limits allow?

---

## 1. Receiving events: Socket Mode or HTTP

**Socket Mode needs no public address.** "Socket Mode allows your app to use the Events API and interactive features—without exposing a public HTTP Request URL." It "helps developers working behind a corporate firewall" ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)). The app calls `apps.connections.open` with an app-level token and connects to the `wss://` URL it returns (same page). The token needs `connections:write`: "an app-level token with this scope allows your app to call the apps.connections.open method" ([connections:write](https://docs.slack.dev/reference/scopes/connections.write)). The call is Tier 3 and takes the token "in the HTTP Authorization header" only ([apps.connections.open](https://docs.slack.dev/reference/methods/apps.connections.open)).

**Socket Mode is allowed outside the Marketplace, and only there.**
- "Apps using Socket Mode are not currently allowed in the public Slack Marketplace" ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)).
- "Socket mode is fully supported for distributed apps. However, if you intend to submit your app to be available for use in the Slack Marketplace, using HTTP is a requirement" ([Comparing HTTP & Socket Mode](https://docs.slack.dev/apis/events-api/comparing-http-socket-mode)).
- Slack prefers HTTP in production: "the socket server backend recycles containers serving connections every now and then, leading to occasional reliability issues. To have the highest possible reliability for application connectivity, we recommend using HTTP for production applications." But: "if it is a requirement that you work behind a firewall … As long as you do not intend to submit your app to the Slack Marketplace and actively maintain your connection to us, Socket Mode is a reliable option" (same page).

**Reconnects.** "Connections refresh regularly." The `hello` message carries `approximate_connection_time` (3600 seconds in the example). "No matter what, you'll need to handle connection refreshes once every few hours." A `disconnect` with reason `warning` may come "about 10 seconds before the disconnect", then `refresh_requested`; toggling Socket Mode off sends `link_disabled`. Appending `&debug_reconnects=true` shortens a connection to 360 seconds for testing ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)).

**Several server replicas.**
- "Socket Mode allows your app to maintain up to 10 open WebSocket connections at the same time." "When multiple connections are active, each payload may be sent to any of the connections." Uses Slack lists: a spare connection before a scheduled restart, load balancing, and "temporary active-active redundancy" ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)).
- The limit is per app: "Slack limits the number of concurrent WebSocket connections to 10 per app" ([Comparing](https://docs.slack.dev/apis/events-api/comparing-http-socket-mode)).
- Over HTTP the app has "only one Events API request URL", so routing is the app's ([Using HTTP Request URLs](https://docs.slack.dev/apis/events-api/using-http-request-urls)). Any replica behind a load balancer can answer.

**Acknowledging, and retries.**
- Socket Mode: "Your app still needs to acknowledge receiving each event so that Slack knows whether to retry", by sending back the `envelope_id` ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)).
- HTTP: "Your app should respond to the event request with an HTTP 2xx within three seconds." Retries come "nearly immediately", "after 1 minute" and "after 5 minutes", with `x-slack-retry-num` and `x-slack-retry-reason`. "More than 95% of delivery attempts within 60 minutes" failing disables the subscriptions, though "apps receiving less than 1,000 events per hour will not be automatically disabled". An optional Delayed Events setting adds "hourly retries for 24 hours" ([Events API](https://docs.slack.dev/apis/events-api/)).
- Each event has an `event_id`, "globally unique across all workspaces" (same page), so a retried delivery can be recognised.
- HTTP mode needs a public, valid certificate: at URL verification "We'll verify your SSL certificate" ([Using HTTP Request URLs](https://docs.slack.dev/apis/events-api/using-http-request-urls)).

**Interactivity rides the same socket.** Block Kit buttons arrive as `"type": "block_actions"` in an envelope of `"type": "interactive"`, and modals as `view_submission`, acknowledged by `envelope_id` ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)). Over HTTP, interactivity has its own Request URL; a manifest with interactivity and no socket fails with "Interactivity requires a Request URL" ([Configuring apps with app manifests](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests)).

## 2. The events and payloads a conversation needs

- **Mentions.** `app_mention` needs `app_mentions:read`. "If your app is mentioned but not part of a conversation (and not invited to join), you won't receive an event"; a mention can invite the app, and that message arrives as an `app_mention` ([app_mention](https://docs.slack.dev/reference/events/app_mention)). Slack's own example takes the thread from the event: `const threadTs = event.thread_ts ?? event.ts;` ([Developing an agent](https://docs.slack.dev/ai/developing-agents)).
- **DMs.** "Messages sent to your app in direct message conversations are not dispatched via app_mention … Subscribe to message.im events" ([app_mention](https://docs.slack.dev/reference/events/app_mention)). `message.im` needs `im:history` and carries `"channel_type": "im"` ([message.im](https://docs.slack.dev/reference/events/message.im)). Users can type to the app only if the App Home's Messages tab allows it (`features.app_home.messages_tab_read_only_enabled`, "whether or not the users can send messages to your app in the Messages tab", [App manifest reference](https://docs.slack.dev/reference/app-manifest)).
- **Thread replies without a mention.** `message.channels` needs `channels:history` and sends public-channel messages; private channels need `message.groups` and `groups:history` ([message](https://docs.slack.dev/reference/events/message)). "To receive only messages sent to your app, subscribe to app_mention events instead" ([message.channels](https://docs.slack.dev/reference/events/message.channels)). A reply is recognised by its `thread_ts`: "If they are different, the message is a reply" ([Retrieving messages](https://docs.slack.dev/messaging/retrieving-messages)). `message.session` delivers messages from code channels only ([message.session](https://docs.slack.dev/reference/events/message.session)).
- **Edits.** An edited message carries an `edited` property, and "The original text of the message is not available" ([message](https://docs.slack.dev/reference/events/message)).
- **Buttons.** An interaction must get a 200 "within 3 seconds of receiving the payload", or the user sees an error. A `response_url` takes "up to 5 times within 30 minutes" ([Handling user interaction](https://docs.slack.dev/interactivity/handling-user-interaction)). A `trigger_id`, needed to open a modal, expires "in three seconds" and works once (same page).

## 3. Slack's agent features

**What Slack offers.** "Slack offers dedicated surfaces for agents, including a split-view container, top navigation entry point, app threads, text streaming, and suggested prompts" ([AI in Slack](https://docs.slack.dev/ai/)). The split view is "the side panel surface that allows users to interact with an agent side-by-side in Slack" ([Agent design](https://docs.slack.dev/concepts/agent-design)). Declaring an app an agent adds `assistant:write`, which gives "the top nav entry point and being labeled as an agent in the Slack UI" ([Developing an agent](https://docs.slack.dev/ai/developing-agents)).

**Two messaging experiences; new apps get the newer one.**
- `agent_view` (2026-06-30): "agent conversations now look & feel the same as a regular direct message … your agent can respond in-thread." "New apps can only use the Agent messaging experience" ([changelog 2026-06-30](https://docs.slack.dev/changelog/2026/06/30/agent-messages-tab)).
- `assistant_view` "will be deprecated in February 2027" ([changelog 2026-08-20](https://docs.slack.dev/changelog/2026/08/20/agent-updates)). "Switching an app from assistant_view to agent_view cannot be reversed" ([App manifest reference](https://docs.slack.dev/reference/app-manifest)).
- Under `agent_view`, a DM being opened is `app_home_opened` with `tab` `"messages"`, which "replaces the assistant_thread_started event" ([Migrating to the Agent messaging experience](https://docs.slack.dev/ai/migrating-to-agent-messaging)).

**Agent sessions replace `assistant.threads.*`.**
- "The agents.sessions.setStatus and agents.sessions.rename API methods replace the assistant.threads.setStatus and assistant.threads.setTitle API methods"; old calls go "through a compatibility bridge" ([changelog 2026-08-20](https://docs.slack.dev/changelog/2026/08/20/agent-updates)).
- Statuses: `processing`, `active`, `suspended`, `closed`. `suspended` means "The agent cannot make progress until the user intervenes, for example when the agent needs clarification, a decision, or a tool approval" ([agents.sessions.setStatus](https://docs.slack.dev/reference/methods/agents.sessions.setStatus)). The method needs `chat:write`, has "Special" rate limits, and "Your app must be a member of the channel" (same page).
- "Agent sessions are thread-based and scoped to a single thread in a conversation, like a channel or DM." "Only apps declared as agents in the app settings can create sessions." "Sessions in the processing status time out after one hour"; re-sending `processing` restarts the timer ([Agent sessions](https://docs.slack.dev/ai/agent-sessions)).
- **A native stop button.** Slack shows one while `processing` only if the app subscribes to `agent_session_stopped`. "The session status will not update automatically when the user clicks stop. Your app is responsible for transitioning the status." The event lists the in-progress stream messages it stopped (same page).
- Visibility: "All users in a channel can: See the status and title of an agent session in that channel" (same page).
- `setStatus` "does not accept a custom loading message" ([Agent sessions](https://docs.slack.dev/ai/agent-sessions)). The legacy `assistant.threads.setStatus` still takes free text through the bridge, accepts `chat:write` since 2026-03-05 "in favor of the chat:write scope exclusively" later ([changelog 2026-03-05](https://docs.slack.dev/changelog/2026/03/05/set-status-scope-update)), and defaults to "600 requests per minute (per app per team)" ([assistant.threads.setStatus](https://docs.slack.dev/reference/methods/assistant.threads.setStatus)).

**Streaming** (`chat.startStream`, `chat.appendStream`, `chat.stopStream`, since 2025-10-07, [changelog](https://docs.slack.dev/changelog/2025/10/7/chat-streaming)).
- "A stream can stay open for up to 10 minutes after you call the chat.startStream method … calls to the chat.appendStream method don't extend it." On timeout, unfinished tasks "are set to error" ([chat.startStream](https://docs.slack.dev/reference/methods/chat.startStream)).
- Per stream: 12,000 characters of markdown in total, 50 unique tasks, 50 blocks via chunks. "Link and media unfurling is disabled in streaming messages." Streaming into a channel needs `recipient_user_id` and `recipient_team_id` (same page).
- Tiers: `startStream` Tier 2, `appendStream` Tier 4, `stopStream` Tier 2 (the three method pages).
- Slack's own advice for long work: use `chat.postMessage` when "the task runs long, such as multi-step tool calls, research, or background jobs … A long-running task can outlast a stream." For such tasks, post a message with a plan block and "call the chat.update method with the message's ts to update the task statuses … Avoid updating the message too frequently" ([Developing an agent](https://docs.slack.dev/ai/developing-agents)).

**Plan and task blocks** (2026-02-11): "The task_card block displays a single task", "The plan block displays multiple of those tasks together in a unified view", chosen by `task_display_mode` ([changelog 2026-02-11](https://docs.slack.dev/changelog/2026/02/11/task-cards-plan-blocks)). A plan holds "maximum of 50 tasks" ([Plan block](https://docs.slack.dev/reference/block-kit/blocks/plan-block)). A task card's status is `in_progress`, `complete` or `error` ([Task card block](https://docs.slack.dev/reference/block-kit/blocks/task-card-block)).

**Other agent features.**
- `app_context_changed` tells the app what the user is viewing (channel, DM, thread, canvas, list) ([changelog 2026-07-02](https://docs.slack.dev/changelog/2026/07/02/app-context)).
- A Tasks tab lets users hand the agent recurring work; on by default, off with `features.app_home.agent_tasks_enabled: false` ([changelog 2026-11-18](https://docs.slack.dev/changelog/2026/11/18/agent-tasks-tab)).
- Feedback buttons, icon buttons and `context_actions` blocks ([changelog 2025-10-07](https://docs.slack.dev/changelog/2025/10/7/chat-streaming)).

**Slack's stated principles fit ostra's.** "Any action with real-world output (sending an email, approvals, updating a record) should require explicit human confirmation" ([Building agents for Slack](https://docs.slack.dev/ai/agents)). "An agent shouldn't be able to read, access, or use information that the invoking user wouldn't be able to access on their own" ([Agent design](https://docs.slack.dev/concepts/agent-design)).

## 4. Slack Code: code channels and PR tabs

**What it is.** "Slack Code is how humans work with agents to build with AI in Slack using dedicated channels built for working with agents, called code channels." The app sets the channel's "title, status, context bar, and view tabs" ([Slack Code](https://docs.slack.dev/ai/slack-code/)). Views are "diffs, HTML, Block Kit, canvases, Slack Lists, or GitHub pull requests", and an archived channel stays "viewable, searchable" (same page).

**How it works.**
- `features.code_channels.enabled: true` in the manifest; `agents.conversations.*` need `code_channels:manage`, `agents.sessions.*` need `chat:write` ([Slack Code](https://docs.slack.dev/ai/slack-code/)).
- `agents.conversations.create` takes the origin message; "Slack creates the channel, sets privacy to match the origin channel, and allows origin channel members to join", and posts a card in the origin conversation. `session_id` "is an idempotency key" ([The code channel lifecycle](https://docs.slack.dev/ai/slack-code/lifecycle)).
- In a code channel the agent replies "in channel, not in thread" and "Respond even when you aren't @-mentioned" (same page).
- **Not from Slack Connect:** "Code channels cannot be created from a Slack Connect conversation" (`origin_channel_externally_shared`, [agents.conversations.create](https://docs.slack.dev/reference/methods/agents.conversations.create)).

**PR tabs** (2026-11-30). "Slack reads the pull request live from GitHub for each person who opens the tab, with their GitHub account, so your app never sends the pull request's title, state, or CI results." They need: the **Slack Code GitHub App** installed on the GitHub organization, the installation approved by a Slack admin, the viewer's GitHub account connected in Slack, and the viewer allowed to use GitHub in Slack Code. Otherwise `setView` saves the view and warns `github_not_connected`. Only github.com: GitHub Enterprise Server "return[s] the unsupported_pr_host error". Some Enterprise organizations get PR tabs "between mid-December 2026 and early January 2027" ([Using PR tabs](https://docs.slack.dev/ai/slack-code/pr-tabs)).

**Who may use it is unclear.**
- Slack's developer blog, 2026-08-26: "The Slack Code APIs are currently in beta and available only to select partners" ([slack.dev](https://slack.dev/slack-code-a-dedicated-place-for-agent-work/)).
- The changelog, 2026-10-07: "Agents can now create ephemeral channels from existing conversations" ([Slack Code for developers](https://docs.slack.dev/changelog/2026/10/07/slack-code-for-devs)).
- The Help Center: "Right now, only the supported agents can work in code channels … Code channel APIs will be available to any developer building on Slack's platform" ([Build with AI as a team using Slack Code](https://slack.com/help/articles/54310833022355-Build-with-AI-as-a-team-using-Slack-Code)).
- The method can answer `feature_disabled`: "The app must be a recognized agent session app, or the user must have the feature enabled" ([agents.conversations.create](https://docs.slack.dev/reference/methods/agents.conversations.create)).
- Whether an organization's own internal app can create code channels today is **unverified**.

## 5. Which Slack plans have what

- "Developing and using some AI features require a paid plan, despite being visible in the app settings on any plan." A free Developer Program sandbox is "fully-featured" ([Developing an agent](https://docs.slack.dev/ai/developing-agents)).
- The Marketplace guidelines: "a paid Slack plan is required to access the AI agent in the app container", and listed apps must "function as expected on workspaces that are not on a Slack paid plan" ([Marketplace guidelines](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements)).
- Admins enable or disable an app's "AI agent experience" per app on Pro, Business+ and Enterprise plans; "Available on paid plans" ([Manage AI agents and assistants in Slack](https://slack.com/help/articles/33077521383059-Manage-AI-agents-and-assistants-in-Slack)).
- Code channels: "Depending on the app, you may need a paid account" ([Help Center](https://slack.com/help/articles/54310833022355-Build-with-AI-as-a-team-using-Slack-Code)). `setView` documents free-plan limits ("On a free plan, a channel can have one html view"), so code channels exist on free plans in some form ([agents.conversations.setView](https://docs.slack.dev/reference/methods/agents.conversations.setView)).
- Plain mentions, DMs, thread replies and buttons carry no plan note in their references (sections 1 and 2). Slack Connect: "Slack Connect channels are not available to all free workspaces" ([Slack Connect](https://docs.slack.dev/apis/slack-connect/)).
- Which exact agent features (sessions, stop button, streaming, plan blocks) a free workspace gets is **unverified**.

## 6. Identity: a Slack user to an ostra member

**Email, through the bot token.**
- "The users:read.email OAuth scope is now required to access the email field in user objects returned by the users.list and users.info web API methods"; apps "must request both the users:read and users:read.email OAuth permission scopes simultaneously" ([users.info](https://docs.slack.dev/reference/methods/users.info)). `users.info` is Tier 4 (same page).
- The user object has `is_email_confirmed`, "Whether the user's email address has been confirmed", and `is_restricted` / `is_ultra_restricted` for guests ([User object](https://docs.slack.dev/reference/objects/user-object)). An admin can change a member's email on paid teams, which "will send an email to both the old and new addresses" (same page).
- `users.lookupByEmail` is Tier 3; a deactivated user answers `users_not_found` ([users.lookupByEmail](https://docs.slack.dev/reference/methods/users.lookupByEmail)).

**Sign in with Slack (OpenID Connect).** Scopes `openid`, `email`, `profile`. It can't share the bot install: "A scope conflict occurs when attempting to combine Sign in with Slack user scopes with non-Sign in with Slack scopes in the same OAuth flow" ([Sign in with Slack](https://docs.slack.dev/authentication/sign-in-with-slack/)). `openid.connect.userInfo` returns `https://slack.com/user_id`, `https://slack.com/team_id` and `email_verified` ([openid.connect.userInfo](https://docs.slack.dev/reference/methods/openid.connect.userInfo)).

**Standardized app authentication** (2026-11-30) is a third way, built for linking an app's own accounts.
- It gives "a consistent way to connect accounts, check and display connection status, and manage access, while allowing each app or agent to retain its own authentication experience" ([Standardized app authentication](https://docs.slack.dev/authentication/standardized-auth)).
- The user clicks Connect in Slack. The app gets `user_connection` and opens Slack's connect modal with `apps.user.connection.requestAuth`. The modal opens the app's own `auth_url` "with a signed, single-use state value", and the app reports `is_connected: true` (same page).
- It needs `features.user_connections.is_enabled`, the `auth_hosts` listed, both events and interactivity, which work "over Socket Mode if your app has Socket Mode enabled" ([App manifest reference](https://docs.slack.dev/reference/app-manifest)).
- Localhost auth URLs reach only the app's collaborators, and only while the app isn't distributed ([Standardized app authentication](https://docs.slack.dev/authentication/standardized-auth)).
- As documented, the flow needs no user token and no second Slack OAuth flow; the sign-in behind `auth_url` is the app's own.

**Enterprise organizations.**
- "Within an Enterprise org, all users have a single, global ID beginning with either the letter U or W" ([Developing for Enterprise orgs](https://docs.slack.dev/enterprise/developing-for-enterprise-orgs)).
- An org-wide install shows `is_enterprise_install`, and "some API methods will require a team_id parameter" (same page).
- An org-ready app "has a single token that represents the permissions for the app on multiple workspaces" and isn't added to any workspace until an admin adds it ([Organization-ready apps](https://docs.slack.dev/enterprise/organization-ready-apps)).
- A Socket Mode app can be made "deployable organization-wide" ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)).

**Slack Connect members.**
- "Your app will receive messages and events from users on external teams." There is "no single property" saying a user is external; "you must deduce it from a combination of the is_stranger and the team_id property" ([Slack Connect](https://docs.slack.dev/apis/slack-connect/)).
- "Slash commands and message actions are not shared — they are limited only to the team that has installed the app" (same page).
- For buttons, "Check that the originating user is part of the authorized_users property in the interaction payload" (same page).
- Whether `users.info` returns an external member's email is **unverified**.

## 7. Distribution: each organization's own app

**Internal, unlisted and Marketplace apps** ([App lifecycle & distribution](https://docs.slack.dev/app-management/distribution)).
- "Internal apps are installed in their own org, meaning the workspace or Enterprise org where you created them." "Unlisted apps are installed in any other workspace or org without being listed."
- `conversations.history`/`.replies`: Tier 3 for internal apps; "Tier 1 and up to 15 messages per request" for unlisted installs after 2025-05-29.
- The Real-time Search API and the Slack MCP server are "Available" to internal apps and "Not available" to unlisted ones.
- So an app that an organization creates in its own workspace from ostra's manifest is internal there. The same app installed into a client's workspace is unlisted there.

**Creating the app from a manifest.**
- In the UI, "Choose to create an app by pasting a manifest", or share a link: `https://api.slack.com/apps?new_app=1&manifest_json=<manifest_here>` ([Configuring apps with app manifests](https://docs.slack.dev/app-manifests/configuring-apps-with-app-manifests)).
- The Manifest API (`apps.manifest.create`, Tier 2) needs an app configuration token, "unique to a user and a workspace" (same page). It "will expire 12 hours after it has been generated" and rotates through `tooling.tokens.rotate`, which is in beta: "subject to change without the usual notice period" ([tooling.tokens.rotate](https://docs.slack.dev/reference/methods/tooling.tokens.rotate)).
- `apps.manifest.create` returns the `client_id`, `client_secret` and `signing_secret`, and an `oauth_authorize_url` ([apps.manifest.create](https://docs.slack.dev/reference/methods/apps.manifest.create)). It returns no bot token and no app-level token.
- Manifest keys this feature touches: `settings.socket_mode_enabled`, `settings.token_rotation_enabled`, `settings.app_level_token_rotation_enabled`, `features.agent_view`, `features.code_channels`, `features.user_connections`, `features.app_home.*` and `oauth_config.scopes` ([App manifest reference](https://docs.slack.dev/reference/app-manifest)).
- Scopes may be marked optional (`bot_optional`) since 2026-03-16, and admins "can pre-approve which optional scopes are available" ([changelog 2026-03-16](https://docs.slack.dev/changelog/2026/03/16/optional-scopes)).

**Installing, and the tokens it yields.**
- **Install from the app's own settings:** "click Install App to Workspace … After installing your app, you'll get a single access token". The one-click install "generates an access token … but only within that associated workspace" ([App lifecycle & distribution](https://docs.slack.dev/app-management/distribution)). It needs no redirect URL.
- **OAuth v2:** "The redirect_uri must use HTTPS" ([Installing with OAuth](https://docs.slack.dev/authentication/installing-with-oauth)). In OAuth the user's browser follows the redirect, not Slack's servers, so an internal HTTPS host may work. Slack's docs don't say, so that is **unverified**.
- **The app-level token** is created by hand: "Under Basic Information, scroll to the App-level tokens section and click the button to generate an app-level token" ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)). "App-level tokens do not expire by default." Rotation can be turned on. Then access tokens "expire 12 hours after they're issued. Refresh tokens are single-use", and a rotating token's values are "each shown only once" ([Tokens](https://docs.slack.dev/authentication/tokens)).
- **Bot token rotation:** "Without token rotation, the access token never expires. With token rotation, it expires every 12 hours." A refresh token "is revoked after a short grace period", and Slack keeps "a limit of 2 active tokens" ([Using token rotation](https://docs.slack.dev/authentication/using-token-rotation)).

**Scopes for the two-way shape** (each scope's source is cited above):

| Scope | For |
|---|---|
| `chat:write` | Post and edit in threads and DMs; `agents.sessions.*`; streams |
| `app_mentions:read` | `app_mention` |
| `im:history` | `message.im` (DMs to ostra) |
| `users:read`, `users:read.email` | A user's email and `is_email_confirmed` |
| `channels:history`, `groups:history` (optional) | Thread replies without a mention, in public and private channels |
| `assistant:write` | Declaring the app an agent: agent sessions, the top-nav entry, the agent label |
| `code_channels:manage` (later) | Code channels |
| `connections:write` (app-level token) | Socket Mode |

## 8. Terms that constrain an AI app

**For every app.** "You will not … access our APIs in any manner that … (iv) undermines the Services’ access controls, such as by exposing private channel data to a user without access" ([API Terms](https://slack.com/terms-of-service/api), "API Access").

**For apps used outside the developer's organization** ("Data Usage by Third Parties"):
- "If you offer your Application for use by others outside your organization, you must obtain explicit authorization from the organization installing your Application for the use, processing, and storage of API Data."
- "You must limit your use, processing, and retention of API Data from others outside your organization to the minimum necessary."
- Such an app "may not: (A) use API Data to train a large language model; (B) bulk export Slack message and file data …; or (C) use data collected from one organization to directly benefit a different organization" (same page).
- The 2025-10-13 update says that section "has always only applied to applications distributed beyond your organization (i.e., third-party apps, not custom internal ones)" ([changelog 2025-10-13](https://docs.slack.dev/changelog/2025/10/13/api-terms-update)).

**Search APIs.** "When using these APIs as a third-party Application provider, you may not create persistent copies, archives, indexes, or long-term data stores of other organizations’ API Data" ([API Terms](https://slack.com/terms-of-service/api), "Data Access API and Real-Time Search API"). ostra needs neither API.

**Commercial distribution** (2025-05-29, [changelog](https://docs.slack.dev/changelog/2025/05/29/tos-updates)):
- The terms "confirm that the Slack Marketplace is the only appropriate channel for commercially distributing apps … whether those apps are unlisted … or templatized one-off 'custom' apps."
- The definition: "any situation where your Application integrates with Slack APIs and users could pay fees for your product, service, or features … or a free App that connects to a paid product or service."
- It covers "a custom Application or Application template that connects to other products". The exception: "These restrictions do not apply if your Application and any products or services connected to it were created for use only by a single third party" ([API Terms](https://slack.com/terms-of-service/api), "Commercial Distribution").
- ostra is free to self-host, and its licensor keeps the right to sell commercial licenses (ADR 0048). Whether a manifest ostra ships, used by organizations under a paid ostra license, would be "Commercial Distribution" is **unverified**: a legal reading, not a technical fact.

**Rate limits as data protection.** Slack cut `conversations.history`/`.replies` for unvetted apps "to prevent bulk data exfiltration". "Internal customer-built apps are not impacted by these changes and continue to have a rate limit of 1,000 messages per request at 50+ requests per minute" ([changelog 2025-05-29](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)).

**Marketplace-only rules** (they bind listed apps; ostra's apps aren't listed). "DON'T use Slack data to train LLMs." For agent UI: "DON'T store any Slack data you obtain. Store metadata instead and pull in data in real time if needed, i.e. zero-copy." On privacy: "An app should not expose messages/files to anyone who would not have access to them in Slack" ([Marketplace guidelines](https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements)).

**What this means for passing a thread to a coding agent.** Nothing in the terms forbids an organization's own internal app from sending a member's Slack message to a model as a prompt; training is what's forbidden, and only for third-party apps. The binding limit is the access-control clause. A private channel's thread copied into a task can be read by project members who aren't in that channel.

## 9. Rate limits, and posting live progress

Limits apply "per API method per workspace/team per app"; a 429 carries `Retry-After`; "All Slack plans receive the same rate limit tier for each method" ([Rate limits](https://docs.slack.dev/apis/web-api/rate-limits)).

| Method or feature | Limit | Source |
|---|---|---|
| `chat.postMessage` | "1 message per second to a specific channel … several hundred messages per minute" per workspace, generous bursts | [chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage) |
| `chat.update` | Tier 3, 50+ per minute | [chat.update](https://docs.slack.dev/reference/methods/chat.update) |
| `chat.postEphemeral` | Tier 4; "delivery is not guaranteed — the user must be currently active in Slack" | [chat.postEphemeral](https://docs.slack.dev/reference/methods/chat.postEphemeral) |
| `chat.startStream` / `appendStream` / `stopStream` | Tier 2 / Tier 4 / Tier 2; 10 minutes per stream | [chat.startStream](https://docs.slack.dev/reference/methods/chat.startStream), [chat.appendStream](https://docs.slack.dev/reference/methods/chat.appendStream) |
| `agents.sessions.setStatus` | Special (no number given) | [agents.sessions.setStatus](https://docs.slack.dev/reference/methods/agents.sessions.setStatus) |
| `agents.sessions.rename` | Tier 3 | [agents.sessions.rename](https://docs.slack.dev/reference/methods/agents.sessions.rename) |
| `conversations.replies` | Tier 3 and 1,000 per request (internal); Tier 1 and 15 (unlisted, installed after 2025-05-29) | [conversations.replies](https://docs.slack.dev/reference/methods/conversations.replies) |
| `users.info` / `users.lookupByEmail` | Tier 4 / Tier 3 | [users.info](https://docs.slack.dev/reference/methods/users.info), [users.lookupByEmail](https://docs.slack.dev/reference/methods/users.lookupByEmail) |
| Events API deliveries | "30,000 deliveries per workspace/team per app per 60 minutes" | [Rate limits](https://docs.slack.dev/apis/web-api/rate-limits) |

**Posting live progress.**
- "Only call the chat.update method once every 3 seconds with new content" ([Agent design](https://docs.slack.dev/concepts/agent-design)).
- `chat.update` is counted per workspace, not per channel. At 50 a minute, about ten running tasks updating every 10 seconds use the whole budget.
- A message is 4,000 characters for best results, and is cut at 40,000 ([chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage)).
- So progress in Slack has to come from ostra's milestones (a turn starts or ends, a needs-you, a PR, checks), coalesced per task and budgeted per workspace, not from the agent's event stream. The agent session's status shows "Working…" with no per-event call. A needs-you belongs in a new message, not an edit, because Slack notifies people of new messages. Desktop notifications now read blocks first, but "Mobile notifications continue to exclusively use message.text" ([changelog 2026-07-13](https://docs.slack.dev/changelog/2026/07/13/notification-changes)).

## 10. Security

**Request signing (HTTP mode).** Each request carries `X-Slack-Signature` and `X-Slack-Request-Timestamp`. The base string is `'v0:' + timestamp + ':' + request_body`, signed with HMAC SHA-256 and the signing secret, over "the raw request body … before it has been deserialized". A timestamp more than "five minutes from local time … could be a replay attack". Compare with an HMAC compare function. Mutual TLS is also supported ([Verifying requests from Slack](https://docs.slack.dev/authentication/verifying-requests-from-slack)). Socket Mode needs none of this: "there's no need to verify or validate inbound events, because you're receiving the events over a pre-authenticated WebSocket" ([Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)). There the app-level token is the secret to guard.

**Untrusted text.**
- Slack's own warning: "Using AI features in an app opens a unique risk to data exfiltration via prompt injection." Its advice: don't act on messages from other bots or LLMs, and "we recommend disabling link unfurling by default", with "a robust allow-list for all external domains" ([Security best practices](https://docs.slack.dev/concepts/security)).
- Message text is Slack markup: `<@U012AB3CD>`, `<#C123ABC456>`, `<!here>`, `<http://example.com|example link>`, with `&amp;` and `&lt;` escaped ([Formatting message text](https://docs.slack.dev/messaging/formatting-message-text)). It has to be decoded to plain text, then passed as data (ostra's marked block).
- Tokens: "Never expose tokens (or other customer secrets) to the end user, especially in error messages", and Slack can restrict token use to listed IP ranges ([Security best practices](https://docs.slack.dev/concepts/security)).

**Shared channels and outsiders.**
- Bot users are reachable by "any external members in a channel between organizations where your bot is also present" ([Slack Connect](https://docs.slack.dev/apis/slack-connect/)).
- Every event says whether it came from a shared channel (`is_ext_shared_channel`, [Events API](https://docs.slack.dev/apis/events-api/)).
- A shared private channel's ID can change from `G…` to `C…` ([Slack Connect](https://docs.slack.dev/apis/slack-connect/)).
- Code channels can't start there (section 4).
- Slack's advice: "your app should default to exposing less information in shared channels" ([Slack Connect](https://docs.slack.dev/apis/slack-connect/)).

## 11. What stays unverified, and how ostra could handle it

| Open fact | How ostra could handle it |
|---|---|
| Whether an organization's own internal app may create code channels today, on which plans (§4, §5) | Thread-based sessions are the v1 shape; code channels are an optional capability probed with one `agents.conversations.create` call at connect (`feature_disabled` turns them off), and a live check on the test workspace settles it |
| Which agent features a free workspace gets: sessions, stop button, streaming, plan blocks (§5) | Build the core on plain messages, threads and buttons, which carry no plan note; add session status and the stop button where the calls succeed, and fall back to message edits where they don't |
| Whether a manifest ostra ships counts as "Commercial Distribution" once commercial licenses are sold (§8) | Each organization creates and owns its app, installed in its own workspace (internal); ostra receives no Slack data. A question for the maintainer, and a lawyer if he wants one, before any paid license includes Slack |
| Whether OAuth's HTTPS redirect may point at a host only the browser can reach (§7) | Offer the install from the app's own settings ("Install App to Workspace") and a pasted bot token beside OAuth, since a Socket Mode install pastes its app-level token by hand anyway |
| Whether an `auth_url` for standardized app authentication may be a private host (§6) | It's opened by the member's browser, not by Slack; the live check tries a VPN-only panel address, and a link the bot DMs to the panel is the fallback |
| Whether `users.info` returns an external member's email (§6) | Treat every Slack Connect user as outside (ADR 0057) unless explicitly linked to a member |
| `agents.sessions.setStatus`'s "Special" limit has no number (§9) | Call it only on state changes (processing, suspended, active, closed), a handful per turn, with the shared 429 handling |
| Whether Delayed Events applies to Socket Mode (§1) | Don't rely on it: on reconnect, the task's thread is the source of truth, read with `conversations.replies` (Tier 3 for an internal app) if an event may have been missed |
| How the Socket Mode server picks a connection when several replicas are connected, and whether an unacknowledged envelope is retried on another connection (§1) | Acknowledge only after the event is saved by `event_id` (ADR 0011), so a retry anywhere is a no-op; at most two connections per core replica, under Slack's 10 |
