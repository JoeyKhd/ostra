import { projectIdSchema } from "@ostra/protocol";
import { notFound } from "next/navigation";

import { MeetingsListView } from "@/components/meetings/meetings-list-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("meetings.list.title") };

const ProjectMeetingsPage = async ({ params }: { readonly params: Promise<{ "project-id": string }> }) => {
  const projectId = projectIdSchema.safeParse((await params)["project-id"]);
  if (!projectId.success) notFound();
  return <MeetingsListView projectId={projectId.data} />;
};

export default ProjectMeetingsPage;
