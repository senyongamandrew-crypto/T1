"use client";

import * as React from "react";
import { Minus, Plus, ShoppingBag, Trash2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { PosProduct } from "./use-pos-data";

export type CartLine = {
  product: PosProduct;
  quantity: number;
  unitPrice: number;
};

export function cartTotals(lines: CartLine[]) {
  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const tax = lines.reduce((s, l) => {
    const lineTotal = l.unitPrice * l.quantity;
    return s + (l.product.tax_rate > 0 ? Math.round((lineTotal * l.product.tax_rate) / (100 + l.product.tax_rate)) : 0);
  }, 0);
  return { subtotal, count, tax, total: subtotal };
}

export function CartPanel({
  lines,
  onInc,
  onDec,
  onRemove,
  onCharge,
  onClear,
  className,
  footerOnly = false,
}: {
  lines: CartLine[];
  onInc: (id: string) => void;
  onDec: (id: string) => void;
  onRemove: (id: string) => void;
  onCharge: () => void;
  onClear: () => void;
  className?: string;
  footerOnly?: boolean;
}) {
  const { t } = useI18n();
  const totals = cartTotals(lines);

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
            const overStock = line.product.track_stock && line.quantity > line.product.stock;
            return (
              <li key={line.product.id} className="flex items-center gap-2 py-2 first:pt-0">
                <span className="text-[17px] leading-none" aria-hidden>
                  {line.product.emoji ?? "📦"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] font-semibold leading-tight">
                    {line.product.name}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-muted-foreground">
                    <span className="tabular">{ugxPlain(line.unitPrice)}</span>
                    <span className="size-[3px] rounded-full bg-border" />
                    <span className="tabular">{ugxPlain(lineTotal)}</span>
                    {overStock && (
                      <span className="font-bold text-destructive">· {t("pos.stock")}</span>
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center rounded-lg border">
                  <button
                    type="button"
                    onClick={() => onDec(line.product.id)}
                    aria-label="-"
                    className="flex h-11 w-9 items-center justify-center text-muted-foreground hover:bg-muted"
                  >
                    <Minus className="size-3" />
                  </button>
                  <span className="w-6 text-center text-[12px] font-bold tabular">{line.quantity}</span>
                  <button
                    type="button"
                    onClick={() => onInc(line.product.id)}
                    aria-label="+"
                    className="flex h-11 w-9 items-center justify-center text-muted-foreground hover:bg-muted"
                  >
                    <Plus className="size-3" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onRemove(line.product.id)}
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
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>
            {t("common.subtotal")} · {t("pos.cartLines", { count: totals.count })}
          </span>
          <span className="tabular">{ugx(totals.subtotal)}</span>
        </div>
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>VAT (incl.)</span>
          <span className="tabular">{ugx(totals.tax)}</span>
        </div>
        <div className="flex items-baseline justify-between border-t pt-2">
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("common.total")}
          </span>
          <span className="font-display text-[20px] font-bold leading-none tabular">{ugx(totals.total)}</span>
        </div>

        <Button onClick={onCharge} size="lg" className="w-full" disabled={lines.length === 0}>
          {t("pos.charge", { amount: ugx(totals.total) })}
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
