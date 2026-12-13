/**
 * Applying the engine to real rows: the one place that knows what a shop with no
 * tax configuration should do.
 *
 * The engine itself always answers with standard VAT inclusive when nothing
 * matches — right for a quote, wrong for a shop that has never configured tax.
 * A duka that has not registered for VAT must not have 18% invented on its
 * receipts the day this module ships. So the rule is:
 *
 *   · **No active rules at all** → fall back to the product's own `tax_rate`
 *     (the field that existed before this module), priced inclusive. Untaxed
 *     products stay untaxed. This is exactly the behaviour the till had before,
 *     so shipping the tax module changes no existing bill.
 *   · **Rules configured** → the resolved rule decides, product → category →
 *     business. A product nobody wrote a rule for keeps its own rate rather than
 *     silently becoming standard-rated: configuration is opt-in per scope.
 *
 * Both paths return the same shape, so a receipt and a ledger row cannot disagree
 * about which of the two happened.
 *
 * Pure: no clock, no database, integers out.
 */
import {
  computeTax,
  resolveTaxRule,
  STANDARD_VAT_RATE,
  type TaxBreakdown,
  type TaxClass,
  type TaxRuleLike,
} from "./engine";

/** The minimum a product has to expose for the fallback path. */
export type TaxableProduct = {
  id: string;
  category_id?: string | null;
  /** Legacy per-product rate, percent. 18 means "the shelf price includes VAT". */
  tax_rate?: number | null;
  /** Optional class, when the product was set up as zero-rated/exempt. */
  vat_class?: TaxClass | null;
};

export type TaxableLine = {
  product: TaxableProduct;
  /** Quantity × unit price − discount, before tax. */
  entered: number;
};

export type LineTax = {
  breakdown: TaxBreakdown;
  /** The rule that produced it, or null when the product fallback was used. */
  rule_id: string | null;
  /** True when the shop had no rule for this line and the product said the rate. */
  from_product: boolean;
};

/**
 * Tax for one line.
 *
 * Exported on its own because a refund has to price a line that is no longer in
 * the cart, and a credit note has to price one that never will be.
 */
export function lineTax(
  line: TaxableLine,
  rules: TaxRuleLike[],
  at: string,
  hasConfiguredRules = rules.length > 0,
): LineTax {
  const rule = resolveTaxRule(rules, {
    at,
    productId: line.product.id,
    categoryId: line.product.category_id ?? null,
  });

  if (rule) {
    return {
      breakdown: computeTax({
        gross: line.entered,
        rate: rule.rate,
        basis: rule.basis,
        tax_class: rule.tax_class,
      }),
      rule_id: rule.id,
      from_product: false,
    };
  }

  // No rule. A shop that configured nothing keeps its old per-product numbers.
  if (!hasConfiguredRules) {
    const rate = Number(line.product.tax_rate ?? 0);
    const taxClass: TaxClass = line.product.vat_class ?? "standard";
    return {
      breakdown: computeTax({
        gross: line.entered,
        // A zero/absent product rate stays zero: `tax_rate: 0` is how the
        // catalogue says "this shop does not charge VAT on this".
        rate: Number.isFinite(rate) && rate > 0 ? rate : 0,
        basis: "inclusive",
        tax_class: taxClass,
      }),
      rule_id: null,
      from_product: true,
    };
  }

  // Rules exist, but none covers this line. Same story: the product's rate,
  // priced the way the shelf price is quoted.
  const rate = Number(line.product.tax_rate ?? 0);
  return {
    breakdown: computeTax({
      gross: line.entered,
      rate: Number.isFinite(rate) && rate > 0 ? rate : 0,
      basis: "inclusive",
      tax_class: line.product.vat_class ?? "standard",
    }),
    rule_id: null,
    from_product: true,
  };
}

export type PricedBasket = {
  lines: (TaxableLine & LineTax)[];
  /** Turnover excluding tax. */
  net: number;
  /** Tax charged. */
  tax: number;
  /** What the customer pays. Equals net + tax, and equals Σ line gross. */
  gross: number;
  /** True when tax was actually charged (so a receipt can hide a zero line). */
  taxable: boolean;
};

/**
 * Price a basket. One pass, no I/O — the till calls this after it has already
 * loaded its rules, and a 40-line cart is a few microseconds.
 */
export function priceBasket(lines: TaxableLine[], rules: TaxRuleLike[], at: string): PricedBasket {
  const hasConfiguredRules = rules.length > 0;
  const priced = lines.map((line) => ({
    ...line,
    ...lineTax(line, rules, at, hasConfiguredRules),
  }));
  const net = priced.reduce((sum, p) => sum + p.breakdown.net, 0);
  const tax = priced.reduce((sum, p) => sum + p.breakdown.tax, 0);
  const gross = priced.reduce((sum, p) => sum + p.breakdown.gross, 0);
  return { lines: priced, net, tax, gross, taxable: tax > 0 };
}

/** Standard-rate input tax on a VAT-inclusive purchase/expense amount. */
export function inputTaxFrom(amount: number, rate = STANDARD_VAT_RATE): number {
  return computeTax({ gross: amount, rate, basis: "inclusive", tax_class: "standard" }).tax;
}

/* -------------------------------------------------------------------------- */
/* Postings                                                                    */
/* -------------------------------------------------------------------------- */

export type PostingRow = {
  direction: "output" | "input";
  tax_class: TaxClass;
  rate: number;
  basis: "inclusive" | "exclusive";
  net: number;
  tax: number;
  gross: number;
  rule_id: string | null;
  note: string | null;
};

/**
 * Collapse a priced basket into ledger rows: one per class/rate/basis, never one
 * per item.
 *
 * A 40-line receipt with 18% VAT on all of it writes a single row. `multiplier`
 * of −1 is what a refund passes, so the ledger nets the period out without a
 * separate reversal document that could be posted twice.
 */
export function basketPostings(
  basket: { lines: { breakdown: TaxBreakdown; rule_id: string | null }[] },
  multiplier: 1 | -1 = 1,
): PostingRow[] {
  const buckets = new Map<string, PostingRow>();
  for (const priced of basket.lines) {
    const { breakdown, rule_id } = priced;
    const key = `${breakdown.tax_class}|${breakdown.rate}|${breakdown.basis}`;
    const row = buckets.get(key) ?? {
      direction: "output" as const,
      tax_class: breakdown.tax_class,
      rate: breakdown.rate,
      basis: breakdown.basis,
      net: 0,
      tax: 0,
      gross: 0,
      rule_id,
      note: null as string | null,
    };
    row.net += breakdown.net * multiplier;
    row.tax += breakdown.tax * multiplier;
    row.gross += breakdown.gross * multiplier;
    // A bucket that saw more than one rule is not attributable to just one of
    // them; the ledger keeps the rule only when it is unambiguous.
    if (row.rule_id !== rule_id) row.rule_id = null;
    buckets.set(key, row);
  }
  return [...buckets.values()].sort(
    (a, b) =>
      a.tax_class.localeCompare(b.tax_class) || b.rate - a.rate || a.basis.localeCompare(b.basis),
  );
}
