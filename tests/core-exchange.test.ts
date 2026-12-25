/**
 * Core exchange.
 *
 * A core charge is money the shop is **holding**, and the whole feature is the
 * discipline of never treating it as revenue until a manager has said so:
 *
 *   · the rule says what to hold and for how long,
 *   · the bill carries it apart from the goods (`core_total`),
 *   · a returned part pays the deposit back through the rail it came in and
 *     becomes Scrap / Rebuild stock,
 *   · an unredeemed core is only income after the window and only with a PIN.
 *
 * The arithmetic is pinned without a browser first, then the write path is run
 * on a real (fake) IndexedDB: save a rule, sell two alternators, bring one back,
 * void a bill, and keep a deposit.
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

test("core arithmetic: a rule, a window, a split refund", async () => {
  const {
    CORE_RULE_LIMITS,
    DEFAULT_CORE_WINDOW_DAYS,
    cleanCoreRule,
    coreDepositFor,
    dueDateFor,
    daysLeft,
    isOverdue,
    outstandingQty,
    refundFor,
    returnProblem,
    forfeitProblem,
    statusAfterReturn,
    summariseCores,
    scrapPartName,
    scrapSku,
    corePartName,
    sortForBoard,
  } = await import("../lib/core-exchange/ledger.ts");

  assert.equal(DEFAULT_CORE_WINDOW_DAYS, 30);
  assert.equal(CORE_RULE_LIMITS.minWindowDays, 1);

  // The rule is cleaned and refused in sentences the counter can read.
  assert.deepEqual(cleanCoreRule({ core_value_ugx: 50_000, return_window_days: 14, condition_notes: "  No cracks  " }), {
    core_value_ugx: 50_000,
    return_window_days: 14,
    condition_notes: "No cracks",
    is_active: true,
  });
  assert.throws(() => cleanCoreRule({ core_value_ugx: 0, return_window_days: 30, condition_notes: "" }), /more than zero/);
  assert.throws(() => cleanCoreRule({ core_value_ugx: 9_000_000, return_window_days: 30, condition_notes: "" }), /zeros/);
  assert.throws(() => cleanCoreRule({ core_value_ugx: 1000, return_window_days: 0, condition_notes: "" }), /1 and 365/);
  assert.throws(
    () => cleanCoreRule({ core_value_ugx: 1000, return_window_days: 30, condition_notes: "x".repeat(241) }),
    /too long/,
  );

  // Two alternators at 50 000 is 100 000 held, never 50 000.
  assert.equal(coreDepositFor({ core_value_ugx: 50_000 }, 2), 100_000);
  assert.equal(coreDepositFor(null, 2), 0);
  assert.equal(coreDepositFor({ core_value_ugx: 50_000 }, 0), 0);

  // The window is a calendar fact: sale day + 30 days, and 30 days left today.
  const sold = "2026-01-01T09:00:00.000Z";
  const due = dueDateFor(sold, 30);
  assert.equal(due, "2026-01-31T09:00:00.000Z");
  assert.equal(daysLeft({ due_date: due }, sold), 30);
  assert.equal(isOverdue({ due_date: due, status: "AWAITING_CORE" }, "2026-02-01T09:00:00.000Z"), true);
  assert.equal(isOverdue({ due_date: due, status: "RETURNED_FULL" }, "2026-03-01T09:00:00.000Z"), false);

  const entry = {
    expected_value_ugx: 100_000,
    refunded_ugx: 0,
    qty_owed: 3,
    qty_returned: 0,
    status: "AWAITING_CORE" as const,
    customer_id: null,
    due_date: due,
  };

  // One of three pays its share to the shilling, and the last core takes the
  // remainder, so 100 000 is refunded in full across 33 333 + 33 334 + 33 333.
  assert.equal(refundFor(entry, 1), 33_333);
  const second = { ...entry, qty_returned: 1, refunded_ugx: 33_333 };
  assert.equal(refundFor(second, 1), 33_334);
  const third = { ...entry, qty_returned: 2, refunded_ugx: 66_667 };
  assert.equal(refundFor(third, 1), 33_333);
  assert.equal(33_333 + 33_334 + 33_333, 100_000);
  assert.equal(outstandingQty(third), 1);
  assert.equal(refundFor(third, 5), 33_333, "a return can never pay more than what is held");

  assert.equal(statusAfterReturn(second, 1), "AWAITING_CORE");
  assert.equal(statusAfterReturn(third, 1), "RETURNED_FULL");

  // What the counter is allowed to do.
  assert.match(returnProblem(entry, 0, "cash")!, /at least one/);
  assert.match(returnProblem(entry, 4, "cash")!, /Only 3 cores/);
  assert.match(returnProblem(entry, 1, "credit")!, /walk-in/);
  assert.match(returnProblem(entry, 1, "bank_transfer")!, /cash, mobile money/);
  assert.equal(returnProblem(entry, 1, "cash"), null);
  assert.equal(returnProblem({ ...entry, customer_id: "cus_1" }, 1, "credit"), null);

  // A deposit is only income once the window closed and a manager signed.
  assert.match(forfeitProblem(entry, sold, true)!, /still open/);
  assert.match(forfeitProblem(entry, "2026-03-01T09:00:00.000Z", false)!, /PIN/);
  assert.equal(forfeitProblem(entry, "2026-03-01T09:00:00.000Z", true), null);

  const rows: import("../lib/core-exchange/ledger.ts").CoreFacts[] = [
    { ...entry, status: "FORFEITED" as const, due_date: "2026-02-01T00:00:00.000Z", forfeited_ugx: 40_000 },
    { ...entry, status: "AWAITING_CORE" as const, due_date: "2026-02-20T00:00:00.000Z" },
    { ...entry, status: "AWAITING_CORE" as const, due_date: "2026-01-10T00:00:00.000Z" },
  ];
  const order = ["a", "b", "c"];
  const idOf = new Map(rows.map((row, i) => [row, order[i]]));
  const now = "2026-02-05T00:00:00.000Z";
  const summary = summariseCores(rows, now);
  assert.equal(summary.heldUgx, 200_000);
  assert.equal(summary.unitsOut, 6);
  assert.equal(summary.openCount, 2);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.overdueUgx, 100_000);
  assert.equal(summary.forfeitedUgx, 40_000);
  // Only an outstanding entry can be late, so the settled one sorts behind the
  // overdue core even though it was due first.
  assert.deepEqual(sortForBoard(rows, now).map((row) => idOf.get(row)), ["c", "a", "b"], "overdue first, then soonest");

  // The scrap bucket names one part once, whatever the SKU of the sold unit.
  assert.equal(corePartName({ name: "  Alternator  " }), "Alternator");
  assert.equal(scrapPartName("Alternator"), "Scrap / Rebuild · Alternator");
  assert.match(scrapSku("Alternator", "prd_abcd1234"), /^SCRAP-ALTERNATOR-[A-Z0-9]{4}$/);
});

test("core deposits: sell, return, void and keep", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { completeSale, voidSale } = await import("../lib/db/pos.ts");
  const {
    CoreExchangeError,
    coreBoard,
    coreRuleForProduct,
    forfeitCore,
    returnCore,
    saveCoreRule,
  } = await import("../lib/db/core-exchange.ts");

  const signup = {
    profile: {
      name: "Kampala Spares",
      ownerName: "Moses Kato",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🔧",
      logoUrl: null,
    },
    branch: { name: "Nakawa counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "auto_parts",
      enabledFeatures: ["core_exchange_ledger"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_core",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Moses Kato" },
    role: "owner" as const,
  };

  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Alternator — Toyota Premio",
      sku: "ALT-PREMIO",
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 1,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "standard" as const,
    },
    units: [
      {
        id: null as never,
        unit_name: "Piece",
        base_unit_multiplier: 1,
        retail_price: 300_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 6, multiplier: 1, totalCost: 6 * 200_000, expiryDate: null, batchNumber: null },
  });
  const alternator = await db.products.get(saved.productId);
  const unit = await db.product_units
    .where("product_id")
    .equals(saved.productId)
    .filter((row) => row.is_default_sale_unit)
    .first();
  assert.ok(alternator && unit);

  // A rule can only be set by someone allowed to change the catalogue.
  await assert.rejects(
    () =>
      saveCoreRule({
        ctx: { ...ctx, role: "cashier" },
        productId: alternator.id,
        draft: { core_value_ugx: 50_000, return_window_days: 30, condition_notes: "" },
      }),
    (error: unknown) => error instanceof CoreExchangeError && error.code === "permission",
  );

  const rule = await saveCoreRule({
    ctx,
    productId: alternator.id,
    draft: {
      core_value_ugx: 50_000,
      return_window_days: 14,
      condition_notes: "Complete, not cracked, no cut wires",
    },
  });
  assert.equal(rule.is_active, true);
  assert.equal((await coreRuleForProduct(businessId, alternator.id))?.core_value_ugx, 50_000);

  // Two alternators on one bill: the goods are 600 000, the cores are 100 000,
  // and the customer hands over 700 000.
  const bill = await completeSale({
    ctx,
    lines: [{ product: alternator, quantity: 2, unit }],
    tenders: [{ method: "cash", amount: 700_000 }],
    customer: { name: "Kato Motors", phone: "0772345678" },
  });
  assert.equal(bill.sale.subtotal, 600_000);
  assert.equal(bill.coreTotal, 100_000);
  assert.equal(bill.sale.core_total, 100_000);
  assert.equal(bill.sale.total, 700_000);
  assert.equal(bill.coreEntries.length, 1);
  const held = bill.coreEntries[0];
  assert.equal(held.status, "AWAITING_CORE");
  assert.equal(held.qty_owed, 2);
  assert.equal(held.expected_value_ugx, 100_000);
  assert.equal(held.unit_value_ugx, 50_000);
  assert.equal(held.receipt_no, bill.sale.receipt_no);
  assert.match(held.core_part_name, /Alternator/);

  const board = await coreBoard(branchId);
  assert.equal(board.open.length, 1);
  assert.equal(board.open[0].id, held.id);

  // Bringing one back pays half, through the drawer, and books the old unit.
  const productsBefore = await db.products.count();
  const first = await returnCore({ ctx, entryId: held.id, qty: 1, method: "cash" });
  assert.equal(first.refundUgx, 50_000);
  assert.equal(first.entry.status, "AWAITING_CORE");
  assert.equal(first.entry.qty_returned, 1);
  assert.ok(first.payment);
  assert.equal(first.payment?.direction, "out");
  assert.equal(first.payment?.method, "cash");
  assert.equal(first.payment?.amount, 50_000);
  assert.ok(first.scrap);
  assert.equal(first.scrap?.product.condition, "scrap");
  assert.equal(first.scrap?.product.cost_price, 0);
  assert.equal(first.scrap?.product.name, "Scrap / Rebuild · Alternator — Toyota Premio");
  assert.equal(first.scrap?.level.quantity, 1);
  assert.equal(first.scrap?.movement.movement_type, "return_in");
  assert.equal(await db.products.count(), productsBefore + 1, "one scrap bucket, not one per core");

  // One core is still owed, so asking for two is refused rather than paying
  // a core the customer never handed over.
  await assert.rejects(
    () => returnCore({ ctx, entryId: held.id, qty: 2, method: "cash" }),
    (error: unknown) => error instanceof CoreExchangeError && error.code === "invalid",
  );

  // The last core takes the remainder and closes the promise.
  const second = await returnCore({ ctx, entryId: held.id, qty: 1, method: "cash" });
  assert.equal(second.refundUgx, 50_000);
  assert.equal(second.entry.status, "RETURNED_FULL");
  assert.equal(second.entry.refunded_ugx, 100_000);
  // The same part reuses its bucket: one product for the rebuilder to quote.
  assert.equal(await db.products.count(), productsBefore + 1);
  assert.equal(second.scrap?.level.quantity, 2);
  assert.equal(second.scrap?.product.id, first.scrap?.product.id);

  const heldAfter = await db.payments
    .where("branch_id")
    .equals(branchId)
    .filter((row) => row.direction === "out")
    .toArray();
  assert.equal(heldAfter.reduce((sum, row) => sum + row.amount, 0), 100_000);

  // A void never sold the part, so the promise is released with no payout.
  const voidBill = await completeSale({
    ctx,
    lines: [{ product: alternator, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: 350_000 }],
  });
  assert.equal(voidBill.coreTotal, 50_000);
  const beforeVoids = await db.payments
    .where("branch_id")
    .equals(branchId)
    .filter((row) => row.direction === "out")
    .count();
  const voided = await voidSale({ ctx, sale: voidBill.sale, reason: "Wrong part for the model" });
  assert.equal(voided.coresReleased, 1);
  const released = await db.core_ledger_entries.get(voidBill.coreEntries[0].id);
  assert.equal(released?.status, "REFUNDED");
  assert.equal(released?.refunded_ugx, 0);
  assert.equal(
    await db.payments.where("branch_id").equals(branchId).filter((row) => row.direction === "out").count(),
    beforeVoids,
    "a void pays no core refund out of the drawer",
  );

  // Keeping a deposit: refused while open, refused without a PIN, allowed after.
  const keptBill = await completeSale({
    ctx,
    lines: [{ product: alternator, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: 350_000 }],
    customer: { name: "Kato Motors", phone: "0772345678" },
  });
  const kept = keptBill.coreEntries[0];
  await assert.rejects(
    () => forfeitCore({ ctx, entryId: kept.id, approval: null }),
    (error: unknown) => error instanceof CoreExchangeError && error.code === "invalid",
  );

  // Simulate a closed window on this one row, the way an old bill would be.
  const past = new Date(Date.now() - 3 * 86_400_000).toISOString();
  await db.core_ledger_entries.update(kept.id, { due_date: past });
  await assert.rejects(
    () => forfeitCore({ ctx, entryId: kept.id, approval: null }),
    (error: unknown) => error instanceof CoreExchangeError && error.code === "invalid",
  );

  const approval = {
    permission: "credit.writeoff" as const,
    approved_by: ownerRoleId,
    approved_by_name: "Moses Kato",
    session_id: null,
    at: new Date().toISOString(),
  };
  const forfeited = await forfeitCore({ ctx, entryId: kept.id, approval, note: "Never came back" });
  assert.equal(forfeited.incomeUgx, 50_000);
  assert.equal(forfeited.entry.status, "FORFEITED");
  assert.equal(forfeited.entry.forfeited_ugx, 50_000);
  assert.equal(forfeited.entry.approved_by_name, "Moses Kato");

  // A forfeited row can no longer be refunded.
  await assert.rejects(
    () => returnCore({ ctx, entryId: kept.id, qty: 1, method: "cash" }),
    (error: unknown) => error instanceof CoreExchangeError && error.code === "invalid",
  );

  const finalBoard = await coreBoard(branchId);
  assert.equal(finalBoard.open.length, 0);
  const { summariseCores } = await import("../lib/core-exchange/ledger.ts");
  const summary = summariseCores(finalBoard.all, new Date().toISOString());
  assert.equal(summary.forfeitedUgx, 50_000);
  assert.equal(summary.heldUgx, 0);

  // Switched off at the shop level, the till charges no core even though the
  // rule row is still there (and every deposit already held keeps its window).
  const { setFeatureEnabled } = await import("../lib/db/features.ts");
  const shop = await db.businesses.get(businessId);
  assert.ok(shop);
  await setFeatureEnabled({ business: shop, key: "core_exchange_ledger", enabled: false });
  const offBill = await completeSale({
    ctx,
    lines: [{ product: alternator, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: 300_000 }],
  });
  assert.equal(offBill.coreTotal, 0);
  assert.equal(offBill.coreEntries.length, 0);
  await setFeatureEnabled({ business: shop, key: "core_exchange_ledger", enabled: true });

  // A bill with a switched-off rule carries no core at all.
  await saveCoreRule({
    ctx,
    productId: alternator.id,
    draft: { core_value_ugx: 50_000, return_window_days: 14, condition_notes: "", is_active: false },
  });
  const plain = await completeSale({
    ctx,
    lines: [{ product: alternator, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: 300_000 }],
  });
  assert.equal(plain.coreTotal, 0);
  assert.equal(plain.coreEntries.length, 0);
  assert.equal(plain.sale.total, 300_000);
});
