/**
 * Intake arithmetic — what a delivery does to the shelf, before any of it is
 * written down.
 *
 * Two jobs live here, and both are the kind of sums that quietly go wrong in a
 * shop:
 *
 *   1. **Bulk in, base units out.** "5 cartons of 100" is 500 pieces; "3 sacks
 *      of 50 kg" is 150 000 g. The conversion is integer-only, once, and every
 *      other number on the screen is derived from it.
 *
 *   2. **The invoice total is the truth.** A supplier writes one number at the
 *      bottom of the delivery note. If the owner received four products whose
 *      line costs do not add up to that number, the difference is real money and
 *      has to land somewhere — this file spreads it proportionally, in whole
 *      shillings, with the rounding remainder going to the largest line. The
 *      batch costs then add up to the invoice exactly, which is what makes the
 *      stock value on the balance sheet tie to the cash that left the drawer.
 *
 * Pure functions only: `tests/intake.test.ts` pins them without a database.
 */
import { COST_SCALE } from "./units";

const DAY = 86_400_000;

/* -------------------------------------------------------------------------- */
/* Bulk → base units                                                           */
/* -------------------------------------------------------------------------- */

export type IntakeMath = {
  /** Integer base units this line adds to the shelf. */
  baseQty: number;
  /** What the line cost in total (UGX). */
  lineCost: number;
  /** UGX per base unit, held to four decimals in micro-shillings. */
  costPerBaseUnitMicros: number;
  /** Cost of one package on this line, to the shilling. */
  costPerPackage: number;
  /** Margin per package if sold at the given retail price, to the shilling. */
  profitPerPackage: number;
};

/**
 * The whole conversion for one received line.
 *
 *   5 cartons × 100 pcs = 500 pieces, UGX 80 000 for the line
 *   → UGX 160 per piece = 1 600 000 micros per base unit
 */
export function intakeMath(input: {
  quantity: number;
  multiplier: number;
  lineCost: number;
  retailPrice?: number | null;
}): IntakeMath {
  const quantity = Math.max(0, Math.round(input.quantity));
  const multiplier = Math.max(1, Math.round(input.multiplier));
  const baseQty = quantity * multiplier;
  const lineCost = Math.max(0, Math.round(input.lineCost));
  const costPerBaseUnitMicros =
    baseQty > 0 ? Math.round((lineCost * COST_SCALE) / baseQty) : 0;
  const costPerPackage = quantity > 0 ? Math.round(lineCost / quantity) : 0;
  const retail = input.retailPrice ?? 0;
  return {
    baseQty,
    lineCost,
    costPerBaseUnitMicros,
    costPerPackage,
    profitPerPackage: retail > 0 ? Math.round(retail) - costPerPackage : 0,
  };
}

/* -------------------------------------------------------------------------- */
/* The invoice total                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Spread an invoice total over the received lines, in proportion to what each
 * line is worth, and return whole shillings that add up to the total exactly.
 *
 * Largest-remainder allocation: everyone gets the floor of their share, then
 * the leftover shillings go one each to the lines with the biggest fractional
 * parts. Nobody's batch cost is inflated by a rounding habit, and the batches
 * still sum to the invoice.
 *
 *   spreadInvoiceTotal([100_000, 50_000], 150_001) → [100_001, 50_000]
 */
export function spreadInvoiceTotal(weights: number[], total: number): number[] {
  const count = weights.length;
  if (count === 0) return [];
  const target = Math.max(0, Math.round(total));
  const clean = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const sum = clean.reduce((a, b) => a + b, 0);

  if (sum === 0) {
    // Nothing to weigh by: split evenly, remainder to the earliest lines.
    const each = Math.floor(target / count);
    return clean.map((_, i) => each + (i < target - each * count ? 1 : 0));
  }

  const exact = clean.map((w) => (w * target) / sum);
  const floors = exact.map((v) => Math.floor(v));
  let left = target - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  const out = [...floors];
  for (let k = 0; k < order.length && left > 0; k += 1) {
    out[order[k].i] += 1;
    left -= 1;
  }
  return out;
}

/**
 * What each line's cost should be, given what the owner typed per line and the
 * invoice total in their hand. Null total means "trust the lines".
 */
export function reconcileLineCosts(
  lineCosts: number[],
  invoiceTotal: number | null,
): { costs: number[]; lineSum: number; difference: number } {
  const lineSum = lineCosts.reduce((a, b) => a + Math.max(0, Math.round(b)), 0);
  if (invoiceTotal == null || invoiceTotal <= 0) {
    return { costs: lineCosts.map((c) => Math.max(0, Math.round(c))), lineSum, difference: 0 };
  }
  const total = Math.round(invoiceTotal);
  if (total === lineSum) {
    return { costs: lineCosts.map((c) => Math.max(0, Math.round(c))), lineSum, difference: 0 };
  }
  return {
    costs: spreadInvoiceTotal(lineCosts, total),
    lineSum,
    difference: total - lineSum,
  };
}

/* -------------------------------------------------------------------------- */
/* Expiry windows                                                              */
/* -------------------------------------------------------------------------- */

export type ExpiryWindow = 30 | 60 | 90;

export const EXPIRY_WINDOWS: ExpiryWindow[] = [30, 60, 90];

/** Midnight-normalised days between today and an ISO date. */
export function daysUntil(expiry: string, now: Date = new Date()): number {
  const target = Date.parse(`${expiry.slice(0, 10)}T00:00:00Z`);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((target - today) / DAY);
}

/**
 * Which tab a batch belongs to. Expired stock is never "in 30 days" — it has
 * already happened, and mixing the two hides the money that is truly gone.
 */
export function expiryWindowOf(
  expiry: string | null,
  now: Date = new Date(),
): ExpiryWindow | "expired" | null {
  if (!expiry) return null;
  const days = daysUntil(expiry, now);
  if (days < 0) return "expired";
  if (days <= 30) return 30;
  if (days <= 60) return 60;
  if (days <= 90) return 90;
  return null;
}

export type BatchRisk = {
  /** Batches that expire inside the window and still have stock. */
  count: number;
  /** Base units still on the shelf in those batches. */
  units: number;
  /** What those units cost — the capital that will be lost if nothing moves. */
  value: number;
};

export const EMPTY_RISK: BatchRisk = { count: 0, units: 0, value: 0 };

/**
 * Capital at risk inside a window. `value` is what the shop paid for the stock
 * still sitting in the batch, never what it hopes to sell it for.
 */
export function capitalAtRisk(
  batches: {
    expiry_date: string | null;
    remaining_base_qty: number;
    buying_cost_per_base_unit: number;
  }[],
  window: ExpiryWindow | "expired",
  now: Date = new Date(),
): BatchRisk {
  let count = 0;
  let units = 0;
  let value = 0;
  for (const batch of batches) {
    if (batch.remaining_base_qty <= 0) continue;
    const bucket = expiryWindowOf(batch.expiry_date, now);
    // "Expired" is its own shelf: stock that is already dead is not counted
    // again in the 30-day window, or the same loss would be counted twice and
    // the number under the tab would disagree with the list beneath it.
    const inWindow = window === "expired" ? bucket === "expired" : bucket !== null && bucket !== "expired" && bucket <= window;
    if (!inWindow) continue;
    count += 1;
    units += batch.remaining_base_qty;
    value += Math.round(batch.remaining_base_qty * batch.buying_cost_per_base_unit);
  }
  return { count, units, value };
}
