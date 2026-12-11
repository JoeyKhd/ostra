import { projectIdSchema } from "@ostra/protocol";
import { notFound } from "next/navigation";

import { ProjectSlackView } from "@/components/projects/project-slack-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("projectSettings.slackChannels") };

const ProjectSlackSettingsPage = async ({ params }: { readonly params: Promise<{ "project-id": string }> }) => {
  const projectId = projectIdSchema.safeParse((await params)["project-id"]);
  if (!projectId.success) notFound();
  return <ProjectSlackView projectId={projectId.data} />;
};

export default ProjectSlackSettingsPage;
