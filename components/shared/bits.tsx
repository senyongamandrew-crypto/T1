import * as React from "react";
import { CloudOff, Inbox } from "lucide-react";
import { PAYMENT_META, type PaymentMethod } from "@/lib/domain";
import { useLabels } from "@/lib/i18n/labels";
import type { SyncStatus } from "@/lib/domain";
import { useFormat } from "@/lib/i18n/format";
import { useI18n } from "@/lib/i18n/provider";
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
    bank: "bg-bank/10 text-bank border-bank/30",
    credit: "bg-warning/12 text-warning border-warning/30",
    escrow: "bg-info/12 text-info border-info/30",
    // No money moved: a tester's cost, recorded where the value went.
    internal: "bg-muted text-muted-foreground border-border",
    // A device paid for part of the bill: an asset, not a note in the drawer.
    trade_in: "bg-brand-soft text-brand-ink border-brand/30",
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
  const { t } = useI18n();
  if (!status) return null;
  if (status === "pending")
    return (
      <span
        title={t("sync.savedOnPhone")}
        className={cn("inline-flex size-1.5 rounded-full bg-warning", className)}
      />
    );
  if (status === "conflict")
    return (
      <span
        title={t("sync.conflictNeedsReview")}
        className={cn("inline-flex size-1.5 rounded-full bg-destructive ring-2 ring-destructive/25", className)}
      />
    );
  return (
    <span
      title={t("sync.syncedToServer")}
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
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-1.5 px-4 py-8 text-center",
        className,
      )}
    >
      <Icon className="size-5 text-muted-foreground/70" aria-hidden />
      <div className="text-[13px] font-semibold">{title}</div>
      {description && (
        <p className="max-w-[30ch] text-[11.5px] leading-snug text-muted-foreground">{description}</p>
      )}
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
