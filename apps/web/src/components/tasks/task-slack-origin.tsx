"use client";

import { ArrowUpRightIcon } from "lucide-react";

import { SlackMark } from "@/components/slack/slack-mark";
import { t } from "@/lib/messages";
import type { RouterOutputs } from "@/lib/trpc";
import { safeHref } from "@/task/renderers";

// Milestone 15, ticket 10 (task-from-slack.md; F-169/c6): compact thread origin divider and
// shared Slack thread link wording for tasks started from a Slack channel or DM.

export type TaskSlackThread = NonNullable<RouterOutputs["tasks"]["get"]["slackThread"]>;

export const slackThreadLabel = (thread: TaskSlackThread): string => {
  const workspace = thread.workspaceName !== null && thread.workspaceName.trim().length > 0 ? thread.workspaceName : null;
  if (thread.originKind === "channel" && thread.channelName !== null && thread.channelName.trim().length > 0) {
    return workspace === null
      ? t("taskSlack.channelOnly", { channel: thread.channelName })
      : t("taskSlack.channelInWorkspace", { channel: thread.channelName, workspace });
  }
  return workspace === null ? t("taskSlack.dmOnly") : t("taskSlack.dmInWorkspace", { workspace });
};

export const slackThreadOriginLinkLabel = (thread: TaskSlackThread): string => {
  if (thread.originKind === "dm") return t("taskSlack.slackDmLink");
  return slackThreadLabel(thread);
};

export const slackThreadHint = (thread: TaskSlackThread): string =>
  thread.originKind === "channel" && thread.channelName !== null && thread.channelName.trim().length > 0
    ? t("taskSlack.threadHintChannel", { channel: thread.channelName })
    : t("taskSlack.threadHintDm");

/**
 * Centered compact divider at the top of a task thread started from Slack:
 * `──── [SlackMark] Sam Rivera started this from #backend in Acme's Slack ↗ ────`
 */
export const TaskSlackOrigin = ({
  slackThread,
  starterName,
}: {
  readonly slackThread: TaskSlackThread;
  readonly starterName: string;
}) => {
  const href = safeHref(slackThread.threadUrl);
  const lead =
    slackThread.originKind === "dm"
      ? t("taskSlack.startedInDm", { name: starterName })
      : t("taskSlack.startedFromChannel", { name: starterName });
  const linkLabel = slackThreadOriginLinkLabel(slackThread);

  return (
    <div
      role="separator"
      aria-label={`${lead} ${linkLabel}`}
      data-part="slack-origin"
      data-testid="task-slack-origin"
      data-origin-kind={slackThread.originKind}
      className="my-4 flex items-center gap-2.5 text-sm text-faint before:h-px before:min-w-6 before:flex-1 before:bg-line after:h-px after:min-w-6 after:flex-1 after:bg-line"
    >
      <span className="inline-flex min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center">
        <SlackMark size={13} mono className="text-faint" />
        <span className="text-muted">{lead}</span>
        {href === null ? (
          <span className="font-medium text-text-2">{linkLabel}</span>
        ) : (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="task-slack-origin-link"
            className="inline-flex items-center gap-0.5 text-teal hover:underline"
          >
            <span>{linkLabel}</span>
            <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
          </a>
        )}
      </span>
    </div>
  );
};
