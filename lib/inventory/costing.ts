/**
 * Inventory arithmetic that money depends on.
 *
 * Every function here is pure so `scripts/check-inventory.ts` can pin the
 * behaviour without a browser. All amounts are whole UGX.
 */

import type { ProductUnit } from "@/types/domain";

const DAY = 86_400_000;

/** Midnight-normalised day key (YYYY-MM-DD) so "expires today" never drifts. */
export function dayKey(input: Date | string): string {
  const d = typeof input === "string" ? new Date(input) : input;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
    .toISOString()
    .slice(0, 10);
}

/**
 * Weighted average cost after a delivery.
 *
 *   newAvg = (qtyOnHand × currentAvg + qtyIn × unitCost) / (qtyOnHand + qtyIn)
 *
 * Two things this must get right, because both are real shop problems:
 *  - A delivery onto an empty shelf takes the supplier's price outright
 *    (there is no "old" stock to average against).
 *  - The result is rounded to whole shillings. UGX has no cents, and a fraction
 *    that lingers in the average turns into a phantom profit line later.
 */
export function weightedAverageCost(input: {
  quantity: number;
  avgCost: number;
  inQuantity: number;
  inUnitCost: number;
}): { avgCost: number; value: number } {
  const onHand = Math.max(0, Math.round(input.quantity));
  const inQty = Math.max(0, Math.round(input.inQuantity));
  const total = onHand + inQty;
  if (total <= 0) return { avgCost: Math.round(input.inUnitCost), value: 0 };
  const value = onHand * input.avgCost + inQty * input.inUnitCost;
  return { avgCost: Math.round(value / total), value };
}

/** Gross margin on the shelf price: (sell − cost) / sell. */
export function marginPct(costPrice: number, sellPrice: number): number {
  if (sellPrice <= 0) return 0;
  return ((sellPrice - costPrice) / sellPrice) * 100;
}

/** Mark-up on cost — what a trader usually quotes ("I add 30%"). */
export function markupPct(costPrice: number, sellPrice: number): number {
  if (costPrice <= 0) return 0;
  return ((sellPrice - costPrice) / costPrice) * 100;
}

export type StockStatus = "ok" | "low" | "out";

export function stockStatus(quantity: number, reorderLevel: number): StockStatus {
  if (quantity <= 0) return "out";
  if (quantity <= Math.max(1, reorderLevel)) return "low";
  return "ok";
}

export type ExpiryState = "none" | "expired" | "soon" | "ok";

/** "Soon" is 30 days: the window in which a duka can still push the stock. */
export const EXPIRY_SOON_DAYS = 30;

export function daysToExpiry(expiryDate: string | null | undefined, now: Date = new Date()): number | null {
  if (!expiryDate) return null;
  const expiryKey = dayKey(expiryDate);
  if (Number.isNaN(new Date(expiryKey).getTime())) return null;
  // Compare calendar days, not instants: "expires the 26th" is still good on
  // the 26th at 11:30 pm, and expired at one minute past midnight.
  const expiry = new Date(`${expiryKey}T00:00:00.000Z`).getTime();
  const today = new Date(`${dayKey(now)}T00:00:00.000Z`).getTime();
  return Math.round((expiry - today) / DAY);
}

export function expiryState(expiryDate: string | null | undefined, now: Date = new Date()): ExpiryState {
  const days = daysToExpiry(expiryDate, now);
  if (days === null) return "none";
  if (days < 0) return "expired";
  if (days <= EXPIRY_SOON_DAYS) return "soon";
  return "ok";
}

/**
 * How many units to order.
 *
 * The rule the shop actually uses: bring the shelf back to twice its reorder
 * point, so one delivery covers a normal week and the next order is not due
 * the day after. Never suggest zero for a product that is short.
 */
export function suggestedOrderQuantity(quantity: number, reorderLevel: number): number {
  const target = Math.max(1, reorderLevel) * 2;
  return Math.max(target - Math.max(0, quantity), 1);
}

/**
 * How many PACKAGES to order — the number the supplier can actually load.
 *
 * `suggestedOrderQuantity` speaks base units, which the wholesaler cannot pick
 * from a shelf: "24 000 of posho" is not a line item, "12 × 2 Kg" is. So the
 * shortfall is measured in base units and then rounded UP to whole packs of the
 * size being ordered — a sack of 50 kg covers a 28 kg gap in one go.
 */
export function suggestedOrderPacks(input: {
  /** Base units on the shelf right now. */
  stock: number;
  /** Base units at which the shelf is called low. */
  reorder: number;
  /** Base units in one package being ordered. */
  packSize: number;
}): number {
  const packSize = Math.max(1, Math.round(input.packSize));
  const target = Math.max(1, input.reorder) * 2;
  // Always at least one pack: a product on the order list is a product the shop
  // has decided to buy, even if the arithmetic says it is not short yet.
  const shortfall = Math.max(target - Math.max(0, input.stock), packSize);
  return Math.max(1, Math.ceil(shortfall / packSize));
}

/**
 * What one package costs at a per-base-unit average — the only place buying and
 * selling prices are allowed to meet. A 2 kg pack of posho averaged at 2.80/g
 * is a 5 600 pack, and that is the number the shelf, the order and the
 * write-off all have to agree on.
 */
export function packCost(perBaseCost: number, baseUnitMultiplier: number): number {
  const multiplier = Math.max(1, Math.round(baseUnitMultiplier));
  return Math.round(Math.max(0, perBaseCost) * multiplier);
}

/** Cost of a purchase-order basket. */
export function purchaseOrderTotal(items: { quantity: number; unit_cost: number }[]): number {
  return items.reduce((sum, item) => sum + Math.round(item.quantity) * Math.round(item.unit_cost), 0);
}

/** Money sitting on the shelf, at cost and at retail. */
export function shelfValue(rows: { quantity: number; avg_cost: number; sell_price: number }[]) {
  return rows.reduce(
    (acc, row) => {
      const qty = Math.max(0, row.quantity);
      acc.cost += qty * row.avg_cost;
      acc.retail += qty * row.sell_price;
      return acc;
    },
    { cost: 0, retail: 0 },
  );
}

export const UNIT_LABELS: Record<ProductUnit, string> = {
  pcs: "pcs",
  kg: "kg",
  g: "g",
  litre: "L",
  ml: "ml",
  box: "box",
  crate: "crate",
  pack: "pack",
  tablet: "tab",
  roll: "roll",
  bag: "bag",
  // Hospitality. The label is the word the customer says at the counter, so a
  // receipt that says "1 plate" reads like the order, not like a warehouse.
  plate: "plate",
  portion: "portion",
  dish: "dish",
  bowl: "bowl",
  platter: "platter",
  glass: "glass",
  shot: "shot",
  bottle: "bottle",
  jug: "jug",
  can: "can",
  bunch: "bunch",
  tray: "tray",
  sack: "sack",
};

/** "3 box", "12 pcs" — never "3 boxs". */
export function unitLabel(quantity: number, unit: ProductUnit): string {
  const label = UNIT_LABELS[unit];
  return `${quantity} ${label}`;
}
