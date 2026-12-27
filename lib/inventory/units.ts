/**
 * Base-unit arithmetic — the one place where a shop's quantities are allowed
 * to change shape.
 *
 * The rule this file exists to protect:
 *
 *   A product has exactly ONE physical quantity, stored in its smallest base
 *   unit (piece, gram, millilitre, centimetre). Every sellable package —
 *   single piece, quarter kilo, 50 kg sack, carton of 100 — is a multiplier on
 *   that single number. Nothing is ever stored as a fraction, and no product is
 *   duplicated once per package size, so two counters scanning two different
 *   pack sizes can never disagree about what is on the shelf.
 *
 * Everything here is pure and integer-safe. `scripts/check-units.ts` and
 * `tests/units.test.ts` pin the behaviour without a browser.
 */
import type { ProductUnit } from "@/types/domain";

/** Base units are integers; anything else is a bug we refuse to store. */
export const MAX_BASE_QTY = Number.MAX_SAFE_INTEGER;

/**
 * Cost per base unit is held to four decimal places, in "micro-shillings"
 * (1 UGX = 10 000 micros). A 50 kg sack bought for UGX 180 000 costs 3.6 UGX
 * per gram — storing that as a whole shilling (4) would invent 20 000 UGX of
 * phantom profit on every sack, and storing it as a float would drift.
 */
export const COST_SCALE = 10_000;

export type UnitErrorCode = "quantity" | "multiplier" | "overflow" | "price";

export class UnitError extends Error {
  constructor(
    public code: UnitErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "UnitError";
  }
}

function assertMultiplier(multiplier: number): void {
  if (!Number.isFinite(multiplier) || !Number.isInteger(multiplier) || multiplier < 1) {
    throw new UnitError(
      "multiplier",
      `A package multiplier must be a whole number of base units (got ${multiplier}).`,
    );
  }
}

function assertCount(value: number, what: string): void {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new UnitError("quantity", `${what} must be a whole, non-negative number (got ${value}).`);
  }
}

/* -------------------------------------------------------------------------- */
/* Base units per product family                                               */
/* -------------------------------------------------------------------------- */

/**
 * Which unit a product's stock is actually counted in. A "kg" product is kept
 * in grams so a quarter-kilo is 250 of something, never 0.25 of anything.
 */
export const BASE_UNIT: Record<ProductUnit, ProductUnit> = {
  pcs: "pcs",
  kg: "g",
  g: "g",
  litre: "ml",
  ml: "ml",
  box: "box",
  crate: "crate",
  pack: "pack",
  tablet: "tablet",
  roll: "roll",
  bag: "bag",
  // A plate is one plate: the kitchen counts portions, not grams, and the
  // recipe is what converts a portion into grams of chicken.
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
  sack: "bag",
};

/** How many base units sit in one of the product's own packages. */
export const BASE_PER_PACKAGE: Partial<Record<ProductUnit, number>> = {
  kg: 1000,
  litre: 1000,
};

export function baseUnitOf(unit: ProductUnit): ProductUnit {
  return BASE_UNIT[unit] ?? unit;
}

/** 1 kg → 1000; 1 litre → 1000; 1 piece → 1. */
export function basePerPackage(unit: ProductUnit): number {
  return BASE_PER_PACKAGE[unit] ?? 1;
}

/* -------------------------------------------------------------------------- */
/* Quantity conversion                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Packages → base units. This is the only sanctioned way stock goes up.
 *
 *   toBaseUnits(1, 50_000)  // 1 sack  → 50 000 g
 *   toBaseUnits(3, 500)     // 3 half-kilos → 1 500 g
 */
export function toBaseUnits(quantity: number, baseUnitMultiplier: number): number {
  assertCount(quantity, "Quantity");
  assertMultiplier(baseUnitMultiplier);
  const base = quantity * baseUnitMultiplier;
  if (!Number.isSafeInteger(base)) {
    throw new UnitError(
      "overflow",
      `That is more base units than this device can count safely (${quantity} × ${baseUnitMultiplier}).`,
    );
  }
  return base;
}

export type BrokenDown = {
  /** How many whole packages the base quantity makes. */
  whole: number;
  /** Base units left over — smaller than one package. */
  remainder: number;
  /** True when the base quantity divides exactly into the package. */
  exact: boolean;
};

/**
 * Base units → packages, without rounding anything away.
 *
 *   fromBaseUnits(51_750, 50_000) // { whole: 1, remainder: 1 750, exact: false }
 */
export function fromBaseUnits(baseQty: number, baseUnitMultiplier: number): BrokenDown {
  assertCount(baseQty, "Base quantity");
  assertMultiplier(baseUnitMultiplier);
  const whole = Math.floor(baseQty / baseUnitMultiplier);
  const remainder = baseQty - whole * baseUnitMultiplier;
  return { whole, remainder, exact: remainder === 0 };
}

/**
 * Break a base quantity into a package breakdown, largest first — how a
 * shopkeeper would say it out loud ("one sack, three half-kilos and a quarter").
 */
export function splitBaseUnits(
  baseQty: number,
  multipliers: number[],
): { multiplier: number; packages: number }[] {
  assertCount(baseQty, "Base quantity");
  const ordered = [...new Set(multipliers)].sort((a, b) => b - a);
  let left = baseQty;
  const out: { multiplier: number; packages: number }[] = [];
  for (const multiplier of ordered) {
    assertMultiplier(multiplier);
    const packages = Math.floor(left / multiplier);
    if (packages > 0) {
      out.push({ multiplier, packages });
      left -= packages * multiplier;
    }
  }
  if (left > 0) out.push({ multiplier: 1, packages: left });
  return out;
}

/** Do two lines of different pack sizes describe the same shelf movement? */
export function totalBaseUnits(lines: { quantity: number; baseUnitMultiplier: number }[]): number {
  return lines.reduce((sum, line) => sum + toBaseUnits(line.quantity, line.baseUnitMultiplier), 0);
}

/* -------------------------------------------------------------------------- */
/* Money                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * What one base unit cost, from a bulk purchase.
 *
 *   costPerBaseUnit(180_000, 50_000) // 36 000 micros = UGX 3.6000 per gram
 */
export function costPerBaseUnit(totalCostUgx: number, baseQty: number): number {
  if (!Number.isFinite(totalCostUgx) || totalCostUgx < 0) {
    throw new UnitError("price", `A purchase cost cannot be negative (got ${totalCostUgx}).`);
  }
  if (!Number.isFinite(baseQty) || baseQty <= 0) {
    throw new UnitError("quantity", "A bulk purchase must contain at least one base unit.");
  }
  return Math.round((totalCostUgx * COST_SCALE) / baseQty);
}

/** Value of a shelf quantity in whole shillings: 51 750 g at 36 000 micros. */
export function valueOfBaseUnits(baseQty: number, costPerBaseUnitMicros: number): number {
  assertCount(baseQty, "Base quantity");
  if (!Number.isFinite(costPerBaseUnitMicros) || costPerBaseUnitMicros < 0) {
    throw new UnitError("price", "Cost per base unit cannot be negative.");
  }
  return Math.round((baseQty * costPerBaseUnitMicros) / COST_SCALE);
}

/**
 * Weighted average cost per base unit after a delivery, held in micros so an
 * average never drifts by a shilling as the sacks keep coming.
 *
 *   newAvg = (onHand × avg + received × newCost) / (onHand + received)
 */
export function calculateWeightedCost(input: {
  onHandBase: number;
  averageCostMicros: number;
  receivedBase: number;
  receivedCostMicros: number;
}): { avgCostMicros: number; valueMicros: number; totalBase: number } {
  assertCount(input.onHandBase, "Stock on hand");
  assertCount(input.receivedBase, "Received quantity");
  if (input.averageCostMicros < 0 || input.receivedCostMicros < 0) {
    throw new UnitError("price", "Cost per base unit cannot be negative.");
  }
  const totalBase = input.onHandBase + input.receivedBase;
  if (!Number.isSafeInteger(totalBase)) {
    throw new UnitError("overflow", "That stock count is too large for this device.");
  }
  if (input.receivedBase === 0) {
    return {
      avgCostMicros: input.averageCostMicros,
      valueMicros: input.onHandBase * input.averageCostMicros,
      totalBase,
    };
  }
  // An empty shelf takes the supplier's price outright — there is nothing to
  // average against, and rounding a fresh delivery invents cost out of air.
  if (input.onHandBase === 0) {
    return {
      avgCostMicros: input.receivedCostMicros,
      valueMicros: input.receivedBase * input.receivedCostMicros,
      totalBase,
    };
  }
  const valueMicros =
    input.onHandBase * input.averageCostMicros + input.receivedBase * input.receivedCostMicros;
  return {
    avgCostMicros: Math.round(valueMicros / totalBase),
    valueMicros,
    totalBase,
  };
}

/** A sellable package's price, honouring the wholesale threshold. */
export function unitPriceForQuantity(
  unit: { retail_price: number; wholesale_price?: number | null; wholesale_min_qty?: number | null },
  quantity: number,
): number {
  const wholesaleMin = unit.wholesale_min_qty ?? 0;
  if (
    unit.wholesale_price != null &&
    wholesaleMin > 0 &&
    quantity >= wholesaleMin
  ) {
    return unit.wholesale_price;
  }
  return unit.retail_price;
}

/** A line's money: whole shillings, never a float that lands on the receipt. */
export function lineTotal(quantity: number, unitPrice: number): number {
  assertCount(quantity, "Quantity");
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new UnitError("price", "A price cannot be negative.");
  }
  return Math.round(quantity * Math.round(unitPrice));
}

/**
 * Margin per base unit — what a loan officer means by "are you making money on
 * a kilo". Both sides are micros per base unit.
 */
export function marginPerBaseUnit(
  retailPricePerPackage: number,
  baseUnitMultiplier: number,
  costMicros: number,
): number {
  const revenueMicros = Math.round((retailPricePerPackage * COST_SCALE) / baseUnitMultiplier);
  return revenueMicros - costMicros;
}
