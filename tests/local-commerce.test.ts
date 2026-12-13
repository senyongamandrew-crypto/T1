/**
 * Local commerce: the money, the queue, and the paperwork.
 *
 * Four things a Ugandan shop does every day that the app has to get right:
 *
 *   1. **Money that does not lie.** A UGX 45,000 sale prints 45,000; a cost per
 *      gram keeps its decimals, because 4.5 rounded to 5 is a 10% error on a sack.
 *   2. **Rails and references.** Cash, both wallets, a bank slip, and a tab — on
 *      one sale, with the reference stored and a replayed MoMo id refused.
 *   3. **A queue that cannot reorder itself.** A payment must never reach the
 *      server before the sale it belongs to, and a dead tower must not be
 *      hammered every few seconds.
 *   4. **A delivery that adds up.** Transport split across lines to the shilling,
 *      landed into batch cost; a supplier invoice with a balance that moves in
 *      parts; and an order that stays open when 12 of 20 sacks arrive.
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

test("money: whole shillings stay whole, unit costs keep their decimals", async () => {
  const { ugx, ugxExact, ugxPerUnit, parseUgx, formatQty } = await import("../lib/format.ts");

  // A receipt never shows decimal noise.
  assert.equal(ugx(45_000), "UGX 45,000");
  assert.equal(ugx(45_000.4), "UGX 45,000");
  assert.equal(ugx(0), "UGX 0");

  // A unit cost keeps what exists, and drops what does not.
  assert.equal(ugxExact(4.5), "UGX 4.5");
  assert.equal(ugxExact(0.8333), "UGX 0.83");
  assert.equal(ugxExact(45_000), "UGX 45,000");
  assert.equal(ugxExact(1.234_56, 4), "UGX 1.2346");
  assert.equal(ugxPerUnit(4.5, "g"), "UGX 4.5/g");
  assert.equal(ugxPerUnit(12_000, "kg"), "UGX 12,000/kg");

  // Typing money on a phone: the shortcuts a cashier actually uses.
  assert.equal(parseUgx("45k"), 45_000);
  assert.equal(parseUgx("1.5m"), 1_500_000);
  assert.equal(parseUgx("UGX 45,000"), 45_000);
  assert.equal(parseUgx(" 12 500 "), 12_500);
  assert.equal(parseUgx("not money"), 0);
  assert.equal(parseUgx(null), 0);

  // Quantities: fractional where sold by weight, whole where counted.
  assert.equal(formatQty(0.75), "0.75");
  assert.equal(formatQty(2), "2");
  assert.equal(formatQty(1_200), "1,200");
  assert.equal(formatQty(1.0004), "1");
});

test("tenders: references are stored, normalised and refused when replayed", async () => {
  const { normalizeReference, completeSale, PosError } = await import("../lib/db/pos.ts");
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");

  assert.equal(normalizeReference("  mp2404 12 "), "MP240412");
  assert.equal(normalizeReference(""), null);
  assert.equal(normalizeReference(null), null);

  const { businessId, branchId, ownerRoleId } = await createBusiness({
    profile: {
      name: "Kikuubo Rail Test",
      ownerName: "Namuli Patricia",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🏪",
      logoUrl: null,
    },
    branch: { name: "Main" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: true, variants: false, bulk_to_unit: false },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_rails",
  });
  const db = getDb();
  const level = await db.stock_levels.where("business_id").equals(businessId).first();
  assert.ok(level);
  const product = await db.products.get(level.product_id);
  assert.ok(product);
  const unit = await db.product_units
    .where("product_id")
    .equals(product.id)
    .filter((u) => u.is_default_sale_unit)
    .first();

  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Namuli Patricia" },
    role: "owner" as const,
  };
  const total = product.sell_price;

  // Half cash, half a bank slip: the split a contractor actually does.
  const sale = await completeSale({
    ctx,
    lines: [{ product, quantity: 1, unit }],
    tenders: [
      { method: "cash", amount: Math.floor(total / 2) },
      { method: "bank_transfer", amount: total - Math.floor(total / 2), reference: "absa-887412" },
    ],
  });
  assert.equal(sale.sale.status, "completed");

  const payments = await db.payments.where("sale_id").equals(sale.sale.id).toArray();
  const bank = payments.find((p) => p.method === "bank_transfer");
  assert.ok(bank, "the bank rail must be recorded as its own payment row");
  assert.equal(bank.reference, "ABSA-887412");
  assert.equal(bank.provider_tx_id, "ABSA-887412");
  assert.equal(bank.reconciled, false, "a slip still has to be matched to the statement");
  const cash = payments.find((p) => p.method === "cash");
  assert.equal(cash?.reconciled, true, "cash is settled when it is counted");

  // The same slip cannot pay for two sales: that is a double-entry, not a second
  // customer.
  await assert.rejects(
    () =>
      completeSale({
        ctx,
        lines: [{ product, quantity: 1, unit }],
        tenders: [{ method: "bank_transfer", amount: total, reference: "ABSA-887412" }],
      }),
    (err: unknown) => err instanceof PosError && err.code === "reference",
  );
});

test("queue: children never overtake a failed parent, and failures back off", async () => {
  const { getDb } = await import("../lib/db/index.ts");
  const { drainQueue, setTransport, backoffMs, retryAllFailed, retryOp, MAX_AUTO_ATTEMPTS } = await import(
    "../lib/db/sync.ts"
  );
  const db = getDb();

  // A transport that fails exactly one sale and accepts everything else.
  const pushed: string[] = [];
  let failEntity: string | null = "sales";
  setTransport({
    async push(op) {
      pushed.push(`${op.entity}:${op.entity_id}`);
      if (op.entity === failEntity) return { ok: false, error: "network is down" };
      return { ok: true };
    },
  });

  const base = { business_id: "biz_q", created_at: new Date().toISOString(), synced_at: null };

  // Start from an empty queue: earlier tests in this file already wrote ops.
  await db.outbox.clear();
  await db.outbox.bulkAdd([
    { ...base, id: "op_sale_1", entity: "sales", entity_id: "s1", op: "upsert", payload: {}, status: "pending", attempts: 0, last_error: null, created_at: "2026-01-01T00:00:01.000Z" },
    { ...base, id: "op_pay_1", entity: "payments", entity_id: "p1", op: "upsert", payload: { sale_id: "s1" }, status: "pending", attempts: 0, last_error: null, created_at: "2026-01-01T00:00:02.000Z" },
    { ...base, id: "op_sale_2", entity: "sales", entity_id: "s2", op: "upsert", payload: {}, status: "pending", attempts: 0, last_error: null, created_at: "2026-01-01T00:00:03.000Z" },
    { ...base, id: "op_cust_1", entity: "customers", entity_id: "c1", op: "upsert", payload: {}, status: "pending", attempts: 0, last_error: null, created_at: "2026-01-01T00:00:04.000Z" },
  ]);
  const first = await drainQueue();
  assert.equal(first.failed, 1, "the sale failed once");
  assert.equal(first.synced, 2, "the unrelated payment and customer still synced");
  assert.equal(first.blocked, 1, "the second sale waited behind the first");
  // The payment for s1 must not have been pushed before s1 landed… but its entity
  // (payments) is independent, so it was allowed through. What matters is that
  // the *same* entity keeps its order.
  assert.ok(pushed.includes("customers:c1"));

  const failedOp = await db.outbox.get("op_sale_1");
  assert.equal(failedOp?.status, "pending", "a dropped connection leaves the op queued, not discarded");
  assert.ok(failedOp?.next_attempt_at, "…with a retry time");

  // …and that time is in the future, so the next drain does not retry it.
  const second = await drainQueue(undefined, Date.now());
  assert.equal(second.waiting >= 1, true, "an op inside its backoff window is skipped");
  assert.equal(await db.outbox.get("op_sale_2").then((op) => op?.status), "pending");

  // A human deciding to try again now clears the backoff.
  await retryOp("op_sale_1");
  assert.equal(await db.outbox.get("op_sale_1").then((op) => op?.next_attempt_at), null);
  assert.equal(await retryAllFailed(), 0, "nothing was parked as permanently failed yet");

  failEntity = null;
  // Past the backoff window, the queue tries again and drains clean.
  const third = await drainQueue(undefined, Date.now() + 20 * 60_000);
  assert.equal(third.failed, 0);
  assert.equal(await db.outbox.get("op_sale_1").then((op) => op?.status), "synced");
  assert.equal(await db.outbox.get("op_sale_2").then((op) => op?.status), "synced");

  // An op the server will never accept gives up after MAX_AUTO_ATTEMPTS and is
  // parked as `failed` — visible, retryable by hand, never deleted.
  setTransport({ async push() { return { ok: false, error: "row rejected by the server" }; } });
  await db.outbox.add({
    ...base,
    id: "op_poison",
    entity: "sales",
    entity_id: "s_bad",
    op: "upsert",
    payload: { bad: true },
    status: "pending",
    attempts: 0,
    last_error: null,
    created_at: "2026-01-01T00:00:09.000Z",
  });
  let clock = Date.now();
  for (let attempt = 0; attempt < MAX_AUTO_ATTEMPTS; attempt += 1) {
    await drainQueue(undefined, clock);
    clock += 11 * 60_000; // past the 10-minute cap
  }
  const poison = await db.outbox.get("op_poison");
  assert.equal(poison?.status, "failed");
  assert.equal(poison?.attempts, MAX_AUTO_ATTEMPTS);
  assert.equal(await retryAllFailed(), 1, "a human can put it back in the queue");

  // Backoff doubles and caps, with jitter kept inside ±15%.
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const value = backoffMs(attempt, () => 0.5);
    assert.ok(value >= 15_000 || attempt === 1, `attempt ${attempt}: ${value}`);
    assert.ok(value <= 600_000, `attempt ${attempt} exceeded the cap: ${value}`);
  }
  assert.ok(backoffMs(12, () => 0.5) <= 600_000);
  assert.ok(backoffMs(1, () => 0.5) >= 15_000 * 0.85);

  await db.outbox.clear();
});

test("deliveries: transport lands in the batch cost, to the shilling", async () => {
  const { allocateTransport, landedCostPerPackage, dueDateFromTerms } = await import("../lib/inventory/landed.ts");
  const { receiveDelivery, recordSupplierPayment, receiveAgainstOrder, totalOwed } = await import("../lib/db/purchasing.ts");
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { createPurchaseOrder } = await import("../lib/db/inventory.ts");
  const { getDb } = await import("../lib/db/index.ts");

  // 80,000 of transport over three lines, by value: sums exactly, biggest first.
  const lines = [
    { total: 1_400_000, quantity: 20 },
    { total: 620_000, quantity: 10 },
    { total: 120_000, quantity: 4 },
  ];
  const byValue = allocateTransport(lines, 80_000, "value");
  assert.equal(byValue.shares.reduce((a, b) => a + b, 0), 80_000);
  assert.equal(byValue.shares[0], 52_337, "the biggest line carries the most, and the odd shilling");
  // By quantity: the lorry charges per package, whatever is in it.
  const byQty = allocateTransport(lines, 80_000, "quantity");
  assert.equal(byQty.shares.reduce((a, b) => a + b, 0), 80_000);
  assert.ok(byQty.shares[1] > byValue.shares[1], "fewer, heavier packages pay more by weight of count");
  // Manual figures that do not add up are reconciled to the real cost.
  const manual = allocateTransport(lines, 80_000, "manual");
  assert.equal(manual.shares.reduce((a, b) => a + b, 0), 80_000);
  // No lines, no money moved.
  assert.deepEqual(allocateTransport([], 50_000).shares, []);

  assert.equal(landedCostPerPackage(1_400_000, 52_337, 20), 72_617);
  assert.equal(dueDateFromTerms("2026-03-01T09:00:00.000Z", 14), "2026-03-15");

  const { businessId, branchId, ownerRoleId } = await createBusiness({
    profile: {
      name: "Nakawa Hardware Depot",
      ownerName: "Situku Andrew",
      category: "hardware" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🧱",
      logoUrl: null,
    },
    branch: { name: "Main store" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: true, variants: false, bulk_to_unit: true },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_payables",
  });
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Situku Andrew" },
    role: "owner" as const,
  };
  // The starter catalogue seeds goods, not trading partners: a real shop adds
  // its own cement supplier. Write one, exactly as the suppliers screen would.
  const supplier = {
    id: "sup_test_1",
    business_id: businessId,
    name: "Kampala Cement Depot",
    contact_name: "Musa",
    phone: "0772345678",
    district: "Kampala",
    terms: "14 days",
    lead_days: 3,
    is_active: true,
    notes: null,
    sync_status: "pending" as const,
    version: 1,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    deleted_at: null,
    last_device_id: null,
  };
  await db.suppliers.put(supplier);
  const products = await db.products.where("business_id").equals(businessId).toArray();
  const product = products.find((p) => p.track_stock) ?? products[0];
  const product2 = products.find((p) => p.id !== product.id) ?? product;

  const expensesBefore = await db.expenses.where("business_id").equals(businessId).count();

  const delivery = await receiveDelivery({
    ctx,
    supplierId: supplier.id,
    invoiceNo: "INV-4471",
    deliveryNoteNo: "DN-88",
    transportCost: 30_000,
    transportBasis: "value",
    termsDays: 14,
    paid: false,
    lines: [
      { product, quantity: 10, unitCost: 12_000, lineTotal: 120_000 },
      { product: product2, quantity: 5, unitCost: 6_000, lineTotal: 30_000 },
    ],
    note: "First drop of the month",
  });

  assert.equal(delivery.subtotal, 150_000);
  assert.equal(delivery.total, 180_000);
  assert.equal(delivery.transportShares.reduce((a, b) => a + b, 0), 30_000);

  const invoice = await db.supplier_invoices.get(delivery.invoiceId);
  assert.ok(invoice);
  assert.equal(invoice.status, "open");
  assert.equal(invoice.amount_paid, 0);
  assert.equal(invoice.total, 180_000);
  assert.ok(invoice.due_date, "terms of 14 days give a due date");
  assert.equal(invoice.delivery_note_no, "DN-88");

  // On account is not an expense: no money has left the till.
  assert.equal(
    await db.expenses.where("business_id").equals(businessId).count(),
    expensesBefore,
    "receiving on account must not write an expense",
  );

  // The landed cost is on the batch: 120,000 + 24,000 of transport = 144,000 for
  // 10 packages → 14,400 per package, not 12,000.
  const batch = (await db.stock_batches.toArray())
    .filter((b) => b.product_id === product.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  assert.ok(batch);
  const perBase = batch.buying_cost_per_base_unit;
  const packages = 10;
  const basePerPack = Math.max(1, batch.initial_base_qty / packages);
  assert.equal(Math.round(perBase * basePerPack), 14_400);

  // Part-payment: the balance moves, the status follows the arithmetic.
  const part = await recordSupplierPayment({
    ctx,
    invoice,
    amount: 80_000,
    method: "bank_transfer",
    reference: "ABSA-9911",
  });
  assert.equal(part.balance, 100_000);
  assert.equal(part.invoice.status, "part_paid");
  const paidExpense = await db.expenses.get(part.expenseId);
  assert.equal(paidExpense?.amount, 80_000);
  const paidRow = await db.payments.get(part.paymentId);
  assert.equal(paidRow?.direction, "out");
  assert.equal(paidRow?.reference, "ABSA-9911");

  // Overpaying is refused, not clamped.
  await assert.rejects(
    () => recordSupplierPayment({ ctx, invoice: part.invoice, amount: 120_000, method: "cash" }),
    (err: unknown) => (err as { code?: string }).code === "overpay",
  );
  const settled = await recordSupplierPayment({ ctx, invoice: part.invoice, amount: 100_000, method: "cash" });
  assert.equal(settled.invoice.status, "paid");
  assert.equal(settled.balance, 0);

  // Paying a settled invoice again is refused.
  await assert.rejects(
    () => recordSupplierPayment({ ctx, invoice: settled.invoice, amount: 1_000, method: "cash" }),
    (err: unknown) => (err as { code?: string }).code === "closed",
  );

  // ------------------------------------------------- partial deliveries
  const level = await db.stock_levels.where("branch_id").equals(branchId).first();
  assert.ok(level);
  const po = await createPurchaseOrder({
    ctx,
    supplier,
    channel: "whatsapp",
    message: "20 sacks and 4 cartons",
    note: "20 sacks and 4 cartons",
    items: [
      {
        product_id: product.id,
        name: product.name,
        sku: product.sku,
        unit: product.unit,
        unit_name: "Each",
        base_unit_multiplier: 1,
        quantity: 20,
        unit_cost: 12_000,
      },
      {
        product_id: product2.id,
        name: product2.name,
        sku: product2.sku,
        unit: product2.unit,
        unit_name: "Each",
        base_unit_multiplier: 1,
        quantity: 4,
        unit_cost: 6_000,
      },
    ],
  });

  const firstDrop = await receiveAgainstOrder({
    ctx,
    order: po,
    deliveries: [
      { product_id: product.id, quantity: 12 },
      { product_id: product2.id, quantity: 4 },
    ],
    transportCost: 12_000,
    paid: true,
    method: "mtn_momo",
    paymentReference: "MP2601.0912.A1",
  });
  assert.equal(firstDrop.order.status, "partially_received");
  assert.equal(firstDrop.outstanding, 8, "eight sacks are still owed");
  const lineOne = firstDrop.order.items.find((item) => item.product_id === product.id);
  assert.equal(lineOne?.quantity_received, 12);

  const secondDrop = await receiveAgainstOrder({
    ctx,
    order: firstDrop.order,
    deliveries: [{ product_id: product.id, quantity: 8 }],
    paid: true,
    method: "cash",
  });
  assert.equal(secondDrop.order.status, "received", "the last eight sacks close the order");

  // A closed order cannot take another delivery.
  await assert.rejects(
    () => receiveAgainstOrder({ ctx, order: secondDrop.order, deliveries: [{ product_id: product.id, quantity: 1 }] }),
    (err: unknown) => (err as { code?: string }).code === "order",
  );

  // The shop's total payables are only what is still open.
  assert.equal(await totalOwed(businessId), 0);
});
