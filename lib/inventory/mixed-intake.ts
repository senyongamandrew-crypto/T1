/**
 * Mixed-size intake arithmetic — one product, many package sizes, one delivery.
 *
 * A duka does not buy "126 bottles of Rockboom"; it buys **5 cartons and 6
 * bottles** off the same lorry. The old intake screen could only say one size per
 * product, so the clerk either lied about the cartons or entered two products —
 * and the shelf, the invoice and the weighted average all drifted apart.
 *
 * The rules this file exists to protect, in the order they bite:
 *
 *   1. **Every size row is its own money.** `24 × 750` and `6 × 750` are two
 *      lines that add to 94 500, and the base units add to 126. A size row never
 *      has to borrow from another to be right.
 *
 *   2. **Nothing rounds until the screen prints it.** A tin at
 *      `24 500 ÷ 12 = 2 041.666…` stays that number in state; twelve loose tins
 *      are `24 500` exactly, never `24 504` (which is what rounding the pack
 *      cost to 2 042 first invents) and never `24 492`.
 *
 *   3. **Cost and quantity are two ways into the same fact.** A clerk can type
 *      the pack cost or the line total; the other follows, exactly, with no
 *      accumulated drift from the last keystroke.
 *
 * Pure functions only — `tests/mixed-intake.test.ts` pins them without a
 * database, and the sheet imports exactly these.
 */

/** One size row on a delivery. Numbers, not drafts: the screen owns the drafts. */
export type SizeEntry = {
  /** Stable key for React and for the saved-pack map. */
  key: string;
  /** Whole base units in ONE package of this size (a carton of 24 → 24). */
  pieces: number;
  /** Packages received. */
  quantity: number;
  /** Exact UGX for one package, never rounded in state. */
  packCost: number;
  /** Exact UGX for the whole row, never rounded in state. */
  lineCost: number;
  /**
   * Which of the two the clerk last touched. Quantity edits then keep that one
   * fixed and move the other — typing "12 tins" must not silently re-price the
   * tin the clerk just set.
   */
  anchor: "pack" | "line";
};

export type IntakeTotals = {
  /** Whole base units across every row. */
  baseUnits: number;
  /** Exact money across every row (float, unrounded). */
  cost: number;
  /** The same money as the invoice will print it. */
  roundedCost: number;
  /** Rows that actually carry something. */
  rows: number;
};

const finite = (value: number, fallback = 0) =>
  Number.isFinite(value) ? value : fallback;

/** Packages × pieces. Integer, because both inputs are whole numbers. */
export function sizeUnits(size: Pick<SizeEntry, "quantity" | "pieces">): number {
  const quantity = Math.max(0, Math.round(finite(size.quantity)));
  const pieces = Math.max(1, Math.round(finite(size.pieces, 1)));
  return quantity * pieces;
}

/** What one base unit cost on this row: `2 041.666…` for a tin, exactly. */
export function sizeBaseCost(size: Pick<SizeEntry, "pieces" | "packCost">): number {
  const pieces = Math.max(1, Math.round(finite(size.pieces, 1)));
  return Math.max(0, finite(size.packCost)) / pieces;
}

/** The exact money on one row. */
export function sizeCost(size: Pick<SizeEntry, "quantity" | "packCost">): number {
  return Math.max(0, Math.round(finite(size.quantity))) * Math.max(0, finite(size.packCost));
}

/** Everything a footer, a card or the delivery itself needs to know. */
export function intakeTotals(sizes: readonly SizeEntry[]): IntakeTotals {
  let baseUnits = 0;
  let cost = 0;
  let rows = 0;
  for (const size of sizes) {
    if (Math.round(finite(size.quantity)) <= 0) continue;
    baseUnits += sizeUnits(size);
    cost += sizeCost(size);
    rows += 1;
  }
  return { baseUnits, cost, roundedCost: Math.round(cost), rows };
}

/* -------------------------------------------------------------------------- */
/* Two-way editing                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A new quantity. The row keeps whichever cost the clerk set last:
 *
 *   · anchored on the pack → the line total follows (`12 × 2 041.666…`)
 *   · anchored on the line → the pack cost follows (`24 500 ÷ 12`)
 */
export function withQuantity(size: SizeEntry, quantity: number): SizeEntry {
  const next = Math.max(0, Math.round(finite(quantity)));
  const pieces = Math.max(1, Math.round(finite(size.pieces, 1)));
  const merged: SizeEntry = { ...size, pieces, quantity: next };
  if (size.anchor === "line") {
    merged.packCost = next > 0 ? Math.max(0, finite(size.lineCost)) / next : Math.max(0, finite(size.packCost));
    merged.lineCost = Math.max(0, finite(size.lineCost));
  } else {
    merged.packCost = Math.max(0, finite(size.packCost));
    merged.lineCost = merged.packCost * next;
  }
  return merged;
}

/** The clerk typed what ONE pack cost — the line total follows, exactly. */
export function withPackCost(size: SizeEntry, packCost: number): SizeEntry {
  const cost = Math.max(0, finite(packCost));
  const quantity = Math.max(0, Math.round(finite(size.quantity)));
  return { ...size, anchor: "pack", packCost: cost, lineCost: cost * quantity };
}

/** The clerk typed what the WHOLE row cost — the pack cost follows, exactly. */
export function withLineCost(size: SizeEntry, lineCost: number): SizeEntry {
  const cost = Math.max(0, finite(lineCost));
  const quantity = Math.max(0, Math.round(finite(size.quantity)));
  return {
    ...size,
    anchor: "line",
    lineCost: cost,
    packCost: quantity > 0 ? cost / quantity : cost,
  };
}

/**
 * The clerk changed the size of the package (24 → 12). One pack of the new size
 * is *not* one pack of the old size, so the pack cost is re-priced from the base
 * unit cost — the honest reading of "this carton now holds 12".
 */
export function withPieces(size: SizeEntry, pieces: number, packCost?: number): SizeEntry {
  const nextPieces = Math.max(1, Math.round(finite(pieces, 1)));
  const perBase = sizeBaseCost(size);
  const cost = packCost != null && Number.isFinite(packCost) ? Math.max(0, packCost) : perBase * nextPieces;
  const quantity = Math.max(0, Math.round(finite(size.quantity)));
  return {
    ...size,
    pieces: nextPieces,
    anchor: "pack",
    packCost: cost,
    lineCost: cost * quantity,
  };
}

/* -------------------------------------------------------------------------- */
/* What a pack should cost before the clerk types anything                     */
/* -------------------------------------------------------------------------- */

/**
 * The best guess for one package of `pieces` base units, from live state — the
 * newest delivery's own cost first, because that is the supplier's price today.
 *
 *   1. **the last batch's cost per base unit** — the price on the most recent
 *      lorry, saved by `receiveStock` at four decimals;
 *   2. **the shelf's weighted average** — a shop that has never received this
 *      product still has a buying price on the card;
 *   3. **`product.cost_price` ÷ its default pack** — the figure the product was
 *      created with.
 *
 * Never rounded: a tin at 2 041.666… stays that, so twelve of them are 24 500.
 */
export function suggestedPackCost(input: {
  pieces: number;
  lastBatchBaseCost?: number | null;
  averageBaseCost?: number | null;
  costPrice?: number | null;
  defaultPackSize?: number | null;
}): number {
  const pieces = Math.max(1, Math.round(finite(input.pieces, 1)));
  const candidates = [
    input.lastBatchBaseCost,
    input.averageBaseCost,
    input.costPrice != null && input.defaultPackSize != null && input.defaultPackSize > 0
      ? input.costPrice / input.defaultPackSize
      : null,
  ];
  for (const candidate of candidates) {
    if (candidate != null && Number.isFinite(candidate) && candidate > 0) {
      return Math.max(0, candidate) * pieces;
    }
  }
  return 0;
}

/**
 * The weighted average a delivery will leave behind:
 * `(existingQty × existingAvg + deliveryCost) ÷ (existingQty + deliveryUnits)`.
 *
 * Shown on the card as "new average" before the save, so the owner can see the
 * effect of a price change instead of discovering it a week later.
 */
export function blendedBaseCost(input: {
  onHand: number;
  averageBaseCost: number;
  addedUnits: number;
  addedCost: number;
}): number {
  const onHand = Math.max(0, finite(input.onHand));
  const added = Math.max(0, finite(input.addedUnits));
  const total = onHand + added;
  if (total <= 0) return 0;
  const existing = onHand * Math.max(0, finite(input.averageBaseCost));
  return (existing + Math.max(0, finite(input.addedCost))) / total;
}

/**
 * The rounding shillings a card's rows may need so that the rows add up to the
 * card's rounded total. Not used to price anything — used by the screen to prove
 * `Σ rows = total` when a supplier's invoice lands a shilling away.
 */
export function rowRounding(costs: readonly number[], rounded: number): number[] {
  const clean = costs.map((cost) => Math.max(0, finite(cost)));
  const exact = clean.map((cost) => Math.round(cost));
  const drift = Math.round(rounded) - exact.reduce((sum, cost) => sum + cost, 0);
  if (drift === 0 || clean.length === 0) return exact;
  // Give the whole drift to the row with the largest fractional part — the same
  // habit `spreadInvoiceTotal` uses, so two screens never round differently.
  let index = 0;
  let best = -1;
  clean.forEach((cost, i) => {
    const fraction = cost - Math.floor(cost);
    if (fraction > best) {
      best = fraction;
      index = i;
    }
  });
  exact[index] += drift;
  return exact;
}
