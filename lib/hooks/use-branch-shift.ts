"use client";

/**
 * The open shift on this branch, with the cash the drawer is meant to hold.
 *
 * The same numbers the cash-up uses at the end of the day are the ones the
 * banner shows while selling, because they come from one place: `computeShift`
 * over the payments, sales, movements and expenses of the open window. A second
 * implementation in the till header is how "expected" ends up meaning two
 * different things in one shop.
 */

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { computeShift, verdictOf } from "@/lib/shifts";
import type {
  Expense,
  Payment,
  Sale,
  SaleItem,
  Shift,
  StockMovement,
} from "@/types/domain";

export type BranchShiftState = {
  /** Null means selling is blocked: the till needs an open shift. */
  shift: Shift | null;
  /** Opening float + cash in − cash out − petty cash. */
  expected: number;
  cashIn: number;
  cashOut: number;
  mtn: number;
  airtel: number;
  /** The verdict against a counted drawer, for the cash-up sheet. */
  verdict: ReturnType<typeof verdictOf>;
};

export function useBranchShift(businessId?: string, branchId?: string) {
  return useLiveQuery<BranchShiftState>(async () => {
    const empty: BranchShiftState = {
      shift: null,
      expected: 0,
      cashIn: 0,
      cashOut: 0,
      mtn: 0,
      airtel: 0,
      verdict: verdictOf(0, 0),
    };
    if (!businessId || !branchId) return empty;

    const db = getDb();
    const shifts = await db.shifts.where("branch_id").equals(branchId).toArray();
    const open = shifts
      .filter((s) => s.status === "open" && s.business_id === businessId)
      .sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
    if (!open) return empty;

    const [sales, payments, movements, expenses] = await Promise.all([
      db.sales.where("branch_id").equals(branchId).toArray(),
      db.payments.where("branch_id").equals(branchId).toArray(),
      db.stock_movements.where("branch_id").equals(branchId).toArray(),
      db.expenses.where("branch_id").equals(branchId).toArray(),
    ]);
    const saleIds = sales.filter((s) => s.status === "completed").map((s) => s.id);
    const items: SaleItem[] = saleIds.length
      ? await db.sale_items.where("sale_id").anyOf(saleIds).toArray()
      : [];

    const math = computeShift({
      shift: open,
      payments: payments as Payment[],
      sales: sales as Sale[],
      saleItems: items,
      movements: movements as StockMovement[],
      expenses: expenses as Expense[],
      now: new Date(),
    });

    return {
      shift: open,
      expected: math.expectedCash,
      cashIn: math.cashIn,
      cashOut: math.cashOut,
      mtn: math.mtn,
      airtel: math.airtel,
      verdict: verdictOf(null, math.expectedCash),
    };
  }, [businessId, branchId]);
}
