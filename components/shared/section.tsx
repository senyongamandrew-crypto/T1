import * as React from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export function Section({
  title,
  action,
  actionHref,
  children,
  className,
  padded = true,
}: {
  title: string;
  action?: string;
  actionHref?: string;
  children: React.ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section className={cn("hax-card overflow-hidden", className)}>
      <header className="flex items-center justify-between gap-3 border-b px-3.5 py-2.5">
        <h2 className="font-display text-[13px] font-bold tracking-tight">{title}</h2>
        {action &&
          (actionHref ? (
            <Link
              href={actionHref}
              className="inline-flex items-center gap-0.5 text-[11px] font-bold text-muted-foreground transition-colors hover:text-foreground"
            >
              {action}
              <ChevronRight className="size-3" />
            </Link>
          ) : (
            <span className="text-[11px] font-semibold text-muted-foreground">{action}</span>
          ))}
      </header>
      <div className={padded ? "p-3.5" : undefined}>{children}</div>
    </section>
  );
}

export function PreviewBadge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-brand/60 bg-brand/10 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-[#7a5300] dark:text-brand">
      {children}
    </span>
  );
}
