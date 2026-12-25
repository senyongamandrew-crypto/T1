/**
 * Tester / opened stock — the arithmetic and the reminders, kept pure.
 *
 * A cosmetics counter opens one foundation for customers to try; a salon opens
 * a bottle of oil it uses on every client; a pharmacy pulls a serum that reached
 * its date. In all three cases a sealed piece leaves sellable stock without a
 * sale, and the till has to say *why* — or the next stock count calls it theft.
 *
 * The rules this file owns:
 *
 *   1. **A tester is a piece, never a pack.** One base unit leaves the shelf
 *      (one bottle, one tube). A crate of 24 is not a tester.
 *   2. **Its cost is expensed, not lost.** The money moved from inventory to
 *      Marketing / Tester Expense at the shelf's own cost per base unit.
 *   3. **PAO is a calendar promise, not a guess.** "12M" on the label means the
 *      month-day twelve months after the seal broke — not 365 days, because a
 *      February opening still expires in February.
 *   4. **A product has one open tester**, unless a manager says otherwise in
 *      writing. Two open bottles of the same shade is how stock walks.
 *
 * Everything here is pure so `tests/tester.test.ts` can pin it without a browser.
 */
import type { Product, ProductSellingUnit, TesterRecord, TesterStatus } from "@/types/domain";

/** Period-after-opening choices a label actually prints. */
export const PAO_MONTHS_OPTIONS = [3, 6, 9, 12, 18, 24, 36] as const;

/** How many days before the PAO date the board starts warning. */
export const PAO_WARN_DAYS = 30;

/** A state the board can colour: no PAO stated, fine, due soon, past it. */
export type PaoState = "none" | "ok" | "due" | "expired";

/**
 * Add whole months to a date, keeping the day of the month where the calendar
 * allows it (31 Jan + 1 month = 28/29 Feb, never 3 March).
 */
export function addMonths(iso: string, months: number): string {
  const base = new Date(iso);
  const day = base.getUTCDate();
  const target = new Date(base.getTime());
  target.setUTCDate(1);
  target.setUTCMonth(target.getUTCMonth() + Math.round(months));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString();
}

/** The day the open tester stops being fit for the counter (ISO), or null. */
export function paoExpiryAt(openedAt: string, paoMonths: number | null): string | null {
  if (paoMonths == null || !Number.isFinite(paoMonths) || paoMonths <= 0) return null;
  return addMonths(openedAt, paoMonths);
}

/** Whole days from `now` until `iso` — negative once it is past. */
export function daysUntil(iso: string, now: Date | string = new Date()): number {
  const end = new Date(iso).getTime();
  const start = typeof now === "string" ? new Date(now).getTime() : now.getTime();
  return Math.floor((end - start) / 86_400_000);
}

/**
 * Where a tester stands against its PAO, as one word the UI can colour.
 *
 * An `EMPTY` or `DAMAGED` tester is history: it can never be "due", because
 * there is nothing left to use up.
 */
export function paoState(
  tester: Pick<TesterRecord, "opened_at" | "pao_months" | "status">,
  now: Date | string = new Date(),
): PaoState {
  if (tester.status !== "ACTIVE") return "none";
  const expiry = paoExpiryAt(tester.opened_at, tester.pao_months);
  if (!expiry) return "none";
  const days = daysUntil(expiry, now);
  if (days < 0) return "expired";
  if (days <= PAO_WARN_DAYS) return "due";
  return "ok";
}

/** Days left before the PAO date; null when no PAO is recorded or it is closed. */
export function paoDaysLeft(
  tester: Pick<TesterRecord, "opened_at" | "pao_months" | "status">,
  now: Date | string = new Date(),
): number | null {
  if (tester.status !== "ACTIVE") return null;
  const expiry = paoExpiryAt(tester.opened_at, tester.pao_months);
  return expiry ? daysUntil(expiry, now) : null;
}

/**
 * What one sealed base piece costs — the number moved to the expense.
 *
 * The shelf's weighted average is the truth once stock has been bought; the
 * product's own cost per base piece is the fallback for a product that has never
 * been received (a catalogue imported this morning).
 */
export function testerCostUgx(args: {
  avgCostPerBaseUnit?: number | null;
  product: Pick<Product, "cost_price">;
  defaultMultiplier?: number | null;
}): number {
  const fromShelf = Number(args.avgCostPerBaseUnit ?? 0);
  if (Number.isFinite(fromShelf) && fromShelf > 0) return Math.round(fromShelf);
  const multiplier = Math.max(1, Math.round(args.defaultMultiplier ?? 1));
  const fromProduct = Number(args.product.cost_price ?? 0) / multiplier;
  return Number.isFinite(fromProduct) && fromProduct > 0 ? Math.round(fromProduct) : 0;
}

/** The cost of one base piece the way the product form shows it (unrounded). */
export function costPerBaseUnit(
  product: Pick<Product, "cost_price">,
  multiplier: number | null | undefined,
): number {
  const m = Math.max(1, Number(multiplier ?? 1));
  return Number(product.cost_price ?? 0) / m;
}

/** Two variants are the same when both are empty, or both say the same thing. */
export function sameVariant(a: string | null | undefined, b: string | null | undefined): boolean {
  const clean = (value: string | null | undefined) =>
    (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return clean(a) === clean(b);
}

/**
 * Is there already an open tester for this exact product and variant?
 *
 * The manager override exists because real shops do keep two open shades on a
 * busy Saturday — but the *default* answer is no, and the override is a sentence
 * somebody had to write.
 */
export function findOpenTester(
  testers: readonly Pick<TesterRecord, "product_id" | "sku_variant" | "status" | "id">[],
  args: { productId: string; variant?: string | null; ignoreId?: string | null },
): TesterRecord["id"] | null {
  const hit = testers.find(
    (row) =>
      row.status === "ACTIVE" &&
      row.product_id === args.productId &&
      row.id !== (args.ignoreId ?? null) &&
      sameVariant(row.sku_variant, args.variant),
  );
  return hit ? hit.id : null;
}

/** The status a close may set. `ACTIVE` is the open state, not a close. */
export const CLOSE_STATUSES: readonly Exclude<TesterStatus, "ACTIVE">[] = ["EMPTY", "DAMAGED"] as const;

/** "12M" — how the label states it, and how the board reads it back. */
export function paoLabel(months: number | null): string {
  return months && months > 0 ? `${months}M` : "—";
}

/** The base-unit multiplier a product's default pack carries (1 when none). */
export function defaultMultiplierOf(units: readonly ProductSellingUnit[] | undefined): number {
  const def = units?.find((unit) => unit.is_default_sale_unit);
  return Math.max(1, Math.round(def?.base_unit_multiplier ?? 1));
}
