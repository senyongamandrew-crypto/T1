/**
 * Transport, spread across a delivery without losing a shilling.
 *
 * A pickup in Kikuubo does not cost nothing. The boda from Nakawa market, the
 * lorry from Mbale, the loader's tip — that money is part of what the goods cost,
 * and if it is not in the batch cost then every sale of those goods reports a
 * profit the shop did not make. It is also money that has to land *somewhere*:
 * spreading it by hand across four lines and rounding each one is how a delivery
 * of UGX 2,140,000 + 80,000 transport ends up allocated as 80,004.
 *
 * So the split is computed once, exactly, and the last shilling goes to the
 * biggest line:
 *
 *   · **value**    — proportional to what each line cost. A sack of cement
 *                    carries more of the lorry than a packet of nails.
 *   · **quantity** — proportional to packages. Right when the lorry charges by
 *                    the load, whatever is in it.
 *   · **manual**   — the owner typed each line's share and means it.
 *
 * Pure functions, no I/O: the caller writes the result into the batch cost.
 */

export type TransportBasis = "value" | "quantity" | "manual";

export type AllocatableLine = {
  /** Goods value of this line, before transport (UGX). */
  total: number;
  /** Packages (or base units) on this line — used by the quantity basis. */
  quantity: number;
  /** Present only for the manual basis: the owner's own figure. */
  manual?: number | null;
};

export type TransportAllocation = {
  /** Per line, in the same order as the input. Sums to `cost` exactly. */
  shares: number[];
  /** What was actually spread. Never negative. */
  allocated: number;
};

/**
 * Split `cost` across `lines`.
 *
 * Guarantees, in order of importance:
 *   1. `shares` sums to `cost` to the shilling — no phantom profit, no lost coin;
 *   2. no share is negative;
 *   3. a line with nothing to weigh it by gets nothing (rather than NaN);
 *   4. every line of a delivery is considered once, in input order.
 */
export function allocateTransport(
  lines: AllocatableLine[],
  cost: number,
  basis: TransportBasis = "value",
): TransportAllocation {
  const amount = Math.max(0, Math.round(Number.isFinite(cost) ? cost : 0));
  const count = lines.length;
  if (count === 0) return { shares: [], allocated: 0 };
  if (amount === 0) return { shares: lines.map(() => 0), allocated: 0 };

  // Manual: trust the typed figures, but never pay out more than the transport
  // actually cost, and top up / trim the difference on the largest line.
  if (basis === "manual") {
    const typed = lines.map((line) => Math.max(0, Math.round(line.manual ?? 0)));
    const typedSum = typed.reduce((sum, value) => sum + value, 0);
    if (typedSum === amount) return { shares: typed, allocated: amount };
    if (typedSum === 0) return allocateTransport(lines, amount, "value");
    const scaled = typed.map((value) => Math.floor((value * amount) / typedSum));
    const shares = settleRemainder(scaled, amount, weightsOf(lines, "value"));
    return { shares, allocated: amount };
  }

  const weights = weightsOf(lines, basis);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  // Nothing to weigh by (a delivery of free samples, or a zero-cost line): fall
  // back to an even split rather than dropping the transport on the floor.
  if (totalWeight <= 0) {
    const base = Math.floor(amount / count);
    const shares = lines.map(() => base);
    return { shares: settleRemainder(shares, amount, weights), allocated: amount };
  }

  const shares = weights.map((weight) => Math.floor((weight * amount) / totalWeight));
  return { shares: settleRemainder(shares, amount, weights), allocated: amount };
}

/** The weights a basis uses; `value` is the fallback for `manual` top-ups. */
function weightsOf(lines: AllocatableLine[], basis: TransportBasis): number[] {
  if (basis === "quantity") {
    return lines.map((line) => Math.max(0, Number(line.quantity) || 0));
  }
  return lines.map((line) => Math.max(0, Number(line.total) || 0));
}

/**
 * Flooring each share loses up to `count` shillings. Hand them out one at a time,
 * biggest weight first, so the largest line absorbs the odd shilling — which is
 * also the line where it is least likely to change a reported margin.
 */
function settleRemainder(shares: number[], target: number, weights: number[]): number[] {
  const out = [...shares];
  let remaining = target - out.reduce((sum, value) => sum + value, 0);
  const order = out
    .map((_, index) => index)
    .sort((a, b) => weights[b] - weights[a] || a - b);
  let cursor = 0;
  // A large transport on many tiny lines can need more than one pass.
  while (remaining > 0 && order.length > 0) {
    out[order[cursor % order.length]] += 1;
    remaining -= 1;
    cursor += 1;
  }
  return out;
}

/**
 * The landed cost of one package after transport: what the shelf should carry.
 *
 * `goods` is the line's invoice value, `share` its transport allocation and
 * `packages` the count of packages that arrived. Returns the per-package cost
 * rounded to the shilling, which is the resolution a batch cost is stored at.
 */
export function landedCostPerPackage(goods: number, share: number, packages: number): number {
  const packs = Math.max(1, Math.round(Number(packages) || 0));
  return Math.round((Math.max(0, goods) + Math.max(0, share)) / packs);
}

/** What one delivery cost the shop, all in: goods plus transport. */
export function landedTotal(lines: AllocatableLine[], cost: number, basis: TransportBasis): number {
  const goods = lines.reduce((sum, line) => sum + Math.max(0, Math.round(line.total)), 0);
  return goods + allocateTransport(lines, cost, basis).allocated;
}

/**
 * A due date from a supplier's terms, counted from the day the goods arrived.
 *
 * Suppliers here say "7 days", "two weeks", "30 days"; anything unparseable is
 * treated as cash on delivery (null), which is the safe direction — the shop is
 * never told it has longer to pay than it does.
 */
export function dueDateFromTerms(receivedAt: string | Date, termsDays: number | null | undefined): string | null {
  const days = Number(termsDays);
  if (!Number.isFinite(days) || days <= 0) return null;
  const base = new Date(receivedAt);
  if (Number.isNaN(base.getTime())) return null;
  base.setDate(base.getDate() + Math.round(days));
  return base.toISOString().slice(0, 10);
}

/** Days until an invoice falls due: negative = overdue. */
export function daysUntilDue(dueDate: string | null | undefined, now = Date.now()): number | null {
  if (!dueDate) return null;
  const due = new Date(`${dueDate}T23:59:59`).getTime();
  if (Number.isNaN(due)) return null;
  return Math.ceil((due - now) / 86_400_000);
}
