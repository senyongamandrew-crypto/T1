"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { creditState, isToday } from "@/lib/analytics";
import { buildDebtors, summariseDebtors, type Debtor } from "@/lib/ledgers/debtors";
import { summariseCores } from "@/lib/core-exchange/ledger";
import { computePnl, PNL_PERIODS, type PnlPeriod, type PnlSummary } from "@/lib/ledgers/pnl";
import type { CoreLedgerEntry, Customer, Expense, MomoMessage, Payment, Sale } from "@/types/domain";

export type LedgersData = {
  debtors: Debtor[];
  debt: ReturnType<typeof summariseDebtors>;
  /** Repayments received this month (ebanja), for the header strip. */
  collectedThisMonth: number;
  momo: MomoMessage[];
  momoCounts: { parsed: number; needs_review: number; matched: number; ignored: number };
  momoInMonth: number;
  /** Money received by MoMo in the last 30 days, excluding personal. */
  expenses: Expense[];
  expenseMonth: number;
  expenseToday: number;
  expenseByCategory: { category: Expense["category"]; total: number }[];
  /**
   * Front door vs back door, for today / this week / this month. Computed from
   * the same rows the rest of this tab reads, so the numbers cannot disagree.
   */
  pnl: Record<PnlPeriod, PnlSummary>;
  /** Everything the matcher needs. */
  openSales: Sale[];
  customers: Customer[];
  balances: Map<string, number>;
  lastPayments: Payment[];
  seedPending: MomoMessage | null;
  /**
   * Core deposits: money still held for parts that have not come back, and the
   * deposits kept as income once their window closed.
   */
  cores: {
    heldUgx: number;
    unitsOut: number;
    openCount: number;
    overdueCount: number;
    /** Recognised this month — forged income, not a new payment. */
    forfeitedMonth: number;
    forfeitedAll: number;
    /** The kept deposits themselves, newest first, for the income strip. */
    kept: CoreLedgerEntry[];
  };
};

export function useLedgersData(
  businessId: string | undefined,
  branchId: string | undefined,
): LedgersData | null {

  const data = useLiveQuery(async (): Promise<LedgersData | null> => {
    if (!branchId || !businessId) return null;
    const db = getDb();
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

    const [customers, entries, momo, expenses, sales, payments, coreRows] = await Promise.all([
      db.customers.where("business_id").equals(businessId).toArray(),
      db.customers_credit_ledger.where("business_id").equals(businessId).toArray(),
      db.momo_parsed_messages.where("business_id").equals(businessId).toArray(),
      db.expenses.where("branch_id").equals(branchId).toArray(),
      db.sales.where("branch_id").equals(branchId).toArray(),
      db.payments.where("branch_id").equals(branchId).toArray(),
      db.core_ledger_entries.where("branch_id").equals(branchId).toArray(),
    ]);

    const states = creditState(entries, now.getTime());
    const debtors = buildDebtors({ customers, entries, balances: states, now });

    const branchEntries = entries.filter((e) => e.branch_id === branchId);
    const collectedThisMonth = branchEntries
      .filter((e) => e.entry_type === "repayment" && new Date(e.occurred_at).getTime() >= monthStart)
      .reduce((s, e) => s + Math.abs(e.amount), 0);

    const monthExpenses = expenses.filter((e) => new Date(e.spent_at).getTime() >= monthStart);
    const byCategory = new Map<Expense["category"], number>();
    for (const expense of monthExpenses) {
      byCategory.set(expense.category, (byCategory.get(expense.category) ?? 0) + expense.amount);
    }

    const sortedMomo = [...momo].sort((a, b) => b.message_at.localeCompare(a.message_at));
    const openSales = sales
      .filter((s) => s.status === "completed" && s.balance_due > 0)
      .sort((a, b) => b.sale_at.localeCompare(a.sale_at));

    return {
      debtors,
      debt: summariseDebtors(debtors),
      collectedThisMonth,
      momo: sortedMomo,
      momoCounts: {
        parsed: momo.filter((m) => m.status === "parsed").length,
        needs_review: momo.filter((m) => m.status === "needs_review").length,
        matched: momo.filter((m) => m.status === "matched").length,
        ignored: momo.filter((m) => m.status === "ignored").length,
      },
      momoInMonth: momo
        .filter((m) => m.status === "matched" && new Date(m.message_at).getTime() >= monthStart)
        .reduce((s, m) => s + (m.amount ?? 0), 0),
      expenses: [...expenses].sort((a, b) => b.spent_at.localeCompare(a.spent_at)),
      expenseMonth: monthExpenses.reduce((s, e) => s + e.amount, 0),
      expenseToday: expenses.filter((e) => isToday(e.spent_at, now)).reduce((s, e) => s + e.amount, 0),
      pnl: Object.fromEntries(
        PNL_PERIODS.map((period) => [
          period,
          computePnl({ sales: sales as Sale[], expenses: expenses as Expense[], period, now }),
        ]),
      ) as Record<PnlPeriod, PnlSummary>,
      expenseByCategory: [...byCategory.entries()]
        .map(([category, total]) => ({ category, total }))
        .sort((a, b) => b.total - a.total),
      openSales,
      customers,
      balances: new Map([...states.entries()].map(([id, state]) => [id, state.balance])),
      lastPayments: [...payments].sort((a, b) => b.paid_at.localeCompare(a.paid_at)),
      cores: (() => {
        const alive = coreRows.filter((row) => row.deleted_at === null);
        const summary = summariseCores(alive, now.toISOString());
        const kept = alive
          .filter((row) => row.status === "FORFEITED")
          .sort((a, b) => (b.forfeited_at ?? "").localeCompare(a.forfeited_at ?? ""));
        return {
          heldUgx: summary.heldUgx,
          unitsOut: summary.unitsOut,
          openCount: summary.openCount,
          overdueCount: summary.overdueCount,
          forfeitedMonth: kept
            .filter(
              (row) => new Date(row.forfeited_at ?? row.updated_at).getTime() >= monthStart,
            )
            .reduce((sum, row) => sum + (row.forfeited_ugx ?? 0), 0),
          forfeitedAll: kept.reduce((sum, row) => sum + (row.forfeited_ugx ?? 0), 0),
          kept,
        };
      })(),
      seedPending: sortedMomo.find((m) => m.status === "parsed" || m.status === "needs_review") ?? null,
    };
  }, [businessId, branchId]);

  return data ?? null;
}
