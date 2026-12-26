/**
 * Quick restock — the maths behind "the lorry just left, I scanned a carton".
 *
 * Everything here is pure so the sheet cannot disagree with the database: the
 * base units, the money that left the drawer, the new average cost and the
 * margin are computed once, in one place, and the writer (`receiveStock`) is
 * handed those numbers rather than re-deriving them.
 *
 * The one number the owner must never have to work out is *pieces × packs*.
 */

export type QuickRestockInput = {
  /** Pieces in one package — the carton's own count, e.g. 24. */
  pieces: number;
  /** Packages received. */
  quantity: number;
  /** What the supplier charged for ONE package. */
  costPerPack: number;
  /** What this package sells for, per package. */
  sellPrice: number;
  /** Shelf count before the delivery, in base units. */
  stockBefore: number;
  /** Average cost of one base unit before the delivery, to 4dp. */
  avgCostPerBaseBefore: number;
};

export type QuickRestockMath = {
  /** Whole packages, rounded to the piece. */
  packs: number;
  /** Base units the shelf gains. */
  baseQty: number;
  /** Money paid to the supplier for this line, whole shillings. */
  lineTotal: number;
  /** Cost of one base unit on this delivery, to 4dp. */
  costPerBase: number;
  /** Cost of one package at this delivery's price — the supplier's own figure. */
  costPerPack: number;
  /** Average cost of one base unit after the delivery, to 4dp. */
  avgCostPerBaseAfter: number;
  /** Shelf count after the delivery, in base units. */
  stockAfter: number;
  /** Margin on the package at this delivery's cost, in percent (1dp). */
  marginPct: number;
};

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Margin of a price over a cost, in percent. A cost of 0 has no meaningful %. */
export function marginPct(cost: number, price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (!Number.isFinite(cost) || cost <= 0) return 100;
  return Math.round(((price - cost) / price) * 1000) / 10;
}

/**
 * Blend the delivery into the shelf's average cost — the same weighted rule the
 * rest of the app uses (`calculateWeightedCost`), restated here in whole
 * shillings-friendly terms so the sheet can show it before the write.
 */
export function quickRestockMath(input: QuickRestockInput): QuickRestockMath {
  const pieces = Math.max(1, Math.round(input.pieces));
  const packs = Math.max(0, Math.round(input.quantity));
  const costPerPack = Math.max(0, Math.round(input.costPerPack));
  const sellPrice = Math.max(0, Math.round(input.sellPrice));

  const baseQty = packs * pieces;
  const lineTotal = packs * costPerPack;
  const costPerBase = baseQty > 0 ? round4(lineTotal / baseQty) : 0;
  const stockBefore = Math.max(0, input.stockBefore);
  const avgBefore = Math.max(0, input.avgCostPerBaseBefore);
  const stockAfter = stockBefore + baseQty;
  // Blended from the money actually spent (`lineTotal`), not from the 4dp
  // per-piece figure: a carton of 24 at 24 500 must not lift the average by
  // 24 × 1 020.8333 and leave the shelf a fraction of a shilling short.
  const avgCostPerBaseAfter =
    stockAfter > 0 ? round4((stockBefore * avgBefore + lineTotal) / stockAfter) : 0;

  return {
    packs,
    baseQty,
    lineTotal,
    costPerBase,
    costPerPack,
    avgCostPerBaseAfter,
    stockAfter,
    marginPct: marginPct(costPerPack, sellPrice),
  };
}

/**
 * "+4 × Carton · Oner Apple 500ml" — the toast after a save.
 *
 * The pack name is printed as the shop wrote it ("Carton", "Sack 50kg"), so the
 * app never invents a plural that is wrong for its own label.
 */
export function restockBanner(packs: number, unitName: string, productName: string): string {
  const count = Math.max(1, Math.round(packs));
  const unit = unitName.trim();
  return unit ? `+${count} × ${unit} · ${productName}` : `+${count} · ${productName}`;
}
