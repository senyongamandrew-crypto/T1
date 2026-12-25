/**
 * Serving conditions: one bottle, three prices, one shelf count.
 *
 * A bar or a depot sells the same crate of soda warm to carry, cold from the
 * chiller, or opened at the counter — at three different prices. The naive
 * model is three products (or three pack rows), and it breaks the shelf: three
 * rows means three stock counts, three reorder levels, and a "sold out" that is
 * only true for one of them.
 *
 * So a condition is a **price**, not a package:
 *
 *   - the stock movement is always `quantity × 1` base piece — the product's
 *     own base unit, the same count every other sale of that product uses;
 *   - the cart keeps a separate line per condition (a warm bottle and a cold
 *     one are different money), but both lines reserve from the same pool;
 *   - the till never invents a SKU, so reports, FEFO batches and reorder points
 *     stay single.
 *
 * Everything here is pure: `tests/serving.test.ts` pins it without a browser.
 */
import type { Product, ServingCondition, ServingPrice } from "@/types/domain";

/** The chips, in the order the till shows them: shelf first, bar last. */
export const SERVING_CONDITIONS: readonly ServingCondition[] = [
  "WARM_TAKEAWAY",
  "CHILLED_COUNTER",
  "DINE_IN_BAR",
] as const;

/** Anything a caller might hand us that carries a price list. */
type Priced = Pick<Product, "sell_price"> & { serving_prices?: ServingPrice[] | null };

const isCondition = (value: unknown): value is ServingCondition =>
  typeof value === "string" && (SERVING_CONDITIONS as readonly string[]).includes(value);

/**
 * The price list as the till should read it: known conditions only, no
 * duplicates, active first in chip order.
 *
 * Unknown condition strings are dropped rather than rendered — an old build's
 * typo must not put a "CHILLED" chip on a bottle that has no price for it.
 */
export function normaliseServingPrices(input: unknown): ServingPrice[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<ServingCondition>();
  const rows: ServingPrice[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Partial<ServingPrice>;
    if (!isCondition(row.condition) || seen.has(row.condition)) continue;
    const price = Math.round(Number(row.price_ugx));
    if (!Number.isFinite(price) || price <= 0) continue;
    seen.add(row.condition);
    rows.push({
      condition: row.condition,
      price_ugx: price,
      surcharge_ugx: row.surcharge_ugx == null ? null : Math.round(Number(row.surcharge_ugx)),
      is_active: row.is_active !== false,
    });
  }
  return SERVING_CONDITIONS.map((condition) => rows.find((row) => row.condition === condition)).filter(
    (row): row is ServingPrice => Boolean(row),
  );
}

/** The conditions a shop actually offers on this product, in chip order. */
export function activeServingPrices(product: { serving_prices?: ServingPrice[] | null }): ServingPrice[] {
  return normaliseServingPrices(product.serving_prices).filter((row) => row.is_active);
}

/** Is this product a drink with more than one condition priced? */
export function hasServingTiers(product: { serving_prices?: ServingPrice[] | null }): boolean {
  return activeServingPrices(product).length >= 1;
}

/** The tier for one condition, or null when the shop does not offer it. */
export function servingPriceFor(
  product: { serving_prices?: ServingPrice[] | null },
  condition: ServingCondition,
): ServingPrice | null {
  return activeServingPrices(product).find((row) => row.condition === condition) ?? null;
}

/**
 * The uplift over the shelf price, recomputed from the two prices.
 *
 * The stored `surcharge_ugx` is only ever a display convenience: if an owner
 * edits the shelf price later, the tier still charges exactly `price_ugx`.
 */
export function surchargeOf(priceUgx: number, sellPrice: number): number {
  return Math.round(priceUgx) - Math.round(sellPrice);
}

/**
 * Margin % at a condition, against the shelf's cost **per base piece**.
 *
 * Returns null when there is no cost to compare against (a brand-new product
 * with no delivery yet) — a 100% margin against zero cost is a lie, not a
 * number, and the form shows "—" instead.
 */
export function servingMarginPct(priceUgx: number, costPerBase: number): number | null {
  const price = Math.round(priceUgx);
  if (!Number.isFinite(price) || price <= 0) return null;
  if (!Number.isFinite(costPerBase) || costPerBase <= 0) return null;
  return ((price - costPerBase) / price) * 100;
}

/** Profit in whole shillings for one piece under a condition. */
export function servingProfitUgx(priceUgx: number, costPerBase: number): number | null {
  if (!Number.isFinite(costPerBase) || costPerBase <= 0) return null;
  return Math.round(Math.round(priceUgx) - costPerBase);
}

/**
 * Would this condition lose money?
 *
 * A cold bottle priced below what the shop paid for it is the single mistake
 * this engine exists to make visible, so the form flags it in red and the
 * product cannot be saved with a loss-making active tier.
 */
export function isBelowCost(priceUgx: number, costPerBase: number): boolean {
  if (!Number.isFinite(costPerBase) || costPerBase <= 0) return false;
  return Math.round(priceUgx) < costPerBase;
}

/**
 * The pricing a till line should use.
 *
 * `unitPrice` is per base piece by definition, so the caller pairs this with a
 * base-unit line (multiplier 1). The function is deliberately tiny and total:
 * an inactive or unknown condition falls back to the product's shelf price, so
 * a stale chip in a cached page can never charge zero.
 */
export function priceForCondition(product: Priced, condition: ServingCondition | null): number {
  if (!condition) return Math.round(product.sell_price);
  const tier = servingPriceFor(product, condition);
  return tier ? tier.price_ugx : Math.round(product.sell_price);
}
