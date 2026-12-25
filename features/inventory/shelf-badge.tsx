"use client";

/**
 * The bin badge — `A3-M2` next to a product, on the stock list and on the till.
 *
 * It is drawn only when `shelf_locations` is on *and* the product actually has a
 * shelf: a shop that does not use the map sees nothing, and a product nobody has
 * placed shows nothing rather than a placeholder that would read as a location.
 *
 * The tone is the restock rule, visible at a glance: a shelf at or below its
 * refill point turns amber, so the walk to the store happens before the customer
 * asks for the last one.
 */
import { MapPin } from "lucide-react";
import { cn } from "@/lib/utils";

export function ShelfBadge({
  bin,
  low = false,
  className,
  title,
}: {
  /** The bin code to print: "A3-M2". Nothing is drawn when it is empty. */
  bin: string | null | undefined;
  /** True when the shelf is at or below its refill point. */
  low?: boolean;
  className?: string;
  title?: string;
}) {
  if (!bin) return null;
  return (
    <span
      title={title ?? bin}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded border px-1 py-0.5 font-mono text-[9px] font-bold uppercase leading-none tracking-tight",
        low
          ? "border-warning/40 bg-warning/12 text-warning"
          : "border-border bg-muted text-muted-foreground",
        className,
      )}
    >
      <MapPin className="size-2.5" aria-hidden />
      {bin}
    </span>
  );
}
