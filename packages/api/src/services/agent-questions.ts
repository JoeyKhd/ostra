import { catalogEntry } from "@ostra/domain";

// Milestone 10 (F-151/c5, the targets' choice 5, ticket 08): whether each shipped agent takes a
// member's own words for an enum field of a question, read from the agent catalog
// (`capabilities.questionFreeText`). The task page offers "Something else…" on a question's
// choices from it; an agent the catalog lacks takes none, and its questions keep milestone 3's form.

/** Whether the agent adapter by this name takes words for an enum field (`Something else…`). */
export const agentTakesQuestionFreeText = (adapter: string): boolean => catalogEntry(adapter)?.capabilities.questionFreeText === true;
