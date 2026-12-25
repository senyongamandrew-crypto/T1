"use client";

/**
 * The four numbers the owner actually looks at before serving a customer.
 *
 * One sheet of paper, not four floating cards: total sales on top, the cash
 * breakdown in a 2×2 hairline grid, and the credit line — because a shilling
 * lent is not a shilling received, and mixing the two is how a shop talks
 * itself into trouble.
 */

import * as React from "react";
import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, ChevronRight, HandCoins, Lock } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SparkBars } from "@/components/shared/sparkbars";
import type { DayPoint } from "@/lib/analytics";

function Figure({
  label,
  value,
  hint,
  tone = "ink",
  locked = false,
  className,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "ink" | "paid" | "owed";
  locked?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("px-3.5 py-3", className)}>
      <div className="text-[10px] font-bold uppercase leading-none tracking-[0.1em] text-muted-foreground">
        {label}
      </div>
      <div
        className={cn(
          "mt-1.5 truncate text-[15px] font-bold leading-none tabular",
          locked && "tracking-[0.2em] text-muted-foreground",
          !locked && tone === "paid" && "text-success",
          !locked && tone === "owed" && "text-warning",
        )}
      >
        {value}
      </div>
      {hint && (
        <div className="mt-1 flex items-center gap-1 truncate text-[10.5px] leading-tight text-muted-foreground">
          {locked && <Lock className="size-2.5 shrink-0" aria-hidden />}
          <span className="truncate">{hint}</span>
        </div>
      )}
    </div>
  );
}

export function CashflowCards({
  total,
  count,
  delta,
  profit,
  profitLocked,
  cashInDrawer,
  mtn,
  airtel,
  creditIssued,
  debtors,
  series,
  className,
}: {
  total: number;
  count: number;
  delta: number;
  profit: number;
  profitLocked: boolean;
  cashInDrawer: number;
  mtn: number;
  airtel: number;
  creditIssued: number;
  debtors: number;
  series: DayPoint[];
  className?: string;
}) {
  const { t } = useI18n();
  const up = delta >= 0;

  return (
    <section className={cn("hax-card overflow-hidden", className)}>
      {/* Today's takings ------------------------------------------------ */}
      <div className="flex items-start justify-between gap-3 px-3.5 pb-3 pt-3.5">
        <div className="min-w-0">
          <div className="text-[10px] font-bold uppercase leading-none tracking-[0.12em] text-muted-foreground">
            {t("dash.totalSales")}
          </div>
          <div className="mt-1.5 text-[30px] font-bold leading-none tracking-tight tabular sm:text-[34px]">
            {ugx(total)}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
            <span
              className={cn(
                "inline-flex items-center gap-0.5 font-bold tabular",
                up ? "text-success" : "text-destructive",
              )}
            >
              {up ? (
                <ArrowUpRight className="size-3.5" aria-hidden />
              ) : (
                <ArrowDownRight className="size-3.5" aria-hidden />
              )}
              {Math.abs(delta).toFixed(0)}%
            </span>
            <span className="text-muted-foreground">{t("home.vsYesterday")}</span>
            <span className="text-muted-foreground/60" aria-hidden>
              |
            </span>
            <span className="tabular text-muted-foreground">
              {t("dash.txCount", { count })}
            </span>
          </div>
        </div>
        <div className="hidden w-[96px] shrink-0 self-end sm:block" aria-hidden>
          <SparkBars data={series} height={40} showLabels={false} />
        </div>
      </div>

      {/* Cash by rail ---------------------------------------------------- */}
      <div className="grid grid-cols-2 border-t border-border">
        <Figure
          label={t("dash.cashInDrawer")}
          value={ugx(cashInDrawer)}
          hint={`${t("dash.openingFloat")} + ${t("common.cash")}`}
          tone="paid"
          className="border-b border-r border-border"
        />
        <Figure
          label={t("dash.mtnCollected")}
          value={ugx(mtn)}
          hint="MTN MoMo"
          className="border-b border-border"
        />
        <Figure
          label={t("dash.airtelCollected")}
          value={ugx(airtel)}
          hint="Airtel Money"
          className="border-r border-border"
        />
        <Figure
          label={t("dash.grossProfit")}
          value={profitLocked ? "•••" : ugx(profit)}
          hint={profitLocked ? t("dash.ownerOnly") : t("common.today")}
          tone="paid"
          locked={profitLocked}
        />
      </div>

      {/* Credit is a receivable, so it gets its own rule ----------------- */}
      <Link
        href="/ledgers"
        className="flex items-center gap-3 border-t border-warning/35 bg-warning/[0.12] px-3.5 py-3 transition-colors hover:bg-warning/[0.16]"
      >
        <HandCoins className="size-4 shrink-0 text-warning" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] font-bold uppercase tracking-[0.1em] text-warning">
            {t("dash.creditIssued")}
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
            {debtors > 0
              ? `${debtors} ${t("ledgers.overdue").toLowerCase()}`
              : t("ledgers.ebanja")}
          </span>
        </span>
        <span className="shrink-0 text-[15px] font-bold tabular">{ugx(creditIssued)}</span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </section>
  );
}
