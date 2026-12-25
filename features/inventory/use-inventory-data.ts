"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import {
  marginPct,
  packCost,
  expiryState,
  stockStatus,
  daysToExpiry,
  type ExpiryState,
} from "@/lib/inventory/costing";
import { basePerPackage } from "@/lib/inventory/units";
import { restockAdvice } from "@/lib/inventory/shelf";
import type {
  Category,
  CategoryTemplate,
  Product,
  ProductSellingUnit,
  PurchaseOrder,
  ShelfLocation,
  StockBatch,
  StockLevel,
  StockMovement,
  Supplier,
} from "@/types/domain";

export type InventoryRow = {
  product: Product;
  /** Base units on the shelf — what every calculation uses. */
  quantity: number;
  /**
   * The same number said the way the shop says it ("96 kg", "38 bags"), using
   * the product's own pack. Rounded down; the exact base count is `quantity`.
   */
  display_qty: string;
  display_unit: string;
  reorder_level: number;
  /** Weighted average cost of one BASE unit, whole shillings (display only). */
  avg_cost: number;
  /** The same cost to four decimals — what a delivery is blended against. */
  avg_cost_per_base_unit: number;
  /** Base units in the default sell package ("2 Kg" = 2 000). */
  pack_size: number;
  /** What one default pack cost at the average price — the shop's "buying". */
  avg_cost_pack: number;
  /** What one default pack sells for — so buying, selling and margin agree. */
  avg_sell_pack: number;
  /** Packs on the shelf, and the reorder point said in packs. */
  stock_packs: number;
  reorder_packs: number;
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
  /** The bin this product lives in, for the badge — null when unplaced. */
  shelf_bin: string | null;
  /** True when the shelf is at or below its refill point (a placement alert). */
  shelf_low: boolean;
};

export type InventoryData = {
  rows: InventoryRow[];
  batches: StockBatch[];
  unitsByProduct: Map<string, ProductSellingUnit[]>;
  categories: Category[];
  /** The five shop shapes — what this business's intake form must ask for. */
  templates: CategoryTemplate[];
  suppliers: Supplier[];
  orders: PurchaseOrder[];
  recentMovements: StockMovement[];
  supplierById: Map<string, Supplier>;
  /** The branch's shelf bins — the map screen reads them, the rows carry a code. */
  shelfLocations: ShelfLocation[];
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

/** The unit a leftover base quantity is said in. */
function remainderUnit(amount: number, baseUnit: string): string {
  return `${amount.toLocaleString("en-UG")} ${baseUnit}`;
}

const WASTAGE_TYPES: StockMovement["movement_type"][] = ["damage", "expiry_writeoff"];

/**
 * Stock for ONE tenant's branch. The business id comes from the session, never
 * from "the first business in the database" — that shortcut is how a second
 * shop on the same phone would see the first shop's catalogue.
 */
export function useInventoryData(
  businessId: string | undefined,
  branchId: string | undefined,
): InventoryData | null {

  const data = useLiveQuery(async (): Promise<InventoryData | null> => {
    if (!branchId || !businessId) return null;
    const db = getDb();
    const now = new Date();
    const cutoff30 = now.getTime() - 30 * 86_400_000;

    const [products, levels, batches, units, categories, suppliers, orders, movements, templates, shelfRows] =
      await Promise.all([
        db.products.where("business_id").equals(businessId).toArray(),
        db.stock_levels.where("branch_id").equals(branchId).toArray(),
        db.stock_batches.where("branch_id").equals(branchId).toArray(),
        db.product_units.where("business_id").equals(businessId).toArray(),
        db.categories.where("business_id").equals(businessId).toArray(),
        db.suppliers.where("business_id").equals(businessId).toArray(),
        db.purchase_orders.where("business_id").equals(businessId).toArray(),
        db.stock_movements.where("branch_id").equals(branchId).toArray(),
        db.category_templates.toArray(),
        db.shelf_locations.where("branch_id").equals(branchId).toArray(),
      ]);

    // A bin that was archived stops badging products, but its rows stay.
    const shelfLocations = shelfRows.filter((row) => row.deleted_at === null && row.is_active);
    const binById = new Map(shelfLocations.map((row) => [row.id, row.bin_code]));

    const unitsByProduct = new Map<string, ProductSellingUnit[]>();
    for (const unit of units) {
      const list = unitsByProduct.get(unit.product_id) ?? [];
      list.push(unit);
      unitsByProduct.set(unit.product_id, list);
    }
    for (const list of unitsByProduct.values()) {
      list.sort((a, b) => a.sort_order - b.sort_order);
    }

    const sales = await db.sales.where("branch_id").equals(branchId).toArray();
    const recentSaleIds = sales
      .filter((s) => s.status === "completed" && new Date(s.sale_at).getTime() >= cutoff30)
      .map((s) => s.id);
    const recentItems = recentSaleIds.length
      ? await db.sale_items.where("sale_id").anyOf(recentSaleIds).toArray()
      : [];
    const soldByProduct = new Map<string, number>();
    for (const item of recentItems) {
      // Base units, so 3 packs of 2 kg count as 6 000 g of demand.
      soldByProduct.set(item.product_id, (soldByProduct.get(item.product_id) ?? 0) + item.base_qty);
    }

    const levelByProduct = new Map<string, StockLevel>(levels.map((l) => [l.product_id, l]));

    // The shelf shows the batch that will die first — that is the one the shop
    // must sell or write off.
    const earliestBatch = new Map<string, StockBatch>();
    for (const batch of batches) {
      if (batch.remaining_base_qty <= 0 || !batch.expiry_date) continue;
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
        const sold30 = soldByProduct.get(product.id) ?? 0;
        const perDay = sold30 / 30;
        const batch = earliestBatch.get(product.id);
        // Say the shelf in the shop's own words, never in grams when the
        // trader counts kilos: 122 000 g reads as "61 × 2 Kg".
        const pack = basePerPackage(product.unit);
        const defaultUnit = (unitsByProduct.get(product.id) ?? []).find((u) => u.is_default_sale_unit);
        const packSize = defaultUnit?.base_unit_multiplier ?? pack;
        // `product.cost_price` is the price of the product's own pack, so it has
        // to be divided before it can stand in for a per-base-unit average.
        const avg_cost_per_base_unit =
          level?.avg_cost_per_base_unit ?? product.cost_price / Math.max(1, packSize);
        const avg_cost = avg_cost_per_base_unit;
        const packs = Math.floor(quantity / packSize);
        const leftover = quantity - packs * packSize;
        const display_qty = leftover > 0 ? `${packs.toLocaleString("en-UG")} + ${remainderUnit(leftover, product.base_unit)}` : packs.toLocaleString("en-UG");
        const display_unit = defaultUnit?.unit_name ?? product.unit;
        const sellPrice = defaultUnit?.retail_price ?? product.sell_price;
        return {
          product,
          quantity,
          display_qty,
          display_unit,
          reorder_level,
          avg_cost,
          avg_cost_per_base_unit,
          pack_size: packSize,
          avg_cost_pack: packCost(avg_cost_per_base_unit, packSize),
          avg_sell_pack: sellPrice,
          stock_packs: packs,
          reorder_packs: Math.max(0, Math.ceil(reorder_level / Math.max(1, packSize))),
          expiry_date: batch?.expiry_date ?? null,
          expiry: expiryState(batch?.expiry_date ?? null, now),
          days_left: daysToExpiry(batch?.expiry_date ?? null, now),
          status: stockStatus(quantity, reorder_level),
          margin: marginPct(avg_cost_per_base_unit * packSize, sellPrice),
          sold30,
          cover_days: perDay > 0 ? Math.round(quantity / perDay) : null,
          value_cost: Math.round(quantity * avg_cost),
          value_retail: Math.round((quantity / packSize) * sellPrice),
          shelf_bin: product.shelf_location_id ? binById.get(product.shelf_location_id) ?? null : null,
          shelf_low: Boolean(product.shelf_location_id) && restockAdvice(product).needed,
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
      unitsByProduct,
      categories,
      templates,
      suppliers: [...suppliers].sort((a, b) => a.name.localeCompare(b.name)),
      // The whole purchase book: numbering must never collide across branches.
      orders: [...orders].sort((a, b) => b.created_at.localeCompare(a.created_at)),
      recentMovements,
      supplierById: new Map(suppliers.map((s) => [s.id, s])),
      shelfLocations,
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
  }, [businessId, branchId]);

  return data ?? null;
}
