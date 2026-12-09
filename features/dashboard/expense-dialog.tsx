"use client";

import * as React from "react";
import { ReceiptText } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { recordExpense } from "@/lib/db/mutations";
import { EXPENSE_CATEGORIES, type ExpenseCategory, type PaymentMethod } from "@/lib/domain";
import { useLabels } from "@/lib/i18n/labels";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const METHODS: PaymentMethod[] = ["cash", "mtn_momo", "airtel_money"];
const QUICK_AMOUNTS = [5_000, 10_000, 20_000, 50_000];

export function ExpenseDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const labels = useLabels();
  const { business, branch, staff, role } = useSession();

  const [amount, setAmount] = React.useState("");
  const [category, setCategory] = React.useState<ExpenseCategory>("transport");
  const [description, setDescription] = React.useState("");
  const [paidTo, setPaidTo] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod>("cash");
  const [saving, setSaving] = React.useState(false);

  const value = Number(amount.replace(/[^\d]/g, "")) || 0;
  const valid = value > 0 && description.trim().length >= 3 && Boolean(business && branch && staff);

  const reset = () => {
    setAmount("");
    setCategory("transport");
    setDescription("");
    setPaidTo("");
    setMethod("cash");
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || !business || !branch || !staff) return;
    setSaving(true);
    try {
      await recordExpense({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        category,
        description,
        amount: value,
        paid_to: paidTo || null,
        method,
      });
      toast.success(t("dash.saved"), {
        description: `${labels.expense(category)} · ${ugx(value)}`,
      });
      reset();
      onOpenChange(false);
    } catch (err) {
      toast.error(t("err.expense"), {
        description: platformErrorText(err, t) ?? (err instanceof Error ? err.message : undefined),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
              <ReceiptText className="size-4" />
            </span>
            {t("dash.expenseTitle")}
          </DialogTitle>
          <DialogDescription>{t("dash.expenseHint")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-3.5">
          <div>
            <Label htmlFor="exp-amount">{t("common.amount")}</Label>
            <div className="relative mt-1.5">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                UGX
              </span>
              <Input
                id="exp-amount"
                inputMode="numeric"
                autoComplete="off"
                placeholder="0"
                value={amount ? Number(value).toLocaleString("en-UG") : ""}
                onChange={(e) => setAmount(e.target.value)}
                className="h-12 pl-11 font-display text-lg font-bold tabular"
                autoFocus
              />
            </div>
            <div className="mt-1.5 flex gap-1.5">
              {QUICK_AMOUNTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setAmount(String(q))}
                  className="flex-1 rounded-md border bg-card py-1 text-[10.5px] font-bold text-muted-foreground transition-colors hover:bg-muted"
                >
                  {q / 1000}K
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <Label htmlFor="exp-category">{t("dash.category")}</Label>
              <select
                id="exp-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                className="mt-1.5 h-11 w-full rounded-lg border border-input bg-card px-2 text-[13px] font-medium focus-visible:border-foreground/40 focus-visible:outline-none"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {labels.expense(c)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="exp-paidto">
                {t("dash.paidTo")} <span className="font-normal text-muted-foreground">({t("common.optional")})</span>
              </Label>
              <Input
                id="exp-paidto"
                value={paidTo}
                onChange={(e) => setPaidTo(e.target.value)}
                placeholder="Boda rider"
                className="mt-1.5"
              />
            </div>
          </div>

          <div>
            <Label htmlFor="exp-desc">{t("dash.expenseDesc")}</Label>
            <Input
              id="exp-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Transport from Kikuubo to Nakawa"
              className="mt-1.5"
            />
          </div>

          <div>
            <Label>{t("common.method")}</Label>
            <div className="mt-1.5 grid grid-cols-3 gap-1.5">
              {METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMethod(m)}
                  className={cn(
                    "h-9 rounded-lg border-2 text-[11.5px] font-bold transition-colors",
                    method === m
                      ? "border-foreground/30 bg-foreground text-background"
                      : "border-input bg-card text-muted-foreground hover:bg-muted",
                  )}
                >
                  {labels.paymentShort(m)}
                </button>
              ))}
            </div>
            {method === "cash" && (
              <p className="mt-1.5 text-[10.5px] leading-snug text-muted-foreground">
                {t("exp.cashDrawerHint")}
              </p>
            )}
          </div>

          <DialogFooter className="gap-2 pt-1">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} className="flex-1">
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!valid || saving} className="flex-1">
              {saving ? t("common.loading") : t("common.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
