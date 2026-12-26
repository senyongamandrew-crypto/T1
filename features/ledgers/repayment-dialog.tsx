"use client";

/**
 * Recording an ebanja repayment at the counter.
 *
 * Partial payments are the normal case in Kikuubo — a customer pays what she
 * has and keeps the relationship alive — so the sheet is built around them:
 * chips for half and full, and a clear line about where the balance lands.
 */

import * as React from "react";
import { HandCoins } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { recordCreditPayment } from "@/lib/db/mutations";
import type { Debtor } from "@/lib/ledgers/debtors";
import type { PaymentMethod } from "@/lib/domain";
import { useLabels } from "@/lib/i18n/labels";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const METHODS: PaymentMethod[] = ["cash", "mtn_momo", "airtel_money"];

export function RepaymentDialog({
  debtor,
  open,
  onOpenChange,
}: {
  debtor: Debtor | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const labels = useLabels();
  const { business, branch, staff, role, requirePermission } = useSession();
  const [amount, setAmount] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod>("cash");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open || !debtor) return;
    setAmount(String(debtor.balance));
    setMethod("cash");
    setNote("");
    setBusy(false);
  }, [open, debtor]);

  const value = Math.max(0, Math.round(Number(amount) || 0));
  const remaining = debtor ? Math.max(0, debtor.balance - value) : 0;
  const overpaid = debtor ? Math.max(0, value - debtor.balance) : 0;

  const submit = async () => {
    if (!debtor || !business || !branch || !staff) return;
    if (!requirePermission("credit.give")) return;
    if (value <= 0) {
      toast.error(t("led.amount"));
      return;
    }
    setBusy(true);
    try {
      const result = await recordCreditPayment({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        customer: debtor.customer,
        amount: value,
        method,
        note: note || undefined,
      });
      toast.success(
        result.balance_after > 0
          ? t("led.repayDone", { name: debtor.customer.name, amount: ugx(result.balance_after) })
          : t("led.repayCleared", { name: debtor.customer.name }),
        { description: `${ugx(value)} · ${labels.payment(method)}` },
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(platformErrorText(err, t) ?? (err instanceof Error ? err.message : t("err.repayment")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HandCoins className="size-4" />
            {t("led.repayTitle")}
          </DialogTitle>
          <DialogDescription>{t("led.repayDesc")}</DialogDescription>
        </DialogHeader>

        {debtor && (
          <>
            <div className="rounded-lg bg-muted/60 px-3 py-2">
              <div className="flex items-baseline justify-between">
                <span className="truncate text-[13px] font-bold">{debtor.customer.name}</span>
                <span className="text-[13px] font-bold tabular">{ugx(debtor.balance)}</span>
              </div>
              <p className="text-[10.5px] text-muted-foreground">
                {debtor.days_overdue > 0
                  ? t("led.daysLate", { days: debtor.days_overdue })
                  : t("led.dueToday")}{" "}
                · {t("led.limit", { amount: ugxPlain(debtor.customer.credit_limit) })}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="repay-amount">{t("led.amount")}</Label>
              <NumericInput
                id="repay-amount"
                value={amount === "" ? null : Number(amount)}
                min={1}
                emptyFallback={1}
                onValueChange={(next) => setAmount(next == null ? "" : String(next))}
                align="center"
                className="h-12 font-display text-[19px] font-bold"
              />
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setAmount(String(Math.round(debtor.balance / 2)))}
                  className="h-9 flex-1 rounded-lg border bg-card text-[11.5px] font-semibold"
                >
                  {t("led.half")}
                </button>
                <button
                  type="button"
                  onClick={() => setAmount(String(debtor.balance))}
                  className="h-9 flex-1 rounded-lg border bg-card text-[11.5px] font-semibold"
                >
                  {t("led.full")} · {ugxPlain(debtor.balance)}
                </button>
              </div>
            </div>

            <div>
              <Label className="mb-1 block">{t("led.method")}</Label>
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
            </div>

            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("led.note")}
              className="h-10 text-[12px]"
            />

            <div className="rounded-lg border px-3 py-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-muted-foreground">{t("led.outstanding", { amount: "" }).trim()}</span>
                <span className="font-bold tabular">{ugx(remaining)}</span>
              </div>
              {overpaid > 0 && (
                <p className="mt-1 text-[10.5px] font-semibold text-warning">
                  {t("led.overLimit")} ({ugxPlain(overpaid)})
                </p>
              )}
            </div>

            <div className="flex gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)} className="flex-1">
                {t("common.cancel")}
              </Button>
              <Button onClick={submit} disabled={busy || value <= 0} className="flex-1 gap-1.5">
                <HandCoins className="size-4" />
                {t("led.repay")}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
