/**
 * Warranty registration.
 *
 * A warranty is one sentence to the customer ("covered for a year") and four
 * hard constraints to the shop: it follows the **serial**, it starts when the
 * phone leaves the shelf, a swap keeps the remaining days, and a void takes the
 * promise back with the receipt.
 *
 * So this file pins the arithmetic (`endDateFor`, `statusOf`, `daysRemaining`,
 * `swapPlan`) and then the write path on a real (fake) IndexedDB: a sale issues
 * the record, a duplicate IMEI is refused, a repaired claim is appended, a
 * replaced claim moves stock and links both IMEIs, and voiding the sale voids the
 * promise.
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

const DAY = 86_400_000;
const IMEI_ONE = "356789012345672";
const IMEI_TWO = "356789012345680";

test("warranty: an IMEI has a shape, a serial has a spelling", async () => {
  const { normaliseSerial, isValidSerial, isValidImei, endDateFor, daysRemaining, statusOf, coverageLabel } =
    await import("../lib/warranty/policy.ts");

  assert.equal(normaliseSerial(" 3567 8901-2345 672 "), IMEI_ONE);
  assert.ok(isValidImei(IMEI_ONE), "15 digits with a Luhn check digit");
  assert.equal(isValidImei("356789012345673"), false, "a mistyped last digit is refused");
  assert.equal(isValidImei("12345"), false);
  assert.ok(isValidSerial("SN-ABC-12345"), "a manufacturer serial is allowed too");
  assert.equal(isValidSerial("12345"), false, "too short to be an identity");

  const start = "2026-01-01T09:00:00.000Z";
  assert.equal(endDateFor(start, 365), "2027-01-01T09:00:00.000Z");
  assert.equal(
    daysRemaining({ status: "ACTIVE", end_date: "2026-01-31T09:00:00.000Z" }, start),
    30,
  );

  const record = { status: "ACTIVE" as const, end_date: "2027-01-01T09:00:00.000Z" };
  assert.equal(statusOf(record, "2026-06-01T00:00:00.000Z"), "ACTIVE");
  assert.equal(statusOf(record, "2027-01-02T00:00:00.000Z"), "EXPIRED");
  assert.equal(
    coverageLabel({ status: "ACTIVE", end_date: "2026-01-31T09:00:00.000Z" }, start),
    "30 days left",
  );
  assert.equal(
    coverageLabel({ status: "VOIDED", end_date: "2027-01-01T09:00:00.000Z" }, start),
    "Voided with the sale",
  );
});

test("warranty: a swap carries the days left onto the new serial", async () => {
  const { swapPlan, claimEntry } = await import("../lib/warranty/policy.ts");

  const record = {
    id: "wre_1",
    serial_imei: IMEI_ONE,
    policy_id: "wpol_1",
    policy_name: "1 year",
    start_date: "2026-01-01T09:00:00.000Z",
    end_date: "2027-01-01T09:00:00.000Z",
    status: "ACTIVE" as const,
    claim_history: [],
    product_id: "prd_1",
    product_name: "Tecno Camon",
    business_id: "biz",
    branch_id: "br",
    sale_id: "sale_1",
    receipt_no: "R-1",
    customer_id: null,
    customer_name: null,
    customer_phone: null,
    replaced_by_imei: null,
    replacement_of_imei: null,
    defective_product_id: null,
    voided_at: null,
    sync_status: "pending" as const,
    version: 1,
    created_at: "2026-01-01T09:00:00.000Z",
    updated_at: "2026-01-01T09:00:00.000Z",
    deleted_at: null,
    last_device_id: null,
  };

  const entry = claimEntry({
    id: "wcl_1",
    date: "2026-03-01T10:00:00.000Z",
    draft: { issue_reported: "Dead screen", resolution: "REPLACED", replacement_imei: IMEI_TWO },
    staffId: "u1",
    staffName: "Amina",
    approvedByName: "Owner",
  });
  const plan = swapPlan({
    record,
    replacementImei: IMEI_TWO,
    entry,
    newRecordId: "wre_2",
    nowIso: "2026-03-01T10:00:00.000Z",
  });

  assert.equal(plan.oldRecord.status, "CLAIMED", "the spec's status for a replaced unit");
  assert.equal(plan.oldRecord.replaced_by_imei, IMEI_TWO);
  assert.equal(plan.newRecord.serial_imei, IMEI_TWO);
  assert.equal(plan.newRecord.replacement_of_imei, IMEI_ONE);
  assert.equal(plan.newRecord.start_date, "2026-03-01T10:00:00.000Z", "the new promise starts at the swap");
  assert.equal(plan.newRecord.end_date, record.end_date, "and ends when the old one did — days are not reset");
  assert.equal(plan.newRecord.status, "ACTIVE");
  assert.equal(plan.newRecord.claim_history.length, 0, "the new serial starts with a clean history");
  assert.equal(plan.oldRecord.claim_history.length, 1);
});

test("warranty: a sale issues one record per serial, and a void takes it back", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { completeSale, voidSale, PosError } = await import("../lib/db/pos.ts");
  const { savePolicy, warrantyBySerial, logClaim, WarrantyError } = await import("../lib/db/warranty.ts");

  const signup = {
    profile: {
      name: "Kikuubo Phones",
      ownerName: "Ssemakula Daniel",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "📱",
      logoUrl: null,
    },
    branch: { name: "Kikuubo counter" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "electronics",
      enabledFeatures: ["warranty_records", "trade_ins"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_warranty",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();
  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Ssemakula Daniel" },
    role: "owner" as const,
  };

  const policy = await savePolicy({
    ctx,
    draft: { name: "12 months", duration_days: 365, coverage_terms: "Screen and battery", is_active: true },
  });

  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Tecno Camon 20",
      sku: "TEC-C20",
      category_id: null,
      supplier_id: null,
      unit: "pcs" as const,
      base_unit: "pcs" as const,
      reorder_level: 2,
      expiry_tracked: false,
      tax_rate: 0,
      vat_class: "standard" as const,
      warranty_policy_id: policy.id,
    },
    units: [
      {
        id: null as never,
        unit_name: "Piece",
        base_unit_multiplier: 1,
        retail_price: 900_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 3, multiplier: 1, totalCost: 3 * 700_000, expiryDate: null, batchNumber: null },
  });
  const phone = await db.products.get(saved.productId);
  const unit = await db.product_units
    .where("product_id")
    .equals(saved.productId)
    .filter((row) => row.is_default_sale_unit)
    .first();
  assert.ok(phone && unit);

  // A policy line without its IMEI is refused before anything is written.
  await assert.rejects(
    () => completeSale({ ctx, lines: [{ product: phone, quantity: 1, unit }], tenders: [{ method: "cash", amount: 900_000 }] }),
    (error: unknown) => error instanceof PosError && /serial/i.test(error.message),
  );
  assert.equal(await db.warranty_records.count(), 0);

  const sale = await completeSale({
    ctx,
    lines: [{ product: phone, quantity: 1, unit, serials: [IMEI_ONE] }],
    tenders: [{ method: "cash", amount: 900_000 }],
    customer: { name: "Nabirye Sarah", phone: "0772345678" },
  });
  assert.equal(sale.warranties.length, 1);

  const issued = await warrantyBySerial({ businessId, serial: IMEI_ONE });
  assert.ok(issued);
  assert.equal(issued.record.status, "ACTIVE");
  assert.equal(issued.record.receipt_no, sale.sale.receipt_no, "the promise names the receipt");
  assert.equal(issued.record.customer_name, "Nabirye Sarah");
  assert.equal(issued.daysLeft, 365);
  const item = await db.sale_items.where("sale_id").equals(sale.sale.id).first();
  assert.equal(item?.serial_no, IMEI_ONE, "the receipt line names the IMEI");

  // The same IMEI cannot be on two live promises.
  await assert.rejects(
    () =>
      completeSale({
        ctx,
        lines: [{ product: phone, quantity: 1, unit, serials: [IMEI_ONE] }],
        tenders: [{ method: "cash", amount: 900_000 }],
      }),
    (error: unknown) => error instanceof PosError && /already/i.test(error.message),
  );

  // A repaired claim is an append, not an overwrite — and the promise is still
  // running, so the status stays ACTIVE. `CLAIMED` is what a swap writes.
  const repaired = await logClaim({
    ctx,
    record: issued.record,
    draft: { issue_reported: "Charging port loose", resolution: "REPAIRED", replacement_imei: null },
  });
  assert.equal(repaired.record.status, "ACTIVE", "a repair does not cancel the remaining days");
  assert.equal(repaired.record.claim_history.length, 1);
  assert.equal(repaired.record.claim_history[0].resolution, "REPAIRED");
  assert.equal(repaired.replacement, null);

  // A replaced claim needs a different serial, and a manager's PIN.
  const approval = {
    permission: "stock.adjust" as const,
    approved_by: ownerRoleId,
    approved_by_name: "Ssemakula Daniel",
    session_id: null,
    at: new Date().toISOString(),
  };
  await assert.rejects(
    () =>
      logClaim({
        ctx,
        record: repaired.record,
        draft: { issue_reported: "Dead screen", resolution: "REPLACED", replacement_imei: IMEI_TWO },
      }),
    (error: unknown) => error instanceof WarrantyError && error.code === "permission",
  );

  const swapped = await logClaim({
    ctx,
    record: repaired.record,
    draft: { issue_reported: "Dead screen", resolution: "REPLACED", replacement_imei: IMEI_TWO },
    approval,
  });
  assert.ok(swapped.replacement, "the new promise exists");
  assert.equal(swapped.record.replaced_by_imei, IMEI_TWO);
  assert.equal(swapped.replacement.serial_imei, IMEI_TWO);
  assert.equal(swapped.replacement.replacement_of_imei, IMEI_ONE);
  assert.equal(swapped.replacement.end_date, issued.record.end_date, "days are carried, not restarted");
  assert.ok(swapped.defectiveProduct, "the faulty unit is stock again");
  assert.equal(swapped.defectiveProduct.condition, "defective");
  assert.equal(swapped.defectiveProduct.sell_price, 0, "a dead phone cannot be sold at a price");

  const shelf = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([branchId, phone.id])
    .first();
  assert.equal(shelf?.quantity, 1, "two went out: one sold, one swapped — one is left");

  // Voiding the sale withdraws the promise it printed — and the successor the
  // swap issued, because that successor is the same chain: the customer hands
  // the phone back and takes the money, so both promises go with it.
  const voided = await voidSale({ ctx, sale: sale.sale, reason: "Customer returned the phone" });
  assert.equal(voided.warrantiesVoided, 2);
  assert.equal(voided.tradeInsReleased, 0, "no device paid for this bill");
  const afterVoid = await db.warranty_records.get(issued.record.id);
  assert.equal(afterVoid?.status, "VOIDED");
  assert.ok(afterVoid?.voided_at);
  assert.equal(
    await db.warranty_records.filter((row) => row.sale_id === sale.sale.id && row.status === "VOIDED").count(),
    2,
    "the old promise and its successor both trace back to this receipt",
  );
});

test("warranty: a policy only the owner can write, and the usual three in one tap", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { listPolicies, savePolicy, addSuggestedPolicies, WarrantyError } = await import("../lib/db/warranty.ts");

  const signup = {
    profile: {
      name: "Wandegeya Mobiles",
      ownerName: "Kizito Moses",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "📱",
      logoUrl: null,
    },
    branch: { name: "Wandegeya" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    features: {
      categoryId: "electronics",
      enabledFeatures: ["warranty_records"] as import("../lib/features/registry.ts").FeatureKey[],
    },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_policies",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const owner = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: ownerRoleId, full_name: "Kizito Moses" },
    role: "owner" as const,
  };

  await assert.rejects(
    () =>
      savePolicy({
        ctx: { ...owner, role: "manager" },
        draft: { name: "6 months", duration_days: 180, coverage_terms: "Battery", is_active: true },
      }),
    (error: unknown) => error instanceof WarrantyError && error.code === "permission",
  );
  await assert.rejects(
    () =>
      savePolicy({
        ctx: owner,
        draft: { name: "x", duration_days: 0, coverage_terms: "", is_active: true },
      }),
    (error: unknown) => error instanceof WarrantyError && error.code === "invalid",
  );

  const suggested = await addSuggestedPolicies(owner);
  assert.ok(suggested.length >= 3, "an existing shop is not left with an empty select");
  const again = await addSuggestedPolicies(owner);
  assert.equal(again.length, 0, "a second tap does not duplicate the list");
  const list = await listPolicies(branchId);
  assert.equal(new Set(list.map((row) => row.name)).size, list.length);
});
