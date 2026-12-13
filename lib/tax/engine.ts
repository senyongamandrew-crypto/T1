/**
 * The tax engine: pure, integer-only, and independent of IndexedDB.
 *
 * Uganda's shape, in the order a line hits it:
 *
 *   · **A shelf price includes VAT.** "Cement 32,000" means the customer pays
 *     32,000 and the VAT inside it is 18/118 — 4,881, not 5,760. Getting this
 *     backwards overcharges every customer by 18% and overstates the shop's
 *     liability by the same amount.
 *   · **Some supplies are zero-rated, others exempt.** Both charge 0% today, but
 *     zero-rated turnover is still taxable (it counts, and its input VAT is
 *     claimable); exempt turnover is neither. A shop that files them as the same
 *     number under-declares its taxable sales.
 *   · **Rates change, and history must not.** A rule carries an effective window,
 *     and every line stores the rule it used, so a 2024 receipt still reports the
 *     18% it was charged under even after the rate moves.
 *
 * Everything here is a pure function over plain numbers: no clock, no database,
 * no floats in the output. That is what makes it unit-testable and what keeps it
 * off the checkout hot path — the till calls `priceLines()` once, with rules it
 * already loaded, and writes the result.
 */

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                  */
/* -------------------------------------------------------------------------- */

export const TAX_CLASSES = ["standard", "zero_rated", "exempt"] as const;
export type TaxClass = (typeof TAX_CLASSES)[number];

export const TAX_BASES = ["inclusive", "exclusive"] as const;
export type TaxBasis = (typeof TAX_BASES)[number];

/** Uganda's standard rate. A rule may carry anything; this is only the default. */
export const STANDARD_VAT_RATE = 18;

export const TAX_SCOPES = ["business", "category", "product"] as const;
export type TaxScope = (typeof TAX_SCOPES)[number];

/**
 * The minimum a rule has to look like for the resolver. Kept structural so the
 * engine never imports the database layer.
 */
export type TaxRuleLike = {
  id: string;
  scope: TaxScope;
  /** null for a business-wide rule; a category id or a product id otherwise. */
  scope_id: string | null;
  tax_class: TaxClass;
  /** Percent, e.g. 18. Zero-rated and exempt rules are ignored as 0. */
  rate: number;
  basis: TaxBasis;
  /** ISO date (YYYY-MM-DD). Inclusive. */
  effective_from: string;
  /** ISO date (YYYY-MM-DD) or null for "until further notice". Inclusive. */
  effective_to: string | null;
  is_active: boolean;
};

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

export type ResolutionTarget = {
  /** The moment of the sale, as an ISO date or timestamp. */
  at: string;
  productId?: string | null;
  categoryId?: string | null;
};

/**
 * Which rule applies to this line, at this moment.
 *
 * Precedence: **product → category → business**. Within a scope, the most
 * recently started rule that covers the date wins; a rule whose window ended
 * before the sale is ignored, which is the whole point of storing windows.
 *
 * Ties are broken by id so two rules that start the same day resolve the same
 * way on every device — a sale must not depend on array order.
 */
export function resolveTaxRule(rules: TaxRuleLike[], target: ResolutionTarget): TaxRuleLike | null {
  const day = toDay(target.at);
  if (!day) return null;

  const live = rules.filter(
    (rule) =>
      rule.is_active &&
      isInWindow(rule, day) &&
      ((rule.scope === "product" && target.productId && rule.scope_id === target.productId) ||
        (rule.scope === "category" && target.categoryId && rule.scope_id === target.categoryId) ||
        (rule.scope === "business" && !rule.scope_id)),
  );
  if (live.length === 0) return null;

  const rank: Record<TaxScope, number> = { product: 0, category: 1, business: 2 };
  return [...live].sort(
    (a, b) =>
      rank[a.scope] - rank[b.scope] ||
      // Latest start first…
      b.effective_from.localeCompare(a.effective_from) ||
      // …then a stable tiebreak, so the answer never depends on sort stability.
      a.id.localeCompare(b.id),
  )[0];
}

function isInWindow(rule: TaxRuleLike, day: string): boolean {
  if (rule.effective_from && rule.effective_from > day) return false;
  if (rule.effective_to && rule.effective_to < day) return false;
  return true;
}

/**
 * ISO timestamp or date → YYYY-MM-DD, or null when it is not a date.
 *
 * Local, not UTC. Kampala is UTC+3, so a sale rung up at 01:00 on 1 March is
 * still 28 February in UTC — and a rule that starts on 1 March must not be
 * applied to it, nor a February return be credited with it.
 */
export function toDay(value: string | number | Date): string | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local `YYYY-MM` a posting belongs to. Period reports index on this. */
export function monthKey(value: string | number | Date): string {
  return (toDay(value) ?? "").slice(0, 7);
}

/** Add days to a `YYYY-MM-DD` day, staying in local time. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(y, (m ?? 1) - 1, (d ?? 1) + days, 12, 0, 0, 0);
  return toDay(date) ?? day;
}

/** `YYYY-MM` → the local date range that month covers, inclusive of its last ms. */
export function monthRange(month: string): { from: Date; to: Date } {
  const [y, m] = month.split("-").map(Number);
  const from = new Date(y, (m ?? 1) - 1, 1, 0, 0, 0, 0);
  const to = new Date(y, (m ?? 1), 0, 23, 59, 59, 999);
  return { from, to };
}

/* -------------------------------------------------------------------------- */
/* Arithmetic                                                                  */
/* -------------------------------------------------------------------------- */

export type TaxBreakdown = {
  /** What the customer pays for the line, VAT included. */
  gross: number;
  /** Turnover excluding tax — what revenue reports should count. */
  net: number;
  /** The tax inside (or on top of) the price. */
  tax: number;
  tax_class: TaxClass;
  rate: number;
  basis: TaxBasis;
};

const round = (n: number) => Math.round(n);

/**
 * Split one line's money into net and tax.
 *
 * **Inclusive** (the Ugandan default): `tax = gross × rate / (100 + rate)`.
 * **Exclusive**: the price is net, `tax = net × rate / 100`, and the customer
 * pays the sum.
 *
 * Zero-rated and exempt lines carry no tax whichever basis they are priced in —
 * a "0% exempt" line with an 18 rate is a configuration error, and the engine
 * resolves it in the safe direction (no tax charged) rather than inventing one.
 */
export function computeTax(args: {
  gross: number;
  rate: number;
  basis: TaxBasis;
  tax_class: TaxClass;
}): TaxBreakdown {
  const classRate = effectiveRate(args.rate, args.tax_class);
  const amount = Math.max(0, round(Number(args.gross) || 0));

  if (classRate <= 0) {
    return { gross: amount, net: amount, tax: 0, tax_class: args.tax_class, rate: classRate, basis: args.basis };
  }

  if (args.basis === "inclusive") {
    const tax = round((amount * classRate) / (100 + classRate));
    return {
      gross: amount,
      net: amount - tax,
      tax,
      tax_class: args.tax_class,
      rate: classRate,
      basis: args.basis,
    };
  }

  const tax = round((amount * classRate) / 100);
  return {
    gross: amount + tax,
    net: amount,
    tax,
    tax_class: args.tax_class,
    rate: classRate,
    basis: args.basis,
  };
}

/** A non-standard class always charges zero, whatever rate the rule carries. */
export function effectiveRate(rate: number, taxClass: TaxClass): number {
  if (taxClass !== "standard") return 0;
  const value = Number(rate);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(100, value);
}

/* -------------------------------------------------------------------------- */
/* Pricing a basket                                                            */
/* -------------------------------------------------------------------------- */

export type PriceableLine = {
  product_id: string;
  category_id?: string | null;
  /** The price the shop keyed in, per package. */
  unit_price: number;
  quantity: number;
  discount?: number;
};

export type PricedLine<T extends PriceableLine = PriceableLine> = {
  line: T;
  /** Before tax: quantity × unit price − discount. For an exclusive line this is
   *  the net; for an inclusive line it is the gross. */
  entered: number;
  breakdown: TaxBreakdown;
  /** What the customer pays for the line after tax. */
  chargeable: number;
};

/**
 * Price a whole basket in one pass.
 *
 * One rule lookup per line (a map lookup in the caller's preloaded index), no
 * I/O, no rounding accumulation: each line is computed exactly and the basket
 * total is the sum of the lines. Rounding per line — rather than per basket — is
 * deliberate: the line is what a refund, a credit note and a stock return all
 * operate on, so the line must be the unit that adds up.
 */
export function priceLines<T extends PriceableLine>(
  lines: T[],
  rules: TaxRuleLike[],
  at: string,
): { lines: PricedLine<T>[]; net: number; tax: number; gross: number } {
  const priced = lines.map((line) => {
    const rule = resolveTaxRule(rules, { at, productId: line.product_id, categoryId: line.category_id ?? null });
    const entered = Math.max(0, round(line.unit_price) * round(line.quantity) - Math.max(0, round(line.discount ?? 0)));
    const breakdown = rule
      ? computeTax({ gross: entered, rate: rule.rate, basis: rule.basis, tax_class: rule.tax_class })
      : // No rule is not "no tax": a shop with no configuration charges the
        // standard rate inclusive, which is what its shelf prices already assume.
        computeTax({ gross: entered, rate: STANDARD_VAT_RATE, basis: "inclusive", tax_class: "standard" });
    return { line, entered, breakdown, chargeable: breakdown.gross };
  });

  return {
    lines: priced,
    net: priced.reduce((sum, p) => sum + p.breakdown.net, 0),
    tax: priced.reduce((sum, p) => sum + p.breakdown.tax, 0),
    gross: priced.reduce((sum, p) => sum + p.breakdown.gross, 0),
  };
}

/* -------------------------------------------------------------------------- */
/* Ledger postings                                                             */
/* -------------------------------------------------------------------------- */

export type PostingDraft = {
  direction: "output" | "input";
  tax_class: TaxClass;
  rate: number;
  basis: TaxBasis;
  net: number;
  tax: number;
  gross: number;
  rule_id: string | null;
  note: string | null;
};

/**
 * Turn priced lines into ledger postings, aggregated per rate/class.
 *
 * A 12-line receipt is written as two or three rows, not twelve: the ledger
 * needs "output VAT at 18%: 14,400", not one row per sachet of salt. Refunds pass
 * a negative multiplier, so a return is the same rows with the sign flipped — the
 * ledger nets out without a separate reversal document.
 */
export function postingsFromLines(
  lines: PricedLine[],
  rules: TaxRuleLike[],
  at: string,
  multiplier: 1 | -1 = 1,
): PostingDraft[] {
  const buckets = new Map<string, PostingDraft>();
  for (const priced of lines) {
    const { breakdown, line } = priced;
    const rule = resolveTaxRule(rules, { at, productId: line.product_id, categoryId: line.category_id ?? null });
    const key = `${breakdown.tax_class}|${breakdown.rate}|${breakdown.basis}`;
    const existing = buckets.get(key) ?? {
      direction: "output" as const,
      tax_class: breakdown.tax_class,
      rate: breakdown.rate,
      basis: breakdown.basis,
      net: 0,
      tax: 0,
      gross: 0,
      rule_id: rule?.id ?? null,
      note: null,
    };
    existing.net += breakdown.net * multiplier;
    existing.tax += breakdown.tax * multiplier;
    existing.gross += breakdown.gross * multiplier;
    buckets.set(key, existing);
  }
  return [...buckets.values()].sort(
    (a, b) => TAX_CLASSES.indexOf(a.tax_class) - TAX_CLASSES.indexOf(b.tax_class) || b.rate - a.rate,
  );
}

/** Input tax recoverable on a purchase/expense, priced VAT-inclusive. */
export function inputTaxOn(amount: number, rate = STANDARD_VAT_RATE): number {
  return computeTax({ gross: amount, rate, basis: "inclusive", tax_class: "standard" }).tax;
}

/* -------------------------------------------------------------------------- */
/* Summary                                                                     */
/* -------------------------------------------------------------------------- */

export type TaxSummary = {
  /** Standard-rated turnover, excluding tax. */
  taxableNet: number;
  /** Zero-rated turnover — taxable, but at 0%. */
  zeroRatedNet: number;
  /** Exempt turnover — outside the VAT net entirely. */
  exemptNet: number;
  /** Tax charged to customers on standard-rated sales. */
  outputTax: number;
  /** Tax paid on eligible purchases and expenses. */
  inputTax: number;
  /** Gross sales in the period (all classes). */
  grossSales: number;
  /** Refunds/credit notes in the period, as a positive number. */
  refunds: number;
  /** Output − input. Negative means the shop is owed. */
  netPayable: number;
  /** Postings counted, so a report can say what it is built from. */
  postings: number;
  byRate: { rate: number; tax_class: TaxClass; net: number; tax: number }[];
};

type PostingLike = {
  direction: "output" | "input";
  tax_class: TaxClass;
  rate: number;
  net: number;
  tax: number;
  gross: number;
  posted_at: string;
  source_type: "sale" | "refund" | "purchase" | "expense" | "adjustment";
};

/**
 * Summarise a period from the ledger, not from the sales table.
 *
 * That distinction matters: the postings are what was actually declared and
 * written, so the report the owner exports is the same arithmetic the ledger
 * holds — not a second opinion computed from a different query. Refunds arrive as
 * negative output postings and are reported separately *and* netted.
 */
export function summarisePostings(postings: PostingLike[], range: { from: Date; to: Date }): TaxSummary {
  const from = range.from.getTime();
  const to = range.to.getTime();
  const inRange = postings.filter((p) => {
    const t = new Date(p.posted_at).getTime();
    return t >= from && t <= to;
  });

  const summary: TaxSummary = {
    taxableNet: 0,
    zeroRatedNet: 0,
    exemptNet: 0,
    outputTax: 0,
    inputTax: 0,
    grossSales: 0,
    refunds: 0,
    netPayable: 0,
    postings: inRange.length,
    byRate: [],
  };
  const rateMap = new Map<string, { rate: number; tax_class: TaxClass; net: number; tax: number }>();

  for (const posting of inRange) {
    if (posting.direction === "output") {
      if (posting.tax_class === "standard") summary.taxableNet += posting.net;
      else if (posting.tax_class === "zero_rated") summary.zeroRatedNet += posting.net;
      else summary.exemptNet += posting.net;
      summary.outputTax += posting.tax;
      summary.grossSales += posting.gross;
      if (posting.net < 0 || posting.tax < 0) summary.refunds += Math.abs(posting.tax);
      const key = `${posting.tax_class}|${posting.rate}`;
      const bucket = rateMap.get(key) ?? { rate: posting.rate, tax_class: posting.tax_class, net: 0, tax: 0 };
      bucket.net += posting.net;
      bucket.tax += posting.tax;
      rateMap.set(key, bucket);
    } else {
      summary.inputTax += posting.tax;
    }
  }

  summary.netPayable = summary.outputTax - summary.inputTax;
  summary.byRate = [...rateMap.values()].sort(
    (a, b) => TAX_CLASSES.indexOf(a.tax_class) - TAX_CLASSES.indexOf(b.tax_class) || b.rate - a.rate,
  );
  return summary;
}

/**
 * Period boundaries, in the shop's local time.
 *
 * URA's VAT return is a calendar month in East Africa Time, not UTC: a sale at
 * 22:30 on the 31st in Kampala is a February sale, not a March one. The caller
 * passes `now`; this function never reads the clock itself.
 */
export function periodRange(kind: "day" | "week" | "month" | "quarter" | "year", now = new Date()): { from: Date; to: Date } {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  switch (kind) {
    case "day":
      end.setHours(23, 59, 59, 999);
      break;
    case "week": {
      // Monday-start, which is how a Ugandan trading week reads.
      const day = start.getDay();
      const offset = day === 0 ? 6 : day - 1;
      start.setDate(start.getDate() - offset);
      end.setTime(start.getTime());
      end.setDate(end.getDate() + 6);
      end.setHours(23, 59, 59, 999);
      break;
    }
    case "month":
      start.setDate(1);
      end.setTime(start.getTime());
      end.setMonth(end.getMonth() + 1, 1);
      end.setMilliseconds(-1);
      break;
    case "quarter": {
      const q = Math.floor(start.getMonth() / 3);
      start.setMonth(q * 3, 1);
      end.setTime(start.getTime());
      end.setMonth(end.getMonth() + 3, 1);
      end.setMilliseconds(-1);
      break;
    }
    case "year":
      start.setMonth(0, 1);
      end.setTime(start.getTime());
      end.setFullYear(end.getFullYear() + 1, 0, 1);
      end.setMilliseconds(-1);
      break;
  }
  return { from: start, to: end };
}
