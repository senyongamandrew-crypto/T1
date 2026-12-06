"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { creditState, dailySeries, isToday, summarise, topProducts } from "@/lib/analytics";
import { dayKey } from "@/lib/analytics";
import type {
  Category, Customer, EfrisRecord, EscrowTransaction, Expense, MomoMessage,
  Product, Sale, TaxObligation,
} from "@/types/domain";

/* -------------------------------------------------------------------------- */
/* Stock                                                                       */
/* -------------------------------------------------------------------------- */

export type StockRow = {
  product: Product;
  quantity: number;
  reorder_level: number;
  value: number;
  status: "ok" | "low" | "out";
};

export type StockData = {
  rows: StockRow[];
  categories: Category[];
  skus: number;
  lowCount: number;
  outCount: number;
  stockValue: number;
  expiringCount: number;
};

export function useStockData(branchId: string | undefined) {
  return useLiveQuery(async (): Promise<StockData | null> => {
    if (!branchId) return null;
    const db = getDb();
    const [products, levels, categories] = await Promise.all([
      db.products.where("business_id").equals("biz_kampala_central").toArray(),
      db.stock_levels.where("branch_id").equals(branchId).toArray(),
      db.categories.toArray(),
    ]);
    const byProduct = new Map(levels.map((l) => [l.product_id, l]));

    const rows: StockRow[] = products
      .map((product) => {
        const level = byProduct.get(product.id);
        const quantity = level?.quantity ?? 0;
        const reorder_level = level?.reorder_level ?? product.reorder_level;
        const status: StockRow["status"] =
          quantity <= 0 ? "out" : quantity <= reorder_level ? "low" : "ok";
        return { product, quantity, reorder_level, value: quantity * product.cost_price, status };
      })
      .sort((a, b) => {
        const rank = { out: 0, low: 1, ok: 2 };
        return rank[a.status] - rank[b.status] || a.quantity - b.quantity;
      });

    return {
      rows,
      categories,
      skus: products.length,
      lowCount: rows.filter((r) => r.status === "low").length,
      outCount: rows.filter((r) => r.status === "out").length,
      stockValue: rows.reduce((s, r) => s + r.value, 0),
      expiringCount: products.filter((p) => p.expiry_tracked).length,
    };
  }, [branchId]);
}

/* -------------------------------------------------------------------------- */
/* Ledgers                                                                     */
/* -------------------------------------------------------------------------- */

export type CustomerBalance = {
  customer: Customer;
  balance: number;
  oldestDue: string | null;
  overdue: boolean;
  lastActivity: string;
};

export type LedgersData = {
  customers: CustomerBalance[];
  totalOwed: number;
  overdueAmount: number;
  overdueCount: number;
  expenses: Expense[];
  expenseTotal30d: number;
  expenseByCategory: { category: string; total: number }[];
  momo: MomoMessage[];
  momoUnmatched: number;
  momoMatched: number;
  momoNeedsReview: number;
  momoTotal: number;
  efris: EfrisRecord[];
  efrisPending: number;
  efrisAccepted: number;
  efrisRejected: number;
  vatCollected: number;
  escrow: EscrowTransaction[];
  escrowHeld: number;
  escrowHeldAmount: number;
  taxObligations: TaxObligation[];
};

export function useLedgersData(branchId: string | undefined) {
  return useLiveQuery(async (): Promise<LedgersData | null> => {
    if (!branchId) return null;
    const db = getDb();
    const [customers, ledger, expenses, momo, efris, escrow, taxObligations] = await Promise.all([
      db.customers.toArray(),
      db.customers_credit_ledger.toArray(),
      db.expenses.where("branch_id").equals(branchId).toArray(),
      db.momo_parsed_messages.toArray(),
      db.efris_tax_records.toArray(),
      db.escrow_transactions.toArray(),
      db.tax_obligations.toArray(),
    ]);

    const now = Date.now();
    const states = creditState(ledger, now);

    const balances: CustomerBalance[] = customers
      .map((customer) => {
        const st = states.get(customer.id);
        return {
          customer,
          balance: st?.balance ?? 0,
          oldestDue: st?.oldestDue ?? null,
          overdue: (st?.overdue ?? 0) > 0,
          lastActivity: st?.lastActivity ?? customer.created_at,
        };
      })
      .sort((a, b) => b.balance - a.balance);

    const cutoff = now - 30 * 86400000;
    const recentExpenses = expenses.filter((e) => new Date(e.spent_at).getTime() >= cutoff);
    const byCategory = new Map<string, number>();
    for (const e of recentExpenses) {
      byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + e.amount);
    }

    const escrowHeldRows = escrow.filter((e) => e.status === "held");

    return {
      customers: balances,
      totalOwed: balances.reduce((s, b) => s + Math.max(0, b.balance), 0),
      overdueAmount: [...states.values()].reduce((s, st) => s + st.overdue, 0),
      overdueCount: balances.filter((b) => b.overdue).length,
      expenses: [...expenses].sort((a, b) => b.spent_at.localeCompare(a.spent_at)),
      expenseTotal30d: recentExpenses.reduce((s, e) => s + e.amount, 0),
      expenseByCategory: [...byCategory.entries()]
        .map(([category, total]) => ({ category, total }))
        .sort((a, b) => b.total - a.total),
      momo: [...momo].sort((a, b) => b.message_at.localeCompare(a.message_at)),
      momoUnmatched: momo.filter((m) => m.status === "parsed").length,
      momoMatched: momo.filter((m) => m.status === "matched").length,
      momoNeedsReview: momo.filter((m) => m.status === "needs_review").length,
      momoTotal: momo.reduce((s, m) => s + (m.amount ?? 0), 0),
      efris,
      efrisPending: efris.filter((e) => e.status === "pending").length,
      efrisAccepted: efris.filter((e) => e.status === "accepted").length,
      efrisRejected: efris.filter((e) => e.status === "rejected").length,
      vatCollected: efris.reduce((s, e) => s + e.vat_amount, 0),
      escrow,
      escrowHeld: escrowHeldRows.length,
      escrowHeldAmount: escrowHeldRows.reduce((s, e) => s + e.amount, 0),
      taxObligations,
    };
  }, [branchId]);
}

/* -------------------------------------------------------------------------- */
/* Growth                                                                      */
/* -------------------------------------------------------------------------- */

export type GrowthData = {
  revenue30: number;
  revenuePrev30: number;
  grossProfit30: number;
  expenses30: number;
  netProfit30: number;
  series30: ReturnType<typeof dailySeries>;
  series7: ReturnType<typeof dailySeries>;
  bestSellers: { name: string; qty: number; revenue: number }[];
  todaySummary: ReturnType<typeof summarise>;
  monthSummary: ReturnType<typeof summarise>;
  marginPct: number;
  avgTicket: number;
  busiestDay: { label: string; total: number } | null;
  creditAgeing: { bucket: string; amount: number }[];
};

export function useGrowthData(branchId: string | undefined) {
  return useLiveQuery(async (): Promise<GrowthData | null> => {
    if (!branchId) return null;
    const db = getDb();
    const now = new Date();
    const [sales, expenses, ledger] = await Promise.all([
      db.sales.where("branch_id").equals(branchId).toArray(),
      db.expenses.where("branch_id").equals(branchId).toArray(),
      db.customers_credit_ledger.toArray(),
    ]);

    const completed = sales.filter((s) => s.status === "completed");
    const cutoff = now.getTime() - 30 * 86400000;
    const prevCutoff = now.getTime() - 60 * 86400000;
    const window30 = completed.filter((s) => new Date(s.sale_at).getTime() >= cutoff);
    const windowPrev = completed.filter((s) => {
      const t = new Date(s.sale_at).getTime();
      return t >= prevCutoff && t < cutoff;
    });
    const monthSummary = summarise(window30);
    // Stock purchases are already inside COGS; counting them again would
    // double-charge the shop. Opex = rent, salaries, utilities, transport…
    const expenses30 = expenses
      .filter((e) => new Date(e.spent_at).getTime() >= cutoff)
      .filter((e) => e.category !== "stock_purchase")
      .reduce((s, e) => s + e.amount, 0);

    const ids = window30.map((s) => s.id);
    const items = ids.length ? await db.sale_items.where("sale_id").anyOf(ids).toArray() : [];

    const series7 = dailySeries(completed, 7, now);
    const busiest = [...series7].sort((a, b) => b.total - a.total)[0] ?? null;

    // Ageing buckets: how overdue is the overdue money?
    const buckets = { "0-7 days": 0, "8-30 days": 0, "31-60 days": 0, "60+ days": 0 };
    for (const st of creditState(ledger, now.getTime()).values()) {
      if (st.overdue <= 0 || !st.oldestDue) continue;
      const days = Math.floor((now.getTime() - new Date(st.oldestDue).getTime()) / 86400000);
      if (days <= 7) buckets["0-7 days"] += st.overdue;
      else if (days <= 30) buckets["8-30 days"] += st.overdue;
      else if (days <= 60) buckets["31-60 days"] += st.overdue;
      else buckets["60+ days"] += st.overdue;
    }

    return {
      revenue30: monthSummary.total,
      revenuePrev30: summarise(windowPrev).total,
      grossProfit30: monthSummary.grossProfit,
      expenses30,
      netProfit30: monthSummary.grossProfit - expenses30,
      series30: dailySeries(completed, 30, now),
      series7,
      bestSellers: topProducts(items, 5),
      todaySummary: summarise(completed.filter((s) => isToday(s.sale_at, now))),
      monthSummary,
      marginPct: monthSummary.total ? (monthSummary.grossProfit / monthSummary.total) * 100 : 0,
      avgTicket: monthSummary.avgTicket,
      busiestDay: busiest ? { label: busiest.label, total: busiest.total } : null,
      creditAgeing: Object.entries(buckets).map(([bucket, amount]) => ({ bucket, amount })),
    };
  }, [branchId]);
}

export { dayKey };
