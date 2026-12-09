"use client";

import * as React from "react";
import { Bell, HandCoins, Phone, Search, TriangleAlert, Users } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useSession } from "@/components/providers/session-provider";
import { prettyPhone, ugx, ugxCompact } from "@/lib/format";
import { cn, initialsOf } from "@/lib/utils";
import type { Debtor, Reliability } from "@/lib/ledgers/debtors";
import type { LedgersData } from "./use-ledgers-data";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { StatCard } from "@/components/shared/stat-card";
import { EmptyState } from "@/components/shared/bits";
import { ReminderDialog } from "./reminder-dialog";
import { RepaymentDialog } from "./repayment-dialog";

type Filter = "all" | "overdue" | "soon" | "watch";

const TONE: Record<Reliability, "success" | "info" | "warning" | "danger"> = {
  excellent: "success",
  good: "info",
  watch: "warning",
  risky: "danger",
};

export function KukopaTab({ data }: { data: LedgersData }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business } = useSession();
  const [filter, setFilter] = React.useState<Filter>("all");
  const [query, setQuery] = React.useState("");
  const [reminder, setReminder] = React.useState<Debtor | null>(null);
  const [repay, setRepay] = React.useState<Debtor | null>(null);

  const rows = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.debtors.filter((d) => {
      const matches =
        !q ||
        d.customer.name.toLowerCase().includes(q) ||
        d.customer.phone.includes(q);
      if (!matches) return false;
      if (filter === "overdue") return d.days_overdue > 0;
      if (filter === "soon") return d.days_overdue === 0 && d.utilisation >= 60;
      if (filter === "watch") return d.reliability === "watch" || d.reliability === "risky";
      return true;
    });
  }, [data.debtors, query, filter]);

  const reliabilityLabel = (value: Reliability) =>
    ({
      excellent: t("led.reliabilityExcellent"),
      good: t("led.reliabilityGood"),
      watch: t("led.reliabilityWatch"),
      risky: t("led.reliabilityRisky"),
    })[value];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3">
        <StatCard
          label={t("led.owedNow")}
          value={ugx(data.debt.total)}
          hint={t("led.debtorCount", { count: data.debt.count })}
          icon={HandCoins}
          tone="brand"
        />
        <StatCard
          label={t("led.overdueNow")}
          value={ugx(data.debt.overdue)}
          hint={`${t("led.overdueCount", { count: data.debt.overdueCount })} · ${t("led.oldest", { days: data.debt.oldestDays })}`}
          icon={TriangleAlert}
          tone={data.debt.overdue > 0 ? "danger" : "success"}
        />
        <StatCard
          label={t("led.collected", {})}
          value={ugxCompact(data.collectedThisMonth)}
          hint={t("led.thisMonth", {})}
          icon={Users}
          tone="success"
          className="col-span-2 lg:col-span-1"
        />
      </div>

      {/* Credit belongs to the customer, not the counter: the totals above are
          the whole business, so say so instead of letting a branch switch look
          like a bug. */}
      <p className="px-0.5 text-[10.5px] leading-snug text-muted-foreground">{t("led.scopeNote")}</p>

      <div className="hax-card overflow-hidden">
        <div className="space-y-2 border-b p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("led.searchDebtors")}
              className="pl-9"
              inputMode="search"
            />
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {(
              [
                ["all", t("led.all")],
                ["overdue", t("led.overdueFilter")],
                ["soon", t("led.dueSoon")],
                ["watch", t("led.reliabilityWatch")],
              ] as [Filter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                aria-pressed={filter === key}
                className={cn(
                  "h-8 shrink-0 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
                  filter === key
                    ? "border-foreground bg-foreground text-background"
                    : "bg-card text-muted-foreground hover:border-foreground/25",
                )}
              >
                {label}
              </button>
            ))}
            <span className="ml-auto shrink-0 text-[10.5px] text-muted-foreground">
              {rows.length} {t("common.items")}
            </span>
          </div>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon={HandCoins}
            title={t("led.noDebtors")}
            description={t("led.noDebtorsHint")}
            className="m-3"
          />
        ) : (
          <ul className="divide-y">
            {rows.map((debtor) => (
              <li key={debtor.customer.id} className="px-3 py-2.5">
                <div className="flex items-start gap-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-bold">
                    {initialsOf(debtor.customer.name)}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-semibold leading-tight">
                        {debtor.customer.name}
                      </span>
                      <Badge variant={TONE[debtor.reliability]} size="sm">
                        {reliabilityLabel(debtor.reliability)}
                      </Badge>
                      {debtor.days_overdue > 0 && (
                        <Badge variant="danger" size="sm">
                          {t("led.daysLate", { days: debtor.days_overdue })}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">
                      {prettyPhone(debtor.customer.phone)} ·{" "}
                      {debtor.oldest_due
                        ? `${t("common.due")} ${fmt.date(debtor.oldest_due)}`
                        : t("led.noDueDate")}{" "}
                      · {t("led.used", { pct: Math.round(debtor.utilisation) })}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="text-[13.5px] font-bold tabular">{ugx(debtor.balance)}</p>
                    <p className="text-[9.5px] text-muted-foreground">
                      {t("led.limit", { amount: ugxCompact(debtor.customer.credit_limit) })}
                    </p>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-1.5 pl-11">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setReminder(debtor)}
                    className="h-9 gap-1 px-2.5 text-[11.5px]"
                  >
                    <Bell className="size-3.5" />
                    {t("led.remind")}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setRepay(debtor)}
                    className="h-9 gap-1 px-2.5 text-[11.5px]"
                  >
                    <HandCoins className="size-3.5" />
                    {t("led.repay")}
                  </Button>
                  <a
                    href={`tel:${debtor.customer.phone}`}
                    aria-label={debtor.customer.phone}
                    className="ml-auto flex size-9 items-center justify-center rounded-lg border bg-card text-muted-foreground hover:text-foreground"
                  >
                    <Phone className="size-3.5" />
                  </a>
                  <span className="text-[9.5px] text-muted-foreground">
                    {fmt.ago(debtor.last_activity)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <ReminderDialog
        debtor={reminder}
        open={!!reminder}
        onOpenChange={(open) => !open && setReminder(null)}
        momoPhone={prettyPhone(business?.settings.collection?.number ?? business?.phone ?? "")}
      />
      <RepaymentDialog
        debtor={repay}
        open={!!repay}
        onOpenChange={(open) => !open && setRepay(null)}
      />
    </div>
  );
}
