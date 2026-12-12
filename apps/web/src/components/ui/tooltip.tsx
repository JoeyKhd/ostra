"use client";

import { Tooltip as TooltipPrimitive } from "radix-ui";
import type { FocusEvent, ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * shadcn/ui's tooltip, graphite: a `--raise` panel with a `--line-2` border, 13px text. It repeats
 * what the page already says elsewhere (an `aria-describedby`, a title): it never holds the only copy.
 */
export const Tooltip = ({
  content,
  children,
  side,
  delay = 300,
  suppressed = false,
  hoverOnly = false,
  className,
}: {
  readonly content: ReactNode;
  readonly children: ReactNode;
  /** Where it opens: Radix's choice (above) unless given; the rail's open to the right. */
  readonly side?: "top" | "right" | "bottom" | "left";
  /** How long a hover waits; focus opens it at once. */
  readonly delay?: number;
  /** Kept closed while something else already says it (the rail's peek shows the space's panel). */
  readonly suppressed?: boolean;
  /**
   * Opens on hover only, never on keyboard focus: for a control whose name and outcome are already
   * said to assistive tech, inside a popover or a sheet, where an open tooltip would take the first
   * Escape and leave the popover open (F-081: one Escape closes an overlay).
   */
  readonly hoverOnly?: boolean;
  /** The panel's own width or size where its words run longer (the AI review's button, 340px). */
  readonly className?: string;
}) => (
  <TooltipPrimitive.Provider delayDuration={delay}>
    <TooltipPrimitive.Root {...(suppressed ? { open: false } : {})}>
      <TooltipPrimitive.Trigger asChild {...(hoverOnly ? { onFocus: (event: FocusEvent<HTMLButtonElement>) => { event.preventDefault(); } } : {})}>
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          {...(side === undefined ? {} : { side })}
          sideOffset={6}
          className={cn("ostra-pop z-50 max-w-[280px] rounded-md border border-line-2 bg-raise px-2.5 py-1.5 text-sm text-text shadow-(--shadow-pop)", className)}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  </TooltipPrimitive.Provider>
);
