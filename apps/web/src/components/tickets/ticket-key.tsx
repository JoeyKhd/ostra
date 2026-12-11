import { cn } from "@/lib/cn";

/** Whether a ticket or task key needs a wider column (`owner/repo#N` or long project prefixes). */
export const isWideTicketKey = (key: string | null | undefined): boolean =>
  key !== null && key !== undefined && (key.includes("#") || key.length > 10);

export const hasWideTicketKey = (keys: readonly (string | null | undefined)[]): boolean =>
  keys.some(isWideTicketKey);

/** Splits `owner/repo#10` into `{ head: "owner/repo", tail: "#10" }` so truncation never hides `#10`. */
export const splitTicketKey = (text: string): { readonly head: string; readonly tail: string } => {
  const hash = text.lastIndexOf("#");
  if (hash <= 0) return { head: text, tail: "" };
  return { head: text.slice(0, hash), tail: text.slice(hash) };
};

/**
 * Renders a ticket/task key inside a grid cell or flex row: strictly clamped (`min-w-0`, single-line,
 * no overflow into neighbor columns) while keeping a GitHub issue's `#N` suffix visible when truncated.
 */
export const TicketKey = ({ text, className }: { readonly text: string; readonly className?: string }) => {
  const { head, tail } = splitTicketKey(text);
  if (tail === "") {
    return (
      <span title={text} className={cn("min-w-0 max-w-full truncate font-mono", className)}>
        {text}
      </span>
    );
  }
  return (
    <span title={text} className={cn("inline-flex min-w-0 max-w-full items-baseline overflow-hidden whitespace-nowrap font-mono", className)}>
      <span className="min-w-0 truncate">{head}</span>
      <span className="shrink-0">{tail}</span>
    </span>
  );
};
