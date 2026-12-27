"use client";

/**
 * Expenses — the smallest screen in the app and the one that decides whether a
 * shop survives. Six categories, six taps, and the money leaves the rail the
 * owner actually paid from, so the shift cash-up still balances.
 */

import * as React from "react";
import {
  Bike, Fuel, Lightbulb, Package, Plus, Receipt, Sparkles, Users, Zap,
} from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxCompact, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { type ExpenseCategory, type PaymentMethod } from "@/lib/domain";
import { useLabels } from "@/lib/i18n/labels";
import { recordExpense } from "@/lib/db/mutations";
import type { LedgersData } from "./use-ledgers-data";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { StatCard } from "@/components/shared/stat-card";
import { ProfitPanel } from "@/components/shared/profit-panel";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** The six the brief names, mapped onto the schema's categories. */
const QUICK: { category: ExpenseCategory; icon: React.ElementType; en: string; lg: string }[] = [
  { category: "rent", icon: Receipt, en: "Rent", lg: "Kyapa" },
  { category: "transport", icon: Bike, en: "Transport / Boda", lg: "Entambula / Boda" },
  { category: "utilities", icon: Zap, en: "Electricity / Yaka", lg: "Amasannyalaze / Yaka" },
  { category: "airtime_data", icon: Lightbulb, en: "Airtime / Data", lg: "Airtime / Data" },
  { category: "salaries", icon: Users, en: "Staff wages", lg: "Empeera z'abakozi" },
  { category: "stock_purchase", icon: Package, en: "Kitchen / market purchase", lg: "Okugula ebya ffumbiro" },
];

const METHODS: PaymentMethod[] = ["cash", "mtn_momo", "airtel_money"];

const TONE: Record<ExpenseCategory, string> = {
  rent: "bg-info/12 text-info",
  transport: "bg-warning/12 text-warning",
  utilities: "bg-brand-soft text-brand-ink",
  airtime_data: "bg-mtn/20 text-[#6b4e00] dark:text-mtn",
  salaries: "bg-success/12 text-success",
  stock_purchase: "bg-destructive/10 text-destructive",
  licensing: "bg-muted text-muted-foreground",
  tax: "bg-muted text-muted-foreground",
  security: "bg-muted text-muted-foreground",
  // Testers and samples: cost recorded, no cash moved.
  marketing: "bg-muted text-muted-foreground",
  other: "bg-muted text-muted-foreground",
};

export function ExpensesTab({ data }: { data: LedgersData }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const labels = useLabels();
  const [open, setOpen] = React.useState(false);
  const [category, setCategory] = React.useState<ExpenseCategory>("transport");

  const openFor = (next: ExpenseCategory) => {
    setCategory(next);
    setOpen(true);
  };

  const max = Math.max(1, ...data.expenseByCategory.map((c) => c.total));

  return (
    <div className="space-y-3">
      {/* What the front door took and what the back door spent, before the
          owner starts typing another receipt. */}
      <ProfitPanel pnl={data.pnl} />

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3">
        <StatCard
          label={t("led.expMonth")}
          value={ugx(data.expenseMonth)}
          hint={t("led.expCount", { count: data.expenses.length })}
          icon={Receipt}
          tone="danger"
        />
        <StatCard
          label={t("common.today")}
          value={ugx(data.expenseToday)}
          hint={t("led.expByCategory")}
          icon={Sparkles}
          tone="warning"
        />
        <StatCard
          label={t("led.collected")}
          value={ugxCompact(data.collectedThisMonth)}
          hint={t("led.thisMonth")}
          icon={Users}
          tone="success"
          className="col-span-2 lg:col-span-1"
        />
      </div>

      <div className="hax-card p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-display text-[13px] font-bold">{t("led.expQuick")}</h3>
          <Button size="sm" variant="outline" onClick={() => openFor("other")} className="h-8 gap-1 text-[11px]">
            <Plus className="size-3" />
            {t("led.expSave")}
          </Button>
        </div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {QUICK.map(({ category: cat, icon: Icon, en, lg }) => (
            <button
              key={cat}
              type="button"
              onClick={() => openFor(cat)}
              className="flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-lg border bg-card px-1 py-2 transition-colors hover:border-foreground/25 hover:bg-muted/50"
            >
              <span className={cn("flex size-8 items-center justify-center rounded-lg", TONE[cat])}>
                <Icon className="size-4" />
              </span>
              <span className="text-center text-[10px] font-semibold leading-tight">{lg}</span>
              <span className="text-center text-[8.5px] uppercase tracking-wide text-muted-foreground">{en}</span>
            </button>
          ))}
        </div>
      </div>

      {data.expenseByCategory.length > 0 && (
        <div className="hax-card p-3">
          <h3 className="mb-2 font-display text-[13px] font-bold">{t("led.expByCategory")}</h3>
          <ul className="space-y-1.5">
            {data.expenseByCategory.map(({ category: cat, total }) => (
              <li key={cat} className="flex items-center gap-2">
                <span className="w-[92px] shrink-0 truncate text-[10.5px] font-semibold">
                  {labels.expense(cat)}
                </span>
                <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-destructive/70"
                    style={{ width: `${Math.max(4, (total / max) * 100)}%` }}
                  />
                </span>
                <span className="w-16 shrink-0 text-right text-[10.5px] font-bold tabular">
                  {ugxPlain(total)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h3 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Receipt className="size-4 text-muted-foreground" />
            {t("led.expensesTab")}
          </h3>
          <span className="text-[10.5px] font-semibold text-muted-foreground">
            {ugx(data.expenseMonth)}
          </span>
        </header>

        {data.expenses.length === 0 ? (
          <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">{t("led.expNone")}</p>
        ) : (
          <ul className="divide-y">
            {data.expenses.slice(0, 20).map((expense) => (
              <li key={expense.id} className="flex items-center gap-2.5 px-3 py-2">
                <span
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-lg",
                    TONE[expense.category] ?? "bg-muted text-muted-foreground",
                  )}
                >
                  <Receipt className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px] font-semibold">{expense.description}</p>
                  <p className="text-[9.5px] text-muted-foreground">
                    {fmt.date(expense.spent_at)} · {fmt.time(expense.spent_at)} ·{" "}
                    {labels.expense(expense.category)}
                    {expense.paid_to ? ` · ${expense.paid_to}` : ""}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-[12px] font-bold tabular">{ugxPlain(expense.amount)}</p>
                  <Badge variant="muted" size="sm">
                    {labels.paymentShort(expense.payment_method)}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Core deposits — money held for old parts, and the part of it the shop
          was allowed to keep once the window closed. Income, not a new payment. */}
      {data.cores.kept.length > 0 || data.cores.openCount > 0 ? (
        <div className="hax-card overflow-hidden">
          <header className="flex items-center justify-between border-b px-3.5 py-2.5">
            <h3 className="font-display text-[13px] font-bold">{t("core.incomeTitle")}</h3>
            <span className="text-[10.5px] font-semibold tabular text-success">
              {ugxPlain(data.cores.forfeitedMonth)} {t("core.thisMonth")}
            </span>
          </header>
          <div className="grid grid-cols-2 gap-2 px-3.5 py-2.5 text-[10.5px]">
            <div>
              <p className="text-muted-foreground">{t("core.metricHeld")}</p>
              <p className="text-[13px] font-bold tabular">{ugx(data.cores.heldUgx)}</p>
              <p className="text-[9.5px] text-muted-foreground">
                {t("core.unitsOutCount", { count: data.cores.unitsOut })}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">{t("core.incomeAll")}</p>
              <p className="text-[13px] font-bold tabular">{ugx(data.cores.forfeitedAll)}</p>
              <p className="text-[9.5px] text-muted-foreground">{t("core.incomeHint")}</p>
            </div>
          </div>
          {data.cores.kept.length === 0 ? (
            <p className="border-t px-3.5 py-3 text-center text-[11.5px] text-muted-foreground">
              {t("core.incomeEmpty")}
            </p>
          ) : (
            <ul className="divide-y border-t">
              {data.cores.kept.slice(0, 5).map((row) => (
                <li key={row.id} className="flex items-center gap-2.5 px-3.5 py-2">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-success/12 text-success">
                    <Package className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12px] font-semibold">{row.core_part_name}</p>
                    <p className="text-[9.5px] text-muted-foreground">
                      {row.customer_name ?? t("core.walkIn")}
                      {row.receipt_no ? ` · ${row.receipt_no}` : ""}
                      {row.approved_by_name ? ` · ${row.approved_by_name}` : ""}
                    </p>
                  </div>
                  <p className="shrink-0 text-[12px] font-bold tabular text-success">
                    +{ugxPlain(row.forfeited_ugx ?? 0)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <ExpenseDialog
        open={open}
        onOpenChange={setOpen}
        category={category}
        onCategory={setCategory}
      />
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function ExpenseDialog({
  open,
  onOpenChange,
  category,
  onCategory,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: ExpenseCategory;
  onCategory: (category: ExpenseCategory) => void;
}) {
  const { t } = useI18n();
  const labels = useLabels();
  const { business, branch, staff, role, requirePermission } = useSession();
  const [amount, setAmount] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [paidTo, setPaidTo] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod>("cash");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setAmount("");
    setDescription("");
    setPaidTo("");
    setMethod("cash");
    setBusy(false);
  }, [open]);

  const value = Math.max(0, Math.round(Number(amount) || 0));

  const submit = async () => {
    if (!business || !branch || !staff) return;
    if (!requirePermission("expense.create")) return;
    if (value <= 0) {
      toast.error(t("led.expAmount"));
      return;
    }
    setBusy(true);
    try {
      await recordExpense({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        category,
        description: description.trim() || labels.expense(category),
        amount: value,
        paid_to: paidTo || null,
        method,
      });
      toast.success(
        t("led.expSaved", { amount: ugx(value), category: labels.expense(category) }),
        { description: labels.payment(method) },
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(platformErrorText(err, t) ?? (err instanceof Error ? err.message : t("err.expense")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Receipt className="size-4" />
            {t("led.expTitle")}
          </DialogTitle>
          <DialogDescription>{t("led.expensesTabDesc")}</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-1.5">
          {QUICK.map(({ category: cat, icon: Icon, lg }) => (
            <button
              key={cat}
              type="button"
              onClick={() => onCategory(cat)}
              aria-pressed={category === cat}
              className={cn(
                "flex min-h-[62px] flex-col items-center justify-center gap-1 rounded-lg border px-1 py-1.5 transition-colors",
                category === cat ? "border-foreground bg-foreground text-background" : "bg-card",
              )}
            >
              <Icon className="size-4" />
              <span className="text-center text-[9.5px] font-semibold leading-tight">{lg}</span>
            </button>
          ))}
        </div>

        <div className="space-y-2">
          <NumericInput
            value={amount === "" ? null : Number(amount)}
            min={1}
            emptyFallback={1}
            onValueChange={(next) => setAmount(next == null ? "" : String(next))}
            placeholder={t("led.expAmount")}
            align="center"
            className="h-12 font-display text-[19px] font-bold"
          />
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("led.expDescPlaceholder")}
            className="h-10 text-[12px]"
          />
          <Input
            value={paidTo}
            onChange={(e) => setPaidTo(e.target.value)}
            placeholder={t("led.expPaidTo")}
            className="h-10 text-[12px]"
          />
        </div>

        <div>
          <p className="mb-1 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("led.expRail")}
          </p>
          <div className="flex gap-1.5">
            {METHODS.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMethod(m)}
                aria-pressed={method === m}
                className={cn(
                  "h-10 flex-1 rounded-lg border text-[11.5px] font-bold",
                  method === m ? "border-foreground bg-foreground text-background" : "bg-card",
                )}
              >
                {labels.paymentShort(m)}
              </button>
            ))}
          </div>
          <p className="mt-1 text-[10px] text-muted-foreground">
            {method === "cash" ? <Fuel className="mr-1 inline size-3" /> : null}
            {labels.rail(method)}
          </p>
        </div>

        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="flex-1">
            {t("common.cancel")}
          </Button>
          <Button onClick={submit} disabled={busy || value <= 0} className="flex-1 gap-1.5">
            <Receipt className="size-4" />
            {t("led.expSave")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
