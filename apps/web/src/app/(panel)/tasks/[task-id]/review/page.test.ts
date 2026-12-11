import { beforeEach, describe, expect, it, vi } from "vitest";

import { taskIdSchema } from "@ostra/protocol";

const nav = vi.hoisted(() => ({
  redirectMock: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  notFoundMock: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: nav.redirectMock,
  notFound: nav.notFoundMock,
}));

import ReviewPage from "./page";

describe("/tasks/[task-id]/review redirect (F-184/c6)", () => {
  beforeEach(() => {
    nav.redirectMock.mockClear();
    nav.notFoundMock.mockClear();
  });

  it("F-184/c6: redirects legacy /tasks/[task-id]/review to /tasks/[task-id]?tab=review preserving ?pr= and ?round=", async () => {
    const taskId = taskIdSchema.parse("01900000-0000-7000-8000-0000000000c1");
    await expect(
      ReviewPage({
        params: Promise.resolve({ "task-id": taskId }),
        searchParams: Promise.resolve({ pr: "repo-1", round: "2", ignored: "foo" }),
      }),
    ).rejects.toThrow(`NEXT_REDIRECT:/tasks/${taskId}?tab=review&pr=repo-1&round=2`);
    expect(nav.redirectMock).toHaveBeenCalledWith(`/tasks/${taskId}?tab=review&pr=repo-1&round=2`);
  });

  it("F-184/c6: redirects without optional query parameters when absent", async () => {
    const taskId = taskIdSchema.parse("01900000-0000-7000-8000-0000000000c1");
    await expect(
      ReviewPage({
        params: Promise.resolve({ "task-id": taskId }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow(`NEXT_REDIRECT:/tasks/${taskId}?tab=review`);
  });

  it("F-184/c6: calls notFound for an empty task id, dot segments, or URL delimiters", async () => {
    for (const badId of ["", ".", "..", "abc/def", "abc?x=1", "abc#frag", "abc\\def", "abc def"]) {
      await expect(
        ReviewPage({
          params: Promise.resolve({ "task-id": badId }),
          searchParams: Promise.resolve({}),
        }),
      ).rejects.toThrow("NEXT_NOT_FOUND");
    }
    expect(nav.redirectMock).not.toHaveBeenCalled();
  });
});
