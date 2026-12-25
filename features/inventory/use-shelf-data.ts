"use client";

/**
 * The shelf map's data: the bins at this branch, the products placed in them,
 * and the split between the shop floor and the store room.
 *
 * One read, filtered by branch, because the map is a picture of *this* shop —
 * a second branch's A3-M2 is a different shelf in a different building.
 */
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { restockAdvice, sortLocations, splitOf, type RestockAdvice } from "@/lib/inventory/shelf";
import type { Product, ShelfLocation, StockLevel } from "@/types/domain";

export type ShelfProductRow = {
  product: Product;
  /** Base units the branch owns, from `stock_levels` — the truth, not the split. */
  total: number;
  onShelf: number;
  inStore: number;
  /** False when the shop has not counted the shelf. */
  tracked: boolean;
  min: number | null;
  advice: RestockAdvice;
};

export type ShelfBin = {
  location: ShelfLocation;
  rows: ShelfProductRow[];
  /** Products at or below their refill point. */
  low: number;
  /** Base units the shelf is short by, summed. */
  shortfall: number;
};

export type ShelfData = {
  bins: ShelfBin[];
  byId: Map<string, ShelfLocation>;
  /** Every product placed somewhere, for the talker sheet and the counts. */
  placed: ShelfProductRow[];
  /** Every active product at this branch — the bulk picker offers these. */
  all: Product[];
  /** Products not on the map yet. */
  unplaced: Product[];
  totals: { bins: number; placed: number; low: number; shelvesEmpty: number };
};

export function useShelfData(
  businessId: string | undefined,
  branchId: string | undefined,
): ShelfData | null {
  return (
    useLiveQuery(async (): Promise<ShelfData | null> => {
      if (!businessId || !branchId) return null;
      const db = getDb();
      const [locations, products, levels] = await Promise.all([
        db.shelf_locations.where("branch_id").equals(branchId).toArray(),
        db.products.where("business_id").equals(businessId).toArray(),
        db.stock_levels.where("branch_id").equals(branchId).toArray(),
      ]);

      const levelByProduct = new Map<string, StockLevel>(levels.map((level) => [level.product_id, level]));
      const activeProducts = products.filter((product) => product.is_active && product.deleted_at === null);
      const activeLocations = sortLocations(locations.filter((row) => row.deleted_at === null));
      const byId = new Map(activeLocations.map((location) => [location.id, location]));

      const rowsFor = (locationId: string): ShelfProductRow[] =>
        activeProducts
          .filter((product) => product.shelf_location_id === locationId)
          .map((product) => {
            const total = Math.max(0, Math.round(levelByProduct.get(product.id)?.quantity ?? 0));
            const split = splitOf(total, product.qty_on_shelf);
            return {
              product,
              total,
              onShelf: split.onShelf,
              inStore: split.inStore,
              tracked: split.tracked,
              min: typeof product.shelf_min_qty === "number" ? product.shelf_min_qty : null,
              advice: restockAdvice({ ...product, qty_on_shelf: split.tracked ? split.onShelf : null }),
            };
          })
          .sort((a, b) => a.product.name.localeCompare(b.product.name));

      const bins: ShelfBin[] = activeLocations
        .filter((location) => location.is_active)
        .map((location) => {
          const rows = rowsFor(location.id);
          return {
            location,
            rows,
            low: rows.filter((row) => row.advice.needed).length,
            shortfall: rows.reduce((sum, row) => sum + row.advice.shortfall, 0),
          };
        });

      const placed = bins.flatMap((bin) => bin.rows);
      const unplaced = activeProducts
        .filter((product) => !product.shelf_location_id || !byId.has(product.shelf_location_id))
        .sort((a, b) => a.name.localeCompare(b.name));

      return {
        bins,
        byId,
        placed,
        all: activeProducts,
        unplaced,
        totals: {
          bins: bins.length,
          placed: placed.length,
          low: bins.reduce((sum, bin) => sum + bin.low, 0),
          shelvesEmpty: placed.filter((row) => row.tracked && row.onShelf === 0).length,
        },
      };
    }, [businessId, branchId]) ?? null
  );
}
