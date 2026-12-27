"use client";

import * as React from "react";
import { Banknote, Building2, HandCoins, Loader2, Lock, Smartphone, Ticket } from "lucide-react";
import { useLiveQuery } from "dexie-react-hooks";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { useI18n } from "@/lib/i18n/provider";
import { completeSale, isValidUgandanPhone, PosError, type CompletedSale, type TenderInput } from "@/lib/db/pos";
import { generateOrderRef, generatePin } from "@/lib/pos/pin";
import { PAYMENT_META, REFERENCED_METHODS } from "@/lib/domain";
import { PlatformLockedError } from "@/lib/platform/state";
import { lockMessageKey } from "@/lib/platform/access";
import { useLabels } from "@/lib/i18n/labels";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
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
import type { PaymentMethod } from "@/lib/domain";
import type { CartLine } from "./cart-panel";
import { cartTotals } from "./cart-panel";
import { allocateDiscount } from "@/lib/pos/cart";
import { redeemPlan } from "@/lib/loyalty/points";
import { getDb } from "@/lib/db";
import { openTradeIns } from "@/lib/db/trade-ins";
import type { TradeInTicket } from "@/types/domain";
import { Sparkles } from "lucide-react";
import type { Customer, LoyaltyConfig } from "@/types/domain";

/**
 * The rails a Ugandan counter actually takes, in the order a cashier reaches for
 * them: the note in hand, the two wallets, the bank slip a contractor brings,
 * and the tab an old customer runs.
 */
const ALL_TENDERS: { method: PaymentMethod; icon: React.ElementType }[] = [
  { method: "cash", icon: Banknote },
  { method: "mtn_momo", icon: Smartphone },
  { method: "airtel_money", icon: Smartphone },
  { method: "bank_transfer", icon: Building2 },
  { method: "credit", icon: HandCoins },
];

/** Rails that leave a reference behind; cash and a tab do not. */
const needsReference = (method: PaymentMethod) => REFERENCED_METHODS.includes(method as never);

const QUICK = [5_000, 10_000, 20_000, 50_000];

const parseAmount = (v: string) => Number(v.replace(/[^\d]/g, "")) || 0;

export function CheckoutDialog({
  open,
  onOpenChange,
  lines,
  onComplete,
  moneyRailsBlocked = false,
  discount = 0,
  approval = null,
  loyalty = null,
  initialMethod = null,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  lines: CartLine[];
  /** Authorised discount on this bill, spread across the lines at the till. */
  discount?: number;
  /** The manager whose PIN allowed the discount, if one was needed. */
  approval?: { id: string; full_name: string } | null;
  /**
   * The customer the till's phone lookup found, their ledger balance and the
   * branch's rules. Null when the shop runs no programme or nobody was looked up.
   */
  loyalty?: { customer: Customer; balance: number; config: LoyaltyConfig } | null;
  /**
   * The rail already chosen on the invoice. Absent means cash, which is what a
   * counter takes by default; picking MoMo on the panel opens this sheet with
   * the whole total already on that line, so nobody types it twice.
   */
  initialMethod?: PaymentMethod | null;
  onComplete: (result: CompletedSale, escrowMeta?: { pin: string; orderRef: string }) => void;
  /**
   * Maintenance window: MoMo/Airtel collection and escrow need the cloud to
   * confirm the money moved, so those two rows are paused — while cash and
   * ebanja keep taking the sale. The till never stops.
   */
  moneyRailsBlocked?: boolean;
}) {
  const { t } = useI18n();
  const labels = useLabels();
  const { business, branch, staff, role, session, activeSession } = useSession();
  // Points are a discount on the bill, alongside the manager's discount — so
  // `total = subtotal - discount_total` still holds, the tax follows the money,
  // and a receipt never shows a bill that does not add up.
  const plan = loyalty
    ? redeemPlan({
        balance: loyalty.balance,
        billTotal: cartTotals(lines, 0).total,
        config: loyalty.config,
      })
    : null;
  const [redeemOn, setRedeemOn] = React.useState(false);
  const grossBill = cartTotals(lines, 0).total;
  const loyaltyValue = redeemOn && plan?.available
    ? Math.min(plan.valueUgx, Math.max(0, grossBill - discount))
    : 0;
  const redeemPoints = loyaltyValue > 0 && loyalty ? Math.floor(loyaltyValue / loyalty.config.redeem_value_ugx) : 0;
  const allDiscount = discount + redeemPoints * (loyalty?.config.redeem_value_ugx ?? 0);
  const totals = cartTotals(lines, allDiscount);
  const shares = allocateDiscount(lines, allDiscount);

  const [amounts, setAmounts] = React.useState<Partial<Record<PaymentMethod, string>>>({});
  const [refs, setRefs] = React.useState<Partial<Record<PaymentMethod, string>>>({});
  const [customerName, setCustomerName] = React.useState("");
  const [customerPhone, setCustomerPhone] = React.useState("");
  const [escrowMode, setEscrowMode] = React.useState(false);
  const [buyerName, setBuyerName] = React.useState("");
  const [buyerPhone, setBuyerPhone] = React.useState("");
  const [courier, setCourier] = React.useState("");
  const [fulfilment, setFulfilment] = React.useState<"pickup" | "delivery">("pickup");
  const [rider, setRider] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  // Pay Later is a feature, not a fact of the till. When the shop does not sell
  // on book, the credit tender is not offered at all — no greyed row to explain.
  const creditOn = useFeature("customer_credit_tabs");
  // A phone with a warranty cannot leave the shop anonymous: the promise follows
  // an IMEI, so the till asks for one per unit before it will charge.
  const warrantyOn = useFeature("warranty_records");
  const serialLines = React.useMemo(
    () =>
      lines.filter(
        (line) =>
          warrantyOn &&
          Boolean(line.product.warranty_policy_id) &&
          Math.round(line.quantity) > 0,
      ),
    [lines, warrantyOn],
  );
  const [serials, setSerials] = React.useState<Record<string, string>>({});
  const serialValue = (line: CartLine) =>
    Array.from({ length: Math.max(1, Math.round(line.quantity)) }, (_, i) =>
      (serials[`${line.key}#${i}`] ?? "").replace(/[^0-9A-Za-z-]/g, "").toUpperCase(),
    );
  const serialsReady = serialLines.every((line) =>
    serialValue(line).every((serial) => serial.length >= 6),
  );

  // A trade-in credit is money the shop already took: the customer pays only the
  // difference, and the cash drawer never holds the device's value.
  const tradeInOn = useFeature("trade_ins");
  const openCredits = useLiveQuery(
    async (): Promise<TradeInTicket[]> => (branch?.id && tradeInOn ? openTradeIns(branch.id) : []),
    [branch?.id, tradeInOn],
    [],
  );
  const [ticketNo, setTicketNo] = React.useState("");
  const [appliedCredit, setAppliedCredit] = React.useState<TradeInTicket | null>(null);
  const visibleTenders = React.useMemo(
    () => (creditOn ? ALL_TENDERS : ALL_TENDERS.filter((tender) => tender.method !== "credit")),
    [creditOn],
  );

  // Start from "all cash" — the single most common sale in a Kikuubo shop.
  React.useEffect(() => {
    if (!open) return;
    setAmounts({ [initialMethod ?? "cash"]: String(totals.total) });
    setRefs({});
    setCustomerName("");
    setCustomerPhone("");
    setEscrowMode(false);
    setBuyerName("");
    setBuyerPhone("");
    setCourier("");
    setFulfilment("pickup");
    setRider("");
    setNote("");
    setRedeemOn(false);
    setSerials({});
    setTicketNo("");
    setAppliedCredit(null);
  }, [open, loyalty?.customer.id]);

  // A redemption that no longer fits the bill (a line was removed) turns itself
  // off rather than silently discounting less than the dialog promised.
  React.useEffect(() => {
    if (redeemOn && (!plan?.available || loyaltyValue === 0)) setRedeemOn(false);
  }, [redeemOn, plan?.available, loyaltyValue]);

  const amountOf = (method: PaymentMethod) => parseAmount(amounts[method] ?? "");
  const cashV = amountOf("cash");
  const mtnV = amountOf("mtn_momo");
  const airtelV = amountOf("airtel_money");
  const bankV = amountOf("bank_transfer");
  const creditV = creditOn ? amountOf("credit") : 0;
  const ticketV = appliedCredit?.appraised_value_ugx ?? 0;
  const paid = cashV + mtnV + airtelV + bankV + creditV + ticketV;
  const remaining = totals.total - paid;
  const change = Math.max(0, cashV + mtnV + airtelV + bankV - (totals.total - creditV));
  const creditValid =
    creditV === 0 ||
    (customerName.trim().length >= 2 && isValidUgandanPhone(customerPhone));
  const escrowValid =
    buyerName.trim().length >= 2 && isValidUgandanPhone(buyerPhone);
  const canSubmit = escrowMode
    ? escrowValid
    : remaining <= 0 && creditValid && serialsReady && Boolean(business && branch && staff);

  const setAmount = (method: PaymentMethod, value: string) =>
    setAmounts((current) => ({ ...current, [method]: value }));
  const setReference = (method: PaymentMethod, value: string) =>
    setRefs((current) => ({ ...current, [method]: value }));
  const setExact = (method: PaymentMethod, others: number) => {
    setAmount(method, String(Math.max(0, totals.total - others)));
  };

  async function applyTicket(raw: string) {
    const wanted = raw.trim().toUpperCase();
    if (!wanted) return;
    if (!branch?.id) return;
    const row = await getDb()
      .trade_ins.where("ticket_no")
      .equals(wanted)
      .first();
    const usable =
      row &&
      row.deleted_at === null &&
      row.branch_id === branch.id &&
      row.status === "ACCEPTED" &&
      !row.linked_sale_id;
    if (!usable) {
      toast.error(t("tradeIn.cannotPay"), { description: wanted });
      return;
    }
    if (row.appraised_value_ugx > totals.total) {
      toast.error(t("tradeIn.aboveBill"), {
        description: `${ugx(row.appraised_value_ugx)} · ${ugx(totals.total)}`,
      });
      return;
    }
    setAppliedCredit(row);
    setTicketNo(row.ticket_no);
    setAmount("cash", String(Math.max(0, totals.total - row.appraised_value_ugx)));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || !business || !branch || !staff) return;
    setBusy(true);
    try {
      const tenders: TenderInput[] = escrowMode
        ? [{ method: "escrow", amount: totals.total }]
        : [
            ...visibleTenders.map(({ method }) => ({
              method,
              amount: amountOf(method),
              reference: refs[method] ?? null,
            })),
            ...(appliedCredit
              ? [
                  {
                    method: "trade_in" as const,
                    amount: appliedCredit.appraised_value_ugx,
                    reference: appliedCredit.ticket_no,
                  },
                ]
              : []),
          ].filter((tender) => tender.amount > 0);

      const pin = escrowMode ? generatePin() : "";
      const orderRef = escrowMode ? generateOrderRef() : "";

      const result = await completeSale({
        ctx: {
          business_id: business.id,
          branch_id: branch.id,
          staff,
          role,
          session_id: activeSession?.id ?? null,
          device_id: session?.device_id ?? null,
          approved_by: approval,
        },
        lines: lines.map((l, i) => ({
          product: l.product,
          quantity: l.quantity,
          // The package the cashier put in the cart: a sack is 50 000 g off the
          // shelf, and the sale line must say so on the receipt and the ledger.
          unit: l.unit,
          // Warm / cold / bar travels with the line: it prices one base piece
          // and is what the stock movement records.
          serving: l.serving ?? null,
          // The empties the cart already showed, at the price it showed.
          deposit: l.deposit ?? 0,
          // What the guest chose on the dish, frozen on the line for the kitchen
          // and the receipt. The extras are already inside `unitPrice`.
          modifiers: l.modifiers ?? [],
          unitPrice: l.unitPrice,
          // Spread by `allocateDiscount`, so the lines add back up to the bill.
          discount: shares[i] ?? 0,
          // The IMEI(s) that carry the warranty. `completeSale` refuses a policy
          // line without exactly one serial per unit.
          serials: l.product.warranty_policy_id ? serialValue(l) : [],
          // A metered job explains its own price on the receipt, takes the paper
          // it printed on off the ream, and settles the clock it was billed from.
          meteredNote: l.job?.note ?? null,
          consumables: l.job?.consumables ?? [],
          sessionId: l.job?.sessionId ?? null,
        })),
        tenders,
        customer: escrowMode
          ? { name: buyerName.trim(), phone: buyerPhone }
          : loyalty
            ? { id: loyalty.customer.id, name: loyalty.customer.name, phone: loyalty.customer.phone }
            : creditV > 0
              ? { name: customerName.trim(), phone: customerPhone }
              : null,
        loyalty: redeemPoints > 0 ? { points: redeemPoints, discountUgx: loyaltyValue } : null,
        note: note.trim() || null,
        fulfilment,
        deliveredBy: rider.trim() || null,
        escrow: escrowMode
          ? {
              buyer_name: buyerName,
              buyer_phone: buyerPhone,
              courier: courier || null,
              delivery_note: note || null,
              pin,
              order_ref: orderRef,
            }
          : null,
      });

      toast.success(t("pos.soldOffline", { ms: Math.round(result.elapsedMs) }), {
        description: [
          `${result.sale.receipt_no} · ${ugx(result.total)}`,
          result.warranties.length
            ? t("warranty.issued", { count: result.warranties.length })
            : null,
          result.tradeIn
            ? t("tradeIn.paidWith", {
                ticket: result.tradeIn.ticket_no,
                amount: ugx(result.tradeIn.amount),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · "),
      });
      onComplete(result, escrowMode ? { pin, orderRef } : undefined);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof PlatformLockedError) {
        // The guard fired inside completeSale — the shop changed state between
        // opening the dialog and pressing Charge (a suspension landed, or the
        // maintenance window started). Say exactly which, and what to do.
        toast.error(t(err.code === "maintenance" ? "platform.toastMaintenance" : "platform.toastLocked"), {
          description: t(lockMessageKey(err.access.lockReason)),
        });
      } else if (err instanceof PosError) {
        toast.error(
          err.code === "stock"
            ? t("pos.stock")
            : err.code === "reference"
              ? t("pos.refDuplicate")
              : t("pos.paymentShort"),
          { description: err.message },
        );
      } else {
        toast.error(t("err.sale"), {
          description: err instanceof Error ? err.message : undefined,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("sell.checkout")}</DialogTitle>
          <DialogDescription className="tabular">
            {t("pos.cartLines", { count: totals.count })} · {ugx(totals.total)}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-3">
          <div className="rounded-lg border bg-muted/30 p-3">
            <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
              {t("common.total")}
            </div>
            <div className="font-display text-[26px] font-bold leading-none tabular">
              {ugx(totals.total)}
            </div>
          </div>

          {!escrowMode && loyalty && plan ? (
            <div className="rounded-lg border border-brand/30 bg-brand-soft/50 p-2.5">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={redeemOn}
                  disabled={!plan.available}
                  onChange={(event) => setRedeemOn(event.target.checked)}
                  className="size-3.5"
                />
                <span className="flex min-w-0 flex-1 items-center gap-1 text-[11.5px] font-bold text-brand-ink">
                  <Sparkles className="size-3.5 shrink-0" />
                  <span className="min-w-0">
                    {t("loyalty.redeemToggle", { points: plan.points, amount: ugx(plan.valueUgx) })}
                  </span>
                </span>
                <span className="shrink-0 text-[10px] font-semibold text-brand-ink/80 tabular">
                  {loyalty.balance} {t("loyalty.pts")}
                </span>
              </label>
              {!plan.available ? (
                <p className="mt-1 pl-5 text-[10px] leading-snug text-muted-foreground">
                  {plan.reason === "below_minimum"
                    ? t("loyalty.reasonBelowMin", { min: loyalty.config.min_redeem_points })
                    : plan.reason === "bill_too_small"
                      ? t("loyalty.reasonBillSmall", { value: ugx(loyalty.config.redeem_value_ugx) })
                      : t("loyalty.reasonNoPoints")}
                </p>
              ) : null}
            </div>
          ) : null}

          {!escrowMode && serialLines.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-brand/25 bg-brand-soft/40 p-2.5">
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-brand-ink">
                {t("warranty.serialsTitle")}
              </div>
              {serialLines.map((line) => (
                <div key={line.key} className="space-y-1">
                  <div className="text-[11px] font-semibold">
                    {line.product.name}
                    {line.quantity > 1 ? ` × ${Math.round(line.quantity)}` : ""}
                  </div>
                  {Array.from({ length: Math.max(1, Math.round(line.quantity)) }, (_, i) => (
                    <Input
                      key={i}
                      value={serials[`${line.key}#${i}`] ?? ""}
                      onChange={(event) =>
                        setSerials((current) => ({ ...current, [`${line.key}#${i}`]: event.target.value }))
                      }
                      placeholder={t("warranty.serialPlaceholder")}
                      aria-label={t("warranty.serial")}
                      autoComplete="off"
                      inputMode="text"
                      className="h-9 font-mono text-[11.5px] uppercase tracking-wide"
                    />
                  ))}
                  <p className="text-[10px] text-muted-foreground">{t("warranty.serialsHint")}</p>
                </div>
              ))}
            </div>
          ) : null}

          {!escrowMode ? (
            <>
              <div className="space-y-1.5">
                {visibleTenders.map(({ method, icon: Icon }) => {
                  // Bank transfers still clear without the platform (the slip is
                  // in the customer's hand), so only the two wallets pause.
                  const railsPaused =
                    moneyRailsBlocked && (method === "mtn_momo" || method === "airtel_money");
                  const value = amounts[method] ?? "";
                  const others = paid - parseAmount(value);
                  return (
                    <div key={method} className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            "flex w-[92px] shrink-0 items-center gap-1 rounded-lg border px-1.5 py-1.5 text-[10.5px] font-bold uppercase tracking-wide",
                            method === "cash" && "border-success/30 bg-success/10 text-success",
                            method === "mtn_momo" && "border-mtn/40 bg-mtn/15 text-[#6b4e00] dark:text-mtn",
                            method === "airtel_money" && "border-airtel/30 bg-airtel/10 text-airtel",
                            method === "bank_transfer" && "border-bank/30 bg-bank/10 text-bank",
                            method === "credit" && "border-warning/30 bg-warning/10 text-warning",
                          )}
                        >
                          <Icon className="size-3" />
                          {method === "credit" ? t("pos.tenderCredit") : labels.paymentShort(method)}
                        </span>
                        <div className="relative flex-1">
                          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[9.5px] font-bold uppercase text-muted-foreground">
                            UGX
                          </span>
                          {/* Cash tendered is typed, not coerced: empty the box,
                              then type what the customer handed over. */}
                          <NumericInput
                            value={value ? parseAmount(value) : null}
                            min={0}
                            emptyFallback={0}
                            onValueChange={(next) => setAmount(method, next == null ? "" : String(next))}
                            placeholder={railsPaused ? t("pos.railsPaused") : "0"}
                            aria-label={labels.payment(method)}
                            disabled={railsPaused}
                            className="h-11 pl-9 text-[13px] font-semibold"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setExact(method, others)}
                          disabled={railsPaused}
                          className="h-11 shrink-0 rounded-lg border bg-card px-2.5 text-[10px] font-bold uppercase text-muted-foreground hover:bg-muted disabled:opacity-40"
                        >
                          {t("pos.exact")}
                        </button>
                      </div>
                      {needsReference(method) && parseAmount(value) > 0 ? (
                        <div className="pl-[100px]">
                          <Input
                            value={refs[method] ?? ""}
                            onChange={(e) => setReference(method, e.target.value)}
                            placeholder={t("pos.refPlaceholder")}
                            aria-label={t("pos.ref")}
                            autoComplete="off"
                            className="h-9 font-mono text-[11.5px] uppercase tracking-wide"
                          />
                          <p className="mt-0.5 text-[10px] text-muted-foreground">{t("pos.refHint")}</p>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {tradeInOn ? (
                <div className="space-y-1.5 rounded-lg border border-brand/25 bg-brand-soft/30 p-2.5">
                  <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-brand-ink">
                    {t("tradeIn.creditTitle")}
                  </div>
                  {appliedCredit ? (
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 text-[11.5px] font-semibold">
                        {appliedCredit.ticket_no} · {appliedCredit.device_model}
                      </span>
                      <span className="shrink-0 text-[11.5px] font-bold tabular">
                        {ugx(appliedCredit.appraised_value_ugx)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setAppliedCredit(null);
                          setTicketNo("");
                          setAmount("cash", String(Math.max(0, totals.total - (paid - ticketV))));
                        }}
                        className="h-8 shrink-0 rounded-lg border bg-card px-2 text-[10px] font-bold uppercase text-muted-foreground hover:bg-muted"
                      >
                        {t("common.remove")}
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Input
                        value={ticketNo}
                        onChange={(event) => setTicketNo(event.target.value)}
                        placeholder={t("tradeIn.ticketPlaceholder")}
                        aria-label={t("tradeIn.ticket")}
                        autoComplete="off"
                        className="h-9 font-mono text-[11.5px] uppercase tracking-wide"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-9 shrink-0"
                        onClick={() => void applyTicket(ticketNo)}
                        disabled={!ticketNo.trim()}
                      >
                        {t("tradeIn.apply")}
                      </Button>
                    </div>
                  )}
                  {(openCredits ?? []).length > 0 && !appliedCredit ? (
                    <div className="flex flex-wrap gap-1">
                      {(openCredits ?? []).slice(0, 4).map((row) => (
                        <button
                          key={row.id}
                          type="button"
                          onClick={() => void applyTicket(row.ticket_no)}
                          className="rounded-full border bg-card px-2 py-1 text-[10px] font-semibold tabular hover:bg-muted"
                        >
                          {row.ticket_no} · {ugx(row.appraised_value_ugx)}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <p className="text-[10px] leading-snug text-muted-foreground">{t("tradeIn.creditHint")}</p>
                </div>
              ) : null}

              <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-2 text-[11.5px]">
                <span className="font-semibold text-muted-foreground">
                  {change > 0 ? t("pos.change") : t("pos.remaining")}
                </span>
                <span
                  className={cn(
                    "font-display text-[15px] font-bold tabular",
                    change > 0 ? "text-success" : remaining > 0 ? "text-destructive" : "text-success",
                  )}
                >
                  {ugx(change > 0 ? change : Math.max(0, remaining))}
                </span>
              </div>

              {cashV > 0 && (
                <div className="flex gap-1">
                  {QUICK.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setAmount("cash", String(cashV + q))}
                      className="flex-1 rounded-md border bg-card py-1 text-[10.5px] font-bold text-muted-foreground hover:bg-muted"
                    >
                      +{q / 1000}K
                    </button>
                  ))}
                </div>
              )}

              {/* who has the goods -------------------------------------- */}
              <div className="flex items-center gap-1.5">
                <span className="mr-1 shrink-0 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("pos.fulfilment")}
                </span>
                {(["pickup", "delivery"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setFulfilment(option)}
                    aria-pressed={fulfilment === option}
                    className={cn(
                      "h-8 flex-1 rounded-md border px-2 text-[10.5px] font-bold uppercase tracking-wide",
                      fulfilment === option
                        ? "border-foreground bg-foreground text-background"
                        : "bg-card text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {option === "pickup" ? t("pos.pickup") : t("pos.delivery")}
                  </button>
                ))}
              </div>
              {fulfilment === "delivery" && (
                <Input
                  value={rider}
                  onChange={(e) => setRider(e.target.value)}
                  placeholder={t("pos.riderPlaceholder")}
                  aria-label={t("pos.rider")}
                  className="h-9 text-[12px]"
                />
              )}

              {creditOn && creditV > 0 && (
                <div className="space-y-2 rounded-lg border border-warning/30 bg-warning/[0.06] p-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-warning">
                    <HandCoins className="size-3.5" />
                    {t("pos.creditDetails")}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div>
                      <Label htmlFor="c-name" className="text-[11px]">
                        {t("common.customer")}
                      </Label>
                      <Input
                        id="c-name"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Nakato Sarah"
                        className="mt-1 h-10"
                      />
                    </div>
                    <div>
                      <Label htmlFor="c-phone" className="text-[11px]">
                        {t("common.phone")}
                      </Label>
                      <Input
                        id="c-phone"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="0772 345 678"
                        inputMode="tel"
                        className={cn(
                          "mt-1 h-10",
                          customerPhone && !isValidUgandanPhone(customerPhone) && "border-destructive/60",
                        )}
                      />
                    </div>
                  </div>
                  {customerPhone && isValidUgandanPhone(customerPhone) && (
                    <p className="rounded bg-card px-1.5 py-1 font-mono text-[10.5px] tabular text-foreground">
                      +256 {customerPhone.replace(/[^\d]/g, "").replace(/^256/, "").replace(/^0/, "").slice(0, 9)}
                    </p>
                  )}
                  <p className="text-[10px] leading-snug text-muted-foreground">{t("pos.creditHint")}</p>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-2.5">
              <div className="rounded-lg border border-info/30 bg-info/[0.06] p-2.5">
                <p className="text-[11px] leading-snug text-foreground/80">{t("pos.escrowModeHint")}</p>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <div>
                  <Label htmlFor="e-name" className="text-[11px]">
                    {t("pos.buyerName")}
                  </Label>
                  <Input
                    id="e-name"
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    placeholder="Nabweteme Diana"
                    className="mt-1 h-10"
                  />
                </div>
                <div>
                  <Label htmlFor="e-phone" className="text-[11px]">
                    {t("pos.buyerPhone")}
                  </Label>
                  <Input
                    id="e-phone"
                    value={buyerPhone}
                    onChange={(e) => setBuyerPhone(e.target.value)}
                    placeholder="0776 112 233"
                    inputMode="tel"
                    className={cn(
                      "mt-1 h-10",
                      buyerPhone && !isValidUgandanPhone(buyerPhone) && "border-destructive/60",
                    )}
                  />
                </div>
              </div>
              <div>
                <Label htmlFor="e-courier" className="text-[11px]">
                  {t("pos.courier")} <span className="font-normal text-muted-foreground">({t("common.optional")})</span>
                </Label>
                <Input
                  id="e-courier"
                  value={courier}
                  onChange={(e) => setCourier(e.target.value)}
                  placeholder="Boda — Kato (Wandegeya stage)"
                  className="mt-1 h-10"
                />
              </div>
              <div>
                <Label htmlFor="e-note" className="text-[11px]">
                  {t("pos.deliveryNote")} <span className="font-normal text-muted-foreground">({t("common.optional")})</span>
                </Label>
                <Input
                  id="e-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Deliver to Kikoni, ask for Mama Diana"
                  className="mt-1 h-10"
                />
              </div>
              <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-2 text-[11px]">
                <span className="text-muted-foreground">{t("pos.escrowFee")}</span>
                <span className="font-bold tabular">{ugx(Math.round(totals.total * 0.02))}</span>
              </div>
            </div>
          )}

          {!moneyRailsBlocked && (
          <button
            type="button"
            onClick={() => setEscrowMode((v) => !v)}
            className={cn(
              "flex w-full items-center justify-between rounded-lg border px-2.5 py-2 text-left transition-colors",
              escrowMode ? "border-info bg-info/10" : "bg-card hover:bg-muted/50",
            )}
          >
            <span className="min-w-0 flex-1 pr-2">
              <span className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                <Lock className={cn("size-3.5 shrink-0", escrowMode ? "text-info" : "text-muted-foreground")} />
                {t("pos.escrowMode")}
              </span>
              <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                {t("pos.escrowModeHint")}
              </span>
            </span>
            <span
              className={cn(
                "relative h-5 w-9 shrink-0 rounded-full transition-colors",
                escrowMode ? "bg-info" : "bg-muted-foreground/30",
              )}
            >
              <span
                className={cn(
                  "absolute top-0.5 size-4 rounded-full bg-white shadow transition-all",
                  escrowMode ? "left-[18px]" : "left-0.5",
                )}
              />
            </span>
          </button>
          )}

          <div className="flex gap-2 pt-0.5">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} className="flex-1">
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={!canSubmit || busy} className="flex-[1.6]">
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t("pos.saving")}
                </>
              ) : escrowMode ? (
                <>
                  <Ticket className="size-4" />
                  {t("pos.createPayLink")}
                </>
              ) : (
                t("pos.completeSale")
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
