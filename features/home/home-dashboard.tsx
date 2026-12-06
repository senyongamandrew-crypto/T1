"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle, Banknote, Boxes, ChevronRight, HandCoins, Package,
  ReceiptText, ScanLine, ShieldAlert, Smartphone, Sparkles, TrendingUp, Wallet,
} from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useHomeData } from "@/lib/hooks/use-home-data";
import { growthPercent } from "@/lib/analytics";
import { formatTime, ugx, ugxCompact } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { StatCard } from "@/components/shared/stat-card";
import { SparkBars } from "@/components/shared/sparkbars";
import { PaymentChip, SyncDot } from "@/components/shared/bits";
import { Section, PreviewBadge } from "@/components/shared/section";

export function HomeDashboard() {
  const { t, locale } = useI18n();
  const { business, branch, staff, role, can } = useSession();
  const data = useHomeData(branch?.id);

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? t("home.greeting.morning") : hour < 17 ? t("home.greeting.afternoon") : t("home.greeting.evening");

  const dateLabel = new Intl.DateTimeFormat(locale === "lg" ? "en-GB" : "en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  if (!data) return <HomeSkeleton />;

  const delta = growthPercent(data.today.total, data.yesterday.total);
  const momoTotal = data.received.mtn_momo + data.received.airtel_money;
  const profitLocked = !can("report.profit");

  return (
    <div className="space-y-3.5">
      {/* Greeting ------------------------------------------------------- */}
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            {dateLabel}
          </p>
          <h1 className="mt-0.5 truncate font-display text-[23px] font-bold leading-tight tracking-tight sm:text-[26px]">
            {greeting}, {staff?.full_name.split(" ")[0] ?? "Boss"}
          </h1>
        </div>
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full border bg-card px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground sm:inline-flex">
          <span className="size-1.5 rounded-full bg-brand" />
          {branch?.name}
        </span>
      </div>

      {/* Hero ----------------------------------------------------------- */}
      <div className="relative overflow-hidden rounded-2xl border border-background/10 bg-ink p-4 text-background shadow-raised">
        <div className="hax-grid absolute inset-0 opacity-[0.07]" aria-hidden />
        <div className="absolute -right-12 -top-12 size-40 rounded-full bg-brand/20 blur-2xl" aria-hidden />
        <div className="relative">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[0.18em] text-background/55">
                {t("home.todaySales")}
              </div>
              <div className="mt-1.5 font-display text-[32px] font-bold leading-none tracking-tight tabular sm:text-[38px]">
                {ugx(data.today.total)}
              </div>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full bg-background/10 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-background/80 backdrop-blur">
              <span className="size-1.5 animate-pulse rounded-full bg-brand" />
              live
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-bold tabular",
                delta >= 0 ? "bg-success/20 text-[#7ee2b8]" : "bg-destructive/20 text-[#ffb4a8]",
              )}
            >
              {delta >= 0 ? "▲" : "▼"} {Math.abs(delta).toFixed(0)}%
            </span>
            <span className="text-[11px] font-medium text-background/55">{t("home.vsYesterday")}</span>
            <span className="text-[11px] font-medium text-background/55">
              · {t("home.transactions", { count: data.today.count })}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-[1fr_auto] items-end gap-4">
            <SparkBars data={data.series} onDark height={52} showLabels={false} />
            <div className="hidden shrink-0 text-right sm:block">
              <div className="text-[10px] font-bold uppercase tracking-wide text-background/45">
                {t("home.weekTrend")}
              </div>
              <div className="font-display text-base font-bold tabular">
                {ugxCompact(data.series.reduce((s, d) => s + d.total, 0))}
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-center gap-4 border-t border-background/10 pt-2.5 text-[11px]">
            <span className="flex items-center gap-1.5 text-background/70">
              <Banknote className="size-3.5 text-brand" />
              {t("common.cash")}: <b className="font-bold tabular text-background">{ugxCompact(data.received.cash)}</b>
            </span>
            <span className="flex items-center gap-1.5 text-background/70">
              <Smartphone className="size-3.5 text-brand" />
              MoMo: <b className="font-bold tabular text-background">{ugxCompact(momoTotal)}</b>
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-1 text-background/50">
              <SyncDot status="pending" />
              {t("sync.pending", { count: data.pendingSales })}
            </span>
          </div>
        </div>
      </div>

      {/* KPI grid -------------------------------------------------------- */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatCard
          label={t("home.cashIn")}
          value={ugx(data.received.cash + momoTotal)}
          hint={`${data.today.count} ${t("common.items")}`}
          icon={Wallet}
          tone="success"
        />
        <StatCard
          label={t("home.outstandingCredit")}
          value={ugx(data.creditOutstanding)}
          hint={`${data.overdueCustomers} ${t("ledgers.overdue").toLowerCase()}`}
          icon={HandCoins}
          tone="warning"
        />
        <StatCard
          label={t("home.grossProfit")}
          value={profitLocked ? "•••" : ugx(data.today.grossProfit)}
          hint={profitLocked ? t("growth.hiddenForRole") : t("common.today")}
          icon={TrendingUp}
          tone="brand"
          locked={profitLocked}
        />
        <StatCard
          label={t("home.lowStock")}
          value={String(data.lowStock.length)}
          hint={
            data.outOfStock
              ? `${data.outOfStock} ${t("home.outOfStock").toLowerCase()}`
              : t("stock.reorder")
          }
          icon={Boxes}
          tone={data.lowStock.length ? "danger" : "default"}
        />
      </div>

      {/* Needs attention -------------------------------------------------- */}
      <div className="flex gap-2 overflow-x-auto pb-0.5 no-scrollbar">
        <AttentionChip
          href="/stock"
          icon={AlertTriangle}
          tone="warning"
          label={t("home.lowStock")}
          value={data.lowStock.length}
        />
        <AttentionChip
          href="/ledgers"
          icon={Smartphone}
          tone="info"
          label={t("home.unreconciled")}
          value={data.momoToReview}
        />
        <AttentionChip
          href="/ledgers"
          icon={ShieldAlert}
          tone="danger"
          label="EFRIS"
          value={data.efrisPending}
        />
        <AttentionChip
          href="/ledgers"
          icon={HandCoins}
          tone="warning"
          label={t("ledgers.overdue")}
          value={data.overdueCustomers}
        />
      </div>

      {/* Quick actions ---------------------------------------------------- */}
      <div className="hax-card p-3">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="font-display text-[13px] font-bold">{t("home.quickActions")}</h2>
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {t("common.comingSoon")}
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <QuickAction href="/sell" icon={ScanLine} label={t("sell.newSale")} sub={t("nav.sell.desc")} primary />
          <QuickAction href="/stock" icon={Package} label={t("stock.addProduct")} sub={t("nav.stock.desc")} />
          <QuickAction href="/ledgers" icon={HandCoins} label={t("ledgers.recordPayment")} sub={t("ledgers.kukopa")} />
          <QuickAction href="/ledgers" icon={Smartphone} label={t("momo.match")} sub={t("ledgers.momo")} />
        </div>
      </div>

      {/* Recent sales ------------------------------------------------------ */}
      <Section title={t("home.recentSales")} action={t("common.seeAll")} actionHref="/ledgers" padded={false}>
        <ul className="divide-y">
          {data.recent.map((sale) => (
            <li key={sale.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <ReceiptText className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[13px] font-bold leading-tight">{sale.receipt_no}</span>
                  <SyncDot status={sale.sync_status} />
                  {sale.status === "parked" && <Badge variant="muted">hold</Badge>}
                  {sale.status === "voided" && <Badge variant="danger">void</Badge>}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className="truncate">{sale.customer_name ?? sale.served_by_name}</span>
                  <span className="size-[3px] rounded-full bg-border" />
                  <span className="shrink-0 tabular">
                    {sale.item_count} {t("common.items")}
                  </span>
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[13px] font-bold tabular">{ugx(sale.total)}</div>
                <div className="mt-1 flex items-center justify-end gap-1.5">
                  <PaymentChip method={sale.primary_method} showLabel={false} />
                  <span className="tabular text-[10px] text-muted-foreground">{formatTime(sale.sale_at)}</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {/* Two column: branches + best sellers ------------------------------- */}
      <div className="grid gap-3.5 lg:grid-cols-2">
        <Section title={t("home.branchPerformance")} action={t("common.seeAll")} actionHref="/growth">
          <ul className="space-y-3">
            {data.branchPerformance.map((row, i) => {
              const max = Math.max(...data.branchPerformance.map((r) => r.total), 1);
              return (
                <li key={row.branch.id}>
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted font-display text-[10px] font-bold">
                        {i + 1}
                      </span>
                      <span className="truncate text-[12.5px] font-semibold">{row.branch.name}</span>
                      <span className="shrink-0 rounded bg-muted px-1 font-mono text-[9px] font-bold text-muted-foreground">
                        {row.branch.code}
                      </span>
                    </div>
                    <span className="shrink-0 text-[12.5px] font-bold tabular">{ugxCompact(row.total)}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn("h-full rounded-full", i === 0 ? "bg-brand" : "bg-foreground/25")}
                        style={{ width: `${(row.total / max) * 100}%` }}
                      />
                    </div>
                    <span className="w-16 shrink-0 text-right text-[10px] font-medium text-muted-foreground tabular">
                      {row.count} sales
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>

        <Section title={t("home.topSellers")} action={t("common.seeAll")} actionHref="/growth">
          <ul className="space-y-2">
            {data.bestSellers.length === 0 && (
              <li className="py-4 text-center text-xs text-muted-foreground">—</li>
            )}
            {data.bestSellers.map((p, i) => (
              <li key={p.name} className="flex items-center gap-2.5">
                <span
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-md text-[10px] font-bold",
                    i === 0 ? "bg-brand text-brand-foreground" : "bg-muted text-muted-foreground",
                  )}
                >
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold">{p.name}</span>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-bold text-muted-foreground tabular">
                  ×{p.qty}
                </span>
                <span className="w-16 shrink-0 text-right text-[12px] font-bold tabular">
                  {ugxCompact(p.revenue)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      </div>

      {/* Next module note --------------------------------------------------- */}
      <div className="rounded-xl border border-dashed bg-muted/30 p-3.5">
        <div className="flex items-start gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand/15 text-brand-foreground dark:text-brand">
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] font-bold">Step 1 delivered: the fitted shell</span>
              <PreviewBadge>preview data</PreviewBadge>
            </div>
            <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
              Navigation, theme system, language switch, offline queue and the full schema are live.
              Every number above is read from IndexedDB — the same tables that will sync to Postgres.
              Module 1 turns the <b>Sell</b> tab into a working till.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {["POS", "Inventory", "Kukopa", "MoMo", "EFRIS", "Escrow"].map((m) => (
                <span key={m} className="rounded border bg-card px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  {m}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AttentionChip({
  href, icon: Icon, label, value, tone,
}: {
  href: string;
  icon: React.ElementType;
  label: string;
  value: number;
  tone: "warning" | "danger" | "info";
}) {
  const toneClass = {
    warning: "border-warning/30 bg-warning/8 text-warning",
    danger: "border-destructive/30 bg-destructive/8 text-destructive",
    info: "border-info/30 bg-info/8 text-info",
  }[tone];

  return (
    <Link
      href={href}
      className={cn(
        "inline-flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-2 transition-transform active:scale-[0.98]",
        toneClass,
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="text-[11.5px] font-semibold">{label}</span>
      <span className="flex min-w-[18px] items-center justify-center rounded-full bg-current/15 px-1 py-0.5 text-[10px] font-bold tabular">
        {value}
      </span>
    </Link>
  );
}

function QuickAction({
  href, icon: Icon, label, sub, primary,
}: {
  href: string;
  icon: React.ElementType;
  label: string;
  sub: string;
  primary?: boolean;
}) {
  return (
    <Link
      href={href}
      className={cn(
        "group flex min-h-[64px] items-center gap-2.5 rounded-xl border px-2.5 py-2 transition-all",
        primary
          ? "border-brand bg-brand/12 hover:bg-brand/20"
          : "bg-card hover:border-foreground/20 hover:bg-muted/50",
      )}
    >
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg",
          primary ? "bg-brand text-brand-foreground" : "bg-muted text-foreground/70",
        )}
      >
        <Icon className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[12px] font-bold leading-tight">{label}</span>
        <span className="mt-0.5 block truncate text-[10px] leading-snug text-muted-foreground">{sub}</span>
      </span>
      <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

function HomeSkeleton() {
  return (
    <div className="space-y-3.5">
      <div className="space-y-2">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-7 w-56" />
      </div>
      <Skeleton className="h-[210px] w-full rounded-2xl" />
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[86px] rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-[120px] rounded-xl" />
      <Skeleton className="h-[260px] rounded-xl" />
    </div>
  );
}


