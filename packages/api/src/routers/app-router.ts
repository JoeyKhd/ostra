import { router } from "../trpc/init.ts";
import { automationsRouter } from "./automations.ts";
import { boardsRouter } from "./boards.ts";
import { diffRouter } from "./diff.ts";
import { draftsRouter } from "./drafts.ts";
import { reviewRouter } from "./review.ts";
import { emailRouter } from "./email.ts";
import { environmentsRouter } from "./environments.ts";
import { filesRouter } from "./files.ts";
import { githubRouter } from "./github.ts";
import { homeRouter } from "./home.ts";
import { inboxRouter } from "./inbox.ts";
import { instanceRouter } from "./instance.ts";
import { linearRouter } from "./linear.ts";
import { trackersRouter } from "./trackers.ts";
import { notificationsRouter } from "./notifications.ts";
import { meRouter, organizationRouter } from "./organization.ts";
import { projectsRouter } from "./projects.ts";
import { plansRouter, questionsRouter } from "./questions-plans.ts";
import { previewsRouter } from "./previews.ts";
import { joinTokensRouter, poolsRouter } from "./pools.ts";
import { boxSizesRouter } from "./box-sizes.ts";
import { registryRouter } from "./registry.ts";
import { fleetUseRouter } from "./fleet-use.ts";
import { registryUseRouter } from "./registry-use.ts";
import { runnersRouter } from "./runners.ts";
import { streamRouter } from "./stream.ts";
import { approvalsRouter, tasksRouter } from "./tasks.ts";
import { ticketsRouter } from "./tickets.ts";
import { accountRouter } from "./account.ts";
import { accountsRouter } from "./accounts.ts";
import { auditRouter } from "./audit.ts";
import { searchRouter } from "./search.ts";
import { invitationsRouter } from "./invitations.ts";
import { membersRouter } from "./members.ts";
import { agentProfilesRouter } from "./agent-profiles.ts";
import { libraryRouter } from "./library.ts";
import { insightsRouter } from "./insights.ts";
import { budgetsRouter, spendRouter } from "./spend.ts";
import { memoryRouter } from "./memory.ts";
import { providersRouter } from "./providers.ts";
import { setupRouter } from "./setup.ts";
import { claudeRouter } from "./claude.ts";
import { modelsRouter } from "./models.ts";
import { agentsRouter } from "./agents.ts";
import { newTaskRouter } from "./new-task.ts";
import { slackRouter } from "./slack.ts";
import { meetingsRouter } from "./meetings.ts";
import { refineRouter } from "./refine.ts";

/** Every router of the panel's API. `AppRouter` is the type the web app imports, and nothing else. */
export const appRouter = router({
  setup: setupRouter,
  me: meRouter,
  account: accountRouter,
  home: homeRouter,
  notifications: notificationsRouter,
  email: emailRouter,
  organization: organizationRouter,
  members: membersRouter,
  invitations: invitationsRouter,
  accounts: accountsRouter,
  audit: auditRouter,
  search: searchRouter,
  instance: instanceRouter,
  providers: providersRouter,
  agentProfiles: agentProfilesRouter,
  // Milestone 8 (F-145, F-146, ticket 30): the skills and MCP library, and its marketplace search.
  library: libraryRouter,
  github: githubRouter,
  linear: linearRouter,
  // Milestone 11 (F-152, ticket 09): tracker connections of any kind; `linear` above is the alias on the first Linear one.
  trackers: trackersRouter,
  projects: projectsRouter,
  boards: boardsRouter,
  inbox: inboxRouter,
  tickets: ticketsRouter,
  automations: automationsRouter,
  environments: environmentsRouter,
  diff: diffRouter,
  tasks: tasksRouter,
  approvals: approvalsRouter,
  questions: questionsRouter,
  plans: plansRouter,
  runners: runnersRouter,
  pools: poolsRouter,
  joinTokens: joinTokensRouter,
  boxSizes: boxSizesRouter,
  registry: registryRouter,
  fleetUse: fleetUseRouter,
  registryUse: registryUseRouter,
  stream: streamRouter,
  insights: insightsRouter,
  spend: spendRouter,
  budgets: budgetsRouter,
  memory: memoryRouter,
  drafts: draftsRouter,
  review: reviewRouter,
  // Milestone 8 (ticket 20): previews, their views and sharing.
  previews: previewsRouter,
  // Milestone 9 (ticket 14): the message box's limits and its "remove"; uploads are a route.
  files: filesRouter,
  // Milestone 12 (F-018, ticket 12): Account › Claude, a member's own subscriptions; Models › Keys' switch for them.
  claude: claudeRouter,
  models: modelsRouter,
  // Milestone 12 (F-018, ticket 13): the agent catalog for the profile editor, and New task's Claude line.
  agents: agentsRouter,
  newTask: newTaskRouter,
  // Milestone 15 (F-057, F-167..F-169, ticket 07): Slack installations, verified links and project channels.
  slack: slackRouter,
  // Milestone 17 (F-180..F-183, ticket 09): Google Meet notes, project sources, links and multi-ticket drafts.
  meetings: meetingsRouter,
  refine: refineRouter,
});

export type AppRouter = typeof appRouter;
