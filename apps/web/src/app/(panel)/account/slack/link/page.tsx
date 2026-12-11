import { Suspense } from "react";

import { SlackLinkConfirmView } from "@/components/account/slack-link-confirm-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("accountSlack.confirm.title") };

const AccountSlackLinkPage = () => (
  <Suspense fallback={null}>
    <SlackLinkConfirmView />
  </Suspense>
);

export default AccountSlackLinkPage;
