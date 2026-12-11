import { AccountSlackView } from "@/components/account/slack-account-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("shell.slack") };

const AccountSlackPage = () => <AccountSlackView />;

export default AccountSlackPage;
