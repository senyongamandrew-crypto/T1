/**
 * A custom pack belongs to one product.
 *
 * The delivery this pins: Oner Apple 500ml has sold "Carton (100 pcs)" for a
 * year. The supplier switches to cartons of 24 sold at 24 500, and the owner
 * types 24 into the pack picker at the moment of unloading. Three things must be
 * true afterwards, or the shelf lies:
 *
 *   1. **The 24 is on Oner's own ladder**, priced at the shillings a piece the
 *      shop already sells at — not invented, not zero — so the till can sell it
 *      the same afternoon.
 *   2. **No other product moved.** A pack is a property of the thing you bought,
 *      not a setting for the shop; a neighbouring product keeping its cartons of
 *      100 is the difference between a feature and an incident.
 *   3. **The till's default is untouched.** The counter still starts on the size
 *      it started on yesterday; adding a buying pack never re-orders the till.
 *
 * And the boring ones that make it safe to tap twice: the same pack asked for
 * again returns the same row, a retired row of that size is revived rather than
 * duplicated, and a pack holding nothing is refused.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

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

const ctxFor = (businessId: string, branchId: string, staffId: string, role: "owner" | "manager" | "cashier") => ({
  business_id: businessId,
  branch_id: branchId,
  staff: { id: staffId, full_name: "Amina Nakato" },
  role: role as "owner" | "manager" | "cashier",
});

async function shopWithTwoProducts() {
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
    deviceId: "dev_packs",
  });
  const ctx = ctxFor(businessId, branchId, ownerRoleId, "owner");

  const draftFor = (name: string, sku: string) => ({
    ctx,
    productId: null,
    draft: {
      name,
      sku,
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 10,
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
        barcode: null,
        is_default_sale_unit: true,
      },
      {
        id: null as never,
        unit_name: "Carton (100 pcs)",
        base_unit_multiplier: 100,
        retail_price: 135_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: false,
      },
    ] as never,
    opening: { quantity: 0, multiplier: 1, totalCost: 0, expiryDate: null, batchNumber: null },
  });

  const oner = await saveProduct(draftFor("Oner Apple 500ml", "JUICE-ONER"));
  const other = await saveProduct(draftFor("Rwenzori Water 500ml", "WATER-RWZ"));
  return { businessId, branchId, ownerRoleId, ctx, oner, other };
}

test("a 24-carton lands on that product's own ladder, priced per piece", async () => {
  const { saveProductPack } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { businessId, branchId, ownerRoleId, ctx, oner, other } = await shopWithTwoProducts();
  const db = getDb();

  const before = await db.product_units.where("product_id").equals(oner.productId).toArray();
  const otherBefore = await db.product_units.where("product_id").equals(other.productId).toArray();

  const pack = await saveProductPack({ ctx, productId: oner.productId, label: "Carton", pieces: 24 });

  assert.equal(pack.unit_name, "Carton (24 pcs)");
  assert.equal(pack.base_unit_multiplier, 24);
  assert.equal(pack.product_id, oner.productId);
  assert.equal(pack.business_id, businessId);
  // 1 500 a piece on the ladder stays 1 500 a piece in the new pack.
  assert.equal(pack.retail_price, 36_000);
  assert.equal(pack.is_active, true);
  // The till still starts where it started.
  assert.equal(pack.is_default_sale_unit, false);

  const after = await db.product_units.where("product_id").equals(oner.productId).toArray();
  assert.equal(after.length, before.length + 1, "exactly one new rung on Oner");
  assert.equal(after.filter((u) => u.is_default_sale_unit).length, 1, "still one default");
  assert.equal(
    after.find((u) => u.is_default_sale_unit)?.base_unit_multiplier,
    1,
    "the default is still the single piece",
  );

  const otherAfter = await db.product_units.where("product_id").equals(other.productId).toArray();
  assert.equal(otherAfter.length, otherBefore.length, "Rwenzori Water's ladder did not move");
  assert.equal(
    otherAfter.some((u) => u.base_unit_multiplier === 24),
    false,
    "a pack bought for one product is not a shop-wide setting",
  );

  // The change is audited and queued like any catalogue edit.
  const audits = await db.audit_logs.where("business_id").equals(businessId).toArray();
  assert.ok(audits.some((row) => /Pack · Carton \(24 pcs\)/.test(row.entity_label ?? "")));
  const queued = await db.outbox.where("business_id").equals(businessId).toArray();
  assert.ok(queued.some((row) => row.entity === "product_units" && row.entity_id === pack.id));

  void branchId;
  void ownerRoleId;
});

test("asking twice returns the row that exists — no duplicate 24s", async () => {
  const { saveProductPack } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { ctx, oner } = await shopWithTwoProducts();
  const db = getDb();

  const first = await saveProductPack({ ctx, productId: oner.productId, label: "Carton", pieces: 24 });
  const second = await saveProductPack({ ctx, productId: oner.productId, label: "Box", pieces: 24 });

  assert.equal(second.id, first.id);
  assert.equal(second.unit_name, first.unit_name, "the first name wins; the size is what matches");
  const rows = await db.product_units.where("product_id").equals(oner.productId).toArray();
  assert.equal(rows.filter((u) => u.base_unit_multiplier === 24).length, 1);
});

test("a retired 24-carton is revived, not doubled", async () => {
  const { saveProductPack } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { ctx, oner } = await shopWithTwoProducts();
  const db = getDb();

  const first = await saveProductPack({ ctx, productId: oner.productId, label: "Carton", pieces: 24 });
  // The owner edits the product and removes the 24: saveProduct retires it.
  await db.product_units.update(first.id, { is_active: false, updated_at: new Date().toISOString() });

  const revived = await saveProductPack({ ctx, productId: oner.productId, label: "Carton", pieces: 24 });
  assert.equal(revived.id, first.id, "sales history still points at this row");
  assert.equal(revived.is_active, true);
  assert.equal(revived.unit_name, "Carton (24 pcs)");
  const rows = await db.product_units.where("product_id").equals(oner.productId).toArray();
  assert.equal(rows.filter((u) => u.base_unit_multiplier === 24).length, 1);
});

test("a pack that holds nothing, or a nameless one, is refused", async () => {
  const { saveProductPack, CatalogError } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { ctx, oner } = await shopWithTwoProducts();
  const db = getDb();
  const before = await db.product_units.where("product_id").equals(oner.productId).count();

  for (const pieces of [0, -1, 2.5, Number.NaN]) {
    await assert.rejects(
      () => saveProductPack({ ctx, productId: oner.productId, label: "Carton", pieces }),
      (err: unknown) => err instanceof CatalogError && err.code === "invalid",
      `${pieces} pieces must be refused`,
    );
  }
  await assert.rejects(
    () => saveProductPack({ ctx, productId: oner.productId, label: "  ", pieces: 24 }),
    (err: unknown) => err instanceof CatalogError && err.code === "invalid",
    "a pack with no name must be refused",
  );

  assert.equal(await db.product_units.where("product_id").equals(oner.productId).count(), before);
});

test("a cashier cannot put a pack on the ladder", async () => {
  const { saveProductPack, CatalogError } = await import("../lib/db/catalog.ts");
  const { businessId, branchId, oner } = await shopWithTwoProducts();

  await assert.rejects(
    () =>
      saveProductPack({
        ctx: ctxFor(businessId, branchId, "staff_cashier", "cashier"),
        productId: oner.productId,
        label: "Carton",
        pieces: 24,
      }),
    (err: unknown) => err instanceof CatalogError && err.code === "permission",
  );
});

test("a fresh product can be added as Carton (24 pcs) from the stock-cost row", async () => {
  const { packEdit } = await import("../lib/inventory/packs.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { createBusiness } = await import("../lib/db/onboarding.ts");

  const { businessId, branchId, ownerRoleId } = await createBusiness({
    profile: {
      name: "Nakawa Wholesale",
      ownerName: "Amina Nakato",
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
    deviceId: "dev_row",
  });
  const ctx = ctxFor(businessId, branchId, ownerRoleId, "owner");

  // What the sheet opens on for a new product in a pack-selling shop.
  const ladder = [
    { key: "a", unit_name: "Single Piece", base_unit_multiplier: 1, retail_price: 1_500 },
    { key: "b", unit_name: "10-Pack", base_unit_multiplier: 10, retail_price: 13_500 },
    { key: "c", unit_name: "Carton (100 pcs)", base_unit_multiplier: 100, retail_price: 135_000 },
  ];

  // The owner taps the pieces box in "what this stock cost" and types 24.
  const edit = packEdit(ladder, "c", { label: "Carton", pieces: 24 }, "pieces");
  assert.equal(edit.kind, "rename");

  const units = ladder.map((r) =>
    r.key === "c" && edit.kind === "rename"
      ? { ...r, unit_name: edit.unit_name, base_unit_multiplier: edit.base_unit_multiplier }
      : r,
  );

  // COST PER PCS = 150 000 / 24 = 6 250, exactly as the row prints it.
  const bulkCost = 150_000;
  const perPiece = Math.round((bulkCost * 10_000) / 24) / 10_000;
  assert.equal(perPiece, 6_250);

  await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Sugar 50kg",
      sku: "SUGAR-50",
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 5,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "exempt" as const,
    },
    units: units.map((r) => ({
      id: null as never,
      unit_name: r.unit_name,
      base_unit_multiplier: r.base_unit_multiplier,
      retail_price: r.retail_price,
      wholesale_price: null,
      wholesale_min_qty: null,
      barcode: null,
      is_default_sale_unit: r.key === "a",
    })) as never,
    opening: { quantity: 0, multiplier: 1, totalCost: 0, expiryDate: null, batchNumber: null },
  });

  const db = getDb();
  const product = (await db.products.where("business_id").equals(businessId).toArray()).find(
    (row) => row.sku === "SUGAR-50",
  );
  assert.ok(product);
  const saved = await db.product_units.where("product_id").equals(product!.id).toArray();
  const carton = saved.find((u) => u.base_unit_multiplier === 24);
  assert.ok(carton, "the product sells a 24-piece carton");
  assert.equal(carton!.unit_name, "Carton (24 pcs)");
  assert.equal(saved.some((u) => u.base_unit_multiplier === 100), false, "no stale 100-pack was saved");
  assert.equal(saved.find((u) => u.is_default_sale_unit)?.base_unit_multiplier, 1);
  assert.equal(saved.length, 3);
});
