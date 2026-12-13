"use client";

/**
 * The supplier tab: what the shop owes, and when it is due.
 *
 * This is the mirror of ebanja. There, a customer owes the shop; here, the shop
 * owes a supplier — and the two get confused constantly in a paper book. So the
 * screen answers three questions and nothing else:
 *
 *   · **How much, to whom?** One line per invoice, balance not total, because a
 *     half-paid invoice is still a debt and showing the total hides that.
 *   · **When?** Days until due, in the same warning language as the debtors list:
 *     overdue is red, due this week is amber, "no date" means pay on demand.
 *   · **Pay it.** Cash, a wallet, or the bank slip the owner already sent. A part
 *     payment is the normal case, not an exception.
 *
 * Everything is offline: the payment is written to IndexedDB, audited, and queued
 * like every other money movement.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Building2, Loader2, Truck } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import { PayablesError, openInvoices, recordSupplierPayment, totalOwed } from "@/lib/db/purchasing";
import { daysUntilDue } from "@/lib/inventory/landed";
import type { PaymentMethod } from "@/lib/domain";
import { PAYMENT_SHORT_KEY } from "@/lib/domain";
import type { SupplierInvoice } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";

/** Rails a shop pays a supplier with — the tab itself is not one of them. */
const PAY_RAILS: PaymentMethod[] = ["cash", "mtn_momo", "airtel_money", "bank_transfer"];

export function SupplierTab() {
  const { t } = useI18n();
  const { business, branch, staff, role, can, requirePermission } = useSession();

  const invoices = useLiveQuery(
    () => (branch ? openInvoices(branch.id) : Promise.resolve([])),
    [branch?.id],
  );
  const owed = useLiveQuery(
    () => (business ? totalOwed(business.id) : Promise.resolve(0)),
    [business?.id],
  );

  const [paying, setPaying] = React.useState<SupplierInvoice | null>(null);
  const [amount, setAmount] = React.useState("");
  const [method, setMethod] = React.useState<PaymentMethod>("cash");
  const [reference, setReference] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const openPay = (invoice: SupplierInvoice) => {
    if (!can("stock.adjust")) {
      toast.error(t("sup.cannotPay"));
      return;
    }
    setPaying(invoice);
    // Default to the balance: paying in full is the common case, and a part
    // payment is one edit away.
    setAmount(String(invoice.total - invoice.amount_paid));
    setMethod("cash");
    setReference("");
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!paying || !business || !branch || !staff) return;
    if (!requirePermission("stock.adjust")) return;
    setBusy(true);
    try {
      const result = await recordSupplierPayment({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        invoice: paying,
        amount: Number(amount.replace(/[^\d]/g, "")) || 0,
        method,
        reference: reference.trim() || null,
      });
      toast.success(t("sup.paid", { amount: ugx(paying.total - paying.amount_paid - result.balance) }), {
        description:
          result.balance > 0
            ? t("sup.remaining", { amount: ugx(result.balance), supplier: paying.supplier_name })
            : t("sup.settled", { supplier: paying.supplier_name }),
      });
      setPaying(null);
    } catch (err) {
      toast.error(t("sup.payFailed"), {
        description: err instanceof PayablesError ? err.message : err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  if (!invoices) {
    return <div className="p-3.5 text-[12px] text-muted-foreground">{t("common.loading")}</div>;
  }

  if (invoices.length === 0) {
    return (
      <div className="space-y-3">
        <EmptyState
          icon={Truck}
          title={t("sup.empty")}
          description={t("sup.emptyHint")}
        />
        <p className="text-center text-[11px] text-muted-foreground">{t("sup.emptyWhere")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="hax-card flex items-center justify-between gap-3 p-3.5">
        <div>
          <p className="hax-eyebrow">{t("sup.owed")}</p>
          <p className="font-display text-[22px] font-bold leading-tight tabular">{ugx(owed ?? 0)}</p>
        </div>
        <Badge variant={(owed ?? 0) > 0 ? "warning" : "success"}>
          {invoices.length} {invoices.length === 1 ? t("sup.invoiceOne") : t("sup.invoiceMany")}
        </Badge>
      </div>

      <ul className="space-y-2">
        {invoices.map((invoice) => {
          const balance = invoice.total - invoice.amount_paid;
          const days = daysUntilDue(invoice.due_date);
          const overdue = days !== null && days < 0;
          const soon = days !== null && days >= 0 && days <= 7;
          return (
            <li key={invoice.id} className="hax-card p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-bold">{invoice.supplier_name}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {invoice.invoice_no ? `${invoice.invoice_no} · ` : ""}
                    {invoice.delivery_note_no ? `${invoice.delivery_note_no} · ` : ""}
                    {t("sup.deliveredOn", { date: invoice.received_at.slice(0, 10) })}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="text-[13px] font-bold tabular">{ugx(balance)}</p>
                  <p className="text-[10px] text-muted-foreground tabular">
                    {t("sup.ofTotal", { total: ugx(invoice.total) })}
                  </p>
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {invoice.transport_cost > 0 && (
                  <Badge variant="muted">
                    <Truck className="mr-1 size-3" />
                    {t("sup.transportIncl", { amount: ugx(invoice.transport_cost) })}
                  </Badge>
                )}
                <Badge variant={invoice.status === "part_paid" ? "info" : "warning"}>
                  {invoice.status === "part_paid" ? t("sup.partPaid") : t("sup.open")}
                </Badge>
                {invoice.due_date ? (
                  <Badge variant={overdue ? "danger" : soon ? "warning" : "muted"}>
                    {overdue
                      ? t("sup.overdueBy", { days: Math.abs(days ?? 0) })
                      : days === 0
                        ? t("sup.dueToday")
                        : t("sup.dueIn", { days: days ?? 0 })}
                  </Badge>
                ) : (
                  <Badge variant="muted">{t("sup.onDemand")}</Badge>
                )}
                <Button size="sm" className="ml-auto h-8" onClick={() => openPay(invoice)}>
                  {t("sup.pay")}
                </Button>
              </div>

              {paying?.id === invoice.id && (
                <form onSubmit={submit} className="mt-2.5 space-y-2 rounded-lg border bg-muted/30 p-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label htmlFor="sup-amt" className="text-[11px]">
                        {t("sup.amount")}
                      </Label>
                      <Input
                        id="sup-amt"
                        inputMode="numeric"
                        value={amount}
                        onChange={(e) => setAmount(e.target.value)}
                        className="tabular"
                      />
                      <p className="text-[10px] text-muted-foreground">
                        {t("sup.balance", { amount: ugx(balance) })}
                      </p>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="sup-ref" className="text-[11px]">
                        {t("sup.reference")}
                      </Label>
                      <Input
                        id="sup-ref"
                        value={reference}
                        onChange={(e) => setReference(e.target.value)}
                        placeholder={t("sup.referenceHint")}
                        className="font-mono text-[11.5px] uppercase"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {PAY_RAILS.map((rail) => (
                      <button
                        key={rail}
                        type="button"
                        onClick={() => setMethod(rail)}
                        aria-pressed={method === rail}
                        className={cn(
                          "h-9 flex-1 rounded-md border px-1.5 text-[10px] font-bold uppercase tracking-wide",
                          method === rail ? "border-foreground bg-foreground text-background" : "bg-card",
                        )}
                      >
                        {t(PAYMENT_SHORT_KEY[rail] as TranslationKey)}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-1.5">
                    <Button type="button" variant="outline" size="sm" className="flex-1" onClick={() => setPaying(null)}>
                      {t("common.cancel")}
                    </Button>
                    <Button type="submit" size="sm" className="flex-1" disabled={busy}>
                      {busy ? <Loader2 className="size-3.5 animate-spin" /> : t("sup.recordPayment")}
                    </Button>
                  </div>
                </form>
              )}
            </li>
          );
        })}
      </ul>

      <p className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
        <Building2 className="size-3" />
        {t("sup.footer")}
      </p>
    </div>
  );
}

/** The tab badge, so an unpaid invoice is visible before opening the tab. */
export function useSupplierTabBadge(branchId?: string) {
  return useLiveQuery(async () => {
    if (!branchId) return 0;
    const rows = await openInvoices(branchId);
    return rows.length;
  }, [branchId]);
}
