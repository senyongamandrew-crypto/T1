/**
 * The two-door profit statement: front door sales, back door purchases.
 *
 * A restaurant does not need a gram-by-gram recipe for every plate to know
 * whether it made money. It needs two honest numbers for the same period:
 *
 *   · **revenue** — what customers actually paid at the till and on the QR menu;
 *   · **COGS** — what was spent behind the scenes on raw kitchen stock and
 *     restocked drinks. A crate of soda and a sack of rice are both stock bought
 *     to be turned into money.
 *
 * Gross profit is the first subtraction, operating expenses (rent, wages,
 * power, transport, tax) the second. Recipe costing stays strictly optional: a
 * dish with no recipe still counts in revenue, and nothing here ever divides by
 * a missing cost and prints `0.0000`.
 *
 * Every figure is computed from rows in hand — there is no stored balance to go
 * stale, and no rate baked into this file.
 */
import type { ExpenseCategory } from "@/lib/domain";
import type { Expense, Sale } from "@/types/domain";

/** The windows a restaurant owner actually looks at. */
export const PNL_PERIODS = ["today", "week", "month"] as const;
export type PnlPeriod = (typeof PNL_PERIODS)[number];

export type PnlWindow = { from: number; to: number; label: PnlPeriod };

export function pnlWindow(period: PnlPeriod, now: Date): PnlWindow {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === "week") start.setDate(start.getDate() - 6);
  if (period === "month") start.setDate(1);
  return { from: start.getTime(), to: now.getTime(), label: period };
}

/**
 * Is this expense the cost of goods, or the cost of being open?
 *
 * `stock_purchase` is the only category that buys something which becomes a
 * sale — kitchen ingredients, a crate of soda, a sack of charcoal for the grill.
 * Everything else (rent, wages, Yaka, transport, licences) is the overhead the
 * shop pays whether or not a single plate leaves the pass.
 */
export function isCogsCategory(category: ExpenseCategory): boolean {
  return category === "stock_purchase";
}

export type PnlSummary = {
  period: PnlPeriod;
  from: number;
  to: number;
  /** Money customers paid, from completed sales in the window. */
  revenue: number;
  /** How many of those sales there were — shown, never guessed. */
  salesCount: number;
  /** Raw kitchen stock and restocked drinks. */
  cogs: number;
  /** COGS entries in the window, for the "3 purchases" line. */
  cogsCount: number;
  /** Revenue minus COGS. May be negative; a kitchen that bought ahead is not an error. */
  grossProfit: number;
  /** Rent, wages, power, transport, licences, tax — everything not COGS. */
  operating: number;
  operatingCount: number;
  /** Gross profit minus operating expenses. */
  netProfit: number;
  /** Gross margin in whole percent of revenue; null when nothing was sold. */
  grossMarginPct: number | null;
  /** The back-door spend broken down, largest first. */
  byCategory: { category: ExpenseCategory; total: number }[];
};

function within(iso: string, window: PnlWindow): boolean {
  const at = new Date(iso).getTime();
  return at >= window.from && at <= window.to;
}

/**
 * The statement for one window.
 *
 * Rows can be handed in whole — the caller does not have to pre-filter — because
 * a branch's sales and expenses are one read each and splitting them here keeps
 * the same rule in Ledgers, Growth and the tests.
 */
export function computePnl(args: {
  sales: Sale[];
  expenses: Expense[];
  period: PnlPeriod;
  now: Date;
}): PnlSummary {
  const window = pnlWindow(args.period, args.now);

  const paid = args.sales.filter(
    (sale) => sale.status === "completed" && sale.deleted_at === null && within(sale.sale_at, window),
  );
  const revenue = paid.reduce((sum, sale) => sum + sale.total, 0);

  const spent = args.expenses.filter((expense) => expense.deleted_at === null && within(expense.spent_at, window));

  const cogsEntries = spent.filter((expense) => isCogsCategory(expense.category));
  const operatingEntries = spent.filter((expense) => !isCogsCategory(expense.category));
  const cogs = cogsEntries.reduce((sum, expense) => sum + expense.amount, 0);
  const operating = operatingEntries.reduce((sum, expense) => sum + expense.amount, 0);

  const byCategory = new Map<ExpenseCategory, number>();
  for (const expense of spent) {
    byCategory.set(expense.category, (byCategory.get(expense.category) ?? 0) + expense.amount);
  }

  const grossProfit = revenue - cogs;
  return {
    period: args.period,
    from: window.from,
    to: window.to,
    revenue,
    salesCount: paid.length,
    cogs,
    cogsCount: cogsEntries.length,
    grossProfit,
    operating,
    operatingCount: operatingEntries.length,
    netProfit: grossProfit - operating,
    grossMarginPct: revenue > 0 ? Math.round((grossProfit / revenue) * 100) : null,
    byCategory: [...byCategory.entries()]
      .map(([category, total]) => ({ category, total }))
      .sort((a, b) => b.total - a.total),
  };
}
