/**
 * Shelf / aisle locations.
 *
 * The feature has one promise that is easy to break and hard to notice: **a
 * location is a place, not a quantity.** Moving stock from the store room to the
 * shelf must not change what the branch owns, must not write a movement, and
 * must not post an expense — otherwise a shop that restocks its own shelves
 * looks like a shop that bought or lost stock every morning.
 *
 * So this file pins two halves:
 *
 *   1. The pure rules — codes normalise consistently, the refill alert fires at
 *      or below the minimum and only when both numbers were written, the split
 *      adds up, and a talker prints four facts on two papers.
 *   2. The write path, on a real (fake) IndexedDB — one bin per code, bulk
 *      placement in one act, no archiving a bin that still holds products, and a
 *      shelf count that leaves `stock_levels` exactly as it found it.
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

test("bin codes: one spelling per shelf, and a talker that fits the roll", async () => {
  const {
    normaliseBinCode,
    binCodeFrom,
    isValidBinCode,
    restockAdvice,
    splitOf,
    productsNeedingRestock,
    restockGroups,
    shelfTalker,
    wrapText,
    filterLocations,
    sortLocations,
  } = await import("../lib/inventory/shelf.ts");

  // The shelf edge, the phone and the talker must agree on one spelling.
  assert.equal(normaliseBinCode("a3 m2"), "A3-M2");
  assert.equal(normaliseBinCode(" A3 - M2 "), "A3-M2");
  assert.equal(normaliseBinCode("a3/m2"), "A3-M2");
  assert.equal(normaliseBinCode("chiller2"), "CHILLER2");
  assert.equal(binCodeFrom("3", "M2"), "A3-M2".replace("A3", "3")); // aisle "3" + level "M2"
  assert.equal(binCodeFrom("A3", "m2"), "A3-M2");
  assert.equal(binCodeFrom("B"), "B");
  assert.equal(isValidBinCode("A3-M2"), true);
  assert.equal(isValidBinCode(""), false);
  assert.equal(isValidBinCode("A3 M2!"), false);

  // The alert: both numbers or nothing. A shop that never counted gets silence.
  assert.deepEqual(restockAdvice({ id: "p", name: "Soda", qty_on_shelf: 4, shelf_min_qty: 6 }), {
    needed: true,
    shortfall: 2,
    target: 6,
    onShelf: 4,
  });
  // Exactly on the minimum is already due — it is the line the owner drew.
  assert.equal(restockAdvice({ id: "p", name: "Soda", qty_on_shelf: 6, shelf_min_qty: 6 }).needed, true);
  assert.equal(restockAdvice({ id: "p", name: "Soda", qty_on_shelf: 6, shelf_min_qty: 6 }).shortfall, 0);
  assert.equal(restockAdvice({ id: "p", name: "Soda", qty_on_shelf: 7, shelf_min_qty: 6 }).needed, false);
  assert.equal(restockAdvice({ id: "p", name: "Soda", qty_on_shelf: 0, shelf_min_qty: 6 }).needed, true);
  assert.equal(restockAdvice({ id: "p", name: "Soda", shelf_min_qty: 6 }).needed, false);
  assert.equal(restockAdvice({ id: "p", name: "Soda", qty_on_shelf: 0 }).needed, false);
  assert.equal(restockAdvice({ id: "p", name: "Soda" }).needed, false);

  // The split is arithmetic on one number: units are neither created nor lost.
  assert.deepEqual(splitOf(12, 4), { onShelf: 4, inStore: 8, total: 12, tracked: true });
  assert.deepEqual(splitOf(12, 20), { onShelf: 12, inStore: 0, total: 12, tracked: true });
  assert.deepEqual(splitOf(12, -3), { onShelf: 0, inStore: 12, total: 12, tracked: true });
  assert.deepEqual(splitOf(12, null), { onShelf: 12, inStore: 0, total: 12, tracked: false });
  assert.deepEqual(splitOf(12, 4.4).onShelf, 4);

  // One errand per bin, not per product.
  const products = [
    { id: "a", name: "Fanta 300", shelf_location_id: "bin1", qty_on_shelf: 2, shelf_min_qty: 6 },
    { id: "b", name: "Coke 300", shelf_location_id: "bin1", qty_on_shelf: 1, shelf_min_qty: 4 },
    { id: "c", name: "Water 500", shelf_location_id: "bin2", qty_on_shelf: 9, shelf_min_qty: 6 },
    { id: "d", name: "Unplaced", qty_on_shelf: 0, shelf_min_qty: 6 },
  ];
  assert.deepEqual(productsNeedingRestock(products).map((p) => p.id), ["a", "b"]);
  const groups = restockGroups(products, [
    { id: "bin1", bin_code: "A3-M2" },
    { id: "bin2", bin_code: "A4-T1" },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].bin_code, "A3-M2");
  assert.equal(groups[0].products.length, 2);
  assert.equal(groups[0].shortfall, 7);

  // A talker says exactly four things, on a 40-column roll and on A4.
  const talker = shelfTalker({
    product: { id: "p1", name: "Colgate Herbal 100ml Toothpaste", barcode: "5901234123457", sell_price: 4_500, unit: "pc" },
    location: { bin_code: "A3-M2", zone: "Cold Drinks", label: null },
  });
  assert.equal(talker.bin_code, "A3-M2");
  assert.equal(talker.price_ugx, 4_500);
  assert.equal(talker.barcode, "5901234123457");
  assert.ok(talker.thermal.every((line) => line.length <= 40), "every line fits the roll");
  assert.ok(talker.thermal.some((line) => line.includes("UGX 4,500")));
  assert.ok(talker.thermal.some((line) => line === "BIN A3-M2"));
  assert.ok(talker.thermal.some((line) => line === "5901234123457"));
  assert.equal(talker.a4.length, 4);
  assert.equal(talker.a4[1], "Barcode 5901234123457");
  // A product with no barcode says so rather than printing an empty line.
  const bare = shelfTalker({
    product: { id: "p2", name: "Loose nails", barcode: null, sell_price: 300, unit: "pc" },
    location: { bin_code: "B1", zone: "Hardware", label: "Nails" },
  });
  assert.equal(bare.a4[1], "No barcode");
  assert.ok(!bare.thermal.includes(""));

  assert.deepEqual(wrapText("one two three four five", 9), ["one two", "three", "four five"]);
  assert.deepEqual(wrapText("   ", 10), []);

  const locations = [
    { id: "l1", bin_code: "A10", zone: "Drinks", aisle: "10", rack_level: null, label: null, is_active: true },
    { id: "l2", bin_code: "A2", zone: "Drinks", aisle: "2", rack_level: "Top", label: "Soda", is_active: true },
    { id: "l3", bin_code: "Z1", zone: "Bakery", aisle: "1", rack_level: null, label: null, is_active: false },
  ] as never;
  assert.deepEqual(sortLocations(locations).map((l) => l.id), ["l2", "l1", "l3"]);
  assert.deepEqual(filterLocations(locations, "soda").map((l) => l.id), ["l2"]);
  assert.deepEqual(filterLocations(locations, "bakery").map((l) => l.id), ["l3"]);
  assert.equal(filterLocations(locations, "").length, 3);
});

test("a shelf count moves stock between places, never out of the shop", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const {
    saveShelfLocation,
    assignProducts,
    archiveShelfLocation,
    setShelfPlan,
    unassignProducts,
    listShelfLocations,
    ShelfError,
  } = await import("../lib/db/shelves.ts");

  const signup = {
    profile: {
      name: "Kikuubo Mini Mart",
      ownerName: "Nakato Aisha",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🛒",
      logoUrl: null,
    },
    branch: { name: "Kikuubo counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "supermarket",
      enabledFeatures: ["shelf_locations", "barcode_scanning"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_shelf",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Nakato Aisha" },
    role: "owner" as const,
  };

  const draftProduct = (name: string, sku: string, price: number) => ({
    ctx,
    productId: null,
    draft: {
      name,
      sku,
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 6,
      expiry_tracked: false,
      tax_rate: 18,
      vat_class: "standard" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: "Piece",
        base_unit_multiplier: 1,
        retail_price: price,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 12, multiplier: 1, totalCost: 12 * 500, expiryDate: null, batchNumber: null },
  });

  const colgate = await saveProduct(draftProduct("Colgate 100ml", "COL-100", 4_500));
  const fanta = await saveProduct(draftProduct("Fanta 300ml", "FAN-300", 1_500));
  const colgateRow = await db.products.get(colgate.productId);
  const fantaRow = await db.products.get(fanta.productId);
  assert.ok(colgateRow && fantaRow);

  // 1. A bin is created with a normalised code, and the code cannot be reused.
  const bin = await saveShelfLocation({
    ctx,
    draft: { zone: "Cold Drinks", aisle: "3", rack_level: "M2", bin_code: "a3 m2" },
  });
  assert.equal(bin.bin_code, "A3-M2");
  assert.equal(bin.is_active, true);
  await assert.rejects(
    () => saveShelfLocation({ ctx, draft: { zone: "Household", aisle: "1", bin_code: "A3-M2" } }),
    (error: unknown) => error instanceof ShelfError && error.code === "duplicate_bin",
  );
  // …but renaming the same bin to its own code is not a clash.
  const renamed = await saveShelfLocation({
    ctx,
    id: bin.id,
    draft: { zone: "Cold Drinks", aisle: "3", rack_level: "M2", bin_code: "A3-M2", label: "Chiller" },
  });
  assert.equal(renamed.bin_code, "A3-M2");
  assert.equal(renamed.label, "Chiller");

  // 2. Bulk placement: two products, one act, one audit row.
  const placed = await assignProducts({ ctx, locationId: bin.id, productIds: [colgateRow.id, fantaRow.id] });
  assert.equal(placed.assigned, 2);
  assert.equal((await db.products.get(colgateRow.id))?.shelf_location_id, bin.id);
  assert.equal((await db.products.get(fantaRow.id))?.shelf_location_id, bin.id);
  const placementAudit = await db.audit_logs
    .where("business_id")
    .equals(businessId)
    .filter((row) => row.table_name === "products" && row.record_id === bin.id)
    .first();
  assert.ok(placementAudit, "placing an aisle is one signed act");
  // Placing the same products again changes nothing.
  const again = await assignProducts({ ctx, locationId: bin.id, productIds: [colgateRow.id, fantaRow.id] });
  assert.equal(again.assigned, 0);
  assert.equal(again.unchanged, 2);

  const levelBefore = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, colgateRow.id])
    .first();
  assert.ok(levelBefore && levelBefore.quantity === 12);
  const movementsBefore = await db.stock_movements.count();
  const expensesBefore = await db.expenses.count();
  const paymentsBefore = await db.payments.count();

  // 3. The shelf count: 4 out front, refill at 6. The branch still owns 12.
  const plan = await setShelfPlan({ ctx, product: colgateRow, onShelf: 4, shelfMinQty: 6 });
  assert.equal(plan.totalStock, 12);
  assert.equal(plan.onShelf, 4);
  assert.equal(plan.inStore, 8);

  const levelAfter = await db.stock_levels.get(levelBefore.id);
  assert.equal(levelAfter?.quantity, 12, "counting the shelf did not buy or sell a single unit");
  assert.equal(await db.stock_movements.count(), movementsBefore, "no movement: nothing left the shop");
  assert.equal(await db.expenses.count(), expensesBefore, "no expense: nothing was bought");
  assert.equal(await db.payments.count(), paymentsBefore, "no payment: no cash moved");

  const saved = await db.products.get(colgateRow.id);
  assert.equal(saved?.qty_on_shelf, 4);
  assert.equal(saved?.qty_in_store, 8);
  assert.equal(saved?.shelf_min_qty, 6);

  // 4. The shelf cannot hold more than the branch owns, and a refill point
  //    needs a count to compare against.
  await assert.rejects(
    () => setShelfPlan({ ctx, product: colgateRow, onShelf: 13, shelfMinQty: 6 }),
    (error: unknown) => error instanceof ShelfError && error.code === "invalid",
  );
  await assert.rejects(
    () => setShelfPlan({ ctx, product: colgateRow, onShelf: null, shelfMinQty: 6 }),
    (error: unknown) => error instanceof ShelfError && error.code === "invalid",
  );

  // 5. A cashier may not rearrange the shop floor.
  await assert.rejects(
    () =>
      saveShelfLocation({
        ctx: { ...ctx, role: "cashier" as const },
        draft: { zone: "Sweets", aisle: "9", bin_code: "C9" },
      }),
    (error: unknown) => error instanceof ShelfError && error.code === "permission",
  );

  // 6. A bin that still holds products cannot be archived…
  await assert.rejects(
    () => archiveShelfLocation({ ctx, id: bin.id }),
    (error: unknown) => error instanceof ShelfError && error.code === "in_use",
  );
  // …once it is empty it can be, and the row stays.
  const removed = await unassignProducts({ ctx, productIds: [colgateRow.id, fantaRow.id] });
  assert.equal(removed.removed, 2);
  const cleared = await db.products.get(colgateRow.id);
  assert.equal(cleared?.shelf_location_id, null);
  assert.equal(cleared?.qty_on_shelf, null, "an unplaced product has no shelf count to lie about");

  const archived = await archiveShelfLocation({ ctx, id: bin.id });
  assert.equal(archived.is_active, false);
  assert.equal((await listShelfLocations(branchId)).length, 0, "the live map no longer offers it");
  assert.equal((await listShelfLocations(branchId, true)).length, 1, "the row is kept");
  assert.equal(await db.shelf_locations.count(), 1, "nothing was deleted");
});
