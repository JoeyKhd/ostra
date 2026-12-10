import { Suspense } from "react";

import { AdminOnly } from "@/components/common/admin-only";
import { GitHubConnectPage } from "@/components/trackers/github/github-connect";
import { t } from "@/lib/messages";
import { isAdmin } from "@/server/viewer";

export const metadata = { title: t("trackers.github.connectTitle") };

// Connecting GitHub Issues (milestone 13, F-154/c1): the picker's Continue opens it. Organization
// admins only, as every tracker change.
const ConnectGitHubIssuesPage = async () =>
  (await isAdmin()) ? (
    <Suspense>
      <GitHubConnectPage />
    </Suspense>
  ) : (
    <AdminOnly title={t("trackers.github.connectTitle")} />
  );

export default ConnectGitHubIssuesPage;
