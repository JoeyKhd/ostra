import { notFound, redirect } from "next/navigation";

import { taskIdSchema } from "@ostra/protocol";

const UNSAFE_TASK_ID_CHARS = /[/?#\\\s]/;

/**
 * Redirects legacy `/tasks/[task-id]/review` URLs to the dedicated `Review` tab on the task page
 * (`/tasks/[task-id]?tab=review`), preserving `?pr=` and `?round=` query parameters (F-184/c6).
 */
const ReviewPage = async ({
  params,
  searchParams,
}: {
  readonly params: Promise<{ "task-id": string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => {
  const rawTaskId = (await params)["task-id"];
  if (rawTaskId === "." || rawTaskId === ".." || UNSAFE_TASK_ID_CHARS.test(rawTaskId)) {
    notFound();
  }
  const taskId = taskIdSchema.safeParse(rawTaskId);
  if (!taskId.success) notFound();
  const raw = await searchParams;
  const next = new URLSearchParams();
  next.set("tab", "review");
  const pr = Array.isArray(raw["pr"]) ? raw["pr"][0] : raw["pr"];
  if (typeof pr === "string" && pr.length > 0) next.set("pr", pr);
  const round = Array.isArray(raw["round"]) ? raw["round"][0] : raw["round"];
  if (typeof round === "string" && round.length > 0) next.set("round", round);
  redirect(`/tasks/${encodeURIComponent(taskId.data)}?${next.toString()}`);
};

export default ReviewPage;
