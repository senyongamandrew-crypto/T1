import * as React from "react";
import { CloudOff, Inbox } from "lucide-react";
import { PAYMENT_META, type PaymentMethod } from "@/lib/domain";
import { useLabels } from "@/lib/i18n/labels";
import type { SyncStatus } from "@/lib/domain";
import { useFormat } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";

export function PaymentChip({
  method,
  className,
  showLabel = true,
}: {
  method: PaymentMethod;
  className?: string;
  showLabel?: boolean;
}) {
  const meta = PAYMENT_META[method];
  const labels = useLabels();
  const tone = {
    mtn: "bg-mtn/20 text-[#6b4e00] dark:text-mtn border-mtn/40",
    airtel: "bg-airtel/10 text-airtel border-airtel/30",
    cash: "bg-success/10 text-success border-success/25",
    credit: "bg-warning/12 text-warning border-warning/30",
    escrow: "bg-info/12 text-info border-info/30",
  }[meta.tone];

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide",
        tone,
        className,
      )}
    >
      {meta.tone === "mtn" && <span className="size-1.5 rounded-full bg-mtn" />}
      {meta.tone === "airtel" && <span className="size-1.5 rounded-full bg-airtel" />}
      {showLabel ? labels.paymentShort(method) : null}
    </span>
  );
}

export function SyncDot({ status, className }: { status: SyncStatus | undefined; className?: string }) {
  if (!status) return null;
  if (status === "pending")
    return (
      <span
        title="Saved on this phone, waiting to upload"
        className={cn("inline-flex size-1.5 rounded-full bg-warning", className)}
      />
    );
  if (status === "conflict")
    return (
      <span
        title="Sync conflict — needs review"
        className={cn("inline-flex size-1.5 rounded-full bg-destructive ring-2 ring-destructive/25", className)}
      />
    );
  return (
    <span
      title="Synced to the server"
      className={cn("inline-flex size-1.5 rounded-full bg-success/70", className)}
    />
  );
}

export function EmptyState({
  title,
  description,
  icon: Icon = Inbox,
  action,
  className,
}: {
  title: string;
  description?: string;
  icon?: React.ElementType;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-6 text-center", className)}>
      <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-5" />
      </span>
      <div className="text-[13px] font-bold">{title}</div>
      {description && <p className="max-w-[26ch] text-xs leading-snug text-muted-foreground">{description}</p>}
      {action}
    </div>
  );
}

export function OfflineNote({ label, className }: { label: string; className?: string }) {
  return (
    <div className={cn("inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground", className)}>
      <CloudOff className="size-3" />
      {label}
    </div>
  );
}

export function TimeStamp({ value, className }: { value: string; className?: string }) {
  const fmt = useFormat();
  return <span className={cn("tabular text-[11px] text-muted-foreground", className)}>{fmt.time(value)}</span>;
}
