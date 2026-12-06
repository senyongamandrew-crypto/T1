import * as React from "react";
import { ArrowDownRight, ArrowUpRight, Lock } from "lucide-react";
import { cn } from "@/lib/utils";

export function StatCard({
  label,
  value,
  hint,
  delta,
  icon: Icon,
  tone = "default",
  locked = false,
  className,
}: {
  label: string;
  value: string;
  hint?: string;
  /** Percentage change vs the comparison period. */
  delta?: number | null;
  icon?: React.ElementType;
  tone?: "default" | "brand" | "success" | "warning" | "danger" | "info";
  locked?: boolean;
  className?: string;
}) {
  const toneRing = {
    default: "bg-muted text-foreground",
    brand: "bg-brand/18 text-[#7a5300] dark:text-brand",
    success: "bg-success/12 text-success",
    warning: "bg-warning/12 text-warning",
    danger: "bg-destructive/12 text-destructive",
    info: "bg-info/12 text-info",
  }[tone];

  return (
    <div className={cn("hax-card flex flex-col justify-between gap-2 p-3", className)}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase leading-snug tracking-[0.08em] text-muted-foreground">
          {label}
        </span>
        {locked ? (
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Lock className="size-3.5" />
          </span>
        ) : (
          Icon && (
            <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", toneRing)}>
              <Icon className="size-3.5" />
            </span>
          )
        )}
      </div>

      <div>
        <div className="font-display text-[17px] font-bold leading-none tracking-tight tabular whitespace-nowrap sm:text-[20px]">
          {value}
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          {typeof delta === "number" && Number.isFinite(delta) && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-bold tabular",
                delta >= 0 ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive",
              )}
            >
              {delta >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
              {Math.abs(delta).toFixed(0)}%
            </span>
          )}
          {hint && <span className="truncate text-[11px] leading-snug text-muted-foreground">{hint}</span>}
        </div>
      </div>
    </div>
  );
}
