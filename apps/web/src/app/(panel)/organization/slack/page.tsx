import { Suspense } from "react";

import { SlackOrganizationView } from "@/components/organization/slack-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("shell.slack") };

const OrganizationSlackPage = () => (
  <Suspense fallback={null}>
    <SlackOrganizationView />
  </Suspense>
);

export default OrganizationSlackPage;
