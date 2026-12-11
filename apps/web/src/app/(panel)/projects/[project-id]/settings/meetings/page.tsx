import { projectIdSchema } from "@ostra/protocol";
import { notFound } from "next/navigation";

import { ProjectMeetSourcesView } from "@/components/meetings/project-meet-sources-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("projectSettings.googleMeet") };

const ProjectMeetSourcesPage = async ({ params }: { readonly params: Promise<{ "project-id": string }> }) => {
  const projectId = projectIdSchema.safeParse((await params)["project-id"]);
  if (!projectId.success) notFound();
  return <ProjectMeetSourcesView projectId={projectId.data} />;
};

export default ProjectMeetSourcesPage;
