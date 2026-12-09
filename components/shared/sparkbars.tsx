"use client";

import type { DayPoint } from "@/lib/analytics";
import { ugxCompact } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * Seven-day bar chart drawn as plain SVG/CSS — no charting library, so it
 * costs no extra JavaScript on a low-bandwidth phone.
 */
export function SparkBars({
  data,
  className,
  height = 64,
  showLabels = true,
  highlightLast = true,
  onDark = false,
}: {
  data: DayPoint[];
  className?: string;
  height?: number;
  showLabels?: boolean;
  highlightLast?: boolean;
  onDark?: boolean;
}) {
  const max = Math.max(...data.map((d) => d.total), 1);

  return (
    <div className={cn("w-full", className)}>
      <div className="flex items-end gap-1.5" style={{ height }}>
        {data.map((d, i) => {
          const h = Math.max(4, Math.round((d.total / max) * height));
          const isLast = highlightLast && i === data.length - 1;
          return (
            <div key={d.key} className="group relative flex flex-1 flex-col items-center justify-end">
              <span className={cn("pointer-events-none absolute -top-6 z-10 hidden whitespace-nowrap rounded px-1.5 py-0.5 text-[9px] font-bold group-hover:block", onDark ? "bg-background text-ink" : "bg-ink text-background")}>
                {ugxCompact(d.total)}
              </span>
              <div
                className={cn(
                  "w-full rounded-[3px] transition-colors",
                  isLast
                    ? "bg-brand"
                    : onDark
                      ? "bg-background/25 group-hover:bg-background/40"
                      : "bg-foreground/15 group-hover:bg-foreground/30",
                )}
                style={{ height: h }}
              />
            </div>
          );
        })}
      </div>
      {showLabels && (
        <div className="mt-1.5 flex gap-1.5">
          {data.map((d, i) => (
            <div
              key={d.key}
              className={cn(
                "flex-1 text-center text-[9px] font-semibold uppercase",
                i === data.length - 1
                  ? onDark ? "text-background" : "text-foreground"
                  : onDark ? "text-background/45" : "text-muted-foreground",
              )}
            >
              {d.label.slice(0, 1)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Horizontal comparison bar used for branch / category breakdowns. */
export function MiniBar({
  value,
  max,
  tone = "brand",
  className,
}: {
  value: number;
  max: number;
  tone?: "brand" | "success" | "warning" | "danger" | "info" | "muted";
  className?: string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const toneClass = {
    brand: "bg-brand",
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-destructive",
    info: "bg-info",
    muted: "bg-muted-foreground/40",
  }[tone];
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className={cn("h-full rounded-full", toneClass)} style={{ width: `${pct}%` }} />
    </div>
  );
}
