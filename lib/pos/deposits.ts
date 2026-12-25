/**
 * Returnable empties — the crate deposit.
 *
 * A depot takes money for a crate or a cylinder that is expected back. That
 * money is not revenue: it is a promise. The rules that keep it honest are
 * small enough to live here, in one pure file, so the product form, the cart,
 * the receipt and the refund sheet all ask the same question and get the same
 * answer.
 *
 *   1. **Per piece, not per cart.** One bottle, one crate of 24, one cylinder:
 *      the deposit is a property of the *thing that leaves*, so it multiplies by
 *      the pieces sold — never by the pack the shop happens to price in.
 *   2. **Warm takeaway only.** A soda opened at the bar, or drunk at a counter,
 *      consumes nothing that comes back. When a drink is priced by serving
 *      condition the deposit applies to `WARM_TAKEAWAY` alone; a product with no
 *      condition prices still carries its deposit on every sale of it.
 *   3. **The switch decides whether it is charged at all.** Turning
 *      `crate_deposits` off hides the field and stops new deposits; the rows
 *      already held stay refundable, because turning a feature off is a UI act
 *      and must never confiscate a customer's money.
 */

import type { Product, ServingCondition } from "@/types/domain";

/** Products the cart can carry: everything the till needs, nothing more. */
export type DepositProduct = Pick<Product, "deposit_ugx">;
export type DepositLine = {
  product: DepositProduct;
  serving?: ServingCondition | null;
};

/**
 * A deposit typed into the product form: whole shillings, never negative, and
 * never a fraction of a shilling. Garbage (NaN, "1,000", 12.7) collapses to a
 * number the receipt can print.
 */
export function normaliseDepositUgx(value: unknown): number {
  const n = typeof value === "string" ? Number(value.replace(/[^0-9.]/g, "")) : Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

/** Does this product ask for an empty back at all? */
export function hasDeposit(product: DepositProduct): boolean {
  return normaliseDepositUgx(product.deposit_ugx) > 0;
}

/**
 * UGX of deposit on **one piece** of this line — the number the cart multiplies.
 *
 * `condition` decides whether this sale can ever leave with an empty: warm
 * takeaway can, cold from the counter and bar service cannot. A line with no
 * condition (the shop does not use cold & bar pricing) is a takeaway by
 * definition, so its deposit stands.
 */
export function depositPerPiece(line: DepositLine): number {
  const deposit = normaliseDepositUgx(line.product.deposit_ugx);
  if (deposit === 0) return 0;
  if (line.serving && line.serving !== "WARM_TAKEAWAY") return 0;
  return deposit;
}

/** What one cart line adds to the refundable total. */
export function depositForLine(
  line: DepositLine & { quantity: number },
): number {
  const pieces = Math.max(0, Math.round(line.quantity));
  return depositPerPiece(line) * pieces;
}

/** The whole cart's refundable deposit, which sits *on top of* the goods bill. */
export function depositTotal(lines: readonly (DepositLine & { quantity: number })[]): number {
  return lines.reduce((sum, line) => sum + depositForLine(line), 0);
}

/**
 * How a deposit reads on a receipt: "Crate deposit (refundable) · 1 × 2 000".
 * The word *refundable* is the promise, and it is printed, not implied.
 */
export function describeDeposit(units: number, perPiece: number): string {
  return `${units} × ${perPiece.toLocaleString()} UGX refundable`;
}
