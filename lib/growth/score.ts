/**
 * The Hax Capital Readiness Score.
 *
 * A trader in Kikuubo has no audited accounts, no collateral and no credit
 * file — but she does have 90 days of receipts in this app. The score turns
 * that into the thing a SACCO actually asks: does money come in every day, how
 * much of it moves through mobile money, does the stock sell, and does she pay
 * her debts?
 *
 * Every component is a plain number with a stated weight, so the owner can see
 * exactly why she scored 68 and what would move her to 75. Nothing is hidden
 * inside a model.
 */

import type { CreditEntry, Payment, Product, Sale, StockLevel } from "@/types/domain";

const DAY = 86_400_000;

export type ScoreKey = "consistency" | "momo" | "turnover" | "repayment" | "tenure";

export type ScoreComponent = {
  key: ScoreKey;
  /** 0–100 for this component alone. */
  score: number;
  /** Share of the total. Weights sum to 1. */
  weight: number;
  /** The raw measurement, for display: UGX, days, ratio. */
  value: number;
  /** e.g. 24 of 30 days had sales. */
  detail: string;
};

export type CapitalScore = {
  total: number;
  band: "building" | "fair" | "good" | "strong";
  components: ScoreComponent[];
  metrics: {
    avgDailySales: number;
    daysTraded: number;
    daysInWindow: number;
    momoVolume: number;
    momoCount: number;
    cogs: number;
    stockValue: number;
    turnover: number;
    repaymentRate: number;
    repaid: number;
    overdue: number;
    monthsActive: number;
    monthlyRevenue: number;
  };
};

export type ScoreInput = {
  sales: Sale[];
  payments: Payment[];
  stockLevels: StockLevel[];
  products: Product[];
  creditEntries: CreditEntry[];
  now?: Date;
};

const clamp = (n: number, min = 0, max = 100) => Math.min(max, Math.max(min, n));

/**
 * Piecewise-linear scale: "at 200,000 give 40 points; at 1,000,000 give 80".
 * Easier to defend to a loan officer than an arbitrary exponential.
 */
export function scale(value: number, anchors: [number, number][]): number {
  if (anchors.length === 0) return 0;
  if (value <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i += 1) {
    const [x1, y1] = anchors[i - 1];
    const [x2, y2] = anchors[i];
    if (value <= x2) {
      const t = x2 === x1 ? 1 : (value - x1) / (x2 - x1);
      return y1 + t * (y2 - y1);
    }
  }
  return anchors[anchors.length - 1][1];
}

export const WEIGHTS: Record<ScoreKey, number> = {
  consistency: 0.28,
  momo: 0.22,
  turnover: 0.2,
  repayment: 0.25,
  tenure: 0.05,
};

export function bandOf(total: number): CapitalScore["band"] {
  if (total >= 85) return "strong";
  if (total >= 70) return "good";
  if (total >= 50) return "fair";
  return "building";
}

export function computeCapitalScore(input: ScoreInput): CapitalScore {
  const now = input.now ?? new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const windowStart = today - 29 * DAY;

  const completed = input.sales.filter(
    (s) => s.status === "completed" && new Date(s.sale_at).getTime() >= windowStart,
  );

  /* ---------------------------------------------------------- consistency */
  const perDay = new Map<number, number>();
  for (const sale of completed) {
    const d = new Date(sale.sale_at);
    const key = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    perDay.set(key, (perDay.get(key) ?? 0) + sale.total);
  }
  const totals: number[] = [];
  for (let i = 0; i < 30; i += 1) totals.push(perDay.get(windowStart + i * DAY) ?? 0);
  const mean = totals.reduce((s, t) => s + t, 0) / 30;
  const variance = totals.reduce((s, t) => s + (t - mean) ** 2, 0) / 30;
  const cv = mean > 0 ? Math.sqrt(variance) / mean : 1;
  const daysTraded = totals.filter((t) => t > 0).length;
  const coverage = daysTraded / 30;
  const consistency = clamp(100 * (0.6 * coverage + 0.4 * clamp(1 - cv / 1.2, 0, 1)));

  /* ---------------------------------------------------------------- MoMo */
  const momoPayments = input.payments.filter(
    (p) =>
      p.direction === "in" &&
      (p.method === "mtn_momo" || p.method === "airtel_money") &&
      new Date(p.paid_at).getTime() >= windowStart,
  );
  const momoVolume = momoPayments.reduce((s, p) => s + p.amount, 0);
  const momo = clamp(
    scale(momoVolume, [
      [0, 0],
      [200_000, 40],
      [500_000, 62],
      [1_000_000, 80],
      [2_500_000, 100],
    ]),
  );

  /* ------------------------------------------------------------ turnover */
  const costByProduct = new Map(input.products.map((p) => [p.id, p.cost_price]));
  const cogs = completed.reduce((sum, sale) => {
    const items = (sale as Sale & { items?: { quantity: number; product_id: string }[] }).items;
    if (sale.cost_total > 0) return sum + sale.cost_total;
    if (items) {
      return (
        sum +
        items.reduce((s, item) => s + item.quantity * (costByProduct.get(item.product_id) ?? 0), 0)
      );
    }
    return sum;
  }, 0);
  const stockValue = input.stockLevels.reduce(
    (s, level) => s + level.quantity * level.avg_cost,
    0,
  );
  const turnover = stockValue > 0 ? cogs / stockValue : 0;
  const turnoverScore = clamp(
    scale(turnover, [
      [0, 0],
      [0.4, 35],
      [0.8, 55],
      [1.5, 75],
      [2.5, 92],
      [4, 100],
    ]),
  );

  /* ----------------------------------------------------------- repayment */
  const since = today - 89 * DAY;
  const recent = input.creditEntries.filter((e) => new Date(e.occurred_at).getTime() >= since);
  const repaid = recent
    .filter((e) => e.entry_type === "repayment")
    .reduce((s, e) => s + Math.abs(e.amount), 0);
  const borrowed = recent
    .filter((e) => e.entry_type === "credit_sale")
    .reduce((s, e) => s + e.amount, 0);

  // What is still overdue, from the latest balance of every customer whose
  // oldest due date has passed. Read from the ledger, not from a promise.
  const latestByCustomer = new Map<string, CreditEntry>();
  for (const entry of input.creditEntries) {
    const current = latestByCustomer.get(entry.customer_id);
    if (!current || entry.occurred_at > current.occurred_at) latestByCustomer.set(entry.customer_id, entry);
  }
  const overdue = [...latestByCustomer.values()].reduce((sum, entry) => {
    if (entry.balance_after <= 0) return sum;
    const overdueSale = input.creditEntries
      .filter((e) => e.customer_id === entry.customer_id && e.entry_type === "credit_sale" && e.due_date)
      .filter((e) => new Date(e.due_date!).getTime() < today)
      .reduce((s, e) => s + e.amount, 0);
    return sum + Math.min(entry.balance_after, overdueSale);
  }, 0);

  const repaymentBase = repaid + overdue;
  const repaymentRate = repaymentBase > 0 ? repaid / repaymentBase : 0.75;
  const repayment =
    repaymentBase === 0
      ? 60 // no credit history: neither rewarded nor punished
      : clamp(
          scale(repaymentRate, [
            [0.3, 10],
            [0.5, 35],
            [0.7, 60],
            [0.85, 80],
            [0.95, 95],
            [1, 100],
          ]),
        );

  /* -------------------------------------------------------------- tenure */
  const firstSale = input.sales
    .filter((s) => s.status === "completed")
    .reduce<number | null>((min, s) => {
      const t = new Date(s.sale_at).getTime();
      return min === null || t < min ? t : min;
    }, null);
  const monthsActive = firstSale ? Math.max(0, (now.getTime() - firstSale) / (30 * DAY)) : 0;
  const tenure = clamp(
    scale(monthsActive, [
      [0, 20],
      [1, 40],
      [3, 60],
      [6, 75],
      [12, 90],
      [24, 100],
    ]),
  );

  const components: ScoreComponent[] = [
    {
      key: "consistency",
      score: consistency,
      weight: WEIGHTS.consistency,
      value: daysTraded,
      detail: `${daysTraded}/30 days`,
    },
    {
      key: "momo",
      score: momo,
      weight: WEIGHTS.momo,
      value: momoVolume,
      detail: `${momoPayments.length} payments`,
    },
    {
      key: "turnover",
      score: turnoverScore,
      weight: WEIGHTS.turnover,
      value: turnover,
      detail: `${turnover.toFixed(1)}× per month`,
    },
    {
      key: "repayment",
      score: repayment,
      weight: WEIGHTS.repayment,
      value: repaymentRate,
      detail: repaymentBase === 0 ? "no credit history" : `${Math.round(repaymentRate * 100)}% repaid`,
    },
    {
      key: "tenure",
      score: tenure,
      weight: WEIGHTS.tenure,
      value: monthsActive,
      detail: `${Math.floor(monthsActive)} months`,
    },
  ];

  const total = Math.round(components.reduce((s, c) => s + c.score * c.weight, 0));

  return {
    total,
    band: bandOf(total),
    components,
    metrics: {
      avgDailySales: Math.round(mean),
      daysTraded,
      daysInWindow: 30,
      momoVolume,
      momoCount: momoPayments.length,
      cogs,
      stockValue,
      turnover,
      repaymentRate,
      repaid,
      overdue,
      monthsActive,
      monthlyRevenue: Math.round(mean * 30),
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Working-capital offer                                                       */
/* -------------------------------------------------------------------------- */

export type CreditOffer = {
  eligible: boolean;
  amount: number;
  provider: string;
  monthlyRatePct: number;
  termWeeks: number;
  weeklyInstalment: number;
  totalRepayable: number;
  interest: number;
  purpose: string;
  /** Why the amount is what it is — shown verbatim under the offer. */
  basis: string;
};

export const OFFER_TIERS: { minScore: number; amount: number }[] = [
  { minScore: 80, amount: 1_500_000 },
  { minScore: 65, amount: 1_000_000 },
  { minScore: 55, amount: 500_000 },
];

/**
 * Lending rules the brief asked to make transparent:
 *  - no offer below 55 (a shop that is still finding its feet pays too much for credit)
 *  - the loan never exceeds half a month's takings, whatever the score says
 *  - 2.5% a month, 12 weekly instalments, no arrangement fee, no collateral
 */
export function offerFor(
  score: number,
  metrics: { monthlyRevenue: number },
  options: { provider?: string; ratePct?: number; termWeeks?: number } = {},
): CreditOffer {
  const provider = options.provider ?? "Partner SACCO — Kampala Central";
  const monthlyRatePct = options.ratePct ?? 2.5;
  const termWeeks = options.termWeeks ?? 12;
  const flat = {
    eligible: false,
    amount: 0,
    provider,
    monthlyRatePct,
    termWeeks,
    weeklyInstalment: 0,
    totalRepayable: 0,
    interest: 0,
    purpose: "Inventory restock loan",
    basis: "",
  };

  const tier = OFFER_TIERS.find((t) => score >= t.minScore);
  if (!tier) {
    return {
      ...flat,
      basis: `Score ${score}/100 — an offer unlocks at 55.`,
    };
  }

  const cap = Math.floor((metrics.monthlyRevenue * 0.5) / 50_000) * 50_000;
  const amount = Math.min(tier.amount, cap);
  if (amount < 100_000) {
    return {
      ...flat,
      basis: `Revenue cap is UGX ${cap.toLocaleString("en-UG")} — below the UGX 100,000 minimum.`,
    };
  }

  const termMonths = (termWeeks / 52) * 12; // 12 weeks ≈ 2.77 months
  const interest = Math.round(amount * (monthlyRatePct / 100) * termMonths);
  // The weekly figure is what the borrower actually hands over, so it is rounded
  // once and the total is built from it — a table of instalments must add up.
  const weeklyInstalment = Math.round((amount + interest) / termWeeks);
  const totalRepayable = weeklyInstalment * termWeeks;

  return {
    eligible: true,
    amount,
    provider,
    monthlyRatePct,
    termWeeks,
    weeklyInstalment,
    totalRepayable,
    interest: totalRepayable - amount,
    purpose: "Inventory restock loan",
    basis:
      amount < tier.amount
        ? `Capped at half of monthly takings (UGX ${cap.toLocaleString("en-UG")}).`
        : `Score ${score}/100 unlocks the UGX ${tier.amount.toLocaleString("en-UG")} tier.`,
  };
}

/** What the owner would need to fix to reach the next band. */
export function nextSteps(score: CapitalScore): ScoreKey[] {
  return [...score.components]
    .sort((a, b) => (100 - a.score) * a.weight - (100 - b.score) * b.weight)
    .reverse()
    .slice(0, 3)
    .map((c) => c.key);
}
