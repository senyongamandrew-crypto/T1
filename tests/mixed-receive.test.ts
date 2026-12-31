/**
 * Mixed-size receiving, end to end on the local database.
 *
 * The pure arithmetic is pinned in `tests/mixed-intake.test.ts`. This file pins
 * what the shop actually ends up holding after a delivery with **two sizes of the
 * same product on it** — which the till, the shelf and the weighted average all
 * read afterwards:
 *
 *   Rockboom   5 × Carton (24) @ 18 000 + 6 × Bottle @ 750
 *              → 126 bottles on the shelf, average 750 a bottle
 *
 *   Blue Band  12 × Tin @ 24 500 ÷ 12 = 2 041.666…
 *              → 12 tins, average 2 041.6667, and the batch remembers that
 *                unrounded price for the next delivery
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

import type { Product } from "../types/domain";

(globalThis as unknown as { indexedDB: unknown }).indexedDB = indexedDB;
(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = IDBKeyRange;
(globalThis as unknown as { window: unknown }).window = globalThis;

const memory = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
};

let made = 0;

/** A shop with one product on it, the way onboarding leaves it. */
async function shop(input: {
  name: string;
  baseUnit: "bottle" | "can";
  sizes: { name: string; pieces: number }[];
}): Promise<{ ctx: { business_id: string; branch_id: string; staff: { id: string; full_name: string }; role: "owner" }; product: Product }> {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  made += 1;
  const { businessId, branchId, ownerRoleId } = await createBusiness({
    profile: {
      name: `Mixed Delivery ${made}`,
      ownerName: "Ssemakula Andrew",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "📦",
      logoUrl: null,
    },
    branch: { name: "Main counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: true, variants: false, bulk_to_unit: true },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: `dev_mixed_${made}`,
  });
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Ssemakula Andrew" },
    role: "owner" as const,
  };
  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: input.name,
      sku: `SKU-${made}`,
      category_id: null,
      supplier_id: null,
      unit: input.baseUnit,
      base_unit: input.baseUnit,
      reorder_level: 1,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "exempt" as const,
    },
    units: input.sizes.map((size, index) => ({
      id: null as never,
      unit_name: size.name,
      base_unit_multiplier: size.pieces,
      retail_price: 1_000 * size.pieces,
      wholesale_price: null,
      wholesale_min_qty: null,
      barcode: null,
      is_default_sale_unit: index === 0,
    })) as never,
    opening: { quantity: 0, multiplier: 1, totalCost: 0, expiryDate: null, batchNumber: null },
  });
  const { getDb } = await import("../lib/db/index.ts");
  const product = (await getDb().products.get(saved.productId))!;
  return { ctx, product };
}

test("5 cartons and 6 loose bottles land as 126 bottles at one average", async () => {
  const { receiveStock } = await import("../lib/db/inventory.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { ctx, product } = await shop({
    name: "Rockboom Energy 250ml",
    baseUnit: "bottle",
    sizes: [
      { name: "Bottle (1)", pieces: 1 },
      { name: "Carton (24)", pieces: 24 },
    ],
  });
  const db = getDb();
  const units = await db.product_units.where("product_id").equals(product.id).toArray();
  const carton = units.find((unit) => unit.base_unit_multiplier === 24)!;
  const bottle = units.find((unit) => unit.base_unit_multiplier === 1)!;

  const receipt = await receiveStock({
    ctx,
    supplierId: null,
    note: "Mixed delivery",
    lines: [
      { product, quantity: 5, unit: carton, unitCost: 18_000, lineTotal: 90_000 },
      { product, quantity: 6, unit: bottle, unitCost: 750, lineTotal: 4_500 },
    ],
  });

  assert.match(receipt.receiptNo, /^GRN-/);
  assert.equal(receipt.itemsReceived, 126);

  const level = await db.stock_levels.where("product_id").equals(product.id).first();
  assert.equal(level?.quantity, 126, "five cartons and six bottles are one shelf count");
  assert.equal(level?.avg_cost_per_base_unit, 750, "94 500 over 126 is exactly 750");

  const batches = await db.stock_batches.where("product_id").equals(product.id).toArray();
  assert.equal(batches.length, 2, "each size keeps its own batch");
  assert.deepEqual(
    batches.map((batch) => [batch.initial_base_qty, batch.buying_cost_per_base_unit]).sort((a, b) => a[0]! - b[0]!),
    [
      [6, 750],
      [120, 750],
    ],
  );

  const movements = await db.stock_movements
    .where("product_id")
    .equals(product.id)
    .filter((row) => row.movement_type === "purchase_in")
    .toArray();
  assert.equal(
    movements.reduce((sum, row) => sum + row.quantity, 0),
    126,
    "the movement trail agrees with the shelf",
  );
});

test("twelve loose tins are 24 500 and keep 2 041.6667 a tin", async () => {
  const { receiveStock } = await import("../lib/db/inventory.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { ctx, product } = await shop({
    name: "Blue Band 250g",
    baseUnit: "can",
    sizes: [
      { name: "Tin (1)", pieces: 1 },
      { name: "Box (12)", pieces: 12 },
    ],
  });
  const db = getDb();
  const tin = (await db.product_units.where("product_id").equals(product.id).toArray()).find(
    (unit) => unit.base_unit_multiplier === 1,
  )!;

  // 24 500 ÷ 12 = 2 041.6666… — the exact figure, never 2 042.
  await receiveStock({
    ctx,
    supplierId: null,
    note: "Loose tins",
    lines: [{ product, quantity: 12, unit: tin, unitCost: 24_500 / 12, lineTotal: 24_500 }],
  });

  const level = await db.stock_levels.where("product_id").equals(product.id).first();
  assert.equal(level?.quantity, 12);
  assert.equal(level?.avg_cost_per_base_unit, 2_041.6667, "four decimals, not a whole shilling");

  const batch = await db.stock_batches.where("product_id").equals(product.id).first();
  assert.equal(batch?.buying_cost_per_base_unit, 2_041.6667);
  // The money is the invoice's: twelve tins cost 24 500, not 24 504.
  assert.equal(Math.round(12 * (batch?.buying_cost_per_base_unit ?? 0)), 24_500);
});

test("a pack price the clerk edited is what the next delivery remembers", async () => {
  const { rememberPackCosts, readPackCosts, savedPackCost, mergePackCosts } = await import(
    "../lib/inventory/pack-costs.ts"
  );

  // Pure merge: the newest price wins, sizes are keyed by pieces, and a product
  // nobody touched is left exactly as it was.
  const first = mergePackCosts({}, "prd_blue", [{ pieces: 12, cost: 24_500 }, { pieces: 1, cost: 24_500 / 12 }]);
  assert.equal(savedPackCost(first, "prd_blue", 12), 24_500);
  assert.equal(Math.round((savedPackCost(first, "prd_blue", 1) ?? 0) * 10_000) / 10_000, 2_041.6667);
  assert.equal(savedPackCost(first, "prd_other", 12), null);

  const second = mergePackCosts(first, "prd_blue", [{ pieces: 12, cost: 23_000 }]);
  assert.equal(savedPackCost(second, "prd_blue", 12), 23_000, "a supplier's new price replaces the old");
  assert.equal(savedPackCost(second, "prd_blue", 1), savedPackCost(first, "prd_blue", 1), "other sizes survive");

  // And it round-trips through the device, which is what the sheet reads on open.
  await rememberPackCosts("prd_blue", [{ pieces: 24, cost: 18_000 }]);
  const stored = await readPackCosts();
  assert.equal(savedPackCost(stored, "prd_blue", 24), 18_000);
});
