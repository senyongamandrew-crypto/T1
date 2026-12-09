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
      {/* Masthead --------------------------------------------------------- */}
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-[22px] font-bold leading-tight tracking-tight sm:text-[26px]">
            {greeting}, {staff?.full_name.split(" ")[0] ?? "Boss"}
          </h1>
          <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
            {dateLabel} · {branch?.name}
          </p>
        </div>
      </div>

      {/* Desk layout: on a wide screen the money sheet and the sales register
          sit side by side like two halves of a ledger; the day's jobs run down
          the right. On a phone everything stacks in the order it is used. */}
      <div className="grid gap-3.5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:items-start">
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
        className="lg:col-start-1 lg:row-start-1"
      />

      {/* 2. Quick actions -------------------------------------------------- */}
      <div className="lg:col-start-2 lg:row-start-1">
        <div className="mb-2 flex items-center justify-between px-0.5">
          <h2 className="hax-section-title">{t("dash.quickActions")}</h2>
          <span className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
            <SyncDot status="pending" />
            <span className="tabular">{t("sync.pending", { count: data.pendingSales })}</span>
          </span>
        </div>
        <QuickActions debtors={debtors} />
      </div>

      {/* 3. Shift / cash-up ------------------------------------------------ */}
      <div className="lg:col-start-2 lg:row-start-2">
        <ShiftWidget
          shift={data.openShift}
          math={data.openShiftMath}
          history={data.history}
          flagged={data.flaggedShifts}
        />
      </div>

      {/* 4. Alerts --------------------------------------------------------- */}
      <div className="lg:col-start-2 lg:row-start-3">
        <AlertsFeed alerts={data.alerts} />
      </div>

      {/* Latest sales ------------------------------------------------------ */}
      <Section
        title={t("dash.recentSales")}
        action={t("common.seeAll")}
        actionHref="/ledgers"
        padded={false}
        className="lg:col-start-1 lg:row-start-2 lg:row-span-2"
      >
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
      <Skeleton className="h-[232px] rounded-lg" />
      <div className="grid gap-3.5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <Skeleton className="h-[220px] rounded-lg lg:order-2" />
        <div className="space-y-3.5 lg:order-1">
          <div className="grid grid-cols-3 gap-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[64px] rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-[300px] rounded-lg" />
          <Skeleton className="h-[180px] rounded-lg" />
        </div>
      </div>
    </div>
  );
}
