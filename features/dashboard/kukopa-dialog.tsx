"use client";

import * as React from "react";
import { HandCoins } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { recordCreditPayment } from "@/lib/db/mutations";
import type { PaymentMethod } from "@/lib/domain";
import { useLabels } from "@/lib/i18n/labels";
import { prettyPhone, ugx } from "@/lib/format";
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
import type { Customer } from "@/types/domain";

const METHODS: PaymentMethod[] = ["cash", "mtn_momo", "airtel_money"];

export type DebtorRow = { customer: Customer; balance: number; overdue: number };

export function KukopaDialog({
  open,
  onOpenChange,
  debtors,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  debtors: DebtorRow[];
}) {
  const { t } = useI18n();
  const labels = useLabels();
  const { business, branch, staff, role } = useSession();

  const [customerId, setCustomerId] = React.useState<string>("");
  const [amount, setAmount] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod>("cash");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const selected = debtors.find((d) => d.customer.id === customerId) ?? null;
  const value = Number(amount.replace(/[^\d]/g, "")) || 0;
  const overpaid = selected ? Math.max(0, value - selected.balance) : 0;
  const valid = Boolean(selected && value > 0 && business && branch && staff);

  // Default to the largest debtor so the common case is one tap away.
  React.useEffect(() => {
    if (open && !customerId && debtors.length) {
      setCustomerId(debtors[0].customer.id);
      setAmount(String(debtors[0].balance));
    }
  }, [open, customerId, debtors]);

  const reset = () => {
    setCustomerId("");
    setAmount("");
    setNote("");
    setMethod("cash");
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || !selected || !business || !branch || !staff) return;
    setSaving(true);
    try {
      const result = await recordCreditPayment({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        customer: selected.customer,
        amount: value,
        method,
        note,
      });
      toast.success(t("dash.ebanjaSaved", { amount: ugx(result.balance_after) }), {
        description: `${selected.customer.name} · ${ugx(value)} ${labels.paymentShort(method)}`,
      });
      reset();
      onOpenChange(false);
    } catch (err) {
      toast.error(t("err.repayment"), {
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
            <span className="flex size-7 items-center justify-center rounded-lg bg-info/15 text-info">
              <HandCoins className="size-4" />
            </span>
            {t("dash.ebanjaTitle")}
          </DialogTitle>
          <DialogDescription>{t("dash.ebanjaHint")}</DialogDescription>
        </DialogHeader>

        {debtors.length === 0 ? (
          <p className="rounded-lg border border-dashed p-4 text-center text-[12.5px] text-muted-foreground">
            {t("dash.noDebtors")}
          </p>
        ) : (
          <form onSubmit={submit} className="space-y-3.5">
            <div>
              <Label htmlFor="kuk-customer">{t("dash.chooseCustomer")}</Label>
              <select
                id="kuk-customer"
                value={customerId}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  const next = debtors.find((d) => d.customer.id === e.target.value);
                  setAmount(next ? String(next.balance) : "");
                }}
                className="mt-1.5 h-11 w-full rounded-lg border border-input bg-card px-2 text-[13px] font-medium focus-visible:border-foreground/40 focus-visible:outline-none"
              >
                {debtors.map((d) => (
                  <option key={d.customer.id} value={d.customer.id}>
                    {d.customer.name} — {ugx(d.balance)}
                  </option>
                ))}
              </select>
              {selected && (
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {prettyPhone(selected.customer.phone)} ·{" "}
                  {t("dash.owes", { amount: ugx(selected.balance) })}
                  {selected.overdue > 0 && (
                    <span className="ml-1 font-semibold text-destructive">
                      · {ugx(selected.overdue)} overdue
                    </span>
                  )}
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <Label htmlFor="kuk-amount">{t("dash.repayment")}</Label>
                {selected && (
                  <button
                    type="button"
                    onClick={() => setAmount(String(selected.balance))}
                    className="text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground hover:text-foreground"
                  >
                    Full · {ugx(selected.balance)}
                  </button>
                )}
              </div>
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                  UGX
                </span>
                <Input
                  id="kuk-amount"
                  inputMode="numeric"
                  placeholder="0"
                  value={amount ? Number(value).toLocaleString("en-UG") : ""}
                  onChange={(e) => setAmount(e.target.value)}
                  className="h-12 pl-11 font-display text-lg font-bold tabular"
                />
              </div>
              {overpaid > 0 && (
                <p className="mt-1.5 text-[10.5px] leading-snug text-warning">
                  {t("dash.moreThanOwed")} (+{ugx(overpaid)})
                </p>
              )}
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
            </div>

            <div>
              <Label htmlFor="kuk-note">
                {t("common.notes")} <span className="font-normal text-muted-foreground">({t("common.optional")})</span>
              </Label>
              <Input
                id="kuk-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Paid at the shop"
                className="mt-1.5"
              />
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
        )}
      </DialogContent>
    </Dialog>
  );
}
