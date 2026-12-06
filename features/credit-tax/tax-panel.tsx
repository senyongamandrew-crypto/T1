"use client";

import { CalendarClock, FileCheck2, ReceiptText, ShieldAlert } from "lucide-react";
import type { LedgersData } from "@/lib/hooks/use-module-data";
import { useI18n } from "@/lib/i18n/provider";
import { daysUntil, formatDate, ugx } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export function TaxPanel({ data }: { data: LedgersData }) {
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile icon={ReceiptText} label={t("tax.vat")} value={ugx(data.vatCollected)} />
        <Tile icon={CalendarClock} label={t("tax.pending")} value={String(data.efrisPending)} tone="warning" />
        <Tile icon={FileCheck2} label={t("tax.accepted")} value={String(data.efrisAccepted)} tone="success" />
        <Tile icon={ShieldAlert} label="Rejected" value={String(data.efrisRejected)} tone="danger" />
      </div>

      <div className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h3 className="font-display text-[13px] font-bold">{t("tax.obligations")}</h3>
          <span className="text-[10.5px] font-semibold text-muted-foreground">URA · KCCA</span>
        </header>
        <ul className="divide-y">
          {data.taxObligations.map((o) => {
            const days = daysUntil(o.due_date);
            const tone =
              o.status === "paid"
                ? "success"
                : o.status === "overdue"
                  ? "danger"
                  : days <= 7
                    ? "warning"
                    : "muted";
            return (
              <li key={o.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-semibold">{o.label}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
                    <span>{o.period}</span>
                    <span className="size-[3px] rounded-full bg-border" />
                    <span>{t("tax.dueDate")}: {formatDate(o.due_date)}</span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[12.5px] font-bold tabular">{ugx(o.amount_due)}</div>
                  <Badge variant={tone as "success"} size="sm" className="mt-1">
                    {o.status === "overdue" ? `${Math.abs(days)}d overdue` : o.status === "paid" ? "paid" : days <= 0 ? "due today" : `in ${days}d`}
                  </Badge>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h3 className="font-display text-[13px] font-bold">{t("tax.efris")}</h3>
          <span className="text-[10.5px] font-semibold text-muted-foreground">Device EFRIS-UG-KLA-88213</span>
        </header>
        <ul className="divide-y">
          {data.efris.slice(-4).reverse().map((r) => (
            <li key={r.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", r.status === "accepted" ? "bg-success" : r.status === "rejected" ? "bg-destructive" : "bg-warning")} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-semibold">
                  {r.invoice_no ?? "Not yet submitted"}
                </div>
                <div className="text-[10px] text-muted-foreground">
                  VAT {ugx(r.vat_amount)} · {r.retry_count ? `${r.retry_count} retries` : "first attempt"}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[12px] font-bold tabular">{ugx(r.total)}</div>
                <Badge variant={r.status === "accepted" ? "success" : r.status === "rejected" ? "danger" : "warning"} size="sm">
                  {r.status}
                </Badge>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <p className="rounded-xl border border-dashed bg-muted/30 p-3 text-[11.5px] leading-relaxed text-muted-foreground">
        EFRIS invoices are generated offline and queued. When the network returns, Hax signs and
        submits them to URA, then stamps the receipt with the fiscal code and QR payload.
      </p>
    </div>
  );
}

function Tile({
  icon: Icon, label, value, tone = "default",
}: {
  icon: React.ElementType; label: string; value: string; tone?: "default" | "success" | "warning" | "danger";
}) {
  const toneClass = {
    default: "text-foreground",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
  }[tone];
  return (
    <div className="hax-card p-2.5">
      <Icon className={cn("mb-1 size-3.5", toneClass)} />
      <div className={cn("font-display text-[15px] font-bold leading-none tabular", toneClass)}>{value}</div>
      <div className="mt-1 line-clamp-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
    </div>
  );
}
