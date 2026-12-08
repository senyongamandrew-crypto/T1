"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ReceiptText } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useDashboardData } from "@/lib/hooks/use-dashboard-data";
import { growthPercent } from "@/lib/analytics";
import { ugx } from "@/lib/format";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Section } from "@/components/shared/section";
import { PaymentChip, SyncDot } from "@/components/shared/bits";
import { CashflowCards } from "./cashflow-cards";
import { QuickActions } from "./quick-actions";
import { ShiftWidget } from "./shift-widget";
import { AlertsFeed } from "./alerts-feed";

export function DashboardScreen() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, can, ready } = useSession();
  const data = useDashboardData(business?.id, branch?.id);
  const router = useRouter();

  // The dashboard is an owner/manager surface. A cashier's shift starts at the
  // till, so that is where /home sends them.
  React.useEffect(() => {
    if (ready && !can("report.view")) router.replace("/sell");
  }, [ready, can, router]);

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? t("home.greeting.morning") : hour < 17 ? t("home.greeting.afternoon") : t("home.greeting.evening");

  const dateLabel = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  if (!data) return <DashboardSkeleton />;

  const delta = growthPercent(data.today.total, data.yesterday.total);
  const profitLocked = !can("report.profit");
  const debtors = data.customerBalances.map((c) => ({
    customer: c.customer,
    balance: c.balance,
    overdue: c.overdue,
  }));

  return (
    <div className="space-y-3.5">
      {/* Greeting --------------------------------------------------------- */}
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{dateLabel}</p>
          <h1 className="mt-0.5 truncate font-display text-[23px] font-bold leading-tight tracking-tight sm:text-[26px]">
            {greeting}, {staff?.full_name.split(" ")[0] ?? "Boss"}
          </h1>
        </div>
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full border bg-card px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground sm:inline-flex">
          <span className="size-1.5 rounded-full bg-brand" />
          {branch?.name}
        </span>
      </div>

      {/* 1. Cashflow ------------------------------------------------------ */}
      <CashflowCards
        total={data.today.total}
        count={data.today.count}
        delta={delta}
        profit={data.today.grossProfit}
        profitLocked={profitLocked}
        cashInDrawer={data.cashInDrawer}
        mtn={data.received.mtn_momo}
        airtel={data.received.airtel_money}
        creditIssued={data.creditIssuedToday}
        debtors={data.customerBalances.filter((c) => c.overdue > 0).length}
        series={data.series}
      />

      {/* 2. Quick actions -------------------------------------------------- */}
      <div>
        <div className="mb-1.5 flex items-center justify-between px-0.5">
          <h2 className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
            {t("dash.quickActions")}
          </h2>
          <span className="flex items-center gap-1 text-[9.5px] font-semibold text-muted-foreground">
            <SyncDot status="pending" />
            {t("sync.pending", { count: data.pendingSales })}
          </span>
        </div>
        <QuickActions debtors={debtors} />
      </div>

      {/* 3. Shift / cash-up ------------------------------------------------ */}
      <ShiftWidget
        shift={data.openShift}
        math={data.openShiftMath}
        history={data.history}
        flagged={data.flaggedShifts}
      />

      {/* 4. Alerts --------------------------------------------------------- */}
      <AlertsFeed alerts={data.alerts} />

      {/* Latest sales ------------------------------------------------------ */}
      <Section title={t("dash.recentSales")} action={t("common.seeAll")} actionHref="/ledgers" padded={false}>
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
                  <span className="tabular text-[10px] text-muted-foreground">{fmt.time(sale.sale_at)}</span>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <div className="space-y-3.5">
      <div className="space-y-2">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-7 w-56" />
      </div>
      <Skeleton className="h-[118px] rounded-xl" />
      <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[78px] rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-[62px] rounded-xl" />
      <div className="grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[82px] rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-[300px] rounded-xl" />
      <Skeleton className="h-[180px] rounded-xl" />
    </div>
  );
}
