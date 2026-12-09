import type { BoardRef } from "@ostra/adapter-sdk";

import { parseBoardMapping } from "./board-mapping.ts";
import type { BoardMapping } from "./board-mapping.ts";

// A board as its tracker adapter takes it (`BoardRef`): its team, project or repo's ID, and, on a
// GitHub repo board (milestone 13, F-154, ADR 0076 section 3), the mapping's label filter and its
// step labels. Every caller that hands a board to its adapter builds the ref here, so ingest,
// polling, ticket sync and the panel ask GitHub for the same issues. Other trackers ignore both.

/** The prefix of a GitHub Issues label status's ID (`label:in-progress`): the adapter's statuses. */
export const LABEL_STATUS_PREFIX = "label:";

/** The label a status ID names, or `null` for a status that isn't a label. */
export const labelOfStatusId = (statusId: string): string | null =>
  statusId.startsWith(LABEL_STATUS_PREFIX) && statusId.length > LABEL_STATUS_PREFIX.length ? statusId.slice(LABEL_STATUS_PREFIX.length) : null;

/** The mapping's step labels, in step order: its started and in-review statuses that are labels, each once (case-folded). */
export const stepLabelsOfMapping = (mapping: Pick<BoardMapping, "started" | "inReview">): readonly string[] => {
  const labels: string[] = [];
  for (const id of [mapping.started, mapping.inReview]) {
    const label = labelOfStatusId(id);
    if (label !== null && !labels.some((held) => held.toLowerCase() === label.toLowerCase())) {
      labels.push(label);
    }
  }
  return labels;
};

/**
 * A board's ref for its adapter: its external ID, and for a board whose mapping names them, the
 * label filter and the step labels (absent when there are none, so a Linear or Jira ref reads as
 * before). `statusMap` is the stored mapping; one that doesn't parse names neither.
 */
export const boardRefOf = (board: { readonly externalId: string; readonly statusMap: unknown }): BoardRef => {
  const mapping = parseBoardMapping(board.statusMap);
  if (mapping === null) {
    return { externalId: board.externalId };
  }
  const stepLabels = stepLabelsOfMapping(mapping);
  return {
    externalId: board.externalId,
    ...(mapping.labelFilter === undefined ? {} : { labelFilter: mapping.labelFilter }),
    ...(stepLabels.length === 0 ? {} : { stepLabels }),
  };
};

/**
 * What makes two boards read a ticket alike: the same external ID, label filter and step labels
 * (case-folded). Boards with one key share each read; a Linear or Jira board's key is its ID alone.
 */
export const boardRefKey = (ref: BoardRef): string =>
  [ref.externalId, ref.labelFilter?.toLowerCase() ?? "", (ref.stepLabels ?? []).map((label) => label.toLowerCase()).join("\n")].join("\u0000");
