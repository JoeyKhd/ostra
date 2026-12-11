import { boardIdSchema, ticketKeySchema } from "@ostra/protocol";
import { describe, expect, it } from "vitest";

import { extractLinkedTicketKeys } from "./ticket-matcher.ts";
import type { AttachedBoardForMatching } from "./ticket-matcher.ts";

const linearBoard: AttachedBoardForMatching = {
  boardId: boardIdSchema.parse("board-linear-eng"),
  trackerKind: "linear",
  key: "ENG",
};

const jiraBoard: AttachedBoardForMatching = {
  boardId: boardIdSchema.parse("board-jira-ops"),
  trackerKind: "jira",
  key: "OPS_SEC",
};

const ghPrimaryBoard: AttachedBoardForMatching = {
  boardId: boardIdSchema.parse("board-gh-web"),
  trackerKind: "github_issues",
  key: "acme/web",
};

const ghApiBoard: AttachedBoardForMatching = {
  boardId: boardIdSchema.parse("board-gh-api"),
  trackerKind: "github_issues",
  key: "acme/api",
};

describe("deterministic ticket-key matcher (F-182/c1)", () => {
  it("F-182/c1: matches Linear, Jira, GitHub owner/repo#N, GitHub issue URLs, and bare #N on single-repo projects with deduplication", () => {
    const noteText = [
      "Discussed eng-42 and ENG-42 again, plus (OPS_SEC-17) and unrelated OTHER-99.",
      "GitHub work: acme/web#12, https://github.com/acme/web/issues/34?tab=comments, and bare #56.",
      "Duplicate mention of https://github.com/acme/web/issues/12 and #56 should deduplicate.",
      "Do not match MY-ENG-404 or foreign/repo#77.",
    ].join("\n");

    const matched = extractLinkedTicketKeys(noteText, [linearBoard, jiraBoard, ghPrimaryBoard]);

    expect(matched.map((item) => ({ boardId: item.boardId, key: item.ticketKey }))).toEqual([
      { boardId: linearBoard.boardId, key: ticketKeySchema.parse("ENG-42") },
      { boardId: jiraBoard.boardId, key: ticketKeySchema.parse("OPS_SEC-17") },
      { boardId: ghPrimaryBoard.boardId, key: ticketKeySchema.parse("acme/web#12") },
      { boardId: ghPrimaryBoard.boardId, key: ticketKeySchema.parse("acme/web#34") },
      { boardId: ghPrimaryBoard.boardId, key: ticketKeySchema.parse("acme/web#56") },
    ]);
  });

  it("F-182/c1: refuses bare #123 when a project attaches multiple GitHub Issues boards, while still matching explicit repo refs and URLs", () => {
    const noteText = [
      "Bare #101 is ambiguous across repos and must NOT link.",
      "Explicit acme/api#202 and https://github.com/acme/web/issues/303 MUST link.",
    ].join("\n");

    const matched = extractLinkedTicketKeys(noteText, [ghPrimaryBoard, ghApiBoard]);

    expect(matched.map((item) => ({ boardId: item.boardId, key: item.ticketKey }))).toEqual([
      { boardId: ghApiBoard.boardId, key: ticketKeySchema.parse("acme/api#202") },
      { boardId: ghPrimaryBoard.boardId, key: ticketKeySchema.parse("acme/web#303") },
    ]);
  });

  it("F-182/c1: ignores CSS hex colors, URL fragments, and fenced code blocks", () => {
    const noteText = [
      "Brand palette uses color: #123456, background: #333, #fff, and #abc123.",
      "Docs link: https://docs.example.com/guide#789.",
      "```ts",
      "// ENG-999 and #888 inside a fenced code block are ignored",
      "const badgeColor = '#123456';",
      "```",
      "Real follow-up is #42 and ENG-7.",
    ].join("\n");

    const matched = extractLinkedTicketKeys(noteText, [linearBoard, ghPrimaryBoard]);

    expect(matched.map((item) => item.ticketKey)).toEqual([
      ticketKeySchema.parse("acme/web#42"),
      ticketKeySchema.parse("ENG-7"),
    ]);
  });
});
