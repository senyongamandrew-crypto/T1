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
  const toneInk = {
    default: "text-muted-foreground/70",
    brand: "text-brand",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
    info: "text-info",
  }[tone];

  return (
    <div className={cn("hax-card flex flex-col justify-between gap-2 p-3", className)}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase leading-snug tracking-[0.08em] text-muted-foreground">
          {label}
        </span>
        {locked ? (
          <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          Icon && <Icon className={cn("size-3.5 shrink-0", toneInk)} aria-hidden />
        )}
      </div>

      <div>
        <div className="text-[18px] font-bold leading-none tracking-tight tabular whitespace-nowrap sm:text-[21px]">
          {value}
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          {typeof delta === "number" && Number.isFinite(delta) && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 text-[10.5px] font-bold tabular",
                delta >= 0 ? "text-success" : "text-destructive",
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
