"use client";

import * as React from "react";
import {
  ArrowDownRight, ArrowUpRight, BarChart3, HandCoins, Lock, Package,
  ShieldCheck, Smartphone, Sparkles, Target, TrendingUp, Wallet,
} from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useGrowthData, useLedgersData, useStockData } from "@/lib/hooks/use-module-data";
import { growthPercent } from "@/lib/analytics";
import { ugx, ugxCompact } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/shell/app-header";
import { PreviewBadge } from "@/components/shared/section";
import { SparkBars, MiniBar } from "@/components/shared/sparkbars";

export function GrowthPreview() {
  const { t } = useI18n();
  const { branch, can, role } = useSession();
  const data = useGrowthData(branch?.id);
  const stock = useStockData(branch?.id);
  const ledgers = useLedgersData(branch?.id);
  const [period, setPeriod] = React.useState<"week" | "month" | "quarter">("month");

  const profitVisible = can("report.profit");
  const revenueDelta = data ? growthPercent(data.revenue30, data.revenuePrev30) : 0;
  const maxSeller = Math.max(...(data?.bestSellers.map((b) => b.revenue) ?? [1]), 1);

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={t("growth.title")}
        subtitle={t("nav.growth.desc")}
        action={
          <div className="flex rounded-lg border bg-card p-0.5">
            {(["week", "month", "quarter"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                aria-pressed={period === p}
                className={cn(
                  "h-7 rounded-md px-2 text-[10.5px] font-bold uppercase tracking-wide transition-colors",
                  period === p ? "bg-foreground text-background" : "text-muted-foreground",
                )}
              >
                {t(`growth.${p}` as "growth.week")}
              </button>
            ))}
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <PreviewBadge>Modules 4–6 · insights</PreviewBadge>
        <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-[10.5px] font-semibold text-muted-foreground">
          <ShieldCheck className="size-3" />
          {role === "owner" ? t("growth.ownerOnly") : t("growth.hiddenForRole")}
        </span>
      </div>

      {!data ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[90px] rounded-xl" />)}
          </div>
          <Skeleton className="h-52 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <Metric
              label={`${t("growth.revenue")} · 30d`}
              value={ugx(data.revenue30)}
              delta={revenueDelta}
              icon={Wallet}
              tone="brand"
            />
            <Metric
              label={t("growth.grossProfit")}
              value={profitVisible ? ugx(data.grossProfit30) : "•••"}
              hint={profitVisible ? `${data.marginPct.toFixed(0)}% ${t("common.margin").toLowerCase()}` : t("growth.hiddenForRole")}
              icon={TrendingUp}
              tone="success"
              locked={!profitVisible}
            />
            <Metric
              label={t("ledgers.totalExpenses")}
              value={ugx(data.expenses30)}
              icon={ArrowDownRight}
              tone="warning"
            />
            <Metric
              label={t("growth.netProfit")}
              value={profitVisible ? ugx(data.netProfit30) : "•••"}
              icon={profitVisible ? Target : Lock}
              tone={profitVisible && data.netProfit30 < 0 ? "danger" : "success"}
              locked={!profitVisible}
              className={profitVisible && data.netProfit30 < 0 ? "border-destructive/30" : undefined}
            />
          </div>

          {/* Chart */}
          <div className="hax-card p-3.5">
            <div className="mb-3 flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display text-[13px] font-bold">{t("growth.revenue")}</h2>
                <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                  {t("growth.week")} · {ugxCompact(data.series7.reduce((s, d) => s + d.total, 0))} ·{" "}
                  {data.series7.reduce((s, d) => s + d.count, 0)} sales
                </p>
              </div>
              <Badge variant={revenueDelta >= 0 ? "success" : "danger"}>
                {revenueDelta >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
                {Math.abs(revenueDelta).toFixed(0)}%
              </Badge>
            </div>
            <SparkBars data={data.series7} height={92} />
          </div>

          <div className="grid gap-3.5 lg:grid-cols-2">
            {/* Top products */}
            <div className="hax-card p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 font-display text-[13px] font-bold">
                  <BarChart3 className="size-3.5 text-muted-foreground" /> {t("growth.topProducts")}
                </h2>
                <span className="text-[10px] font-semibold text-muted-foreground">30 days</span>
              </div>
              <ul className="space-y-2.5">
                {data.bestSellers.map((p, i) => (
                  <li key={p.name}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className={cn("flex size-4 shrink-0 items-center justify-center rounded text-[9px] font-bold", i === 0 ? "bg-brand text-brand-foreground" : "bg-muted text-muted-foreground")}>
                          {i + 1}
                        </span>
                        <span className="truncate text-[12px] font-semibold">{p.name}</span>
                        <span className="shrink-0 text-[10px] text-muted-foreground tabular">×{p.qty}</span>
                      </span>
                      <span className="shrink-0 text-[11.5px] font-bold tabular">{ugxCompact(p.revenue)}</span>
                    </div>
                    <MiniBar value={p.revenue} max={maxSeller} tone={i === 0 ? "brand" : "muted"} className="mt-1" />
                  </li>
                ))}
              </ul>
            </div>

            {/* Credit ageing */}
            <div className="hax-card p-3.5">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 font-display text-[13px] font-bold">
                  <HandCoins className="size-3.5 text-muted-foreground" /> {t("growth.creditAging")}
                </h2>
                <span className="text-[10px] font-semibold text-muted-foreground">{ugxCompact(data.creditAgeing.reduce((s, b) => s + b.amount, 0))}</span>
              </div>
              <div className="flex h-24 items-end gap-2">
                {data.creditAgeing.map((b) => {
                  const max = Math.max(...data.creditAgeing.map((x) => x.amount), 1);
                  const h = Math.max(6, (b.amount / max) * 84);
                  const tone = b.bucket === "60+ days" ? "bg-destructive" : b.bucket === "31-60 days" ? "bg-warning" : b.bucket === "8-30 days" ? "bg-info" : "bg-success";
                  return (
                    <div key={b.bucket} className="flex flex-1 flex-col items-center justify-end gap-1">
                      <span className="text-[9px] font-bold tabular text-muted-foreground">{ugxCompact(b.amount)}</span>
                      <div className={cn("w-full rounded-t-[3px]", tone)} style={{ height: h }} />
                    </div>
                  );
                })}
              </div>
              <div className="mt-1.5 flex gap-2 border-t pt-1.5">
                {data.creditAgeing.map((b) => (
                  <div key={b.bucket} className="flex-1 text-center text-[8.5px] font-semibold uppercase leading-tight text-muted-foreground">
                    {b.bucket}
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Insights */}
          <div className="grid gap-3.5 lg:grid-cols-3">
            <InsightCard
              icon={Package}
              tone="warning"
              title={t("growth.restock")}
              count={stock?.lowCount ?? 0}
              body={
                (stock?.rows ?? [])
                  .filter((r) => r.status !== "ok")
                  .slice(0, 3)
                  .map((r) => `${r.product.name} — ${r.quantity} left`)
              }
            />
            <InsightCard
              icon={HandCoins}
              tone="danger"
              title={t("growth.collect")}
              count={ledgers?.overdueCount ?? 0}
              body={(ledgers?.customers ?? [])
                .filter((c) => c.overdue)
                .slice(0, 3)
                .map((c) => `${c.customer.name} — ${ugx(c.balance)}`)}
            />
            <InsightCard
              icon={Smartphone}
              tone="info"
              title={t("momo.match")}
              count={(ledgers?.momoUnmatched ?? 0) + (ledgers?.momoNeedsReview ?? 0)}
              body={[
                `${ledgers?.momoMatched ?? 0} payments auto-matched`,
                `${ledgers?.efrisPending ?? 0} EFRIS invoices queued`,
                `${ledgers?.escrowHeld ?? 0} escrow orders holding funds`,
              ]}
            />
          </div>

          <div className="rounded-xl border border-dashed bg-muted/30 p-3.5">
            <div className="flex items-start gap-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-brand-foreground dark:text-brand">
                <Sparkles className="size-4" />
              </span>
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                <b className="text-foreground">{t("growth.insights")}:</b> average ticket is{" "}
                <b className="text-foreground">{ugx(data.avgTicket)}</b>, busiest day is{" "}
                <b className="text-foreground">{data.busiestDay?.label ?? "—"}</b>. Gross margin sits at{" "}
                {profitVisible ? (
                  <b className="text-foreground">{data.marginPct.toFixed(1)}%</b>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <Lock className="size-3" /> hidden
                  </span>
                )}
                . Module 6 turns this into weekly owner briefings on WhatsApp.
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Metric({
  label, value, hint, delta, icon: Icon, tone, locked, className,
}: {
  label: string;
  value: string;
  hint?: string;
  delta?: number;
  icon: React.ElementType;
  tone: "brand" | "success" | "warning" | "danger";
  locked?: boolean;
  className?: string;
}) {
  const toneClass = {
    brand: "bg-brand/15 text-[#7a5300] dark:text-brand",
    success: "bg-success/12 text-success",
    warning: "bg-warning/12 text-warning",
    danger: "bg-destructive/12 text-destructive",
  }[tone];

  return (
    <div className={cn("hax-card p-3", className)}>
      <div className="flex items-start justify-between gap-1.5">
        <span className="text-[10px] font-bold uppercase leading-tight tracking-[0.08em] text-muted-foreground">
          {label}
        </span>
        <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", toneClass)}>
          <Icon className="size-3.5" />
        </span>
      </div>
      <div className="mt-2 truncate font-display text-[15px] font-bold leading-none tracking-tight tabular sm:text-[17px]">
        {value}
      </div>
      <div className="mt-1.5 flex items-center gap-1.5">
        {typeof delta === "number" && (
          <span className={cn("inline-flex items-center gap-0.5 text-[10px] font-bold tabular", delta >= 0 ? "text-success" : "text-destructive")}>
            {delta >= 0 ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}
            {Math.abs(delta).toFixed(0)}%
          </span>
        )}
        {hint && <span className="line-clamp-2 text-[10px] leading-tight text-muted-foreground">{hint}</span>}
      </div>
      {locked && <span className="sr-only">Hidden for this role</span>}
    </div>
  );
}

function InsightCard({
  icon: Icon, title, count, body, tone,
}: {
  icon: React.ElementType; title: string; count: number; body: string[]; tone: "warning" | "danger" | "info";
}) {
  const toneClass = {
    warning: "text-warning bg-warning/12",
    danger: "text-destructive bg-destructive/12",
    info: "text-info bg-info/12",
  }[tone];

  return (
    <div className="hax-card p-3">
      <div className="flex items-center gap-2">
        <span className={cn("flex size-7 items-center justify-center rounded-lg", toneClass)}>
          <Icon className="size-3.5" />
        </span>
        <span className="flex-1 text-[12px] font-bold">{title}</span>
        <span className="font-display text-[13px] font-bold tabular">{count}</span>
      </div>
      <ul className="mt-2 space-y-1">
        {body.length === 0 && <li className="text-[10.5px] text-muted-foreground">All clear.</li>}
        {body.map((line) => (
          <li key={line} className="line-clamp-1 text-[10.5px] leading-snug text-muted-foreground">
            · {line}
          </li>
        ))}
      </ul>
    </div>
  );
}
