"use client";

import * as React from "react";
import { Mic, Search, ScanLine, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useFeature } from "@/lib/hooks/use-features";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Category, ProductSellingUnit, ServingCondition } from "@/types/domain";
import { activeServingPrices } from "@/lib/pos/serving";
import { shortUnitLabel } from "@/lib/pos/cart";
import { ShelfBadge } from "@/features/inventory/shelf-badge";
import type { PosProduct } from "./use-pos-data";

/** The three chips read short at the counter: Shelf / Cold / Bar. */
const SERVING_CHIP: Record<ServingCondition, "serving.shortWarm" | "serving.shortCold" | "serving.shortBar"> = {
  WARM_TAKEAWAY: "serving.shortWarm",
  CHILLED_COUNTER: "serving.shortCold",
  DINE_IN_BAR: "serving.shortBar",
};

export function ProductBrowser({
  products,
  categories,
  query,
  onQuery,
  category,
  onCategory,
  onPick,
  onVoice,
  onScan,
}: {
  products: PosProduct[];
  categories: Category[];
  query: string;
  onQuery: (v: string) => void;
  category: string | null;
  onCategory: (v: string | null) => void;
  /**
   * Second argument is the pack that was tapped; the card's own tap = default.
   * Third is the serving condition when a cold/bar chip was tapped — that line
   * sells one base piece at the condition's price, from the same shelf count.
   */
  onPick: (p: PosProduct, unit: ProductSellingUnit | null, serving?: ServingCondition | null) => void;
  onVoice: () => void;
  onScan: () => void;
}) {
  const { t } = useI18n();
  // A shop without a scanner is not shown a scanner, and a shop that sells one
  // size at a time gets a plain card instead of a row of pack chips.
  const scanOn = useFeature("barcode_scanning");
  const packOn = useFeature("multi_pack_units");
  const servingOn = useFeature("serving_price_tiers");
  // The bin code is how the counter finds the tin without leaving the queue —
  // only for a shop that keeps a shelf map.
  const shelvesOn = useFeature("shelf_locations");

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (category && p.category_id !== category) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.name_lg ?? "").toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode ?? "").includes(q)
      );
    });
  }, [products, query, category]);

  return (
    <div className="space-y-2.5">
      {/* search + voice + scan ------------------------------------------- */}
      <div className="flex gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={t("pos.search")}
            aria-label={t("pos.search")}
            className="h-12 w-full rounded-md border border-input bg-card pl-8 pr-9 text-[14px] font-medium tabular placeholder:font-normal placeholder:text-muted-foreground/70 focus-visible:border-foreground/50 focus-visible:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQuery("")}
              aria-label={t("common.clear")}
              className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onVoice}
          className="tap flex h-12 shrink-0 items-center gap-1.5 rounded-md border border-brand/30 bg-brand-soft px-3 text-[12px] font-bold text-brand-ink transition-colors hover:border-brand/70"
        >
          <Mic className="size-4" />
          <span className="hidden sm:inline">{t("pos.voice")}</span>
        </button>
        {scanOn ? (
        <button
          type="button"
          onClick={onScan}
          aria-label={t("sell.scan")}
          className="tap flex size-12 shrink-0 items-center justify-center rounded-md border border-input bg-card text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ScanLine className="size-4" />
        </button>
        ) : null}
      </div>

      {/* categories ------------------------------------------------------- */}
      <div className="-mx-0.5 flex gap-1.5 overflow-x-auto px-0.5 pb-0.5 no-scrollbar">
        <Chip active={category === null} onClick={() => onCategory(null)}>
          {t("pos.all")}
        </Chip>
        {categories.map((c) => (
          <Chip key={c.id} active={category === c.id} onClick={() => onCategory(c.id)}>
            <span className="mr-1">{c.emoji}</span>
            {c.name}
          </Chip>
        ))}
      </div>

      {/* grid -------------------------------------------------------------- */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {filtered.map((p) => {
          const out = p.track_stock && p.stock <= 0;
          const low = p.track_stock && p.stock > 0 && p.stock <= p.reorder;
          // One tap sells the till's default pack; the chips below sell any other
          // size without opening a dialog — a sack and a half-kilo are two taps.
          const packs = packOn && p.units.length > 1 ? p.units : [];
          // Warm / cold / bar chips: only a drink the shop actually priced.
          const servings = servingOn ? activeServingPrices(p) : [];
          return (
            <div
              key={p.id}
              className={cn(
                "flex min-h-[92px] flex-col rounded-md border bg-card p-2.5 transition-colors",
                out ? "opacity-60" : "hover:border-brand/50",
              )}
            >
              <button
                type="button"
                onClick={() => onPick(p, p.sell_unit)}
                disabled={out}
                className={cn(
                  "flex flex-1 flex-col justify-between text-left",
                  out ? "cursor-not-allowed" : "active:translate-y-px",
                )}
              >
                <div className="flex items-start justify-between gap-1">
                  <span className="text-[19px] leading-none" aria-hidden>
                    {p.emoji ?? "📦"}
                  </span>
                  {p.track_stock && (
                    <span
                      className={cn(
                        "rounded px-1 py-0.5 text-[9px] font-bold tabular",
                        out
                          ? "bg-destructive/12 text-destructive"
                          : low
                            ? "bg-warning/15 text-warning"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {out ? t("pos.outOfStock") : p.stock}
                    </span>
                  )}
                </div>
                <div className="mt-1">
                  <div className="line-clamp-2 text-[11.5px] font-semibold leading-tight">{p.name}</div>
                  {shelvesOn && p.shelf_bin ? (
                    <ShelfBadge bin={p.shelf_bin} className="mt-0.5" />
                  ) : null}
                  <div className="mt-0.5 flex items-baseline gap-1">
                    <span className="font-display text-[13px] font-bold tabular">
                      {ugxPlain(p.sell_unit?.retail_price ?? p.sell_price)}
                    </span>
                    {p.sell_unit && (
                      <span className="truncate text-[9px] uppercase tracking-wide text-muted-foreground">
                        {shortUnitLabel(p.sell_unit)}
                      </span>
                    )}
                  </div>
                </div>
              </button>

              {servings.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1 border-t border-dashed pt-1.5">
                  {servings.map((tier) => (
                    <button
                      key={tier.condition}
                      type="button"
                      onClick={() => onPick(p, null, tier.condition)}
                      className="inline-flex h-7 items-center rounded border border-border px-1.5 text-[9.5px] font-bold tabular text-muted-foreground transition-colors hover:border-brand/40 hover:text-foreground"
                      title={`${t(SERVING_CHIP[tier.condition])} · ${ugxPlain(tier.price_ugx)}`}
                    >
                      {t(SERVING_CHIP[tier.condition])}
                      <span className="ml-1 opacity-70">{ugxPlain(tier.price_ugx)}</span>
                    </button>
                  ))}
                </div>
              )}

              {packs.length > 0 && !out && (
                <div className="mt-1.5 flex flex-wrap gap-1 border-t border-dashed pt-1.5">
                  {packs.map((unit) => (
                    <button
                      key={unit.id}
                      type="button"
                      onClick={() => onPick(p, unit)}
                      className={cn(
                        "inline-flex h-7 items-center rounded border px-1.5 text-[9.5px] font-bold tabular transition-colors",
                        unit.is_default_sale_unit
                          ? "border-brand/40 bg-brand-soft text-brand-ink"
                          : "border-border text-muted-foreground hover:border-brand/40 hover:text-foreground",
                      )}
                      title={`${unit.unit_name} · ${ugxPlain(unit.retail_price)}`}
                    >
                      {shortUnitLabel(unit)}
                      <span className="ml-1 opacity-70">{ugxPlain(unit.retail_price)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="col-span-full border-y border-border py-8 text-center text-[12px] text-muted-foreground">
            {t("common.noResults")}
          </div>
        )}
      </div>
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-9 shrink-0 items-center rounded-md border px-3 text-[11.5px] font-semibold transition-colors",
        active
          ? "border-brand bg-brand text-brand-foreground"
          : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}
