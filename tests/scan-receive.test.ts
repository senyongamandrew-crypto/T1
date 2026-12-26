/**
 * The loop the owner was promised, end to end.
 *
 * One barcode, three screens, one truth:
 *
 *   1. The lorry arrives. The carton's sticker resolves to Oner Apple 500ml and
 *      to the **carton** pack — not to the bottle price with a carton's stock.
 *   2. Quick Restock writes the delivery: 1 × 24 bottles at 30 000, shelf price
 *      raised to 36 000 on that pack. Stock, weighted cost and the new price all
 *      land in one transaction, and the till sees the new price immediately.
 *   3. A second delivery on the bottle (the default pack) at 1 600 also moves
 *      `products.sell_price`, because that is the rung the till opens on.
 *   4. The same sticker cannot be given to a second product — the guard names the
 *      owner instead of letting two products answer to one label.
 *   5. The till then prices the bottle at what the shelf says: 1 600, and the
 *      carton at 36 000 when the carton sticker is scanned.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

import type { Product, ProductSellingUnit } from "../types/domain";

/** A product as the stock screen holds it: the row plus its live packs. */
type Shelf = Product & {
  units: ProductSellingUnit[];
  sell_unit: ProductSellingUnit | null;
  /** What the till treats as the shelf count (the stock level). */
  base_stock: number;
};

/** `findSaleMatch` over a shelf row, with the pack type spelled out. */
async function match(barcode: string, productId: string) {
  const { findSaleMatch } = await import("../lib/inventory/barcode.ts");
  const shelf = await scannable(productId);
  return findSaleMatch<Shelf, ProductSellingUnit>([shelf], barcode);
}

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

const BOTTLE = "0012345678905"; // printed with a leading zero, on purpose
const CARTON = "6001234500012";

async function shop() {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { businessId, branchId, ownerRoleId } = await createBusiness({
    profile: {
      name: "Kikuubo Juice Point",
      ownerName: "Amina Nakato",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🥤",
      logoUrl: null,
    },
    branch: { name: "Main counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: true, variants: false, bulk_to_unit: true },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_scan",
  });
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Amina Nakato" },
    role: "owner" as const,
  };

  const oner = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Oner Apple 500ml",
      sku: "JUICE-ONER",
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 6,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "exempt" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: "Single Piece",
        base_unit_multiplier: 1,
        retail_price: 1_500,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: BOTTLE,
        is_default_sale_unit: true,
      },
      {
        id: null as never,
        unit_name: "Carton (24 pcs)",
        base_unit_multiplier: 24,
        retail_price: 33_600,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: CARTON,
        is_default_sale_unit: false,
      },
    ] as never,
    opening: { quantity: 6, multiplier: 1, totalCost: 6_000, expiryDate: null, batchNumber: null },
  });

  return { businessId, branchId, ctx, oner };
}

/** What the stock screen holds: the product plus its live packs. */
async function scannable(productId: string): Promise<Shelf> {
  const { getDb } = await import("../lib/db/index.ts");
  const db = getDb();
  const product = await db.products.get(productId);
  const units = await db.product_units.where("product_id").equals(productId).toArray();
  const level = await db.stock_levels.where("product_id").equals(productId).first();
  return {
    ...product!,
    units,
    sell_unit: units.find((u) => u.is_default_sale_unit) ?? null,
    base_stock: level?.quantity ?? 0,
  };
}

test("the carton sticker opens the carton, the bottle sticker the bottle", async () => {
  const { findSaleMatch } = await import("../lib/inventory/barcode.ts");
  const { oner } = await shop();
  const product = await scannable(oner.productId);

  const carton = findSaleMatch<Shelf, ProductSellingUnit>([product], ` ${CARTON} `);
  assert.equal(carton?.product.id, oner.productId);
  assert.equal(carton?.unit?.base_unit_multiplier, 24);

  const bottle = findSaleMatch<Shelf, ProductSellingUnit>([product], BOTTLE);
  assert.equal(bottle?.unit?.base_unit_multiplier, 1);
  assert.equal(bottle?.unit?.barcode, BOTTLE, "the leading zero survived the database");

  assert.equal(
    findSaleMatch<Shelf, ProductSellingUnit>([product], "12345678905"),
    null,
    "a dropped zero is a different label",
  );
});

test("Quick Restock: 24 bottles in, weighted cost blended, price raised atomically", async () => {
  const { receiveStock } = await import("../lib/db/inventory.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { findSaleMatch } = await import("../lib/inventory/barcode.ts");
  const { oner, ctx } = await shop();
  const db = getDb();

  const product = await scannable(oner.productId);
  const hit = findSaleMatch<Shelf, ProductSellingUnit>([product], CARTON);
  assert.ok(hit?.unit);

  const receipt = await receiveStock({
    ctx,
    supplierId: null,
    note: "Scanned restock",
    lines: [
      {
        product: product,
        quantity: 1,
        unit: hit!.unit,
        unitCost: 30_000,
        lineTotal: 30_000,
        retailPrice: 36_000,
      },
    ],
  });
  assert.match(receipt.receiptNo, /^GRN-/);

  const level = await db.stock_levels.where("product_id").equals(oner.productId).first();
  assert.equal(level?.quantity, 6 + 24, "the shelf moved by 24 bottles, not by one carton");
  // 6 @ 1 000 + 24 @ 1 250 = 36 000 over 30 pieces.
  assert.equal(level?.avg_cost_per_base_unit, 1_200);

  // The movement is a real, attributable stock movement.
  const movement = await db.stock_movements
    .where("product_id")
    .equals(oner.productId)
    .filter((m) => m.movement_type === "purchase_in" && m.quantity_after === 30)
    .first();
  assert.equal(movement?.quantity, 24, "the movement carries what arrived");
  assert.equal(movement?.quantity_after, 30);
  assert.equal(movement?.quantity_after! - movement!.quantity, 6, "and so the shelf before it");
  assert.equal(movement?.created_by_name, "Amina Nakato");
  assert.ok(movement?.occurred_at);

  // The audit row is the owner's own reading of the same delivery.
  const audit = await db.audit_logs
    .where("business_id")
    .equals(ctx.business_id)
    .filter((row) => row.action === "stock_adjustment" && row.table_name === "stock_movements")
    .first();
  assert.ok(audit, "the delivery is in the audit trail");
  assert.equal((audit?.before as { units_on_hand?: number })?.units_on_hand, 6);
  assert.equal((audit?.after as { units_on_hand?: number })?.units_on_hand, 30);
  assert.equal((audit?.after as { units_received?: number })?.units_received, 24);

  const units = await db.product_units.where("product_id").equals(oner.productId).toArray();
  const cartonRung = units.find((u) => u.base_unit_multiplier === 24);
  assert.equal(cartonRung?.retail_price, 36_000);
  const bottleRung = units.find((u) => u.is_default_sale_unit);
  assert.equal(bottleRung?.retail_price, 1_500, "the bottle price did not move with the carton");

  const fresh = await db.products.get(oner.productId);
  assert.equal(fresh?.sell_price, 1_500, "the till still opens on the bottle price");

  // Price and stock are queued together, so a phone that syncs sees both or neither.
  const queued = await db.outbox.where("business_id").equals(ctx.business_id).toArray();
  assert.ok(queued.some((row) => row.entity === "product_units" && row.entity_id === cartonRung?.id));
  assert.ok(queued.some((row) => row.entity === "stock_movements"));
});

test("a delivery on the default pack moves the price the till opens on", async () => {
  const { receiveStock } = await import("../lib/db/inventory.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { findSaleMatch } = await import("../lib/inventory/barcode.ts");
  const { oner, ctx } = await shop();
  const db = getDb();

  const product = await scannable(oner.productId);
  const hit = findSaleMatch<Shelf, ProductSellingUnit>([product], BOTTLE);
  await receiveStock({
    ctx,
    supplierId: null,
    lines: [
      {
        product: product,
        quantity: 6,
        unit: hit!.unit,
        unitCost: 1_100,
        lineTotal: 6_600,
        retailPrice: 1_600,
      },
    ],
  });

  const units = await db.product_units.where("product_id").equals(oner.productId).toArray();
  assert.equal(units.find((u) => u.is_default_sale_unit)?.retail_price, 1_600);
  const fresh = await db.products.get(oner.productId);
  assert.equal(fresh?.sell_price, 1_600);
});

test("the till prices from the fresh shelf: bottle 1 600, carton 36 000", async () => {
  const { receiveStock } = await import("../lib/db/inventory.ts");
  const { findSaleMatch } = await import("../lib/inventory/barcode.ts");
  const { addToCart } = await import("../lib/pos/cart.ts");
  const { oner, ctx } = await shop();

  // One delivery, two lines of the same product: a carton and a loose bottle.
  // They must add up (6 + 24 + 1), not overwrite each other.
  const before = await scannable(oner.productId);
  const cartonBefore = await match(CARTON, oner.productId);
  const bottleBefore = await match(BOTTLE, oner.productId);
  await receiveStock({
    ctx,
    supplierId: null,
    lines: [
      {
        product: before,
        quantity: 1,
        unit: cartonBefore!.unit,
        unitCost: 30_000,
        lineTotal: 30_000,
        retailPrice: 36_000,
      },
      {
        product: before,
        quantity: 1,
        unit: bottleBefore!.unit,
        unitCost: 1_100,
        lineTotal: 1_100,
        retailPrice: 1_600,
      },
    ],
  });

  const after = await scannable(oner.productId);
  assert.equal(after.base_stock, 6 + 24 + 1, "both lines of one delivery reached the shelf");
  const bottleHit = (await match(BOTTLE, oner.productId))!;
  const cartonHit = (await match(CARTON, oner.productId))!;

  const one = addToCart({ lines: [], product: after, unit: bottleHit.unit });
  assert.equal(one.lines[0].unitPrice, 1_600);
  // Scanning the same label again is one line, two pieces.
  const two = addToCart({ lines: one.lines, product: after, unit: bottleHit.unit });
  assert.equal(two.lines.length, 1);
  assert.equal(two.lines[0].quantity, 2);

  const pack = addToCart({ lines: two.lines, product: after, unit: cartonHit.unit });
  assert.equal(pack.lines.length, 2, "a carton is its own line, not two bottles");
  assert.equal(pack.lines[1].unitPrice, 36_000);
  assert.equal(pack.lines[1].quantity, 1);
});

test("a sticker already on the shelf cannot be given to a second product", async () => {
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { CatalogError } = await import("../lib/db/catalog.ts");
  const { oner, ctx } = await shop();

  const draft = (name: string) => ({
    ctx,
    productId: null,
    draft: {
      name,
      sku: `${name.replace(/\W+/g, "-")}-2`,
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 1,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "exempt" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: "Single Piece",
        base_unit_multiplier: 1,
        retail_price: 500,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: ` ${BOTTLE} `,
        is_default_sale_unit: true,
      },
    ] as never,
    opening: { quantity: 0, multiplier: 1, totalCost: 0, expiryDate: null, batchNumber: null },
  });

  await assert.rejects(
    () => saveProduct(draft("Copycat Juice")),
    (err: unknown) =>
      err instanceof CatalogError &&
      (err as { code?: string }).code === "barcode" &&
      /already belongs/i.test(err.message),
  );

  // Editing the *owner* of the sticker is not a duplicate of itself.
  const { getDb } = await import("../lib/db/index.ts");
  const db = getDb();
  const units = await db.product_units.where("product_id").equals(oner.productId).toArray();
  const bottle = units.find((u) => u.is_default_sale_unit)!;
  const { saveProductPack } = await import("../lib/db/catalog.ts");
  const again = await saveProductPack({
    ctx,
    productId: oner.productId,
    label: bottle.unit_name,
    pieces: 1,
  });
  assert.equal(again.id, bottle.id);
  assert.equal(again.barcode, BOTTLE);
});
