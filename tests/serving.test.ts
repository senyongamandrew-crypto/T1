/**
 * Cold & bar pricing, and the crate deposit that goes with it.
 *
 * The two promises:
 *
 *   1. **One bottle, three prices, one shelf.** Warm, cold and bar are a price
 *      list on one product. A cold sale must move exactly one base piece, never
 *      the default pack, and must never invent a second stock count.
 *   2. **Empties are held, not earned.** A crate deposit is money the shop owes
 *      back; it rides on top of the bill, it is charged only when the bottle
 *      leaves warm, and it is refundable from a ledger that outlives the shift.
 *
 * The pure half is pinned without a browser; the sale half runs against a real
 * (fake) IndexedDB through `completeSale`, because that is where the two
 * promises meet the shelf.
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

test("serving: three conditions, one price each, cleaned on the way in", async () => {
  const {
    SERVING_CONDITIONS,
    normaliseServingPrices,
    activeServingPrices,
    hasServingTiers,
    servingPriceFor,
    priceForCondition,
    surchargeOf,
    servingMarginPct,
    servingProfitUgx,
    isBelowCost,
  } = await import("../lib/pos/serving.ts");

  assert.deepEqual(SERVING_CONDITIONS, ["WARM_TAKEAWAY", "CHILLED_COUNTER", "DINE_IN_BAR"]);

  const list = normaliseServingPrices([
    { condition: "DINE_IN_BAR", price_ugx: 3000, is_active: true },
    { condition: "CHILLED_COUNTER", price_ugx: 2500.4, surcharge_ugx: 500 },
    // A duplicate loses to the first, an unknown condition is dropped, and a
    // zero price is not a price.
    { condition: "CHILLED_COUNTER", price_ugx: 9000 },
    { condition: "CHILLED", price_ugx: 2600 },
    { condition: "WARM_TAKEAWAY", price_ugx: 0 },
  ]);
  assert.deepEqual(
    list.map((row) => row.condition),
    ["CHILLED_COUNTER", "DINE_IN_BAR"],
    "chip order, duplicates collapsed, unknown and unpriced dropped",
  );
  assert.equal(list[0].price_ugx, 2500, "whole shillings");
  assert.equal(list[1].price_ugx, 3000);

  const product = {
    sell_price: 2000,
    serving_prices: [
      { condition: "WARM_TAKEAWAY" as const, price_ugx: 2000, surcharge_ugx: 0, is_active: true },
      { condition: "CHILLED_COUNTER" as const, price_ugx: 2500, surcharge_ugx: 500, is_active: true },
      { condition: "DINE_IN_BAR" as const, price_ugx: 3000, surcharge_ugx: 1000, is_active: false },
    ],
  };
  assert.equal(activeServingPrices(product).length, 2);
  assert.equal(hasServingTiers(product), true);
  assert.equal(servingPriceFor(product, "CHILLED_COUNTER")?.price_ugx, 2500);
  assert.equal(servingPriceFor(product, "DINE_IN_BAR"), null, "a switched-off tier is not offered");

  // A stale chip for an inactive condition must not charge zero — it falls back
  // to the shelf price, which is the price of a warm bottle.
  assert.equal(priceForCondition(product, "DINE_IN_BAR"), 2000);
  assert.equal(priceForCondition(product, "CHILLED_COUNTER"), 2500);
  assert.equal(priceForCondition(product, null), 2000);
  assert.equal(priceForCondition({ sell_price: 1500 }, "CHILLED_COUNTER"), 1500);

  assert.equal(surchargeOf(2500, 2000), 500);
  assert.equal(surchargeOf(2000, 2000), 0);

  // Margin is against the cost of ONE base piece, and unknown cost is "—".
  assert.equal(Math.round(servingMarginPct(2500, 1500) ?? -1), 40);
  assert.equal(servingMarginPct(2500, 0), null);
  assert.equal(servingProfitUgx(2500, 1500), 1000);
  assert.equal(servingProfitUgx(2500, 0), null);
  assert.equal(isBelowCost(1400, 1500), true);
  assert.equal(isBelowCost(1500, 1500), false, "selling at cost is not a loss");
  assert.equal(isBelowCost(100, 0), false, "no cost known means nothing to compare");
});

test("deposits: per piece, warm takeaway only, and never negative", async () => {
  const {
    normaliseDepositUgx,
    hasDeposit,
    depositPerPiece,
    depositForLine,
    depositTotal,
    describeDeposit,
  } = await import("../lib/pos/deposits.ts");

  assert.equal(normaliseDepositUgx("1,000"), 1000);
  assert.equal(normaliseDepositUgx(999.6), 1000);
  assert.equal(normaliseDepositUgx(-500), 0);
  assert.equal(normaliseDepositUgx("abc"), 0);
  assert.equal(normaliseDepositUgx(undefined), 0);

  const bottle = { deposit_ugx: 500 };
  assert.equal(hasDeposit(bottle), true);
  assert.equal(hasDeposit({ deposit_ugx: 0 }), false);

  // No condition (a shop that does not price by condition) is a takeaway.
  assert.equal(depositPerPiece({ product: bottle }), 500);
  assert.equal(depositPerPiece({ product: bottle, serving: "WARM_TAKEAWAY" }), 500);
  assert.equal(depositPerPiece({ product: bottle, serving: "CHILLED_COUNTER" }), 0);
  assert.equal(depositPerPiece({ product: bottle, serving: "DINE_IN_BAR" }), 0);

  assert.equal(depositForLine({ product: bottle, quantity: 3, serving: "WARM_TAKEAWAY" }), 1500);
  assert.equal(depositForLine({ product: bottle, quantity: 3, serving: "DINE_IN_BAR" }), 0);
  assert.equal(
    depositTotal([
      { product: bottle, quantity: 2, serving: "WARM_TAKEAWAY" },
      { product: bottle, quantity: 1, serving: "CHILLED_COUNTER" },
      { product: { deposit_ugx: 2000 }, quantity: 1 },
    ]),
    3000,
  );
  assert.match(describeDeposit(2, 500), /refundable/);
});

test("cart: cold and warm are two lines at two prices on one shelf count", async () => {
  const { addToCart, cartTotals, cartBaseQty } = await import("../lib/pos/cart.ts");
  type SellableProduct = import("../lib/pos/cart.ts").SellableProduct;
  const { depositPerPiece } = await import("../lib/pos/deposits.ts");

  const product = {
    id: "prd_soda",
    name: "Soda 500ml",
    base_unit: "pcs",
    base_stock: 10,
    track_stock: true,
    sell_price: 2000,
    cost_price: 1000,
    tax_rate: 0,
    deposit_ugx: 300,
    serving_prices: [
      { condition: "WARM_TAKEAWAY" as const, price_ugx: 2000, surcharge_ugx: null, is_active: true },
      { condition: "CHILLED_COUNTER" as const, price_ugx: 2500, surcharge_ugx: null, is_active: true },
    ],
    // The cart only reads price, cost, tax, shelf and the two lists above; the
    // sync columns are noise for a pure arithmetic test.
  } as unknown as SellableProduct;

  let lines = addToCart({ lines: [], product, unit: null, unitPrice: 2500, serving: "CHILLED_COUNTER", deposit: 0 }).lines;
  lines = addToCart({ lines, product, unit: null, unitPrice: 2000, serving: "WARM_TAKEAWAY", deposit: 300 }).lines;

  assert.equal(lines.length, 2, "a cold bottle and a warm one are different money");
  assert.equal(cartBaseQty(lines, product.id), 2, "…but one shelf count");
  assert.equal(depositPerPiece({ product, serving: "CHILLED_COUNTER" }), 0);
  assert.equal(depositPerPiece({ product, serving: "WARM_TAKEAWAY" }), 300);

  const totals = cartTotals(lines);
  assert.equal(totals.subtotal, 4500, "goods only");
  assert.equal(totals.deposit, 300, "the warm bottle carries the crate");
  assert.equal(totals.total, 4800, "the bill includes the refundable empty");

  // A discount comes off the goods, never off the deposit — the empty is not ours
  // to discount.
  const discounted = cartTotals(lines, 500);
  assert.equal(discounted.deposit, 300);
  assert.equal(discounted.total, 4300);
});

test("a depot sale: cold moves one piece, warm holds a refundable crate", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { completeSale } = await import("../lib/db/pos.ts");
  const { listHeldDeposits, refundDeposit, summariseHeld, DepositError } = await import("../lib/db/deposits.ts");
  const { getDb } = await import("../lib/db/index.ts");

  const signup = {
    profile: {
      name: "Wines & Spirits Depot Test",
      ownerName: "Okello Brian",
      // The coarse column says retail; the trade picker says liquor.
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🍾",
      logoUrl: null,
    },
    branch: { name: "Kikuubo counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    // Liquor store / depot — the trade that recommends cold & bar pricing and
    // the crate deposit.
    features: {
      categoryId: "liquor",
      enabledFeatures: ["serving_price_tiers", "crate_deposits"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_depot",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Okello Brian" },
    role: "owner" as const,
  };

  // A crate of 24 is the pack the shop buys in; one bottle is what it sells.
  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Club Pilsener 500ml",
      sku: "CLUB-500",
      category_id: null,
      supplier_id: null,
      unit: "pcs",
      base_unit: "pcs",
      reorder_level: 24,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "standard",
      deposit_ugx: 500,
      serving_prices: [
        { condition: "WARM_TAKEAWAY", price_ugx: 3000, surcharge_ugx: 0, is_active: true },
        { condition: "CHILLED_COUNTER", price_ugx: 3500, surcharge_ugx: 500, is_active: true },
      ],
    },
    units: [
      {
        id: null as never,
        unit_name: "Bottle",
        base_unit_multiplier: 1,
        retail_price: 3000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
      {
        id: null as never,
        unit_name: "Crate 24",
        base_unit_multiplier: 24,
        retail_price: 66_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: false,
      } as never,
    ],
    opening: { quantity: 4, multiplier: 24, totalCost: 4 * 24 * 2000, expiryDate: null, batchNumber: null },
  });

  const product = await db.products.get(saved.productId);
  assert.ok(product);
  assert.equal(product.deposit_ugx, 500, "the empty's price is stored on the product");
  assert.equal(product.serving_prices?.length, 2);

  const crateUnit = await db.product_units
    .where("product_id")
    .equals(product.id)
    .filter((u) => u.base_unit_multiplier === 24)
    .first();
  assert.ok(crateUnit);

  // A cold bottle: one base piece, the cold price, no crate deposit.
  const before = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, product.id])
    .first();
  const cold = await completeSale({
    ctx,
    lines: [{ product, quantity: 1, unit: crateUnit, unitPrice: 3500, serving: "CHILLED_COUNTER", deposit: 0 }],
    tenders: [{ method: "cash", amount: 3500 }],
  });
  assert.equal(cold.total, 3500);
  assert.equal(cold.depositTotal, 0);
  assert.equal(cold.items[0].base_qty, 1, "a cold bottle must not leave as a crate of 24");
  assert.equal(cold.items[0].unit_id, null, "…and the line says base piece, not pack");

  // A warm bottle: same one piece, plus a refundable crate deposit.
  const warm = await completeSale({
    ctx,
    lines: [{ product, quantity: 2, unit: crateUnit, unitPrice: 3000, serving: "WARM_TAKEAWAY", deposit: 500 }],
    tenders: [{ method: "cash", amount: 7000 }],
    customer: { name: "Nabirye Sarah", phone: "0772345678" },
  });
  assert.equal(warm.total, 7000, "2 × 3000 goods + 2 × 500 empties");
  assert.equal(warm.depositTotal, 1000);
  assert.equal(warm.sale.deposit_total, 1000);
  assert.equal(warm.items[0].base_qty, 2);
  assert.equal(warm.sale.subtotal, 6000, "a deposit never inflates the goods figure");
  assert.equal(warm.sale.total - warm.sale.subtotal, 1000, "the bill = goods + held empties");

  const after = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, product.id])
    .first();
  assert.equal(
    (before?.quantity ?? 0) - (after?.quantity ?? 0),
    3,
    "cold and warm draw from the same count: one cold + two warm left the shelf",
  );

  // The ledger: one held row for the warm sale, none for the cold one.
  const held = await listHeldDeposits(branchId);
  assert.equal(held.length, 1, "a cold bottle carries no crate");
  assert.equal(held[0].receipt_no, warm.sale.receipt_no);
  assert.equal(held[0].quantity, 2);
  assert.equal(held[0].amount_ugx, 1000);
  assert.equal(held[0].customer_name, "Nabirye Sarah");
  assert.deepEqual(summariseHeld(held), { pieces: 2, amount: 1000, count: 1 });

  // Refunding turns the row, and keeps it.
  const refunded = await refundDeposit({ ctx, id: held[0].id });
  assert.equal(refunded.amount, 1000);
  assert.equal(refunded.deposit.status, "refunded");
  assert.equal(refunded.deposit.refunded_by, "Okello Brian");
  assert.equal((await listHeldDeposits(branchId)).length, 0, "nothing is held any more");
  assert.equal((await db.crate_deposits.get(held[0].id))?.amount_ugx, 1000, "the money is history, not gone");

  // A second tap on a slow phone must not pay the customer twice.
  await assert.rejects(
    () => refundDeposit({ ctx, id: held[0].id }),
    (err: unknown) => err instanceof DepositError && err.code === "already_refunded",
  );

  const audits = await db.audit_logs
    .where("business_id")
    .equals(businessId)
    .filter((row) => row.table_name === "crate_deposits")
    .toArray();
  assert.equal(audits.length, 1, "the refund is signed and dated in the trail");
});
