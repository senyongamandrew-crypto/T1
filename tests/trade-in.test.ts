/**
 * Trade-in valuation.
 *
 * The shop buys a phone from a walk-in at a price three numbers produce — the
 * model's second-hand value, the cosmetic grade, and what is actually broken.
 * That price is then **stock at cost** and **credit on the next bill**, in one
 * act. If either half is wrong the shop either loses money quietly or hands a
 * customer credit it never took a device for.
 *
 * So this file pins the arithmetic (grade factors, battery floor, fault
 * deductions, the resale suggestion) and the write path on a real (fake)
 * IndexedDB: quote → accept → stock at appraised cost → pay a bill → void and
 * hand the credit back.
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

const IMEI = "356789012345672";

test("valuation: a grade, a battery and a list of faults make one number", async () => {
  const {
    GRADE_FACTOR,
    BATTERY_FLOOR_PCT,
    BATTERY_DEDUCTION_SHARE,
    defaultDeduction,
    appraise,
    creditForBill,
    nextTicketNo,
    intakeName,
    acceptanceProblem,
  } = await import("../lib/trade-in/valuation.ts");

  assert.equal(GRADE_FACTOR.A, 1);
  assert.equal(GRADE_FACTOR.B, 0.9);
  assert.equal(GRADE_FACTOR.C, 0.75);

  // Grade only: a 500 000 phone in B condition is worth 450 000.
  const gradeOnly = appraise({ baseValueUgx: 500_000, grade: "B", batteryHealthPct: 90, faults: [] });
  assert.equal(gradeOnly.gradeValueUgx, 450_000);
  assert.equal(gradeOnly.gradeDeductionUgx, 50_000);
  assert.equal(gradeOnly.appraisedValueUgx, 450_000);
  assert.ok(gradeOnly.suggestedResaleUgx > gradeOnly.appraisedValueUgx, "resale must leave a margin");

  // Faults come off the grade-adjusted value, not the base: a C phone is not
  // charged twice for the same scratch.
  const faultValue = defaultDeduction("Cracked screen", 500_000);
  assert.equal(faultValue, 125_000, "a quarter of the base, rounded to the shilling");
  const graded = appraise({
    baseValueUgx: 500_000,
    grade: "C",
    batteryHealthPct: 90,
    faults: [{ defect: "Cracked screen", deduction_ugx: faultValue }],
  });
  assert.equal(graded.gradeValueUgx, 375_000);
  assert.equal(graded.faultDeductionUgx, 125_000);
  assert.equal(graded.appraisedValueUgx, 250_000);

  // A weak battery is its own deduction, and only under the floor.
  const weak = appraise({ baseValueUgx: 500_000, grade: "A", batteryHealthPct: 70, faults: [] });
  assert.equal(weak.batteryDeductionUgx, Math.round(500_000 * BATTERY_DEDUCTION_SHARE));
  const healthy = appraise({
    baseValueUgx: 500_000,
    grade: "A",
    batteryHealthPct: BATTERY_FLOOR_PCT,
    faults: [],
  });
  assert.equal(healthy.batteryDeductionUgx, 0, "at the floor nothing is taken off");

  // The credit is a payment, never more than the bill.
  assert.deepEqual(creditForBill(200_000, 500_000), { appliedUgx: 200_000, shortfallUgx: 0, fits: true });
  assert.deepEqual(creditForBill(500_000, 200_000), { appliedUgx: 200_000, shortfallUgx: 300_000, fits: false });

  // Tickets are numbered per branch and never reused.
  assert.equal(nextTicketNo([]), "TI-0001");
  assert.equal(nextTicketNo([{ ticket_no: "TI-0007" }, { ticket_no: "TI-0003" }]), "TI-0008");
  assert.equal(intakeName({ grade: "A", deviceModel: "iPhone 11", storage: "64GB" }), "Used A · iPhone 11 64GB");

  // What a quote must have before it can be a ticket.
  assert.match(acceptanceProblem({
    deviceModel: "",
    imei: IMEI,
    baseValueUgx: 100_000,
    appraisedValueUgx: 90_000,
    customerName: "Amina",
    customerPhone: "0772345678",
  })!, /device/i);
  assert.match(acceptanceProblem({
    deviceModel: "Tecno",
    imei: "123",
    baseValueUgx: 100_000,
    appraisedValueUgx: 90_000,
    customerName: "Amina",
    customerPhone: "0772345678",
  })!, /IMEI/);
  assert.equal(
    acceptanceProblem({
      deviceModel: "Tecno Spark 8",
      imei: IMEI,
      baseValueUgx: 100_000,
      appraisedValueUgx: 90_000,
      customerName: "Amina",
      customerPhone: "0772345678",
    }),
    null,
  );
});

test("trade-in: quote, accept, and pay a bill with the device", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { completeSale, voidSale, PosError } = await import("../lib/db/pos.ts");
  const {
    saveQuote,
    acceptTradeIn,
    openTradeIns,
    tradeInForTender,
    TradeInError,
  } = await import("../lib/db/trade-ins.ts");

  const signup = {
    profile: {
      name: "Nasser Phones",
      ownerName: "Nasser Ali",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "📱",
      logoUrl: null,
    },
    branch: { name: "Nasser counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "electronics",
      enabledFeatures: ["trade_ins", "warranty_records"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_trade_in",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Nasser Ali" },
    role: "owner" as const,
  };

  const draft = {
    device_model: "iPhone 11",
    imei: IMEI,
    storage: "64GB",
    battery_health_pct: 90,
    cosmetic_grade: "A" as const,
    faults: [],
    base_value_ugx: 500_000,
    customer_name: "Amina Nakimuli",
    customer_phone: "0772345678",
  };

  // A quote moves nothing — no stock, no money.
  const movementsBefore = await db.stock_movements.where("branch_id").equals(branchId).count();
  const productsBefore = await db.products.count();
  const quoted = await saveQuote({ ctx, draft });
  assert.equal(quoted.status, "QUOTED");
  assert.match(quoted.ticket_no, /^TI-\d{4}$/);
  assert.equal(quoted.appraised_value_ugx, 500_000);
  assert.equal(await db.products.count(), productsBefore, "a quote creates no product");
  assert.equal(
    await db.stock_movements.where("branch_id").equals(branchId).count(),
    movementsBefore,
    "a quote moves no stock",
  );

  // The same device cannot be quoted twice while its ticket is open.
  await assert.rejects(
    () => saveQuote({ ctx, draft }),
    (error: unknown) => error instanceof TradeInError && error.code === "duplicate",
  );

  const approval = {
    permission: "stock.adjust" as const,
    approved_by: ownerRoleId,
    approved_by_name: "Nasser Ali",
    session_id: null,
    at: new Date().toISOString(),
  };

  // Accepting needs a manager's PIN.
  await assert.rejects(
    () => acceptTradeIn({ ctx, ticket: quoted, approval: undefined as never }),
    (error: unknown) => error instanceof TradeInError && error.code === "permission",
  );
  assert.equal(await db.products.filter((row) => row.sku.startsWith("TI-")).count(), 0);

  const accepted = await acceptTradeIn({ ctx, ticket: quoted, approval });
  assert.equal(accepted.ticket.status, "ACCEPTED");
  assert.equal(accepted.ticket.approved_by, ownerRoleId);
  assert.equal(accepted.product.cost_price, 500_000, "stock enters at the appraised value");
  assert.equal(accepted.product.condition, "used_a");
  assert.equal(accepted.product.track_stock, true);
  assert.ok(accepted.ticket.intake_product_id === accepted.product.id);

  const level = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, accepted.product.id])
    .first();
  assert.equal(level?.quantity, 1);
  const movement = await db.stock_movements
    .where("branch_id")
    .equals(branchId)
    .filter((row) => row.product_id === accepted.product.id)
    .first();
  assert.equal(movement?.movement_type, "return_in");
  assert.equal(movement?.unit_cost, 500_000);

  const open = await openTradeIns(branchId);
  assert.deepEqual(open.map((row) => row.ticket_no), [quoted.ticket_no]);

  // A laptop the credit can pay towards: 600 000, so the credit fits.
  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "HP EliteBook",
      sku: "HP-ELB",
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
        retail_price: 600_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 2, multiplier: 1, totalCost: 2 * 450_000, expiryDate: null, batchNumber: null },
  });
  const laptop = await db.products.get(saved.productId);
  const laptopUnit = await db.product_units
    .where("product_id")
    .equals(saved.productId)
    .filter((row) => row.is_default_sale_unit)
    .first();
  assert.ok(laptop && laptopUnit);

  // The ticket must be worth exactly what is claimed, and it cannot exceed the bill.
  await assert.rejects(
    () =>
      tradeInForTender({
        businessId,
        branchId,
        ticketNo: quoted.ticket_no,
        amountUgx: 400_000,
      }),
    (error: unknown) => error instanceof TradeInError && error.code === "invalid",
  );

  const sale = await completeSale({
    ctx,
    lines: [{ product: laptop, quantity: 1, unit: laptopUnit }],
    tenders: [
      { method: "trade_in", amount: 500_000, reference: quoted.ticket_no },
      { method: "cash", amount: 100_000 },
    ],
    customer: { name: "Amina Nakimuli", phone: "0772345678" },
  });
  assert.ok(sale.tradeIn);
  assert.equal(sale.tradeIn?.amount, 500_000);
  assert.equal(sale.tradeIn?.ticket_no, quoted.ticket_no);
  assert.equal(sale.sale.total, 600_000);
  assert.equal(sale.sale.amount_paid, 600_000);

  const spent = await db.trade_ins.get(quoted.id);
  assert.equal(spent?.status, "RESTOCKED");
  assert.equal(spent?.linked_sale_id, sale.sale.id);
  assert.equal((await openTradeIns(branchId)).length, 0, "a spent ticket is no longer offered");

  // The same device cannot pay a second bill.
  await assert.rejects(
    () =>
      completeSale({
        ctx,
        lines: [{ product: laptop, quantity: 1, unit: laptopUnit }],
        tenders: [
          { method: "trade_in", amount: 500_000, reference: quoted.ticket_no },
          { method: "cash", amount: 100_000 },
        ],
      }),
    (error: unknown) => error instanceof PosError && /already paid|already/i.test(error.message),
  );

  // Voiding the bill hands the credit back, unspent.
  const voided = await voidSale({ ctx, sale: sale.sale, reason: "Customer changed their mind" });
  assert.equal(voided.tradeInsReleased, 1);
  const released = await db.trade_ins.get(quoted.id);
  assert.equal(released?.status, "ACCEPTED");
  assert.equal(released?.linked_sale_id, null);
  assert.equal((await openTradeIns(branchId)).length, 1);
});
