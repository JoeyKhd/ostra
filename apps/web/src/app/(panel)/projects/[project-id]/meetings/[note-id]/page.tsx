import { meetingNoteIdSchema, projectIdSchema } from "@ostra/protocol";
import { notFound } from "next/navigation";

import { MeetingDetailView } from "@/components/meetings/meeting-detail-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("meetings.list.title") };

const ProjectMeetingDetailPage = async ({
  params,
}: {
  readonly params: Promise<{ "project-id": string; "note-id": string }>;
}) => {
  const raw = await params;
  const projectId = projectIdSchema.safeParse(raw["project-id"]);
  const meetingNoteId = meetingNoteIdSchema.safeParse(raw["note-id"]);
  if (!projectId.success || !meetingNoteId.success) notFound();
  return <MeetingDetailView projectId={projectId.data} meetingNoteId={meetingNoteId.data} />;
};

export default ProjectMeetingDetailPage;
