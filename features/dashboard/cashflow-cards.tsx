"use client";

import * as React from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  HandCoins,
  Lock,
  Smartphone,
  TrendingUp,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { SparkBars } from "@/components/shared/sparkbars";
import type { DayPoint } from "@/lib/analytics";

type Tone = "default" | "brand" | "success" | "warning" | "info";

function FlowCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  locked = false,
}: {
  label: string;
  value: string;
  hint?: string;
  icon: React.ElementType;
  tone?: Tone;
  locked?: boolean;
}) {
  const toneRing = {
    default: "bg-muted text-foreground",
    brand: "bg-brand/18 text-[#7a5300] dark:text-brand",
    success: "bg-success/12 text-success",
    warning: "bg-warning/12 text-warning",
    info: "bg-info/12 text-info",
  }[tone];

  return (
    <div className="hax-card flex flex-col justify-between gap-2 p-3">
      <div className="flex items-start justify-between gap-1.5">
        <span className="text-[10px] font-bold uppercase leading-tight tracking-[0.1em] text-muted-foreground">
          {label}
        </span>
        {locked ? (
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <Lock className="size-3" />
          </span>
        ) : (
          <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", toneRing)}>
            <Icon className="size-3" />
          </span>
        )}
      </div>
      <div className="min-w-0">
        <div
          className={cn(
            "truncate font-display text-[15px] font-bold leading-none tracking-tight tabular sm:text-[17px]",
            locked && "tracking-[0.15em] text-muted-foreground",
          )}
        >
          {value}
        </div>
        <div className="mt-1.5 truncate text-[10.5px] leading-tight text-muted-foreground">
          {hint}
        </div>
      </div>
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
}) {
  const { t } = useI18n();
  const up = delta >= 0;

  return (
    <div className="space-y-2.5">
      {/* Total sales — the one number the shopkeeper reads first --------- */}
      <div className="hax-card relative overflow-hidden p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">
              <span className="size-1.5 animate-pulse rounded-full bg-brand" aria-hidden />
              {t("dash.totalSales")}
            </div>
            <div className="mt-1.5 font-display text-[30px] font-bold leading-none tracking-tight tabular sm:text-[36px]">
              {ugx(total)}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className={cn(
                  "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-bold tabular",
                  up ? "bg-success/12 text-success" : "bg-destructive/12 text-destructive",
                )}
              >
                {up ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
                {Math.abs(delta).toFixed(0)}%
              </span>
              <span className="text-[10.5px] font-medium text-muted-foreground">{t("home.vsYesterday")}</span>
              <span className="text-[10.5px] font-medium text-muted-foreground">
                · {t("dash.txCount", { count })}
              </span>
            </div>
          </div>
          <div className="hidden w-[104px] shrink-0 self-end sm:block">
            <SparkBars data={series} height={44} showLabels={false} />
          </div>
        </div>
      </div>

      {/* The four cash figures --------------------------------------------- */}
      <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
        <FlowCard
          label={t("dash.cashInDrawer")}
          value={ugx(cashInDrawer)}
          hint={`${t("dash.openingFloat")} + ${t("common.cash")}`}
          icon={Wallet}
          tone="success"
        />
        <FlowCard
          label={t("dash.mtnCollected")}
          value={ugx(mtn)}
          hint="MTN Mobile Money"
          icon={Smartphone}
          tone="warning"
        />
        <FlowCard
          label={t("dash.airtelCollected")}
          value={ugx(airtel)}
          hint="Airtel Money"
          icon={Banknote}
          tone="default"
        />
        <FlowCard
          label={t("dash.grossProfit")}
          value={profitLocked ? "•••" : ugx(profit)}
          hint={profitLocked ? t("dash.ownerOnly") : t("common.today")}
          icon={TrendingUp}
          tone="brand"
          locked={profitLocked}
        />
      </div>

      {/* Kukopa is a receivable, not cash — it gets its own line ------------- */}
      <Link
        href="/ledgers"
        className="tap flex items-center gap-2.5 rounded-xl border border-info/30 bg-info/[0.06] px-3 py-2.5 transition-colors hover:bg-info/10"
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-info/15 text-info">
          <HandCoins className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[9.5px] font-bold uppercase tracking-[0.12em] text-info">
            {t("dash.kukopaIssued")}
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
            {debtors > 0 ? `${debtors} ${t("ledgers.overdue").toLowerCase()}` : t("ledgers.kukopa")}
          </span>
        </span>
        <span className="shrink-0 font-display text-[15px] font-bold tabular text-foreground">
          {ugx(creditIssued)}
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
      </Link>
    </div>
  );
}
