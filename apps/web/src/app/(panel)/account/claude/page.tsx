import { ClaudeAccountView } from "@/components/claude/claude-account-view";
import { t } from "@/lib/messages";

export const metadata = { title: t("shell.claude") };

const ClaudePage = () => <ClaudeAccountView />;

export default ClaudePage;
