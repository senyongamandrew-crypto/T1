"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { isToday } from "@/lib/analytics";
import type { Category, EscrowTransaction, Product } from "@/types/domain";

export type PosProduct = Product & { stock: number; reorder: number };

export type PosData = {
  products: PosProduct[];
  categories: Category[];
  heldEscrows: EscrowTransaction[];
  customers: { id: string; name: string; phone: string }[];
  customersById: Map<string, { id: string; name: string; phone: string }>;
  today: { total: number; count: number };
};

export function usePosData(businessId: string | undefined, branchId: string | undefined) {
  return useLiveQuery(async (): Promise<PosData | null> => {
    if (!businessId || !branchId) return null;
    const db = getDb();
    // Every read is scoped: another shop's catalogue must never appear on this
    // till, even though both tenants live in the same IndexedDB.
    const [products, levels, categories, escrows, customers, sales] = await Promise.all([
      db.products.where("business_id").equals(businessId).toArray(),
      db.stock_levels.where("branch_id").equals(branchId).toArray(),
      db.categories.where("business_id").equals(businessId).toArray(),
      db.escrow_transactions.where("branch_id").equals(branchId).toArray(),
      db.customers.where("business_id").equals(businessId).toArray(),
      db.sales.where("branch_id").equals(branchId).toArray(),
    ]);

    const byProduct = new Map(levels.map((l) => [l.product_id, l]));
    const all: PosProduct[] = products
      .filter((p) => p.is_active && !p.deleted_at)
      .map((p) => ({
        ...p,
        stock: byProduct.get(p.id)?.quantity ?? 0,
        reorder: byProduct.get(p.id)?.reorder_level ?? p.reorder_level,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const slim = customers
      .filter((c) => !c.deleted_at)
      .map((c) => ({ id: c.id, name: c.name, phone: c.phone }));

    const completed = sales.filter((s) => s.status === "completed" && isToday(s.sale_at));
    return {
      today: {
        total: completed.reduce((sum, s) => sum + s.total, 0),
        count: completed.length,
      },
      products: all,
      categories: categories.sort((a, b) => a.sort_order - b.sort_order),
      heldEscrows: escrows
        .filter((e) => e.status === "held")
        .sort((a, b) => b.held_at.localeCompare(a.held_at)),
      customers: slim,
      customersById: new Map(slim.map((c) => [c.id, c])),
    };
  }, [businessId, branchId]);
}
