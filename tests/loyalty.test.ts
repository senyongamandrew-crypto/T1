/**
 * Loyalty points.
 *
 * The feature's promise is small and easy to break quietly: **the balance is a
 * sum of rows, and no path may edit one.** If a void overwrites an `EARN`, or a
 * redemption is recorded as a payment method, the customer's number and the
 * shop's books drift apart — offline, silently, for months.
 *
 * So this file pins two halves:
 *
 *   1. The arithmetic — what earns, what a point is worth, how many points a bill
 *      can absorb, how the oldest points die first.
 *   2. The write path, on a real (fake) IndexedDB — earn on a sale, redeem on the
 *      next one inside the same transaction, refuse points that do not match the
 *      discount, correct a balance only with a reason and a manager, and make a
 *      void append `ADJUST` rows that claw back what was earned and return what
 *      was spent.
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

test("points: what earns, what a point buys, and which points die first", async () => {
  const {
    DEFAULT_LOYALTY,
    LOYALTY_LIMITS,
    eligibleSpend,
    pointsForSpend,
    valueOfPoints,
    redeemPlan,
    balanceOf,
    nextBalance,
    expiryFor,
    expiringPoints,
    formatPoints,
  } = await import("../lib/loyalty/points.ts");

  // The house rate, and the bounds the settings screen enforces.
  assert.equal(DEFAULT_LOYALTY.earn_rate_ugx, 1_000);
  assert.equal(DEFAULT_LOYALTY.redeem_value_ugx, 50);
  assert.ok(LOYALTY_LIMITS.minEarnRate > 0 && LOYALTY_LIMITS.maxExpiryDays >= 365);

  const lines = [
    { gross: 5_000, categoryId: "food", wholesale: false },
    { gross: 2_000, categoryId: "airtime", wholesale: false },
    { gross: 30_000, categoryId: "food", wholesale: true },
  ];
  // Default rules: no exclusions, wholesale earns nothing.
  assert.equal(eligibleSpend(lines, DEFAULT_LOYALTY), 5_000 + 2_000);
  // Excluded categories are dropped per line, not "if the whole cart is airtime".
  // Only airtime is excluded; the wholesale line earns because the rule is off.
  assert.equal(
    eligibleSpend(lines, { excluded_category_ids: ["airtime"], exclude_wholesale_sales: false }),
    5_000 + 30_000,
  );
  assert.equal(
    eligibleSpend(lines, { excluded_category_ids: ["airtime", "food"], exclude_wholesale_sales: true }),
    0,
  );
  // A negative line (a return on the same bill) cannot mint points.
  assert.equal(eligibleSpend([{ gross: -400, categoryId: null, wholesale: false }], DEFAULT_LOYALTY), 0);

  assert.equal(pointsForSpend(10_000, { earn_rate_ugx: 1_000 }), 10);
  assert.equal(pointsForSpend(9_999, { earn_rate_ugx: 1_000 }), 9);
  assert.equal(pointsForSpend(999, { earn_rate_ugx: 1_000 }), 0);
  assert.equal(pointsForSpend(10_000, { earn_rate_ugx: 0 }), 10_000, "a rate of zero is clamped, never divides by zero");
  assert.equal(pointsForSpend(-5, { earn_rate_ugx: 1_000 }), 0);

  assert.equal(valueOfPoints(10, { redeem_value_ugx: 50 }), 500);
  assert.equal(valueOfPoints(-10, { redeem_value_ugx: 50 }), 0);

  // A redemption plan is capped by balance, by the bill, and by the owner's floor.
  const cfg = { min_redeem_points: 5, redeem_value_ugx: 50 };
  assert.deepEqual(redeemPlan({ balance: 0, billTotal: 10_000, config: cfg }).reason, "nothing_held");
  assert.deepEqual(redeemPlan({ balance: 4, billTotal: 10_000, config: cfg }).reason, "below_minimum");
  assert.deepEqual(redeemPlan({ balance: 20, billTotal: 40, config: cfg }).reason, "bill_too_small");
  // A bill that fits two points is still under the floor: refused, not rounded up.
  assert.deepEqual(redeemPlan({ balance: 20, billTotal: 100, config: cfg }).reason, "below_minimum");
  const plan = redeemPlan({ balance: 20, billTotal: 10_000, config: cfg });
  assert.equal(plan.available, true);
  assert.equal(plan.points, 20);
  assert.equal(plan.valueUgx, 1_000);
  // A small bill absorbs only what fits: 120 UGX at 50/point is 2 points — under
  // the floor, so nothing is offered rather than a part-redemption.
  assert.equal(redeemPlan({ balance: 20, billTotal: 120, config: cfg }).available, false);
  assert.equal(redeemPlan({ balance: 20, billTotal: 250, config: { ...cfg, min_redeem_points: 2 } }).points, 5);

  // The balance is a sum, floored at zero for display of a chain value.
  assert.equal(balanceOf([{ points: 10 }, { points: -3 }, { points: 4 }]), 11);
  assert.equal(nextBalance([{ points: -3 }]), 0);

  // Expiry is a diary date on the earning, not a rolling clock.
  assert.equal(expiryFor("2026-01-01T00:00:00.000Z", 30), "2026-01-31T00:00:00.000Z");
  assert.equal(expiryFor("2026-01-01T00:00:00.000Z", null), null);
  assert.equal(expiryFor("2026-01-01T00:00:00.000Z", 0), null);

  // FIFO: spending eats the oldest lot, so the survivor is the newer one.
  const now = "2026-06-01T00:00:00.000Z";
  const entries = [
    { type: "EARN" as const, points: 50, occurred_at: "2026-01-01T00:00:00.000Z", expires_at: "2026-03-01T00:00:00.000Z" },
    { type: "EARN" as const, points: 50, occurred_at: "2026-05-01T00:00:00.000Z", expires_at: "2026-07-01T00:00:00.000Z" },
    { type: "REDEEM" as const, points: -30, occurred_at: "2026-05-02T00:00:00.000Z", expires_at: null },
  ];
  // 20 of the old lot is left and it died in March; the newer lot lives.
  assert.equal(expiringPoints(entries, now), 20);
  // Once the sweep's own negative row is in the ledger, nothing dies twice.
  assert.equal(
    expiringPoints(
      [...entries, { type: "EXPIRE" as const, points: -20, occurred_at: now, expires_at: null }],
      now,
    ),
    0,
  );
  // A point earned while the shop had no policy never dies, even today.
  assert.equal(
    expiringPoints(
      [{ type: "EARN", points: 40, occurred_at: "2020-01-01T00:00:00.000Z", expires_at: null }],
      now,
    ),
    0,
  );

  assert.equal(formatPoints(8), "+8");
  assert.equal(formatPoints(-100), "−100");
});

test("the till earns, redeems and voids without ever editing a row", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { completeSale, voidSale, PosError } = await import("../lib/db/pos.ts");
  const {
    saveLoyaltyConfig,
    defaultLoyaltyConfig,
    loadLoyaltyConfig,
    loyaltyBalance,
    loyaltyEntriesFor,
    buildEarnEntry,
    adjustPoints,
    sweepExpiredPoints,
    lookupLoyalty,
    LoyaltyError,
  } = await import("../lib/db/loyalty.ts");

  const signup = {
    profile: {
      name: "Kikuubo Points Mart",
      ownerName: "Namuli Patricia",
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
      enabledFeatures: ["loyalty_points"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_points",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Namuli Patricia" },
    role: "owner" as const,
  };

  const product = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Sugar 2kg",
      sku: "SUG-2K",
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 4,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "standard" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: "Pack",
        base_unit_multiplier: 1,
        retail_price: 10_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 20, multiplier: 1, totalCost: 20 * 8_000, expiryDate: null, batchNumber: null },
  });
  const sugar = await db.products.get(product.productId);
  const unit = await db.product_units
    .where("product_id")
    .equals(product.productId)
    .filter((row) => row.is_default_sale_unit)
    .first();
  assert.ok(sugar && unit);

  // No programme yet: spending points is refused rather than invented.
  await assert.rejects(
    () =>
      completeSale({
        ctx,
        lines: [{ product: sugar, quantity: 1, unit, discount: 500 }],
        tenders: [{ method: "cash", amount: 9_500 }],
        loyalty: { points: 10, discountUgx: 500 },
      }),
    (error: unknown) => error instanceof PosError && error.code === "invalid",
  );

  // The rules: 1 point per 1,000 spent, 50 UGX a point, five points to redeem.
  await saveLoyaltyConfig({
    ctx,
    draft: { ...defaultLoyaltyConfig(), min_redeem_points: 5, exclude_wholesale_sales: true },
  });
  const config = await loadLoyaltyConfig(branchId);
  assert.equal(config?.earn_rate_ugx, 1_000);
  assert.equal(config?.redeem_value_ugx, 50);

  const level = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, sugar.id])
    .first();
  assert.equal(level?.quantity, 20);

  // 1. The first bill earns ten points and creates the customer from the phone.
  const first = await completeSale({
    ctx,
    lines: [{ product: sugar, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: 10_000 }],
    customer: { name: "Nakato Aisha", phone: "0772000111" },
  });
  assert.equal(first.sale.status, "completed");
  assert.equal(first.loyalty?.earned, 10);
  assert.equal(first.loyalty?.redeemed, 0);
  assert.equal(first.loyalty?.balanceAfter, 10);
  assert.ok(first.customer, "a points bill has a customer on it");
  const customer = first.customer!;
  assert.equal(await loyaltyBalance(customer.id), 10);

  // 2. Points cannot arrive as a discount the bill does not carry.
  await assert.rejects(
    () =>
      completeSale({
        ctx,
        lines: [{ product: sugar, quantity: 1, unit }],
        tenders: [{ method: "cash", amount: 10_000 }],
        customer: { id: customer.id },
        loyalty: { points: 10, discountUgx: 500 },
      }),
    (error: unknown) => error instanceof PosError && error.code === "invalid",
  );

  // 3. Ten points, 500 UGX off, cashed alongside the rest of the bill.
  const second = await completeSale({
    ctx,
    lines: [{ product: sugar, quantity: 1, unit, discount: 500 }],
    tenders: [{ method: "cash", amount: 9_500 }],
    customer: { id: customer.id },
    loyalty: { points: 10, discountUgx: 500 },
  });
  assert.equal(second.total, 9_500);
  assert.equal(second.payments.reduce((sum, row) => sum + row.amount, 0), 9_500);
  assert.equal(second.loyalty?.redeemed, 10);
  assert.equal(second.loyalty?.discountUgx, 500);
  // The bill earned on what was actually paid: 9,500 → 9 points.
  assert.equal(second.loyalty?.earned, 9);
  assert.equal(second.loyalty?.balanceAfter, 9);
  assert.deepEqual(second.sale.loyalty_points_redeemed, 10);
  assert.deepEqual(second.sale.loyalty_discount_ugx, 500);

  const rows = await loyaltyEntriesFor(customer.id);
  assert.equal(rows.length, 3, "one earn, then redeem-then-earn");
  assert.deepEqual(
    rows.map((row) => [row.type, row.points, row.balance_after]),
    [
      ["EARN", 10, 10],
      ["REDEEM", -10, 0],
      ["EARN", 9, 9],
    ],
  );
  assert.ok(rows.slice(1).every((row) => row.sale_id === second.sale.id));
  // Every movement is also queued for the server, so the phone and Postgres agree.
  const queued = await db.outbox.where("entity").equals("loyalty_ledger").toArray();
  assert.ok(queued.length >= 3);

  // 4. A void appends: the earned points are clawed back, the spent ones returned.
  const beforeVoid = await db.stock_levels.get(level!.id);
  assert.equal(beforeVoid?.quantity, 18);
  const voided = await voidSale({ ctx, sale: second.sale, reason: "Customer changed their mind" });
  assert.equal(voided.sale.status, "voided");
  assert.equal(voided.unitsReturned, 1);
  assert.deepEqual(voided.loyalty, { reversed: 9, returned: 10 });
  assert.equal((await db.stock_levels.get(level!.id))?.quantity, 19);

  const after = await loyaltyEntriesFor(customer.id);
  assert.equal(after.length, 5, "two ADJUST rows, no edits");
  const adjustments = after.filter((row) => row.type === "ADJUST");
  assert.deepEqual(
    adjustments.map((row) => row.points),
    [-9, 10],
  );
  assert.ok(adjustments.every((row) => row.sale_id === second.sale.id));
  assert.equal(await loyaltyBalance(customer.id), 10);

  // …and it can only happen once.
  await assert.rejects(
    () => voidSale({ ctx, sale: voided.sale, reason: "Twice, somehow" }),
    (error: unknown) => error instanceof PosError,
  );

  // 5. A manual correction needs a reason and a manager's PIN.
  const approval = {
    permission: "sale.discount" as const,
    approved_by: ownerRoleId,
    approved_by_name: "Namuli Patricia",
    session_id: null,
    at: new Date().toISOString(),
  };
  await assert.rejects(
    () => adjustPoints({ ctx, customer, points: -3, reason: "ok", approval }),
    (error: unknown) => error instanceof LoyaltyError && error.code === "invalid",
  );
  const corrected = await adjustPoints({
    ctx,
    customer,
    points: -3,
    reason: "Goodwill reversed at counter",
    approval,
  });
  assert.equal(corrected.type, "ADJUST");
  assert.equal(corrected.points, -3);
  assert.equal(corrected.balance_after, 7);
  assert.equal(corrected.approved_by_name, "Namuli Patricia");
  // Removing more than is held is refused, not clamped.
  await assert.rejects(
    () => adjustPoints({ ctx, customer, points: -100, reason: "Typo at the counter", approval }),
    (error: unknown) => error instanceof LoyaltyError && error.code === "points",
  );

  // 6. Expiry is appended when the customer is looked up, oldest lot first.
  // A second customer, so the older lot is not eaten by the first customer's
  // corrections: 40 points earned 90 days ago under a 30-day policy.
  const expiring = { id: "cus_expiry_counter", name: "Expiry Test" };
  await db.loyalty_ledger.put(
    buildEarnEntry({
      ctx,
      customerId: expiring.id,
      customerName: expiring.name,
      points: 40,
      balanceAfter: 40,
      valueUgx: 0,
      reason: "Old promotion",
      occurredAt: new Date(Date.now() - 90 * 86_400_000).toISOString(),
      expiryDays: 30,
    }),
  );
  // A point earned with no policy is not given a death sentence, even today.
  await db.loyalty_ledger.put(
    buildEarnEntry({
      ctx,
      customerId: customer.id,
      customerName: customer.name,
      points: 5,
      balanceAfter: 12,
      valueUgx: 0,
      reason: "Goodwill, no expiry",
      occurredAt: new Date(Date.now() - 120 * 86_400_000).toISOString(),
      expiryDays: null,
    }),
  );
  const swept = await sweepExpiredPoints({ ctx, customer: expiring, config: config! });
  assert.equal(swept.expired, 40);
  assert.equal(swept.balance, 0);
  const expiredRows = (await loyaltyEntriesFor(expiring.id)).filter((row) => row.type === "EXPIRE");
  assert.equal(expiredRows.length, 1);
  assert.equal(expiredRows[0].points, -40);
  // Idempotent: a second sweep finds nothing to kill.
  assert.equal((await sweepExpiredPoints({ ctx, customer: expiring, config: config! })).expired, 0);
  // The un-dated lot is untouched: the first customer still holds 7 + 5.
  assert.equal(await loyaltyBalance(customer.id), 12);

  // 7. The till's lookup reads the ledger, never a cached number.
  const found = await lookupLoyalty({
    businessId,
    phone: "0772 000 111",
    billTotal: 10_000,
    minRedeemPoints: config?.min_redeem_points,
  });
  assert.ok(found);
  assert.equal(found.customer.id, customer.id);
  assert.equal(found.balance, 12);
  assert.equal(found.valueUgx, 600);
  assert.equal(found.plan.available, true);

  // 8. The whole ledger is still append-only at the application layer.
  assert.equal(await db.loyalty_ledger.where("business_id").equals(businessId).count(), 9);
});
