"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { isToday } from "@/lib/analytics";
import { isMenuProduct } from "@/lib/menu/kitchen";
import type {
  Category,
  CoreDepositRule,
  EscrowTransaction,
  Product,
  ProductSellingUnit,
} from "@/types/domain";

export type PosProduct = Product & {
  /** Base units on the shelf — what every stock check is made against. */
  base_stock: number;
  /** Whole packs of the default sell unit, which is what the card shows. */
  stock: number;
  reorder: number;
  /** The package the till opens on. */
  sell_unit: ProductSellingUnit | null;
  /** Every package this product can be sold in (tiered prices). */
  units: ProductSellingUnit[];
  /** The bin code on the shelf edge — what the counter walks to. */
  shelf_bin: string | null;
};

export type PosData = {
  products: PosProduct[];
  categories: Category[];
  heldEscrows: EscrowTransaction[];
  customers: { id: string; name: string; phone: string }[];
  customersById: Map<string, { id: string; name: string; phone: string }>;
  /** Live core rules, keyed by product — what the till charges and promises. */
  coreRules: Map<string, CoreDepositRule>;
  today: { total: number; count: number };
};

export function usePosData(businessId: string | undefined, branchId: string | undefined) {
  return useLiveQuery(async (): Promise<PosData | null> => {
    if (!businessId || !branchId) return null;
    const db = getDb();
    // Every read is scoped: another shop's catalogue must never appear on this
    // till, even though both tenants live in the same IndexedDB.
    const [products, levels, units, categories, escrows, customers, sales, shelfRows, coreRows] = await Promise.all([
      db.products.where("business_id").equals(businessId).toArray(),
      db.stock_levels.where("branch_id").equals(branchId).toArray(),
      db.product_units.where("business_id").equals(businessId).toArray(),
      db.categories.where("business_id").equals(businessId).toArray(),
      db.escrow_transactions.where("branch_id").equals(branchId).toArray(),
      db.customers.where("business_id").equals(businessId).toArray(),
      db.sales.where("branch_id").equals(branchId).toArray(),
      db.shelf_locations.where("branch_id").equals(branchId).toArray(),
      db.core_deposit_rules.where("business_id").equals(businessId).toArray(),
    ]);

    const coreRules = new Map(
      coreRows
        .filter((row) => row.deleted_at === null && row.is_active)
        .map((row) => [row.product_id, row] as const),
    );

    const binById = new Map(
      shelfRows
        .filter((row) => row.deleted_at === null && row.is_active)
        .map((row) => [row.id, row.bin_code]),
    );

    const byProduct = new Map(levels.map((l) => [l.product_id, l]));
    const unitsByProduct = new Map<string, ProductSellingUnit[]>();
    for (const unit of units.filter((u) => u.is_active && !u.deleted_at)) {
      unitsByProduct.set(unit.product_id, [...(unitsByProduct.get(unit.product_id) ?? []), unit]);
    }
    const all: PosProduct[] = products
      // Raw stock never reaches the till. A kilo of chicken is not a thing a
      // waiter can sell; it is what the plate took off the shelf.
      .filter((p) => p.is_active && !p.deleted_at && isMenuProduct(p))
      .map((p) => {
        const productUnits = (unitsByProduct.get(p.id) ?? []).sort(
          (a, b) => a.sort_order - b.sort_order,
        );
        const sellUnit =
          productUnits.find((u) => u.is_default_sale_unit) ?? productUnits[0] ?? null;
        const baseStock = byProduct.get(p.id)?.quantity ?? 0;
        const packSize = sellUnit?.base_unit_multiplier ?? 1;
        return {
          ...p,
          base_stock: baseStock,
          // The tile says "61", the till checks "122 000 g". One number, two
          // ways of saying it — never two stock counts.
          stock: Math.floor(baseStock / packSize),
          reorder: byProduct.get(p.id)?.reorder_level ?? p.reorder_level,
          sell_unit: sellUnit,
          units: productUnits,
          shelf_bin: p.shelf_location_id ? binById.get(p.shelf_location_id) ?? null : null,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const slim = customers
      .filter((c) => !c.deleted_at)
      .map((c) => ({ id: c.id, name: c.name, phone: c.phone }));

    const completed = sales.filter((s) => s.status === "completed" && isToday(s.sale_at));
    return {
      // A deposit or a core is held money, not trading — the header strip says
      // what the shop actually sold.
      today: {
        total: completed.reduce(
          (sum, s) => sum + s.total - (s.deposit_total ?? 0) - (s.core_total ?? 0),
          0,
        ),
        count: completed.length,
      },
      products: all,
      categories: categories.sort((a, b) => a.sort_order - b.sort_order),
      heldEscrows: escrows
        .filter((e) => e.status === "held")
        .sort((a, b) => b.held_at.localeCompare(a.held_at)),
      customers: slim,
      customersById: new Map(slim.map((c) => [c.id, c])),
      coreRules,
    };
  }, [businessId, branchId]);
}
