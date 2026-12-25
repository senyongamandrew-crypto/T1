/**
 * Tester / opened stock.
 *
 * The two things a shop needs from this feature, and the two ways it can silently
 * fail:
 *
 *   1. **The money must not vanish.** A piece that became a tester left sellable
 *      stock — one base unit, not a pack — and its cost has to appear as
 *      Marketing / Tester Expense, in the same transaction, or the next stock
 *      count calls it theft.
 *   2. **The controls must be real.** A tester needs an Owner/Manager approval
 *      that survives a roster check, and a second open tester for the same
 *      product and shade is refused unless an override sentence was written.
 *
 * The pure half (PAO arithmetic, duplicate detection) is pinned without a
 * browser; the write half runs against a real (fake) IndexedDB.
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

test("PAO: a label month is a calendar month, not 30 days", async () => {
  const {
    addMonths,
    paoExpiryAt,
    daysUntil,
    paoState,
    paoDaysLeft,
    paoLabel,
    defaultMultiplierOf,
  } = await import("../lib/inventory/tester.ts");

  // 31 January + 1 month is the last day of February, never 3 March.
  assert.equal(addMonths("2026-01-31T08:00:00.000Z", 1).slice(0, 10), "2026-02-28");
  assert.equal(addMonths("2026-01-15T08:00:00.000Z", 6).slice(0, 10), "2026-07-15");
  assert.equal(addMonths("2026-01-15T08:00:00.000Z", 12).slice(0, 10), "2027-01-15");

  assert.equal(paoExpiryAt("2026-01-15T08:00:00.000Z", 6), "2026-07-15T08:00:00.000Z");
  assert.equal(paoExpiryAt("2026-01-15T08:00:00.000Z", null), null);
  assert.equal(paoExpiryAt("2026-01-15T08:00:00.000Z", 0), null);

  assert.equal(daysUntil("2026-01-20T08:00:00.000Z", "2026-01-15T08:00:00.000Z"), 5);
  assert.equal(daysUntil("2026-01-10T08:00:00.000Z", "2026-01-15T08:00:00.000Z"), -5);

  const opened = { opened_at: "2026-01-01T09:00:00.000Z", pao_months: 12, status: "ACTIVE" as const };
  assert.equal(paoState(opened, "2026-06-01T09:00:00.000Z"), "ok");
  assert.equal(paoState(opened, "2026-12-10T09:00:00.000Z"), "due");
  assert.equal(paoState(opened, "2027-02-01T09:00:00.000Z"), "expired");
  assert.equal(paoState({ ...opened, pao_months: null }, "2026-06-01T09:00:00.000Z"), "none");
  // A closed tester can never be "due": there is nothing left to use.
  assert.equal(paoState({ ...opened, status: "EMPTY" }, "2027-02-01T09:00:00.000Z"), "none");
  assert.equal(paoDaysLeft(opened, "2026-12-10T09:00:00.000Z"), 22);
  assert.equal(paoDaysLeft({ ...opened, status: "DAMAGED" }, "2026-12-10T09:00:00.000Z"), null);

  assert.equal(paoLabel(12), "12M");
  assert.equal(paoLabel(null), "—");
  assert.equal(
    defaultMultiplierOf([
      { base_unit_multiplier: 24, is_default_sale_unit: false },
      { base_unit_multiplier: 1, is_default_sale_unit: true },
    ] as never),
    1,
  );
  assert.equal(defaultMultiplierOf(undefined), 1);
});

test("tester cost and duplicates: shelf first, variant-aware", async () => {
  const { testerCostUgx, findOpenTester, sameVariant, costPerBaseUnit } = await import(
    "../lib/inventory/tester.ts"
  );

  // The shelf's weighted average wins over the catalogue's cost.
  assert.equal(
    testerCostUgx({ avgCostPerBaseUnit: 4_321.77, product: { cost_price: 90_000 }, defaultMultiplier: 24 }),
    4_322,
  );
  // No shelf cost yet: the product's own pack price divided by the pack.
  assert.equal(testerCostUgx({ avgCostPerBaseUnit: 0, product: { cost_price: 24_000 }, defaultMultiplier: 24 }), 1_000);
  assert.equal(testerCostUgx({ avgCostPerBaseUnit: null, product: { cost_price: 0 }, defaultMultiplier: 1 }), 0);
  assert.equal(costPerBaseUnit({ cost_price: 24_000 }, 24), 1_000);
  assert.equal(costPerBaseUnit({ cost_price: 24_000 }, 0), 24_000, "a zero multiplier is treated as one");

  assert.equal(sameVariant(" Sand 04 ", "sand  04"), true);
  assert.equal(sameVariant(null, ""), true);
  assert.equal(sameVariant("Sand 04", "Sand 05"), false);

  const rows = [
    { id: "t1", product_id: "p1", sku_variant: "Sand 04", status: "ACTIVE" as const },
    { id: "t2", product_id: "p1", sku_variant: "Sand 05", status: "ACTIVE" as const },
    { id: "t3", product_id: "p1", sku_variant: "Sand 04", status: "EMPTY" as const },
  ];
  assert.equal(findOpenTester(rows, { productId: "p1", variant: "sand 04" }), "t1");
  assert.equal(findOpenTester(rows, { productId: "p1", variant: "Sand 05" }), "t2");
  assert.equal(findOpenTester(rows, { productId: "p1", variant: "Sand 06" }), null);
  assert.equal(findOpenTester(rows, { productId: "p1", variant: "Sand 04", ignoreId: "t1" }), null);
  assert.equal(findOpenTester(rows, { productId: "p2", variant: "Sand 04" }), null);
});

test("opening a tester moves one piece and posts its cost to Marketing", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { openTester, closeTester, listActiveTesters, TesterError } = await import(
    "../lib/db/testers.ts"
  );
  const { getDb } = await import("../lib/db/index.ts");

  const signup = {
    profile: {
      name: "Glow Beauty Counter",
      ownerName: "Nakato Aisha",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "💄",
      logoUrl: null,
    },
    branch: { name: "Kikuubo counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    // Cosmetics — the trade that recommends tester tracking.
    features: {
      categoryId: "cosmetics",
      enabledFeatures: ["tester_tracking", "expiry_tracking"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_tester",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Nakato Aisha" },
    role: "owner" as const,
  };

  // A foundation: a carton of 12 tubes, sold as single tubes.
  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Matte Foundation 30ml",
      sku: "FND-30",
      category_id: null,
      supplier_id: null,
      unit: "pcs",
      base_unit: "pcs",
      reorder_level: 6,
      expiry_tracked: false,
      tax_rate: 18,
      vat_class: "standard",
    },
    units: [
      {
        id: null as never,
        unit_name: "Tube",
        base_unit_multiplier: 1,
        retail_price: 45_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 12, multiplier: 1, totalCost: 12 * 20_000, expiryDate: null, batchNumber: null },
  });
  const product = await db.products.get(saved.productId);
  assert.ok(product);

  const levelBefore = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, product.id])
    .first();
  assert.ok(levelBefore && levelBefore.quantity === 12);

  const approval = {
    permission: "stock.adjust" as const,
    approved_by: ownerRoleId,
    approved_by_name: "Nakato Aisha",
    session_id: null,
    at: new Date().toISOString(),
  };

  // 1. Without an approval there is no write at all.
  await assert.rejects(
    () =>
      openTester({
        ctx,
        product,
        reason: "COUNTER_TESTER",
        paoMonths: 12,
        approval: undefined as never,
      }),
    (err: unknown) => err instanceof TesterError && err.code === "permission",
  );
  assert.equal(await db.testers.count(), 0, "a refused open writes nothing");

  // 2. An approval for a different action is not an approval for this one.
  await assert.rejects(
    () =>
      openTester({
        ctx,
        product,
        reason: "COUNTER_TESTER",
        paoMonths: 12,
        approval: { ...approval, permission: "sale.discount" as never },
      }),
    (err: unknown) => err instanceof TesterError && err.code === "permission",
  );

  // 3. A real approval: one tube leaves the shelf, the cost becomes Marketing.
  const opened = await openTester({
    ctx,
    product,
    variant: "Sand 04",
    reason: "COUNTER_TESTER",
    paoMonths: 12,
    approval,
  });
  assert.equal(opened.units, 1, "one base piece, never the carton of 12");
  assert.equal(opened.tester.status, "ACTIVE");
  assert.equal(opened.tester.sku_variant, "Sand 04");
  assert.equal(opened.tester.approved_by, ownerRoleId);
  assert.equal(opened.tester.cost_expensed_ugx, 20_000, "the shelf's average cost per piece");

  const levelAfter = await db.stock_levels.get(levelBefore.id);
  assert.equal(levelAfter?.quantity, 11, "the shelf lost exactly one tube");

  assert.equal(opened.expense.category, "marketing");
  assert.equal(opened.expense.amount, 20_000);
  assert.equal(opened.expense.payment_method, "internal", "no cash moved, so it is not a drawer row");
  assert.equal(opened.expense.receipt_ref, `tester:${opened.tester.id}`);
  const strayPayment = await db.payments
    .where("expense_id")
    .equals(opened.expense.id)
    .count();
  assert.equal(strayPayment, 0, "a tester expense must not fake a payment out of the till");

  const movement = await db.stock_movements
    .where("business_id")
    .equals(businessId)
    .filter((m) => m.reference_id === opened.tester.id)
    .first();
  assert.ok(movement, "the shelf movement explains the piece");
  assert.equal(movement?.quantity, -1);
  assert.equal(movement?.quantity_after, 11);

  const audits = await db.audit_logs
    .where("business_id")
    .equals(businessId)
    .filter((row) => row.table_name === "testers")
    .toArray();
  assert.equal(audits.length, 1);
  assert.equal(audits[0].approved_by, ownerRoleId, "the trail names the manager who allowed it");

  // 4. A second ACTIVE tester for the same product and shade is refused…
  await assert.rejects(
    () =>
      openTester({
        ctx,
        product,
        variant: "Sand 04",
        reason: "COUNTER_TESTER",
        paoMonths: 12,
        approval,
      }),
    (err: unknown) => err instanceof TesterError && err.code === "duplicate",
  );
  // …while another shade is fine, because it is a different thing to try.
  const second = await openTester({
    ctx,
    product,
    variant: "Caramel 06",
    reason: "COUNTER_TESTER",
    paoMonths: 12,
    approval,
  });
  assert.equal(second.tester.sku_variant, "Caramel 06");
  assert.equal(second.tester.override_reason, null);

  // 5. An override is a sentence, and it is kept on the row.
  await assert.rejects(
    () =>
      openTester({
        ctx,
        product,
        variant: "Sand 04",
        reason: "COUNTER_TESTER",
        paoMonths: 12,
        approval,
        overrideReason: "two",
      }),
    (err: unknown) => err instanceof TesterError && err.code === "duplicate",
  );
  const overridden = await openTester({
    ctx,
    product,
    variant: "Sand 04",
    reason: "COUNTER_TESTER",
    paoMonths: 12,
    approval,
    overrideReason: "Comparing two bottles on the counter",
  });
  assert.equal(overridden.tester.override_reason, "Comparing two bottles on the counter");
  assert.equal((await listActiveTesters(branchId)).length, 3);

  // 6. Closing records how it ended, once.
  const closed = await closeTester({ ctx, id: opened.tester.id, status: "EMPTY", note: "Finished" });
  assert.equal(closed.status, "EMPTY");
  assert.equal(closed.closed_by_name, "Nakato Aisha");
  assert.equal(closed.cost_expensed_ugx, 20_000, "the money stays on the closed row");
  await assert.rejects(
    () => closeTester({ ctx, id: opened.tester.id, status: "DAMAGED" }),
    (err: unknown) => err instanceof TesterError && err.code === "closed",
  );
  assert.equal((await listActiveTesters(branchId)).length, 2, "a closed tester leaves the board");

  // 7. Nothing was deleted anywhere along the way.
  assert.equal(await db.testers.count(), 3);
});

test("a tester cannot be opened from an empty shelf", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { openTester, TesterError } = await import("../lib/db/testers.ts");
  const { getDb } = await import("../lib/db/index.ts");

  const { businessId, branchId, ownerRoleId } = await createBusiness({
    profile: {
      name: "Empty Shelf Salon",
      ownerName: "Kirabo Joan",
      category: "salon" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "💅",
      logoUrl: null,
    },
    branch: { name: "Chair one" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "salon",
      enabledFeatures: ["tester_tracking"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_salon_tester",
  });
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Kirabo Joan" },
    role: "owner" as const,
  };

  // A service has no shelf to take from, so it can never become a tester.
  const service = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Gel manicure",
      sku: "SVC-MANI",
      category_id: null,
      supplier_id: null,
      unit: "pcs",
      base_unit: "pcs",
      track_stock: false,
      reorder_level: 0,
      expiry_tracked: false,
      tax_rate: 18,
      vat_class: "standard",
    },
    units: [
      {
        id: null as never,
        unit_name: "set",
        base_unit_multiplier: 1,
        retail_price: 25_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: null,
  });
  const serviceRow = await db.products.get(service.productId);
  assert.ok(serviceRow);

  const approval = {
    permission: "stock.adjust" as const,
    approved_by: ownerRoleId,
    approved_by_name: "Kirabo Joan",
    session_id: null,
    at: new Date().toISOString(),
  };

  // No stock: refused rather than opening a piece that does not exist.
  const goods = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Argan oil 100ml",
      sku: "OIL-100",
      category_id: null,
      supplier_id: null,
      unit: "pcs",
      base_unit: "pcs",
      reorder_level: 2,
      expiry_tracked: false,
      tax_rate: 18,
      vat_class: "standard",
    },
    units: [
      {
        id: null as never,
        unit_name: "Bottle",
        base_unit_multiplier: 1,
        retail_price: 30_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 0, multiplier: 1, totalCost: 0, expiryDate: null, batchNumber: null },
  });
  const goodsRow = await db.products.get(goods.productId);
  assert.ok(goodsRow);
  await assert.rejects(
    () => openTester({ ctx, product: goodsRow, reason: "SALON_USE", approval }),
    (err: unknown) => err instanceof TesterError && err.code === "stock",
  );

  // A service opened "as a tester" takes nothing, and is not a stock movement:
  // it is the same policy as a service sale, made explicit.
  const serviceTester = await openTester({
    ctx,
    product: serviceRow,
    reason: "SALON_USE",
    paoMonths: 6,
    approval,
  });
  assert.equal(serviceTester.units, 0);
  const serviceMovement = await db.stock_movements
    .where("business_id")
    .equals(businessId)
    .filter((m) => m.reference_id === serviceTester.tester.id)
    .count();
  assert.equal(serviceMovement, 0, "a service has no shelf to lose anything from");
});
