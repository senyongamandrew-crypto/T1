/**
 * Shelf arithmetic: which batch a sale eats, and what is left afterwards.
 *
 * Pure on purpose. The IndexedDB write path (`lib/db/pos.ts`) and the server
 * trigger (`fn_apply_stock_movement`) must agree, and the easiest way to prove
 * they agree is to be able to compute the answer here without a database.
 *
 * Everything is in BASE UNITS. A "sack" never reaches this file — it has
 * already been converted by `toBaseUnits` before the shelf is touched.
 */
import { toBaseUnits, type BrokenDown, fromBaseUnits } from "./units";
import type { StockBatch } from "@/types/domain";

export type BatchSlice = {
  id: string;
  /** Base units still in the batch. */
  remaining_base_qty: number;
  expiry_date: string | null;
  received_at: string;
};

export class StockError extends Error {
  constructor(
    public code: "stock" | "batch" | "quantity",
    message: string,
  ) {
    super(message);
    this.name = "StockError";
  }
}

/**
 * First-Expired-First-Out ordering: the milk that dies soonest leaves first,
 * and when two batches share a date the older delivery goes first. Products
 * with no expiry (hardware, soap) fall back to the delivery date, so a shop
 * never finds itself holding two-year-old cement at today's invoice price.
 */
export function fefoOrder<T extends Pick<BatchSlice, "expiry_date" | "received_at" | "id">>(
  batches: T[],
): T[] {
  return [...batches].sort((a, b) => {
    const ax = a.expiry_date ?? "9999-12-31";
    const bx = b.expiry_date ?? "9999-12-31";
    if (ax !== bx) return ax < bx ? -1 : 1;
    if (a.received_at !== b.received_at) return a.received_at < b.received_at ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export type BatchTake = { batch_id: string; taken: number };

/**
 * Split a requested base quantity across the open batches. The sum of `taken`
 * always equals the requested quantity, or the plan refuses to exist.
 */
export function planBatchConsumption(batches: BatchSlice[], baseQty: number): BatchTake[] {
  if (!Number.isInteger(baseQty) || baseQty < 0) {
    throw new StockError("quantity", `A shelf movement must be a whole number of base units (got ${baseQty}).`);
  }
  if (baseQty === 0) return [];

  const open = fefoOrder(batches.filter((b) => b.remaining_base_qty > 0));
  const available = open.reduce((sum, b) => sum + b.remaining_base_qty, 0);
  if (available < baseQty) {
    throw new StockError(
      "batch",
      `Batches only account for ${available} of the ${baseQty} base units being taken.`,
    );
  }

  const takes: BatchTake[] = [];
  let left = baseQty;
  for (const batch of open) {
    if (left === 0) break;
    const taken = Math.min(batch.remaining_base_qty, left);
    takes.push({ batch_id: batch.id, taken });
    left -= taken;
  }
  return takes;
}

/**
 * The batch a shelf movement writes for itself when no batch explains it.
 *
 * Reconstructing beats both alternatives: refusing stops a paying customer, and
 * ignoring it leaves the shop permanently drifted — every future sale, write-off
 * and stock count reading "no batch" against stock that is physically on the
 * shelf. The row says plainly where it came from, so an auditor reading the batch
 * ledger sees a reconstruction, not a delivery that never happened.
 */
export function reconstructedBatch(input: {
  id: string;
  business_id: string;
  branch_id: string;
  product_id: string;
  supplier_id: string | null;
  /** Base units on the shelf before this movement. */
  shelfBefore: number;
  /** Base units this movement took off it. */
  taken: number;
  costPerBaseUnit: number;
  at: string;
  note: string;
}): StockBatch {
  return {
    id: input.id,
    business_id: input.business_id,
    branch_id: input.branch_id,
    product_id: input.product_id,
    supplier_id: input.supplier_id,
    batch_number: "RECONSTRUCTED",
    expiry_date: null,
    buying_cost_per_base_unit: input.costPerBaseUnit,
    initial_base_qty: input.shelfBefore,
    remaining_base_qty: input.shelfBefore - input.taken,
    received_at: input.at.slice(0, 10),
    note: input.note,
    sync_status: "pending",
    version: 1,
    created_at: input.at,
    updated_at: input.at,
    deleted_at: null,
    last_device_id: null,
  };
}

export type ShelfPlan = {
  /** Base units leaving (positive) or arriving (negative). */
  baseQty: number;
  /** Batch rows with their new remaining quantities. */
  batches: BatchSlice[];
  /** Which batches were drawn down, for the audit trail. */
  takes: BatchTake[];
  /**
   * Base units that left the shelf with no batch behind them — stock counted
   * before the batch ledger existed, or a shelf written by a path that did not
   * record where it came from. Never a reason to stop a sale; always a reason to
   * write a batch down, which is what `lib/db/pos.ts` does with this number.
   */
  unexplained: number;
  quantityBefore: number;
  quantityAfter: number;
};

/**
 * Take base units off a shelf and say exactly which batches paid for it.
 *
 * `batches` may be shorter than the shelf count — legacy rows from before a
 * product tracked batches, a stock correction made on another phone, or a
 * catalogue that was onboarded with stock but no opening batch. The shelf is the
 * truth and the batches are the explanation, so the sale always goes through:
 *
 *   · enough open batches → FEFO takes exactly what is sold;
 *   · some, but not enough → the oldest absorbs the rest (drift, visible in
 *     `v_batch_drift`);
 *   · none at all → nothing is drawn down, the shortfall is reported as
 *     `unexplained`, and the caller writes a batch to explain it.
 *
 * The one thing this refuses is a sale the shelf itself cannot cover: a shop
 * cannot hand over stock it does not have, and telling the cashier now is better
 * than a negative shelf discovered at closing.
 */
export function planShelfTake(input: {
  quantityOnHand: number;
  batches: BatchSlice[];
  baseQty: number;
}): ShelfPlan {
  const { quantityOnHand, batches, baseQty } = input;
  if (!Number.isInteger(baseQty) || baseQty < 0) {
    throw new StockError("quantity", "A shelf movement must be a whole number of base units.");
  }
  if (baseQty > quantityOnHand) {
    throw new StockError(
      "stock",
      `Only ${quantityOnHand} base units on the shelf, cannot take ${baseQty}.`,
    );
  }

  const open = batches.filter((b) => b.remaining_base_qty > 0);
  const covered = open.reduce((sum, b) => sum + b.remaining_base_qty, 0);

  let takes: BatchTake[] = [];
  if (baseQty > 0 && covered >= baseQty) {
    takes = planBatchConsumption(open, baseQty);
  } else if (baseQty > 0 && open.length > 0) {
    // Fall back to the oldest batch: the shelf is the truth, the batches are
    // the explanation, and an unexplained shilling is worse than a drifted one.
    const oldest = fefoOrder(open)[0];
    takes = [{ batch_id: oldest.id, taken: baseQty }];
  }
  // No open batch at all: the shelf still has the stock, so the sale stands and
  // the shortfall is reported rather than thrown. This is the case that used to
  // stop a brand-new shop dead — a starter catalogue counted onto the shelf with
  // no opening batch behind it refused every sale with "no batch explains".

  const byId = new Map(takes.map((t) => [t.batch_id, t.taken]));
  const nextBatches = batches.map((batch) =>
    byId.has(batch.id)
      ? { ...batch, remaining_base_qty: batch.remaining_base_qty - (byId.get(batch.id) ?? 0) }
      : batch,
  );

  return {
    baseQty,
    batches: nextBatches,
    takes,
    unexplained: baseQty - takes.reduce((sum, t) => sum + t.taken, 0),
    quantityBefore: quantityOnHand,
    quantityAfter: quantityOnHand - baseQty,
  };
}

/**
 * Read a shelf quantity the way the shop says it: "1 sack 3 half-kg 250 g".
 * Multipliers come from the product's sellable units, largest first.
 */
export function describeBaseQty(baseQty: number, multipliers: number[]): BrokenDown & {
  parts: { multiplier: number; packages: number }[];
} {
  const largest = Math.max(1, ...multipliers);
  const parts = multipliers.length
    ? multipliers
        .filter((m, i, all) => all.indexOf(m) === i)
        .sort((a, b) => b - a)
        .reduce<{ multiplier: number; packages: number; left: number }[]>(
          (acc, multiplier) => {
            const left = acc.length ? acc[acc.length - 1].left : baseQty;
            const packages = Math.floor(left / multiplier);
            return [...acc, { multiplier, packages, left: left - packages * multiplier }];
          },
          [],
        )
        .filter((p) => p.packages > 0)
        .map(({ multiplier, packages }) => ({ multiplier, packages }))
    : [];
  const rounded = fromBaseUnits(baseQty, largest);
  return { ...rounded, parts };
}

/** Packages → base units for a single line, with the multiplier checked. */
export function lineBaseQty(quantity: number, baseUnitMultiplier: number): number {
  return toBaseUnits(quantity, baseUnitMultiplier);
}
