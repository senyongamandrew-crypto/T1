"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { creditState, dailySeries, isToday, receivedByMethod, summarise, topProducts } from "@/lib/analytics";
import type { PaymentMethod } from "@/lib/domain";
import type { Branch, Product, Sale } from "@/types/domain";

export type HomeData = {
  today: ReturnType<typeof summarise>;
  yesterday: ReturnType<typeof summarise>;
  series: ReturnType<typeof dailySeries>;
  received: ReturnType<typeof receivedByMethod>;
  creditOutstanding: number;
  overdueAmount: number;
  overdueCustomers: number;
  recent: (Sale & { item_count: number; primary_method: PaymentMethod })[];
  lowStock: { product: Product; quantity: number; reorder_level: number }[];
  outOfStock: number;
  stockValue: number;
  momoToReview: number;
  efrisPending: number;
  branchPerformance: { branch: Branch; total: number; count: number }[];
  bestSellers: { name: string; qty: number; revenue: number }[];
  pendingSales: number;
};

export function useHomeData(branchId: string | undefined) {
  return useLiveQuery(async (): Promise<HomeData | null> => {
    if (!branchId) return null;
    const db = getDb();
    const now = new Date();

    const [allSales, products, levels, ledger, momo, efris, branches, allBranchesSales] =
      await Promise.all([
        db.sales.where("branch_id").equals(branchId).toArray(),
        db.products.toArray(),
        db.stock_levels.where("branch_id").equals(branchId).toArray(),
        db.customers_credit_ledger.toArray(),
        db.momo_parsed_messages.toArray(),
        db.efris_tax_records.toArray(),
        db.branches.toArray(),
        db.sales.toArray(),
      ]);

    const completed = allSales.filter((s) => s.status === "completed");
    const todaySales = completed.filter((s) => isToday(s.sale_at, now));
    const salesByDay = (offset: number) => {
      const d = new Date(now);
      d.setDate(d.getDate() - offset);
      return completed.filter((s) => isToday(s.sale_at, d));
    };
    const yesterdaySales = salesByDay(1);

    const todayIds = todaySales.map((s) => s.id);
    const todayItems = todayIds.length
      ? await db.sale_items.where("sale_id").anyOf(todayIds).toArray()
      : [];

    const payments = await db.payments.where("branch_id").equals(branchId).toArray();
    const todayPayments = payments.filter((p) => isToday(p.paid_at, now));

    const byProduct = new Map(levels.map((l) => [l.product_id, l]));
    const lowStock = products
      .filter((p) => {
        const level = byProduct.get(p.id);
        return p.track_stock && level && level.quantity <= level.reorder_level;
      })
      .map((product) => {
        const level = byProduct.get(product.id)!;
        return { product, quantity: level.quantity, reorder_level: level.reorder_level };
      })
      .sort((a, b) => a.quantity - b.quantity);

    const outOfStock = lowStock.filter((l) => l.quantity <= 0).length;
    const stockValue = products.reduce(
      (sum, p) => sum + p.cost_price * (byProduct.get(p.id)?.quantity ?? 0),
      0,
    );

    const states = creditState(ledger, now.getTime());
    let creditOutstanding = 0;
    let overdueAmount = 0;
    let overdueCustomers = 0;
    for (const st of states.values()) {
      if (st.balance <= 0) continue;
      creditOutstanding += st.balance;
      if (st.overdue > 0) {
        overdueAmount += st.overdue;
        overdueCustomers += 1;
      }
    }

    const recentSales = [...completed]
      .sort((a, b) => b.sale_at.localeCompare(a.sale_at))
      .slice(0, 6);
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
        primary_method: (pay?.method ?? (s.payment_status === "unpaid" ? "credit" : "cash")) as PaymentMethod,
      };
    });

    const branchPerformance = branches
      .filter((b) => b.id !== "br_wandegeya" || true)
      .map((branch) => {
        const rows = allBranchesSales.filter(
          (s) => s.branch_id === branch.id && s.status === "completed" && isToday(s.sale_at, now),
        );
        return {
          branch,
          total: rows.reduce((sum, s) => sum + s.total, 0),
          count: rows.length,
        };
      })
      .sort((a, b) => b.total - a.total);

    return {
      today: summarise(todaySales),
      yesterday: summarise(yesterdaySales),
      series: dailySeries(completed, 7, now),
      received: receivedByMethod(todayPayments),
      creditOutstanding,
      overdueAmount,
      overdueCustomers,
      recent,
      lowStock: lowStock.slice(0, 4),
      outOfStock,
      stockValue,
      momoToReview: momo.filter((m) => m.status === "parsed" || m.status === "needs_review").length,
      efrisPending: efris.filter((e) => e.status === "pending" || e.status === "rejected").length,
      branchPerformance,
      bestSellers: topProducts(todayItems, 4),
      pendingSales: allSales.filter((s) => s.sync_status !== "synced").length,
    };
  }, [branchId]);
}
