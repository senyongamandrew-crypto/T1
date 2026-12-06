"use client";

import * as React from "react";
import {
  HandCoins, Lock, Minus, MoreHorizontal, Plus, ScanLine, Search,
  ShieldCheck, ShoppingBag, Smartphone, Trash2, Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useStockData } from "@/lib/hooks/use-module-data";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/shell/app-header";
import { PreviewBadge } from "@/components/shared/section";
import { PaymentChip } from "@/components/shared/bits";

/**
 * Step 1 ships the Sell *shell*: layout, product browser, cart anatomy and the
 * payment rail picker. The till logic (Module 1) plugs into these exact slots.
 */
export function SellPreview() {
  const { t } = useI18n();
  const { branch, can } = useSession();
  const stock = useStockData(branch?.id);
  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState<string | null>(null);

  const products = React.useMemo(() => {
    if (!stock) return [];
    return stock.rows.filter((row) => {
      const matchesQuery =
        !query ||
        row.product.name.toLowerCase().includes(query.toLowerCase()) ||
        row.product.sku.toLowerCase().includes(query.toLowerCase()) ||
        (row.product.barcode ?? "").includes(query);
      const matchesCat = !category || row.product.category_id === category;
      return matchesQuery && matchesCat;
    });
  }, [stock, query, category]);

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={t("sell.title")}
        subtitle={t("nav.sell.desc")}
        action={
          <Button size="sm" variant="outline" onClick={() => toast.info("Barcode scanner opens with Module 1")}>
            <ScanLine />
            <span className="hidden sm:inline">{t("sell.scan")}</span>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <PreviewBadge>Module 1 · till</PreviewBadge>
        <span className="text-[11.5px] text-muted-foreground">
          {t("sell.emptyCartHint")}
        </span>
      </div>

      <div className="grid gap-3.5 lg:grid-cols-[1.65fr_1fr]">
        {/* Product browser ------------------------------------------------ */}
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("sell.searchProducts")}
              className="pl-9"
              inputMode="search"
            />
          </div>

          <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            <FilterChip active={!category} onClick={() => setCategory(null)}>
              {t("common.all")}
            </FilterChip>
            {(stock?.categories ?? []).map((c) => (
              <FilterChip key={c.id} active={category === c.id} onClick={() => setCategory(c.id)}>
                <span aria-hidden>{c.emoji}</span>
                {c.name}
              </FilterChip>
            ))}
          </div>

          {!stock ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {Array.from({ length: 9 }).map((_, i) => (
                <Skeleton key={i} className="h-[118px] rounded-xl" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {products.map((row) => (
                <button
                  key={row.product.id}
                  type="button"
                  onClick={() =>
                    toast.info("Cart opens with Module 1", {
                      description: `${row.product.name} · ${ugx(row.product.sell_price)}`,
                    })
                  }
                  className={cn(
                    "group flex flex-col rounded-xl border bg-card p-2.5 text-left transition-all",
                    "hover:border-brand hover:shadow-card active:scale-[0.985]",
                    row.status === "out" && "opacity-55",
                  )}
                >
                  <div className="flex items-start justify-between gap-1">
                    <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-base">
                      {row.product.emoji ?? "📦"}
                    </span>
                    {row.status === "out" ? (
                      <Badge variant="danger" size="sm">{t("stock.outOfStock")}</Badge>
                    ) : row.status === "low" ? (
                      <Badge variant="warning" size="sm">{row.quantity}</Badge>
                    ) : (
                      <span className="rounded bg-muted px-1 py-0.5 text-[9px] font-bold text-muted-foreground tabular">
                        {row.quantity}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 line-clamp-2 min-h-[2.4em] text-[11.5px] font-semibold leading-snug">
                    {row.product.name}
                  </div>
                  <div className="mt-auto pt-1">
                    <div className="font-display text-[13px] font-bold tabular">
                      {ugxPlain(row.product.sell_price)}
                      <span className="ml-1 text-[9px] font-semibold text-muted-foreground">UGX</span>
                    </div>
                    <div className="text-[9.5px] text-muted-foreground">
                      {row.product.sku} · {row.product.unit}
                    </div>
                  </div>
                </button>
              ))}
              {products.length === 0 && (
                <div className="col-span-full rounded-xl border border-dashed p-6 text-center text-xs text-muted-foreground">
                  No product matches “{query}”.
                </div>
              )}
            </div>
          )}
        </div>

        {/* Cart anatomy ---------------------------------------------------- */}
        <div className="lg:sticky lg:top-20 lg:self-start">
          <div className="hax-card overflow-hidden">
            <header className="flex items-center justify-between border-b px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <ShoppingBag className="size-4 text-muted-foreground" />
                <h2 className="font-display text-[13px] font-bold">{t("sell.cart")}</h2>
                <Badge variant="secondary">2</Badge>
              </div>
              <button
                type="button"
                onClick={() => toast.info("Held sales open with Module 1")}
                className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                {t("sell.parked")} (2)
              </button>
            </header>

            <ul className="divide-y">
              <CartLine
                emoji="🧂"
                name="Kabuye Sugar 1kg"
                unitPrice={5000}
                qty={2}
                hint="Stall 41 · Nakato Sarah"
              />
              <CartLine emoji="🧱" name="Hima Cement 50kg" unitPrice={35000} qty={1} />
            </ul>

            <div className="space-y-1.5 border-t bg-muted/30 px-3.5 py-3 text-[12px]">
              <Row label={t("common.subtotal")} value={ugx(45000)} />
              <Row label={t("sell.discount")} value={ugx(0)} muted />
              <Row label={`VAT 18% (incl.)`} value={ugx(6864)} muted />
              <div className="!mt-2 flex items-baseline justify-between border-t pt-2">
                <span className="font-display text-[13px] font-bold">{t("common.total")}</span>
                <span className="font-display text-xl font-bold tabular">{ugx(45000)}</span>
              </div>
            </div>

            <div className="space-y-2.5 p-3.5">
              <div className="hax-eyebrow">{t("sell.payWith")}</div>
              <div className="grid grid-cols-3 gap-1.5">
                <PayTile method="cash" icon={Wallet} active />
                <PayTile method="mtn_momo" icon={Smartphone} />
                <PayTile method="airtel_money" icon={Smartphone} />
                <PayTile method="credit" icon={HandCoins} label={t("ledgers.kukopa")} />
                <PayTile method="escrow" icon={ShieldCheck} />
                <div className="flex items-center justify-center rounded-lg border border-dashed text-muted-foreground">
                  <MoreHorizontal className="size-4" />
                </div>
              </div>

              <Button
                className="w-full"
                variant="brand"
                size="xl"
                disabled
                title={t("common.comingSoon")}
              >
                <Lock />
                {t("sell.checkout")} · {ugx(45000)}
              </Button>
              <p className="text-center text-[10.5px] leading-snug text-muted-foreground">
                {t("common.comingSoon")} — the checkout button is wired in Module 1.
              </p>

              {!can("sale.discount") && (
                <p className="rounded-md bg-muted px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
                  Cashier accounts cannot apply discounts or voids. Ask the Manager.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function CartLine({
  emoji, name, unitPrice, qty, hint,
}: {
  emoji: string; name: string; unitPrice: number; qty: number; hint?: string;
}) {
  return (
    <li className="flex items-center gap-2.5 px-3.5 py-2.5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-base">{emoji}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12.5px] font-semibold leading-tight">{name}</div>
        <div className="mt-0.5 text-[10.5px] text-muted-foreground">
          {hint ?? `${ugx(unitPrice)} each`}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <span className="flex size-6 items-center justify-center rounded border text-muted-foreground">
          <Minus className="size-3" />
        </span>
        <span className="w-5 text-center text-[12px] font-bold tabular">{qty}</span>
        <span className="flex size-6 items-center justify-center rounded border text-muted-foreground">
          <Plus className="size-3" />
        </span>
      </div>
      <div className="w-14 shrink-0 text-right text-[12px] font-bold tabular">{ugx(unitPrice * qty)}</div>
      <Trash2 className="size-3.5 shrink-0 text-muted-foreground/50" />
    </li>
  );
}

function Row({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="flex items-baseline justify-between">
      <span className={muted ? "text-muted-foreground" : "font-medium"}>{label}</span>
      <span className={cn("tabular", muted ? "text-muted-foreground" : "font-semibold")}>{value}</span>
    </div>
  );
}

function FilterChip({
  active, onClick, children,
}: {
  active?: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
        active ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground hover:border-foreground/25",
      )}
    >
      {children}
    </button>
  );
}

function PayTile({
  method, icon: Icon, active, label,
}: {
  method: "cash" | "mtn_momo" | "airtel_money" | "credit" | "escrow";
  icon: React.ElementType;
  active?: boolean;
  label?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-1 rounded-lg border py-2 text-[10px] font-bold uppercase tracking-wide",
        active ? "border-brand bg-brand/12 text-foreground" : "bg-card text-muted-foreground",
      )}
    >
      <Icon className="size-4" />
      <PaymentChip method={method} showLabel={false} className="border-0 bg-transparent p-0" />
      <span>{label ?? (method === "mtn_momo" ? "MTN" : method === "airtel_money" ? "Airtel" : method === "cash" ? "Cash" : method === "credit" ? "Kukopa" : "Escrow")}</span>
    </div>
  );
}
