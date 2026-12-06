"use client";

import * as React from "react";
import {
  BadgeCheck, BookOpen, ChevronRight, HandCoins, Phone, Plus, Receipt,
  ShieldCheck, Smartphone, TrendingDown, TriangleAlert, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useLedgersData, type CustomerBalance, type LedgersData } from "@/lib/hooks/use-module-data";
import { daysUntil, formatDate, timeAgo, ugx, ugxCompact } from "@/lib/format";
import { EXPENSE_LABELS, type ExpenseCategory } from "@/lib/domain";
import { cn, initialsOf } from "@/lib/utils";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/shell/app-header";
import { PreviewBadge } from "@/components/shared/section";
import { MomoPanel } from "@/features/momo-reconcile/momo-panel";
import { TaxPanel } from "@/features/credit-tax/tax-panel";
import { EscrowPanel } from "@/features/escrow/escrow-panel";

export function LedgersPreview() {
  const { t } = useI18n();
  const { branch, requirePermission } = useSession();
  const data = useLedgersData(branch?.id);

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={t("ledgers.title")}
        subtitle={t("nav.ledgers.desc")}
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (requirePermission("expense.create")) toast.info("Expense sheet opens with Module 3");
            }}
          >
            <Plus />
            <span className="hidden sm:inline">{t("ledgers.newExpense")}</span>
          </Button>
        }
      />

      <PreviewBadge>Modules 3–5 · ledgers</PreviewBadge>

      {!data ? (
        <div className="space-y-3">
          <Skeleton className="h-11 w-full rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : (
        <Tabs defaultValue="kukopa" className="w-full">
          <div className="overflow-x-auto pb-1 no-scrollbar">
            <TabsList className="h-auto w-max gap-0.5 p-1">
              <TabTrigger value="kukopa" icon={HandCoins} label={t("ledgers.kukopa")} badge={data.overdueCount} />
              <TabTrigger value="expenses" icon={Receipt} label={t("ledgers.expenses")} />
              <TabTrigger value="momo" icon={Smartphone} label={t("ledgers.momo")} badge={data.momoUnmatched + data.momoNeedsReview} />
              <TabTrigger value="tax" icon={ShieldCheck} label={t("ledgers.tax")} badge={data.efrisPending} />
              <TabTrigger value="escrow" icon={BookOpen} label={t("ledgers.escrow")} badge={data.escrowHeld} />
            </TabsList>
          </div>

          <TabsContent value="kukopa">
            <KukopaPanel data={data} />
          </TabsContent>
          <TabsContent value="expenses">
            <ExpensesPanel data={data} />
          </TabsContent>
          <TabsContent value="momo">
            <MomoPanel data={data} />
          </TabsContent>
          <TabsContent value="tax">
            <TaxPanel data={data} />
          </TabsContent>
          <TabsContent value="escrow">
            <EscrowPanel data={data} />
          </TabsContent>
        </Tabs>
      )}

      <p className="px-1 text-[10.5px] leading-relaxed text-muted-foreground">
        Kukopa, expenses, MoMo and EFRIS read from this phone's IndexedDB and reconcile
        to the server when the network returns.
      </p>
    </div>
  );
}

function TabTrigger({
  value, icon: Icon, label, badge,
}: {
  value: string; icon: React.ElementType; label: string; badge?: number;
}) {
  return (
    <TabsTrigger value={value} className="gap-1.5 px-2.5">
      <Icon className="size-3.5" />
      <span>{label}</span>
      {typeof badge === "number" && badge > 0 && (
        <span className="rounded bg-destructive/15 px-1 text-[9px] font-bold text-destructive">{badge}</span>
      )}
    </TabsTrigger>
  );
}

/* -------------------------------------------------------------------------- */
/* Kukopa                                                                      */
/* -------------------------------------------------------------------------- */

function KukopaPanel({ data }: { data: LedgersData }) {
  const { t } = useI18n();
  const { requirePermission } = useSession();

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2.5">
        <div className="hax-card p-3">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
            <HandCoins className="size-3.5" /> {t("ledgers.owedToYou")}
          </div>
          <div className="mt-1.5 font-display text-[21px] font-bold leading-none tabular">
            {ugx(data.totalOwed)}
          </div>
          <div className="mt-1 text-[10.5px] text-muted-foreground">
            {data.customers.filter((c) => c.balance > 0).length} customers with a balance
          </div>
        </div>
        <div className="hax-card border-destructive/25 bg-destructive/5 p-3">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-destructive">
            <TriangleAlert className="size-3.5" /> {t("ledgers.overdue")}
          </div>
          <div className="mt-1.5 font-display text-[21px] font-bold leading-none tabular text-destructive">
            {ugx(data.overdueAmount)}
          </div>
          <div className="mt-1 text-[10.5px] text-muted-foreground">
            {data.overdueCount} customers past their due date
          </div>
        </div>
      </div>

      <div className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h3 className="font-display text-[13px] font-bold">{t("ledgers.customers")}</h3>
          <button
            type="button"
            onClick={() => {
              if (requirePermission("sale.create")) toast.info("Customer ledger opens with Module 3");
            }}
            className="inline-flex items-center gap-0.5 text-[11px] font-bold text-muted-foreground hover:text-foreground"
          >
            {t("ledgers.recordPayment")} <ChevronRight className="size-3" />
          </button>
        </header>
        <ul className="divide-y">
          {data.customers.slice(0, 6).map((row) => (
            <CustomerRow key={row.customer.id} row={row} t={t} />
          ))}
        </ul>
      </div>

      <div className="rounded-xl border border-dashed bg-muted/30 p-3 text-[11.5px] leading-relaxed text-muted-foreground">
        <b>Kukopa</b> is a running ledger, not a note. Every credit sale adds a signed entry; every
        repayment subtracts one. The balance is derived from the entries, so it can always be proven —
        even if the phone was offline for a week.
      </div>
    </div>
  );
}

function CustomerRow({
  row, t,
}: {
  row: CustomerBalance;
  t: (k: "ledgers.overdue" | "ledgers.noDebt" | "ledgers.trustScore") => string;
}) {
  const days = row.oldestDue ? daysUntil(row.oldestDue) : null;
  const overdueDays = days !== null && days < 0 ? Math.abs(days) : 0;
  const trust = row.customer.trust_score;

  return (
    <li className="flex items-center gap-2.5 px-3.5 py-2.5">
      <span
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-lg font-display text-[11px] font-bold",
          row.overdue ? "bg-destructive/12 text-destructive" : "bg-muted text-foreground/70",
        )}
      >
        {initialsOf(row.customer.name)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12.5px] font-semibold">{row.customer.name}</span>
          {trust >= 85 && <BadgeCheck className="size-3.5 shrink-0 text-success" />}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
          <Phone className="size-2.5 shrink-0" />
          <span className="tabular">{row.customer.phone}</span>
          <span className="size-[3px] rounded-full bg-border" />
          <span className="truncate">{row.customer.location}</span>
        </div>
        <div className="mt-1 flex items-center gap-1.5">
          <div className="h-1 w-16 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", trust >= 80 ? "bg-success" : trust >= 60 ? "bg-warning" : "bg-destructive")}
              style={{ width: `${trust}%` }}
            />
          </div>
          <span className="text-[9.5px] text-muted-foreground">
            {t("ledgers.trustScore")} {trust}
          </span>
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className={cn("text-[12.5px] font-bold tabular", row.overdue && "text-destructive")}>
          {row.balance > 0 ? ugx(row.balance) : "—"}
        </div>
        {row.balance > 0 ? (
          <Badge
            variant={
              row.balance > row.customer.credit_limit ? "danger" : row.overdue ? "warning" : "muted"
            }
            size="sm"
            className="mt-1"
          >
            {row.balance > row.customer.credit_limit
              ? "over limit"
              : row.overdue
                ? `${overdueDays}d ${t("ledgers.overdue").toLowerCase()}`
                : row.oldestDue
                  ? `${days}d`
                  : t("ledgers.noDebt")}
          </Badge>
        ) : (
          <div className="mt-1 text-[10px] text-muted-foreground">{timeAgo(row.lastActivity)}</div>
        )}
      </div>
    </li>
  );
}

/* -------------------------------------------------------------------------- */
/* Expenses                                                                    */
/* -------------------------------------------------------------------------- */

function ExpensesPanel({ data }: { data: LedgersData }) {
  const { t } = useI18n();
  const max = Math.max(...data.expenseByCategory.map((c) => c.total), 1);

  return (
    <div className="space-y-3">
      <div className="hax-card flex items-center justify-between gap-3 p-3.5">
        <div>
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
            <TrendingDown className="size-3.5" /> {t("ledgers.totalExpenses")} · 30d
          </div>
          <div className="mt-1.5 font-display text-[22px] font-bold leading-none tabular">
            {ugx(data.expenseTotal30d)}
          </div>
        </div>
        <span className="flex size-10 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
          <Wallet className="size-5" />
        </span>
      </div>

      <div className="hax-card p-3.5">
        <h3 className="mb-2.5 font-display text-[13px] font-bold">By category</h3>
        <ul className="space-y-2">
          {data.expenseByCategory.slice(0, 5).map((c) => (
            <li key={c.category}>
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <span className="truncate font-medium">
                  {EXPENSE_LABELS[c.category as ExpenseCategory] ?? c.category}
                </span>
                <span className="shrink-0 font-bold tabular">{ugxCompact(c.total)}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-brand" style={{ width: `${(c.total / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="hax-card overflow-hidden">
        <header className="border-b px-3.5 py-2.5">
          <h3 className="font-display text-[13px] font-bold">Recent expenses</h3>
        </header>
        <ul className="divide-y">
          {data.expenses.slice(0, 6).map((e) => (
            <li key={e.id} className="flex items-center gap-2.5 px-3.5 py-2.5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Receipt className="size-3.5 text-muted-foreground" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12px] font-semibold">{e.description}</div>
                <div className="text-[10px] text-muted-foreground">
                  {formatDate(e.spent_at)} · {EXPENSE_LABELS[e.category]} · {e.paid_to}
                </div>
              </div>
              <span className="shrink-0 text-[12px] font-bold tabular">−{ugx(e.amount)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
