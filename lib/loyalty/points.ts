/**
 * Loyalty points — the pure half.
 *
 * Four rules, and one design decision that makes the rest possible:
 *
 *   · **The balance is a sum, never a number.** `balanceOf` adds the ledger, so
 *     two phones offline cannot each "remember" a different total. `balance_after`
 *     is written for the reader, not for the arithmetic.
 *   · **Earning is on spend that counts.** Excluded categories and (when the owner
 *     says so) wholesale-tier lines contribute nothing — the shop is not paying
 *     for points on a carton sold at cost-plus-five.
 *   · **Redeeming is a whole number of points**, capped by the balance *and* the
 *     bill, and never below the owner's minimum. The money it stands for is a
 *     discount on the bill, so it is taxed like the rest of the discount.
 *   · **Expiry is FIFO on the earn rows.** A point dies `expiry_days` after the
 *     purchase that earned it, spent points consume the oldest ones first, and a
 *     point earned while the shop had no expiry policy never dies.
 *
 * This file touches no database and no clock: the caller passes `now`, so the
 * rules can be pinned by a test and be wrong in exactly one place.
 */
import type { LoyaltyConfig, LoyaltyEntryType, LoyaltyLedger } from "@/types/domain";

/** What a shop gets before it has configured anything — the common Ugandan rate. */
export const DEFAULT_LOYALTY: Pick<
  LoyaltyConfig,
  "earn_rate_ugx" | "redeem_value_ugx" | "min_redeem_points" | "expiry_days" | "excluded_category_ids" | "exclude_wholesale_sales" | "is_active"
> = {
  earn_rate_ugx: 1_000,
  redeem_value_ugx: 50,
  min_redeem_points: 50,
  expiry_days: null,
  excluded_category_ids: [],
  exclude_wholesale_sales: true,
  is_active: true,
};

/** The lower and upper bounds the settings screen — and the writer — enforce. */
export const LOYALTY_LIMITS = {
  minEarnRate: 100,
  maxEarnRate: 1_000_000,
  minRedeemValue: 1,
  maxRedeemValue: 100_000,
  maxMinPoints: 100_000,
  maxExpiryDays: 3_650,
} as const;

export type LoyaltySaleLine = {
  /** What the customer paid for this line, tax included, after its own discount. */
  gross: number;
  /** The category the product sits in, for the exclusion list. */
  categoryId: string | null;
  /** True when the line was priced at a wholesale tier. */
  wholesale: boolean;
};

/**
 * Spend that earns points.
 *
 * It is deliberately *not* "the bill": a shop that excludes airtime must not earn
 * on airtime because the cart also held soap. The exclusion is per line, and the
 * result is the sum of the lines that qualify.
 */
export function eligibleSpend(lines: LoyaltySaleLine[], config: Pick<LoyaltyConfig, "excluded_category_ids" | "exclude_wholesale_sales">): number {
  const excluded = new Set(config.excluded_category_ids);
  return lines.reduce((sum, line) => {
    if (line.categoryId && excluded.has(line.categoryId)) return sum;
    if (config.exclude_wholesale_sales && line.wholesale) return sum;
    return sum + Math.max(0, Math.round(line.gross));
  }, 0);
}

/** Points earned on that spend: floor, because a part-point is not a point. */
export function pointsForSpend(spend: number, config: Pick<LoyaltyConfig, "earn_rate_ugx">): number {
  const rate = Math.max(1, Math.round(config.earn_rate_ugx));
  return Math.max(0, Math.floor(Math.max(0, spend) / rate));
}

/** What a number of points is worth at the counter. */
export function valueOfPoints(points: number, config: Pick<LoyaltyConfig, "redeem_value_ugx">): number {
  return Math.max(0, Math.round(points)) * Math.max(0, Math.round(config.redeem_value_ugx));
}

export type RedeemPlan = {
  /** True when the till may offer a redemption at all. */
  available: boolean;
  /** The balance the customer holds. */
  balance: number;
  /** Points the till may spend on this bill (0 when unavailable). */
  points: number;
  /** The money those points take off the bill. */
  valueUgx: number;
  /** "below_minimum" | "nothing_held" | "bill_too_small" | null */
  reason: "below_minimum" | "nothing_held" | "bill_too_small" | null;
};

/**
 * How many points this bill can absorb.
 *
 * Capped by the balance and by the bill: a 300 UGX purchase cannot take 5 000
 * UGX of points off it, and the till must not hand over change in points. The
 * owner's minimum is a floor, not a suggestion — below it, nothing is offered.
 */
export function redeemPlan(args: {
  balance: number;
  billTotal: number;
  config: Pick<LoyaltyConfig, "min_redeem_points" | "redeem_value_ugx">;
}): RedeemPlan {
  const balance = Math.max(0, Math.floor(args.balance));
  const bill = Math.max(0, Math.round(args.billTotal));
  const value = Math.max(1, Math.round(args.config.redeem_value_ugx));
  const min = Math.max(0, Math.floor(args.config.min_redeem_points));
  const base = { balance, points: 0, valueUgx: 0 };

  if (balance <= 0) return { ...base, available: false, reason: "nothing_held" };
  if (balance < min) return { ...base, available: false, reason: "below_minimum" };
  const byBill = Math.floor(bill / value);
  if (byBill < 1) return { ...base, available: false, reason: "bill_too_small" };
  const points = Math.min(balance, byBill);
  if (points < min) return { ...base, available: false, reason: "below_minimum" };
  return { ...base, available: true, points, valueUgx: points * value, reason: null };
}

/** The balance a ledger says the customer holds. */
export function balanceOf(entries: Pick<LoyaltyLedger, "points">[]): number {
  return entries.reduce((sum, entry) => sum + Math.round(entry.points), 0);
}

/** The chain value the next entry should carry. */
export function nextBalance(entries: Pick<LoyaltyLedger, "points">[]): number {
  return Math.max(0, balanceOf(entries));
}

/**
 * Oldest first — the order the balance grew in.
 *
 * Rows written by one act (a redemption and the earn on the same bill, or the two
 * `ADJUST`s of a void) share a timestamp to the millisecond, and their ids are
 * random, so the tie is broken by `balance_after`: within one instant the chain
 * descends first and rises after, which is exactly the order the customer lived.
 */
export function sortHistory(entries: LoyaltyLedger[]): LoyaltyLedger[] {
  return [...entries].sort(
    (a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.balance_after - b.balance_after,
  );
}

/** Newest first, for the profile table. */
export function historyNewestFirst(entries: LoyaltyLedger[]): LoyaltyLedger[] {
  return sortHistory(entries).reverse();
}

/* -------------------------------------------------------------------------- */
/* Expiry (FIFO on the earn rows)                                              */
/* -------------------------------------------------------------------------- */

type Lot = { points: number; expires_at: string | null };

/**
 * Points that have died but are still sitting in the ledger.
 *
 * The walk is FIFO: positive entries open a lot, negative entries eat the oldest
 * lot first — exactly how a customer understands "I spent the ones I had
 * longest". A lot with no `expires_at` never dies, whatever today's policy says.
 *
 * The result is what the sweep must append as `EXPIRE` rows. It is **idempotent**:
 * once those rows are written they are negative entries too, so the next run
 * returns zero.
 */
export function expiringPoints(
  entries: Pick<LoyaltyLedger, "type" | "points" | "occurred_at" | "expires_at">[],
  now: string,
): number {
  const at = new Date(now).getTime();
  const lots: Lot[] = [];

  for (const entry of [...entries].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))) {
    const points = Math.round(entry.points);
    if (points > 0) {
      lots.push({ points, expires_at: entry.expires_at });
      continue;
    }
    // Spending, expiring or a negative correction eats the oldest points first.
    let toConsume = -points;
    for (const lot of lots) {
      if (toConsume <= 0) break;
      const take = Math.min(lot.points, toConsume);
      lot.points -= take;
      toConsume -= take;
    }
    // A correction larger than what is held cannot drive a lot negative.
  }

  let dying = 0;
  for (const lot of lots) {
    if (lot.points <= 0 || !lot.expires_at) continue;
    if (new Date(lot.expires_at).getTime() <= at) dying += lot.points;
  }
  return dying;
}

/* -------------------------------------------------------------------------- */
/* Presentation helpers                                                        */
/* -------------------------------------------------------------------------- */

/** "+8", "−100" — the sign a table shows, with a real minus, not a hyphen. */
export function formatPoints(points: number): string {
  const value = Math.round(points);
  return value < 0 ? `−${Math.abs(value).toLocaleString("en-UG")}` : `+${value.toLocaleString("en-UG")}`;
}

/** Does this entry type add to the balance? Used for tone, never for arithmetic. */
export function isCredit(type: LoyaltyEntryType): boolean {
  return type === "EARN";
}

/** The date a batch of points earns its death sentence. */
export function expiryFor(earnedAt: string, expiryDays: number | null): string | null {
  if (expiryDays === null || !Number.isFinite(expiryDays) || expiryDays <= 0) return null;
  return new Date(new Date(earnedAt).getTime() + Math.round(expiryDays) * 86_400_000).toISOString();
}
