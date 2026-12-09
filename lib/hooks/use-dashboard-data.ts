"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import {
  creditState,
  dailySeries,
  isToday,
  receivedByMethod,
  summarise,
} from "@/lib/analytics";
import { computeShift, verdictOf, type ShiftMath } from "@/lib/shifts";
import { dayKey } from "@/lib/analytics";

import type { PaymentMethod } from "@/lib/domain";
import type { Customer, EscrowTransaction, Product, Sale, Shift } from "@/types/domain";

export type AlertKind = "stock" | "credit" | "escrow" | "momo";

/**
 * Alerts carry data, not prose: the screen localises the title, so the same
 * alert reads correctly in English and Luganda.
 */
export type DashboardAlert = {
  id: string;
  kind: AlertKind;
  severity: "danger" | "warning" | "info";
  count: number;
  /** Out-of-stock subset, only for `stock`. */
  outOfStock?: number;
  /** Names or SKUs shown as the secondary line. */
  names: string[];
  amount?: number;
  href: string;
};

export type ShiftHistoryRow = {
  shift: Shift;
  math: ShiftMath;
  counted: number | null;
  variance: number;
};

export type DashboardData = {
  today: ReturnType<typeof summarise>;
  yesterday: ReturnType<typeof summarise>;
  series: ReturnType<typeof dailySeries>;
  received: ReturnType<typeof receivedByMethod>;
  /** Cash the drawer should hold right now for the open shift. */
  cashInDrawer: number;
  creditIssuedToday: number;
  openShift: Shift | null;
  openShiftMath: ShiftMath | null;
  history: ShiftHistoryRow[];
  flaggedShifts: number;
  alerts: DashboardAlert[];
  lowStock: { product: Product; quantity: number; reorder_level: number }[];
  customerBalances: { customer: Customer; balance: number; overdue: number; dueDate: string | null }[];
  pendingEscrow: EscrowTransaction[];
  pendingSales: number;
  recent: (Sale & { item_count: number; primary_method: PaymentMethod })[];
};

const escrowPending = (e: EscrowTransaction) => e.status === "held";

export function useDashboardData(businessId: string | undefined, branchId: string | undefined) {
  return useLiveQuery(async (): Promise<DashboardData | null> => {
    if (!businessId || !branchId) return null;
    const db = getDb();
    const now = new Date();

    const [
      branchSales, products, levels, ledger, customers, momo, escrow,
      allSales, shifts, expenses,
    ] = await Promise.all([
      db.sales.where("branch_id").equals(branchId).toArray(),
      db.products.where("business_id").equals(businessId).toArray(),
      db.stock_levels.where("branch_id").equals(branchId).toArray(),
      db.customers_credit_ledger.where("business_id").equals(businessId).toArray(),
      db.customers.where("business_id").equals(businessId).toArray(),
      db.momo_parsed_messages.where("business_id").equals(businessId).toArray(),
      db.escrow_transactions.where("business_id").equals(businessId).toArray(),
      db.sales.where("business_id").equals(businessId).toArray(),
      db.shifts.where("branch_id").equals(branchId).toArray(),
      db.expenses.where("business_id").equals(businessId).toArray(),
    ]);

    const payments = await db.payments.where("branch_id").equals(branchId).toArray();
    const todayPayments = payments.filter((p) => isToday(p.paid_at, now));

    const completed = branchSales.filter((s) => s.status === "completed");
    const todaySales = completed.filter((s) => isToday(s.sale_at, now));
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const yesterdaySales = completed.filter((s) => isToday(s.sale_at, yesterday));

    /* ---------------------------------------------------------------- shift */
    const sortedShifts = [...shifts].sort((a, b) => b.opened_at.localeCompare(a.opened_at));
    const openShift = sortedShifts.find((s) => s.status === "open") ?? null;

    const shiftMathFor = async (shift: Shift) => {
      const saleIds = completed
        .filter((s) => s.branch_id === shift.branch_id)
        .map((s) => s.id);
      const items = saleIds.length
        ? await db.sale_items.where("sale_id").anyOf(saleIds).toArray()
        : [];
      const movements = await db.stock_movements
        .where("branch_id")
        .equals(shift.branch_id)
        .toArray();
      return computeShift({
        shift,
        payments,
        sales: allSales,
        saleItems: items,
        movements,
        expenses,
        unmatchedMomo: momo.filter((m) => m.status === "needs_review" || m.status === "parsed").length,
        now,
      });
    };

    const openShiftMath = openShift ? await shiftMathFor(openShift) : null;

    const history: ShiftHistoryRow[] = [];
    for (const shift of sortedShifts.filter((s) => s.status !== "open").slice(0, 4)) {
      const math = await shiftMathFor(shift);
      const counted = shift.counted_cash;
      history.push({
        shift,
        math,
        counted,
        variance: verdictOf(counted, math.expectedCash).amount,
      });
    }

    /* --------------------------------------------------------------- credit */
    const states = creditState(ledger, now.getTime());
    const customerById = new Map(customers.map((c) => [c.id, c]));
    const customerBalances = [...states.entries()]
      .map(([id, st]) => {
        const customer = customerById.get(id);
        return customer
          ? { customer, balance: st.balance, overdue: st.overdue, dueDate: st.oldestDue }
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x) && x!.balance > 0)
      .sort((a, b) => b.overdue - a.overdue || b.balance - a.balance);

    const todayKey = dayKey(now);
    const creditIssuedToday = ledger
      .filter((e) => e.entry_type === "credit_sale" && dayKey(new Date(e.occurred_at)) === todayKey)
      .reduce((sum, e) => sum + e.amount, 0);

    /* ---------------------------------------------------------------- stock */
    const levelByProduct = new Map(levels.map((l) => [l.product_id, l]));
    const lowStock = products
      .filter((p) => {
        const level = levelByProduct.get(p.id);
        return p.track_stock && level && level.quantity <= level.reorder_level;
      })
      .map((product) => {
        const level = levelByProduct.get(product.id)!;
        return { product, quantity: level.quantity, reorder_level: level.reorder_level };
      })
      .sort((a, b) => a.quantity - b.quantity);

    /* --------------------------------------------------------------- alerts */
    const alerts: DashboardAlert[] = [];

    if (lowStock.length) {
      const out = lowStock.filter((l) => l.quantity <= 0).length;
      alerts.push({
        id: "alert-low-stock",
        kind: "stock",
        severity: out > 0 ? "danger" : "warning",
        count: lowStock.length,
        outOfStock: out,
        names: lowStock.slice(0, 3).map((l) => `${l.product.name} (${l.quantity})`),
        href: "/stock",
      });
    }

    const creditDue = customerBalances.filter(
      (c) => c.overdue > 0 || (c.dueDate ? new Date(c.dueDate).getTime() <= now.getTime() : false),
    );
    if (creditDue.length) {
      const worst = Math.max(
        ...creditDue.map((c) =>
          c.dueDate ? Math.floor((now.getTime() - new Date(c.dueDate).getTime()) / 86400000) : 0,
        ),
      );
      alerts.push({
        id: "alert-credit",
        kind: "credit",
        severity: worst > 7 ? "danger" : "warning",
        count: creditDue.length,
        names: creditDue.slice(0, 3).map((c) => c.customer.name),
        amount: creditDue.reduce((sum, c) => sum + (c.overdue || c.balance), 0),
        href: "/ledgers",
      });
    }

    const escrowHeld = escrow.filter(escrowPending);
    if (escrowHeld.length) {
      alerts.push({
        id: "alert-escrow",
        kind: "escrow",
        severity: escrowHeld.some((e) => now.getTime() - new Date(e.held_at).getTime() > 3 * 86400000)
          ? "warning"
          : "info",
        count: escrowHeld.length,
        names: escrowHeld.slice(0, 3).map((e) => e.buyer_name),
        amount: escrowHeld.reduce((sum, e) => sum + e.amount, 0),
        href: "/ledgers",
      });
    }

    const momoReview = momo.filter((m) => m.status === "needs_review");
    if (momoReview.length) {
      alerts.push({
        id: "alert-momo",
        kind: "momo",
        severity: "info",
        count: momoReview.length,
        names: momoReview.slice(0, 2).map((m) => m.sender_name ?? "Unknown sender"),
        href: "/ledgers",
      });
    }

    /* -------------------------------------------------------------- recent */
    const recentSales = [...completed].sort((a, b) => b.sale_at.localeCompare(a.sale_at)).slice(0, 5);
    const recentIds = recentSales.map((s) => s.id);
    const recentItems = recentIds.length
      ? await db.sale_items.where("sale_id").anyOf(recentIds).toArray()
      : [];
    const recentPayments = recentIds.length
      ? await db.payments.where("sale_id").anyOf(recentIds).toArray()
      : [];
    const recent = recentSales.map((s) => {
      const pay = recentPayments.find((p) => p.sale_id === s.id);
      return {
        ...s,
        item_count: recentItems.filter((i) => i.sale_id === s.id).length,
        primary_method: (pay?.method ??
          (s.balance_due > 0 ? "credit" : s.amount_paid === 0 ? "escrow" : "cash")) as PaymentMethod,
      };
    });

    const cashExpensesToday = expenses
      .filter((e) => e.branch_id === branchId && e.payment_method === "cash" && isToday(e.spent_at, now))
      .reduce((sum, e) => sum + e.amount, 0);

    return {
      today: summarise(todaySales),
      yesterday: summarise(yesterdaySales),
      series: dailySeries(completed, 7, now),
      received: receivedByMethod(todayPayments),
      cashInDrawer: openShiftMath
        ? openShiftMath.expectedCash
        : receivedByMethod(todayPayments).cash - cashExpensesToday,
      creditIssuedToday,
      openShift,
      openShiftMath,
      history,
      flaggedShifts: sortedShifts.filter((s) => s.status === "flagged").length,
      alerts,
      lowStock,
      customerBalances,
      pendingEscrow: escrowHeld,
      pendingSales: branchSales.filter((s) => s.sync_status !== "synced").length,
      recent,
    };
  }, [businessId, branchId]);
}
