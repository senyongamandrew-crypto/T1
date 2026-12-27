"use client";

import * as React from "react";
import { LayoutGrid, Mic, Plus, Search, ScanLine, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useFeature } from "@/lib/hooks/use-features";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { Category, ProductSellingUnit, ServingCondition } from "@/types/domain";
import { activeServingPrices } from "@/lib/pos/serving";
import { shortUnitLabel } from "@/lib/pos/cart";
import { ShelfBadge } from "@/features/inventory/shelf-badge";
import { hasChoices } from "@/lib/menu/kitchen";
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
  grouped = false,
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
  /** Group the tiles under their menu section headings (a kitchen, not a shelf). */
  grouped?: boolean;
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

  /**
   * The menu's own sections. A bar sells "Food", "Drinks", "Combos" and
   * "Extras", and those headings are how a waiter finds a plate; a retail shelf
   * keeps its flat grid, because a kiosk has one category and no menu.
   */
  const groups = React.useMemo(() => {
    if (!grouped || category) return [{ key: "all", name: null as string | null, emoji: null as string | null, items: filtered }];
    const byId = new Map(categories.map((c) => [c.id, c]));
    const buckets = new Map<string, { key: string; name: string | null; emoji: string | null; items: PosProduct[] }>();
    for (const product of filtered) {
      const key = product.category_id ?? "__none";
      const bucket = buckets.get(key) ?? {
        key,
        name: byId.get(key)?.name ?? null,
        emoji: byId.get(key)?.emoji ?? null,
        items: [],
      };
      bucket.items.push(product);
      buckets.set(key, bucket);
    }
    return [...buckets.values()].sort((a, b) => a.items[0].name.localeCompare(b.items[0].name));
  }, [filtered, grouped, category, categories]);

  return (
    <div className="space-y-2.5">
      {/* search + voice + scan ------------------------------------------- */}
      <div className="flex gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={grouped ? t("pos.searchMenu") : t("pos.search")}
            aria-label={grouped ? t("pos.searchMenu") : t("pos.search")}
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
        <Chip active={category === null} onClick={() => onCategory(null)} thumb={null}>
          {t("pos.all")}
        </Chip>
        {categories.map((c) => (
          <Chip key={c.id} active={category === c.id} onClick={() => onCategory(c.id)} thumb={c.emoji ?? "🍴"}>
            {c.name}
          </Chip>
        ))}
      </div>

      {/* grid — grouped by the menu's own sections when the shop is a kitchen */}
      <div className="space-y-3">
        {groups.map((group) => (
          <section key={group.key} aria-label={group.name ?? undefined}>
            {group.name ? (
              <h3 className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wide text-muted-foreground">
                {group.emoji ? <span aria-hidden>{group.emoji}</span> : null}
                {group.name}
                <span className="rounded bg-muted px-1 text-[9.5px] font-bold tabular text-muted-foreground">
                  {group.items.length}
                </span>
              </h3>
            ) : null}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
              {group.items.map((p) =>
                grouped ? (
                  <MenuCard
                    key={p.id}
                    product={p}
                    servingOn={servingOn}
                    onPick={onPick}
                  />
                ) : (
                  <ProductTile
                    key={p.id}
                    product={p}
                    packOn={packOn}
                    servingOn={servingOn}
                    shelvesOn={shelvesOn}
                    onPick={onPick}
                  />
                ),
              )}
            </div>
          </section>
        ))}
        {filtered.length === 0 && (
          <div className="border-y border-border py-8 text-center text-[12px] text-muted-foreground">
            {t("common.noResults")}
          </div>
        )}
      </div>
    </div>
  );
}

/** A category chip: the section's own emoji in a small frame, then its name. */
function Chip({
  active,
  onClick,
  thumb,
  children,
}: {
  active: boolean;
  onClick: () => void;
  /**
   * The category's own emoji. `null` asks for the neutral grid mark instead —
   * "All" is not a dish, and a plate emoji on a duka's chip would be a lie.
   */
  thumb?: string | null;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border pl-1 pr-3 text-[11.5px] font-semibold transition-colors",
        active
          ? "border-brand bg-brand text-brand-foreground shadow-sm"
          : "border-border bg-card text-muted-foreground hover:border-brand/40 hover:text-foreground",
      )}
    >
      {thumb === null ? (
        <span
          aria-hidden
          className={cn(
            "flex size-7 items-center justify-center rounded-md",
            active ? "bg-white/20" : "bg-muted",
          )}
        >
          <LayoutGrid className="size-3.5" />
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            "flex size-7 items-center justify-center rounded-md text-[14px]",
            active ? "bg-white/20" : "bg-muted",
          )}
        >
          {thumb}
        </span>
      )}
      {children}
    </button>
  );
}

/**
 * One dish on a menu grid.
 *
 * The card is the menu, so it carries exactly what a guest or a waiter looks for
 * and nothing the shop keeps to itself: a picture, the **full name over two
 * lines**, the price the customer pays, whether it can be ordered, and one
 * button. Buying cost, margin and the SKU stay in Stock Control — a waiter
 * holding the phone to a table is not the person the shop buys from.
 *
 * A dish with accompaniments opens the side picker from that button; a dish
 * without one goes straight into the invoice.
 */
function MenuCard({
  product: p,
  servingOn,
  onPick,
}: {
  product: PosProduct;
  servingOn: boolean;
  onPick: (p: PosProduct, unit: ProductSellingUnit | null, serving?: ServingCondition | null) => void;
}) {
  const { t } = useI18n();
  const soldOut = Boolean(p.sold_out);
  const out = soldOut || (p.track_stock && p.stock <= 0);
  const servings = servingOn ? activeServingPrices(p) : [];
  const asks = hasChoices(p);
  const price = p.sell_unit?.retail_price ?? p.sell_price;

  return (
    <article
      className={cn(
        "group flex flex-col overflow-hidden rounded-xl border bg-card transition-shadow",
        out ? "opacity-70" : "hover:border-brand/40 hover:shadow-raised",
      )}
    >
      {/* the picture: a photo when the owner uploaded one, the dish's own emoji
          when they did not — never an empty grey box */}
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
        {p.menu_photo_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={p.menu_photo_url}
            alt=""
            loading="lazy"
            className={cn("size-full object-cover transition-transform duration-300", out ? "grayscale" : "group-hover:scale-[1.03]")}
          />
        ) : (
          <span className="flex size-full items-center justify-center text-[34px] leading-none" aria-hidden>
            {p.emoji ?? "🍽️"}
          </span>
        )}
        {soldOut ? (
          <span className="absolute left-2 top-2 rounded-md bg-card/95 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-destructive shadow-sm">
            {t("pos.soldOut")}
          </span>
        ) : p.track_stock && p.stock <= 0 ? (
          <span className="absolute left-2 top-2 rounded-md bg-card/95 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-destructive shadow-sm">
            {t("pos.outOfStock")}
          </span>
        ) : p.track_stock && p.stock <= p.reorder ? (
          <span className="absolute left-2 top-2 rounded-md bg-card/95 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-warning shadow-sm">
            {t("pos.lowStock")}
          </span>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-1 p-2.5">
        <h3 className="line-clamp-2 min-h-[2.5em] text-[12.5px] font-semibold leading-tight">{p.name}</h3>
        {p.menu_description ? (
          <p className="line-clamp-1 text-[10px] leading-snug text-muted-foreground">{p.menu_description}</p>
        ) : null}
        <div className="mt-auto flex items-baseline gap-1 pt-0.5">
          <span className="font-display text-[15px] font-bold tabular">{ugxPlain(price)}</span>
          <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
            {p.sell_unit ? shortUnitLabel(p.sell_unit) : t("pos.each")}
          </span>
        </div>

        {servings.length > 0 && !out ? (
          <div className="flex flex-wrap gap-1">
            {servings.map((tier) => (
              <button
                key={tier.condition}
                type="button"
                onClick={() => onPick(p, null, tier.condition)}
                title={`${t(SERVING_CHIP[tier.condition])} · ${ugxPlain(tier.price_ugx)}`}
                className="inline-flex h-6 items-center rounded border border-border px-1.5 text-[9px] font-bold tabular text-muted-foreground transition-colors hover:border-brand/40 hover:text-foreground"
              >
                {t(SERVING_CHIP[tier.condition])}
                <span className="ml-1 opacity-70">{ugxPlain(tier.price_ugx)}</span>
              </button>
            ))}
          </div>
        ) : null}

        <Button
          size="sm"
          variant={out ? "outline" : "default"}
          disabled={out}
          onClick={() => onPick(p, p.sell_unit)}
          className="mt-1.5 w-full gap-1.5"
        >
          {out ? (
            t("pos.unavailable")
          ) : (
            <>
              <Plus className="size-3.5" aria-hidden />
              {asks ? t("pos.order") : t("pos.add")}
            </>
          )}
        </Button>
      </div>
    </article>
  );
}

/**
 * One tile on the till.
 *
 * The rules it encodes are the till's, not the shelf's:
 *
 *   · a dish the kitchen marked **sold out** is greyed and refuses the tap,
 *     even though it has no stock count of its own;
 *   · a dish with **choices** shows a small "choices" mark, so the waiter knows
 *     a dialog is coming before they tap it;
 *   · a plate is sold one at a time — the pack chips are for sacks and crates.
 */
function ProductTile({
  product: p,
  packOn,
  servingOn,
  shelvesOn,
  onPick,
}: {
  product: PosProduct;
  packOn: boolean;
  servingOn: boolean;
  shelvesOn: boolean;
  onPick: (p: PosProduct, unit: ProductSellingUnit | null, serving?: ServingCondition | null) => void;
}) {
  const { t } = useI18n();
  const soldOut = Boolean(p.sold_out);
  const out = soldOut || (p.track_stock && p.stock <= 0);
  const low = !soldOut && p.track_stock && p.stock > 0 && p.stock <= p.reorder;
  const packs = packOn && p.units.length > 1 ? p.units : [];
  const servings = servingOn ? activeServingPrices(p) : [];
  const choices = hasChoices(p);

  return (
    <div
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
            {p.emoji ?? "🍽️"}
          </span>
          {soldOut ? (
            <span className="rounded bg-destructive/12 px-1 py-0.5 text-[9px] font-bold text-destructive">
              {t("pos.soldOut")}
            </span>
          ) : p.track_stock ? (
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
          ) : null}
        </div>
        <div className="mt-1">
          <div className="line-clamp-2 text-[11.5px] font-semibold leading-tight">{p.name}</div>
          {shelvesOn && p.shelf_bin ? <ShelfBadge bin={p.shelf_bin} className="mt-0.5" /> : null}
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="font-display text-[13px] font-bold tabular">
              {ugxPlain(p.sell_unit?.retail_price ?? p.sell_price)}
            </span>
            {p.sell_unit ? (
              <span className="truncate text-[9px] uppercase tracking-wide text-muted-foreground">
                {shortUnitLabel(p.sell_unit)}
              </span>
            ) : null}
          </div>
          {choices ? (
            <span className="mt-1 inline-flex items-center gap-1 rounded border border-dashed px-1 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pos.hasChoices")}
            </span>
          ) : null}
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
}
