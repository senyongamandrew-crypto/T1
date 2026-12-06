"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { marginPct, expiryState, stockStatus, daysToExpiry, type ExpiryState } from "@/lib/inventory/costing";
import type {
  Category,
  Product,
  ProductBatch,
  PurchaseOrder,
  StockLevel,
  StockMovement,
  Supplier,
} from "@/types/domain";

export type InventoryRow = {
  product: Product;
  quantity: number;
  reorder_level: number;
  avg_cost: number;
  expiry_date: string | null;
  expiry: ExpiryState;
  days_left: number | null;
  status: "ok" | "low" | "out";
  margin: number;
  /** Units sold at this branch over the last 30 days. */
  sold30: number;
  /** Days of cover at the current run rate. Null when nothing sells. */
  cover_days: number | null;
  value_cost: number;
  value_retail: number;
};

export type InventoryData = {
  rows: InventoryRow[];
  batches: ProductBatch[];
  categories: Category[];
  suppliers: Supplier[];
  orders: PurchaseOrder[];
  recentMovements: StockMovement[];
  supplierById: Map<string, Supplier>;
  kpi: {
    skus: number;
    unitsOnHand: number;
    costValue: number;
    retailValue: number;
    lowCount: number;
    outCount: number;
    expiringCount: number;
    expiredCount: number;
    wastageValue30: number;
    wastageUnits30: number;
    restockValue30: number;
    openOrders: number;
  };
};

const WASTAGE_TYPES: StockMovement["movement_type"][] = ["damage", "expiry_writeoff"];

export function useInventoryData(branchId: string | undefined): InventoryData | null {
  const [businessId, setBusinessId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const db = getDb();
      const biz = await db.businesses.toCollection().first();
      if (!cancelled) setBusinessId(biz?.id ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const data = useLiveQuery(async (): Promise<InventoryData | null> => {
    if (!branchId || !businessId) return null;
    const db = getDb();
    const now = new Date();
    const cutoff30 = now.getTime() - 30 * 86_400_000;

    const [products, levels, batches, categories, suppliers, orders, movements] = await Promise.all([
      db.products.where("business_id").equals(businessId).toArray(),
      db.stock_levels.where("branch_id").equals(branchId).toArray(),
      db.product_batches.where("branch_id").equals(branchId).toArray(),
      db.categories.where("business_id").equals(businessId).toArray(),
      db.suppliers.where("business_id").equals(businessId).toArray(),
      db.purchase_orders.where("business_id").equals(businessId).toArray(),
      db.stock_movements.where("branch_id").equals(branchId).toArray(),
    ]);

    const sales = await db.sales.where("branch_id").equals(branchId).toArray();
    const recentSaleIds = sales
      .filter((s) => s.status === "completed" && new Date(s.sale_at).getTime() >= cutoff30)
      .map((s) => s.id);
    const recentItems = recentSaleIds.length
      ? await db.sale_items.where("sale_id").anyOf(recentSaleIds).toArray()
      : [];
    const soldByProduct = new Map<string, number>();
    for (const item of recentItems) {
      soldByProduct.set(item.product_id, (soldByProduct.get(item.product_id) ?? 0) + item.quantity);
    }

    const levelByProduct = new Map<string, StockLevel>(levels.map((l) => [l.product_id, l]));

    // The shelf shows the batch that will die first — that is the one the shop
    // must sell or write off.
    const earliestBatch = new Map<string, ProductBatch>();
    for (const batch of batches) {
      if (batch.quantity <= 0 || !batch.expiry_date) continue;
      const current = earliestBatch.get(batch.product_id);
      if (!current || (current.expiry_date ?? "9999") > batch.expiry_date) {
        earliestBatch.set(batch.product_id, batch);
      }
    }

    const rows: InventoryRow[] = products
      .filter((p) => p.is_active)
      .map((product) => {
        const level = levelByProduct.get(product.id);
        const quantity = level?.quantity ?? 0;
        const reorder_level = level?.reorder_level ?? product.reorder_level;
        const avg_cost = level?.avg_cost ?? product.cost_price;
        const sold30 = soldByProduct.get(product.id) ?? 0;
        const perDay = sold30 / 30;
        const batch = earliestBatch.get(product.id);
        return {
          product,
          quantity,
          reorder_level,
          avg_cost,
          expiry_date: batch?.expiry_date ?? null,
          expiry: expiryState(batch?.expiry_date ?? null, now),
          days_left: daysToExpiry(batch?.expiry_date ?? null, now),
          status: stockStatus(quantity, reorder_level),
          margin: marginPct(avg_cost, product.sell_price),
          sold30,
          cover_days: perDay > 0 ? Math.round(quantity / perDay) : null,
          value_cost: quantity * avg_cost,
          value_retail: quantity * product.sell_price,
        };
      })
      .sort((a, b) => {
        const rank = { out: 0, low: 1, ok: 2 };
        const urgency = rank[a.status] - rank[b.status];
        if (urgency !== 0) return urgency;
        // Within a bucket: expiring first, then the emptiest shelf.
        const expiryRank = (r: InventoryRow) => (r.expiry === "expired" ? 0 : r.expiry === "soon" ? 1 : 2);
        const expiry = expiryRank(a) - expiryRank(b);
        if (expiry !== 0) return expiry;
        return a.quantity / Math.max(1, a.reorder_level) - b.quantity / Math.max(1, b.reorder_level);
      });

    const recentMovements = [...movements]
      .filter((m) => new Date(m.occurred_at).getTime() >= cutoff30)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));

    const wastage = recentMovements.filter((m) => WASTAGE_TYPES.includes(m.movement_type));
    const restocks = recentMovements.filter((m) => m.movement_type === "purchase_in");

    return {
      rows,
      batches,
      categories,
      suppliers: [...suppliers].sort((a, b) => a.name.localeCompare(b.name)),
      // The whole purchase book: numbering must never collide across branches.
      orders: [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at)),
      recentMovements,
      supplierById: new Map(suppliers.map((s) => [s.id, s])),
      kpi: {
        skus: rows.length,
        unitsOnHand: rows.reduce((s, r) => s + r.quantity, 0),
        costValue: rows.reduce((s, r) => s + r.value_cost, 0),
        retailValue: rows.reduce((s, r) => s + r.value_retail, 0),
        lowCount: rows.filter((r) => r.status === "low").length,
        outCount: rows.filter((r) => r.status === "out").length,
        expiringCount: rows.filter((r) => r.expiry === "soon").length,
        expiredCount: rows.filter((r) => r.expiry === "expired").length,
        wastageValue30: wastage.reduce((s, m) => s + Math.abs(m.quantity) * m.unit_cost, 0),
        wastageUnits30: wastage.reduce((s, m) => s + Math.abs(m.quantity), 0),
        restockValue30: restocks.reduce((s, m) => s + m.quantity * m.unit_cost, 0),
        openOrders: orders.filter((o) => o.status === "sent" || o.status === "draft").length,
      },
    };
  }, [branchId, businessId]);

  return data ?? null;
}
