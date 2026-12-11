import type { BoardRef } from "@ostra/adapter-sdk";

import { parseBoardMapping } from "./board-mapping.ts";
import type { BoardMapping } from "./board-mapping.ts";

// A board as its tracker adapter takes it (`BoardRef`): its team, project or repo's ID, and, on a
// GitHub repo board (milestone 13 F-154, milestone 14 F-158 to F-161), its status source, filter,
// legacy label filter, step labels and priority field. Every caller that hands a board to its
// adapter builds the ref here, so ingest, polling, ticket sync and the panel ask GitHub for the
// same issues. Other trackers ignore the GitHub fields.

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
 * status source, filter, legacy label filter, step labels and priority field (each absent when
 * unset, so a Linear or Jira ref reads as before). `statusMap` is the stored mapping; one that
 * doesn't parse names none.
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
    ...(mapping.statusSource === undefined ? {} : { statusSource: mapping.statusSource }),
    ...(mapping.filter === undefined ? {} : { filter: mapping.filter }),
    ...(mapping.priorityField === undefined ? {} : { priorityField: mapping.priorityField }),
  };
};

/**
 * What makes two boards read a ticket alike: the same external ID, status source, filter/label
 * filter, step labels and priority field (case-folded). Boards with one key share each read; a
 * Linear or Jira board's key is its ID alone.
 */
export const boardRefKey = (ref: BoardRef): string => {
  const filterKey =
    ref.filter?.labels === undefined || ref.filter.labels === null
      ? ""
      : `${ref.filter.labels.mode}:${ref.filter.labels.names.map((label) => label.toLowerCase()).join(",")}`;
  const priorityKey =
    ref.priorityField === undefined
      ? ""
      : `${ref.priorityField.name.toLowerCase()}=${Object.entries(ref.priorityField.options)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([option, level]) => `${option.toLowerCase()}:${String(level)}`)
          .join(",")}`;
  return [
    ref.externalId,
    ref.labelFilter?.toLowerCase() ?? "",
    (ref.stepLabels ?? []).map((label) => label.toLowerCase()).join("\n"),
    ref.statusSource ?? "",
    filterKey,
    priorityKey,
  ].join("\u0000");
};
