"use client";

import * as React from "react";
import { Banknote, Building2, Minus, Plus, ShoppingBag, Smartphone, Trash2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  cartTotals,
  lineBaseQty,
  multiplierOf,
  shortUnitLabel,
  type CartLine,
} from "@/lib/pos/cart";
import type { PaymentMethod } from "@/lib/domain";
import type { PosProduct } from "./use-pos-data";

export type { CartLine } from "@/lib/pos/cart";
export { cartTotals } from "@/lib/pos/cart";

/** Short chip labels for a serving condition, shared with the till. */
const SERVING_CHIP = {
  WARM_TAKEAWAY: "serving.shortWarm",
  CHILLED_COUNTER: "serving.shortCold",
  DINE_IN_BAR: "serving.shortBar",
} as const;

/**
 * The four rails the invoice offers.
 *
 * `credit` is deliberately absent: ebanja is a ledger decision with a customer,
 * a limit and a signature, not a button beside "cash". It is still reachable in
 * the checkout sheet, where the customer is named.
 */
const TENDER_CHIPS: {
  method: PaymentMethod;
  icon: React.ElementType;
  label: "pay.cashShort" | "pay.mtnShort" | "pay.airtelShort" | "pos.methodCard";
}[] = [
  { method: "cash", icon: Banknote, label: "pay.cashShort" },
  { method: "mtn_momo", icon: Smartphone, label: "pay.mtnShort" },
  { method: "airtel_money", icon: Smartphone, label: "pay.airtelShort" },
  { method: "bank_transfer", icon: Building2, label: "pos.methodCard" },
];

export function CartPanel({
  lines,
  onInc,
  onDec,
  onQuantity,
  onRemove,
  onCharge,
  onClear,
  className,
  footerOnly = false,
  discount = 0,
  onDiscount,
  onRemoveDiscount,
  method = null,
  onMethod,
}: {
  lines: CartLine<PosProduct>[];
  onInc: (key: string) => void;
  onDec: (key: string) => void;
  /** Type a count instead of tapping −/+; the till clamps it to the shelf. */
  onQuantity: (key: string, quantity: number) => void;
  onRemove: (key: string) => void;
  onCharge: () => void;
  onClear: () => void;
  className?: string;
  footerOnly?: boolean;
  /** Whole-shilling discount on this bill, already authorised by the caller. */
  discount?: number;
  /** Opens the discount sheet. Absent when the role cannot discount at all. */
  onDiscount?: () => void;
  onRemoveDiscount?: () => void;
  /**
   * The tender the cashier is about to take. Chosen on the invoice so the
   * checkout sheet opens on that rail instead of asking again — and null on a
   * retail till, which has no method chips until the checkout sheet.
   */
  method?: PaymentMethod | null;
  onMethod?: (method: PaymentMethod) => void;
}) {
  const { t } = useI18n();
  const totals = cartTotals(lines, discount);

  if (lines.length === 0) {
    return (
      <div
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed p-6 text-center",
          className,
        )}
      >
        <span className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <ShoppingBag className="size-5" />
        </span>
        <div className="text-[13px] font-bold">{t("sell.emptyCart")}</div>
        <p className="max-w-[28ch] text-[11px] leading-snug text-muted-foreground">
          {t("sell.emptyCartHint")}
        </p>
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      {!footerOnly && (
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
          {lines.map((line) => {
            const lineTotal = line.unitPrice * line.quantity;
            const overStock = line.product.track_stock && lineBaseQty(line) > line.product.base_stock;
            return (
              <li key={line.key} className="flex items-center gap-2 py-2 first:pt-0">
                {line.product.menu_photo_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={line.product.menu_photo_url}
                    alt=""
                    className="size-9 shrink-0 rounded-md object-cover"
                  />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-[16px] leading-none" aria-hidden>
                    {line.product.emoji ?? "📦"}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-semibold leading-tight">
                    {line.product.name}
                  </div>
                  {line.unit && multiplierOf(line.unit) > 1 && (
                    <div className="mt-0.5 inline-flex items-center rounded bg-brand-soft px-1 py-px text-[9.5px] font-bold uppercase tracking-wide text-brand-ink">
                      {shortUnitLabel(line.unit)}
                    </div>
                  )}
                  {line.modifiers && line.modifiers.length > 0 ? (
                    <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-muted-foreground">
                      {line.modifiers.join(" · ")}
                    </div>
                  ) : null}
                  {line.job ? (
                    <div className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
                      {line.job.note}
                    </div>
                  ) : null}
                  {line.serving && (
                    <div className="mt-0.5 inline-flex items-center rounded bg-brand-soft px-1 py-px text-[9.5px] font-bold uppercase tracking-wide text-brand-ink">
                      {t(SERVING_CHIP[line.serving])}
                    </div>
                  )}
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <span className="tabular">{ugxPlain(line.unitPrice)}</span>
                    <span className="size-[3px] rounded-full bg-border" />
                    <span className="tabular">{ugxPlain(lineTotal)}</span>
                    {overStock && (
                      <span className="font-bold text-destructive">· {t("pos.stock")}</span>
                    )}
                    {(line.deposit ?? 0) > 0 && (
                      <span className="tabular">
                        · +{ugxPlain((line.deposit ?? 0) * line.quantity)}
                      </span>
                    )}
                    {(line.core ?? 0) > 0 && (
                      <span className="tabular text-brand-ink">
                        · {t("core.cartChip")} +{ugxPlain((line.core ?? 0) * line.quantity)}
                      </span>
                    )}
                  </div>
                </div>

                {/* A job is one price for one run: plus would silently charge a
                    second run at the first run's tier. */}
                {line.job ? null : (
                <div className="flex shrink-0 items-center rounded-lg border">
                  <button
                    type="button"
                    onClick={() => onDec(line.key)}
                    aria-label="-"
                    className="flex h-11 w-9 items-center justify-center text-muted-foreground hover:bg-muted"
                  >
                    <Minus className="size-3" />
                  </button>
                  <NumericInput
                    value={line.quantity}
                    min={1}
                    emptyFallback={1}
                    onValueChange={(next) => onQuantity(line.key, next ?? 1)}
                    align="center"
                    aria-label={t("pos.quantity")}
                    className="h-11 w-11 border-0 bg-transparent px-0.5 text-[12px] font-bold shadow-none"
                  />
                  <button
                    type="button"
                    onClick={() => onInc(line.key)}
                    aria-label="+"
                    className="flex h-11 w-9 items-center justify-center text-muted-foreground hover:bg-muted"
                  >
                    <Plus className="size-3" />
                  </button>
                </div>
                )}

                <button
                  type="button"
                  onClick={() => onRemove(line.key)}
                  aria-label={t("common.remove")}
                  className="flex h-11 w-8 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className={cn("space-y-2", !footerOnly && "border-t pt-2.5")}>
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("pos.paymentSummary")}
          </span>
          <span className="text-[10px] font-semibold text-muted-foreground">
            {t("pos.cartLines", { count: totals.count })}
          </span>
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{t("common.subtotal")}</span>
          <span className="tabular">{ugx(totals.subtotal)}</span>
        </div>
        {onDiscount && (
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-muted-foreground">{t("pos.discount")}</span>
            <span className="flex items-center gap-1.5">
              {totals.discount > 0 ? (
                <>
                  <span className="font-semibold tabular text-success">−{ugx(totals.discount)}</span>
                  <button
                    type="button"
                    onClick={onRemoveDiscount}
                    className="rounded px-1 text-[10px] text-muted-foreground hover:text-destructive"
                  >
                    {t("common.remove")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onDiscount}
                  className="rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground hover:border-foreground/40"
                >
                  {t("pos.addDiscount")}
                </button>
              )}
            </span>
          </div>
        )}
        {totals.deposit > 0 && (
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t("deposit.cartLine")}</span>
            <span className="tabular">{ugx(totals.deposit)}</span>
          </div>
        )}
        {/* Held, not earned: the old part comes back or the manager keeps it. */}
        {totals.core > 0 && (
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>{t("core.cartLine")}</span>
            <span className="tabular">{ugx(totals.core)}</span>
          </div>
        )}
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{t("receipt.vatIncluded")}</span>
          <span className="tabular">{ugx(totals.tax)}</span>
        </div>
        <div className="flex items-baseline justify-between border-t pt-2">
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("pos.totalPayment")}
          </span>
          <span className="font-display text-[20px] font-bold leading-none tabular">{ugx(totals.total)}</span>
        </div>

        {/* The four rails a counter actually takes. Picking one here means the
            checkout sheet opens on it with the exact amount already filled in. */}
        {onMethod ? (
          <div>
            <p className="mb-1 text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pos.method")}
            </p>
            <div className="grid grid-cols-4 gap-1" role="group" aria-label={t("pos.method")}>
              {TENDER_CHIPS.map(({ method: rail, icon: Icon, label }) => (
                <button
                  key={rail}
                  type="button"
                  onClick={() => onMethod(rail)}
                  aria-pressed={method === rail}
                  title={t(label)}
                  className={cn(
                    "flex h-10 flex-col items-center justify-center gap-0.5 rounded-md border text-[8.5px] font-bold uppercase tracking-wide transition-colors",
                    method === rail
                      ? "border-brand bg-brand-soft text-brand-ink"
                      : "border-border bg-card text-muted-foreground hover:border-brand/40 hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5" aria-hidden />
                  <span className="truncate px-0.5">{t(label)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <Button onClick={onCharge} size="lg" className="w-full" disabled={lines.length === 0}>
          {onMethod ? t("pos.completeSale") : t("pos.charge", { amount: ugx(totals.total) })}
        </Button>
        <button
          type="button"
          onClick={onClear}
          className="w-full rounded-md py-1 text-[10.5px] font-semibold text-muted-foreground hover:text-destructive"
        >
          {t("pos.clear")}
        </button>
      </div>
    </div>
  );
}
