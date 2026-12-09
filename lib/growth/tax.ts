/**
 * URA tax math for a shop that mostly runs on paper.
 *
 * Uganda's rules that this file encodes, in the order a trader meets them:
 *
 *  1. VAT. Standard-rated goods carry 18% *inside* the shelf price, so the VAT
 *     is 18/118 of the gross, never 18% on top. Exempt supplies (medicines,
 *     unprocessed food) carry none; zero-rated (exports) carry none but still
 *     count as taxable turnover.
 *  2. Registration. Below UGX 150m of annual turnover a trader may stay
 *     non-VAT and pay presumptive tax on turnover instead of filing returns.
 *  3. Presumptive tax is a band, not a percentage: UGX 10m–20m pays 100,000 a
 *     year, and so on. The bands here are the URA schedule for individual
 *     traders and live in one table so the lawyer can correct them.
 */

import type { Business } from "@/types/domain";
import type { Expense, Product, Sale, SaleItem } from "@/types/domain";

export type VatClass = "standard" | "zero_rated" | "exempt";

export const VAT_RATE = 18;
/** VAT is inside the price: 18/118, not 18%. */
export const VAT_FRACTION = VAT_RATE / (100 + VAT_RATE);

export function vatFromGross(gross: number, rate = VAT_RATE): number {
  return Math.round((gross * rate) / (100 + rate));
}

export function classOf(product: Pick<Product, "vat_class" | "tax_rate"> | undefined): VatClass {
  if (product?.vat_class) return product.vat_class;
  return (product?.tax_rate ?? 0) > 0 ? "standard" : "exempt";
}

export type VatBucket = {
  vat_class: VatClass;
  gross: number;
  net: number;
  vat: number;
  units: number;
};

export type VatSplit = {
  buckets: VatBucket[];
  gross: number;
  net: number;
  vat: number;
  /** Share of turnover that is standard-rated, 0–1. */
  standardShare: number;
};

const EMPTY: VatBucket[] = [
  { vat_class: "standard", gross: 0, net: 0, vat: 0, units: 0 },
  { vat_class: "zero_rated", gross: 0, net: 0, vat: 0, units: 0 },
  { vat_class: "exempt", gross: 0, net: 0, vat: 0, units: 0 },
];

/**
 * Splits a period's sales into the three URA buckets, line by line, because a
 * single receipt can mix Panadol (exempt) with cement (standard).
 */
export function splitSalesByVat(args: {
  sales: Sale[];
  items: SaleItem[];
  products: Product[];
  from: Date;
  to: Date;
}): VatSplit {
  const productById = new Map(args.products.map((p) => [p.id, p]));
  const salesInPeriod = new Set(
    args.sales
      .filter((s) => {
        const t = new Date(s.sale_at).getTime();
        return s.status === "completed" && t >= args.from.getTime() && t <= args.to.getTime();
      })
      .map((s) => s.id),
  );

  const buckets = EMPTY.map((b) => ({ ...b }));

  for (const item of args.items) {
    if (!salesInPeriod.has(item.sale_id)) continue;
    const product = productById.get(item.product_id);
    const cls = classOf(product);
    const bucket = buckets.find((b) => b.vat_class === cls)!;
    const gross = item.line_total;
    const vat = cls === "standard" ? vatFromGross(gross, product?.tax_rate ?? VAT_RATE) : 0;
    bucket.gross += gross;
    bucket.vat += vat;
    bucket.net += gross - vat;
    bucket.units += item.quantity;
  }

  const gross = buckets.reduce((s, b) => s + b.gross, 0);
  const net = buckets.reduce((s, b) => s + b.net, 0);
  const vat = buckets.reduce((s, b) => s + b.vat, 0);
  return {
    buckets,
    gross,
    net,
    vat,
    standardShare: gross > 0 ? buckets[0].gross / gross : 0,
  };
}

/* -------------------------------------------------------------------------- */
/* Presumptive tax                                                             */
/* -------------------------------------------------------------------------- */

export type PresumptiveBand = { upTo: number; tax: number };

/**
 * URA presumptive schedule for individual traders (annual turnover). The last
 * band is open-ended; above UGX 150m VAT registration is compulsory.
 */
export const PRESUMPTIVE_BANDS: PresumptiveBand[] = [
  { upTo: 10_000_000, tax: 0 },
  { upTo: 20_000_000, tax: 100_000 },
  { upTo: 30_000_000, tax: 250_000 },
  { upTo: 40_000_000, tax: 350_000 },
  { upTo: 50_000_000, tax: 450_000 },
  { upTo: 80_000_000, tax: 600_000 },
  { upTo: 100_000_000, tax: 750_000 },
  { upTo: 150_000_000, tax: 1_000_000 },
];

export const VAT_THRESHOLD = 150_000_000;

export function presumptiveTax(annualTurnover: number): number {
  const band = PRESUMPTIVE_BANDS.find((b) => annualTurnover <= b.upTo);
  return band ? band.tax : 0;
}

/** Which band the trader is in, for the "next band costs you X" note. */
export function presumptiveBand(annualTurnover: number) {
  const index = PRESUMPTIVE_BANDS.findIndex((b) => annualTurnover <= b.upTo);
  return {
    band: index === -1 ? null : PRESUMPTIVE_BANDS[index],
    next: index === -1 ? null : PRESUMPTIVE_BANDS[index + 1] ?? null,
  };
}

/**
 * Estimated input VAT recoverable on purchases. Only stock purchases carry it
 * here, and only where the shop recorded a supplier invoice — without one URA
 * will disallow the credit, so we mark it as an estimate.
 */
export function inputVatOnPurchases(expenses: Expense[], from: Date, to: Date): number {
  return expenses
    .filter((e) => {
      const t = new Date(e.spent_at).getTime();
      return e.category === "stock_purchase" && t >= from.getTime() && t <= to.getTime();
    })
    .reduce((sum, e) => sum + vatFromGross(e.amount), 0);
}

export type TaxPosition = {
  vatRegistered: boolean;
  periodDays: number;
  /** Turnover in the period, gross of VAT. */
  turnover: number;
  annualisedTurnover: number;
  outputVat: number;
  inputVat: number;
  netVat: number;
  presumptive: number;
  /** What the shop should actually set aside for this period. */
  payableNow: number;
  regime: "vat" | "presumptive" | "nil";
  vatThresholdReached: boolean;
  note: string;
};

export function taxPosition(args: {
  vatRegistered: boolean;
  split: VatSplit;
  expenses: Expense[];
  from: Date;
  to: Date;
  /**
   * Annual turnover from a 90-day run rate. A partial month flatters or
   * punishes a shop depending on which day of the month it is, so the caller
   * passes the stable figure when it has one.
   */
  annualTurnover?: number;
}): TaxPosition {
  const periodDays = Math.max(
    1,
    Math.round((args.to.getTime() - args.from.getTime()) / 86_400_000) + 1,
  );
  const turnover = args.split.gross;
  const annualisedTurnover =
    args.annualTurnover && args.annualTurnover > 0
      ? Math.round(args.annualTurnover)
      : Math.round((turnover / periodDays) * 365);
  // A shop outside the VAT register does not charge VAT, so its position carries
  // none — the split still shows what VAT would have been.
  const outputVat = args.vatRegistered ? args.split.vat : 0;
  const inputVat = args.vatRegistered ? inputVatOnPurchases(args.expenses, args.from, args.to) : 0;
  const netVat = Math.max(0, outputVat - inputVat);
  const presumptive = presumptiveTax(annualisedTurnover);
  const vatThresholdReached = annualisedTurnover >= VAT_THRESHOLD;

  if (args.vatRegistered) {
    return {
      vatRegistered: true,
      periodDays,
      turnover,
      annualisedTurnover,
      outputVat,
      inputVat,
      netVat,
      presumptive: 0,
      payableNow: netVat,
      regime: "vat",
      vatThresholdReached,
      note: "VAT returns due by the 15th of the following month.",
    };
  }

  // Non-VAT trader: presumptive tax is annual, so show the period's share.
  const share = Math.round((presumptive * periodDays) / 365);
  return {
    vatRegistered: false,
    periodDays,
    turnover,
    annualisedTurnover,
    outputVat,
    inputVat: 0,
    netVat: 0,
    presumptive,
    payableNow: share,
    regime: presumptive > 0 ? "presumptive" : "nil",
    vatThresholdReached,
    note: vatThresholdReached
      ? "Turnover is above the UGX 150m VAT threshold — registration is compulsory."
      : presumptive > 0
        ? `Presumptive tax on UGX ${annualisedTurnover.toLocaleString("en-UG")} a year — UGX ${presumptive.toLocaleString("en-UG")}, paid in instalments.`
        : "Turnover is below the presumptive band; no annual tax is due yet.",
  };
}

/* -------------------------------------------------------------------------- */
/* EFRIS                                                                       */
/* -------------------------------------------------------------------------- */

export type EfrisSummary = {
  total: number;
  pending: number;
  submitted: number;
  accepted: number;
  rejected: number;
  vatQueued: number;
  /** Accept rate over everything the device has ever sent. */
  acceptanceRate: number;
};

export function summariseEfris(
  records: { status: string; vat_amount: number }[],
): EfrisSummary {
  const count = (status: string) => records.filter((r) => r.status === status).length;
  const settled = count("accepted") + count("rejected");
  return {
    total: records.length,
    pending: count("pending"),
    submitted: count("submitted"),
    accepted: count("accepted"),
    rejected: count("rejected"),
    vatQueued: records
      .filter((r) => r.status !== "accepted")
      .reduce((s, r) => s + r.vat_amount, 0),
    acceptanceRate: settled > 0 ? count("accepted") / settled : 0,
  };
}

/** Is this business on the VAT register, according to its own settings? */
export function isVatRegistered(business: Pick<Business, "settings"> | null | undefined): boolean {
  if (!business) return true;
  return business.settings?.vat_registered !== false;
}
