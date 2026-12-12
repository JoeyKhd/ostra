"use client";

import { ChevronRightIcon } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/messages";

// A folded "Details" (app-targets/m13-github-issues, "Revised 2026-12-10 for product people"): what
// only engineers need sits under it, folded by default, drawn as the task page's (`task-properties`'
// Details): a chevron, `Details` in 13.5px medium, and a faint word on what's inside. Folded, the body
// stays out of view and out of the accessibility tree.

export const DetailsFold = ({
  what,
  children,
  defaultOpen = false,
  className,
  testId,
}: {
  /** The faint words after `Details`: what's inside. */
  readonly what?: string;
  readonly children: ReactNode;
  readonly defaultOpen?: boolean;
  readonly className?: string;
  readonly testId?: string;
}) => {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={cn("pt-1", className)} data-testid={testId} data-open={open ? "true" : "false"}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => { setOpen(!open); }}
        className="-ml-1.5 flex min-h-[30px] max-w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[13.5px] font-medium text-muted transition-colors duration-150 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal max-sm:min-h-11"
      >
        <ChevronRightIcon aria-hidden className={cn("size-[15px] shrink-0 text-faint transition-transform duration-150 ease-out motion-reduce:transition-none", open && "rotate-90")} />
        <span className="text-text">{t("common.details")}</span>
        {what === undefined ? null : <span className="ml-1 min-w-0 truncate text-[13px] font-normal text-faint">{what}</span>}
      </button>
      <div id={id} hidden={!open} className="ostra-expand pb-1 pt-1">
        {children}
      </div>
    </div>
  );
};
