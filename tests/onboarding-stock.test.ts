/**
 * Onboarding must explain its own stock.
 *
 * The bug this pins, reported from a phone on the deployed app: a shop finished
 * "Set up your business", added three items to the cart, and got
 *
 *     Could not complete the sale
 *     No batch explains 1 base units leaving the shelf.
 *
 * The cause was not the till. `createBusiness` wrote a shelf level for every
 * starter item and a movement for each — but never a `stock_batches` row, and the
 * movement's `batch_id` pointed at an array that was always empty. So every
 * product in a freshly onboarded shop had stock with nothing to explain it, and
 * the batch planner refused the first sale. A brand-new shop could not sell
 * anything.
 *
 * Two things are checked here, and they fail for different reasons:
 *
 *   1. onboarding writes the opening batch, and names it on the movement;
 *   2. the batch ledger reconciles with the shelf, item by item.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

// Dexie reads `indexedDB` when its module is evaluated, so the globals have to
// exist before anything from lib/db is imported.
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

const PRESETS = { expiry: false, batches: true, variants: false, bulk_to_unit: true };

function signUp() {
  return {
    profile: {
      name: "Nakawa Provisions",
      ownerName: "Namuli Patricia",
      category: "retail" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "🏪",
      logoUrl: null,
    },
    branch: { name: "Main Branch" },
    locale: "en" as const,
    collection: null,
    presets: PRESETS,
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_test",
  };
}

test("a starter catalogue arrives with an opening batch behind every shelf", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");

  const result = await createBusiness(signUp());
  const db = getDb();

  const levels = await db.stock_levels.where("business_id").equals(result.businessId).toArray();
  const batches = await db.stock_batches.where("business_id").equals(result.businessId).toArray();
  const movements = await db.stock_movements.where("business_id").equals(result.businessId).toArray();

  assert.ok(levels.length > 0, "the starter catalogue has stock on the shelf — otherwise this test proves nothing");
  assert.ok(batches.length > 0, "onboarding wrote no batches at all, which is the bug");

  for (const level of levels) {
    const explained = batches
      .filter((b) => b.product_id === level.product_id && b.branch_id === level.branch_id)
      .reduce((sum, b) => sum + b.remaining_base_qty, 0);
    assert.equal(
      explained,
      level.quantity,
      `${level.product_id}: shelf says ${level.quantity}, batches account for ${explained}`,
    );
    assert.ok(level.quantity > 0, "every starter row in this catalogue opens with stock");
  }

  // The movement that put the stock there names the batch that holds it, so the
  // audit trail reads as a chain rather than a coincidence.
  const opening = movements.filter((m) => m.movement_type === "opening_balance");
  assert.equal(opening.length, levels.length, "one opening movement per stocked item");
  for (const movement of opening) {
    assert.ok(movement.batch_id, `${movement.product_id}: opening movement names no batch`);
    const batch = batches.find((b) => b.id === movement.batch_id);
    assert.ok(batch, `${movement.product_id}: movement points at a batch that does not exist`);
    assert.equal(batch.product_id, movement.product_id);
  }

  // And the batch says where it came from, so an auditor does not read it as a
  // delivery that never arrived.
  for (const batch of batches) {
    assert.equal(batch.batch_number, "OPENING");
    assert.match(batch.note ?? "", /Starter catalogue/);
    assert.equal(batch.remaining_base_qty, batch.initial_base_qty, "nothing sold yet");
  }
});

test("the first sale in a brand-new shop goes through, and the batch pays for it", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { completeSale } = await import("../lib/db/pos.ts");

  const { businessId, branchId, ownerRoleId } = await createBusiness(signUp());
  const db = getDb();

  const level = await db.stock_levels.where("business_id").equals(businessId).first();
  assert.ok(level, "the starter catalogue left nothing on the shelf");
  const product = await db.products.get(level.product_id);
  assert.ok(product);

  const unit = await db.product_units
    .where("product_id")
    .equals(product.id)
    .filter((u) => u.is_default_sale_unit)
    .first();
  const perPack = unit?.base_unit_multiplier ?? 1;

  // One pack off the shelf, paid in cash — the exact motion that used to fail
  // with "No batch explains 1 base units leaving the shelf".
  const sold = await completeSale({
    ctx: { business_id: businessId, branch_id: branchId, staff: { id: ownerRoleId, full_name: "Namuli Patricia" }, role: "owner" },
    lines: [{ product, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: product.sell_price }],
  });

  assert.equal(sold.sale.status, "completed");
  assert.ok(sold.total > 0);

  const after = await db.stock_levels.get(level.id);
  assert.equal(after!.quantity, level.quantity - perPack, "the shelf lost exactly one pack");

  const batches = await db.stock_batches.where("business_id").equals(businessId).toArray();
  const explained = batches
    .filter((b) => b.product_id === product.id)
    .reduce((sum, b) => sum + b.remaining_base_qty, 0);
  assert.equal(explained, after!.quantity, "the batch ledger still explains the shelf after the sale");

  const out = await db.stock_movements
    .where("business_id")
    .equals(businessId)
    .filter((m) => m.movement_type === "sale_out")
    .toArray();
  assert.equal(out.length, 1, "one movement for the one line sold");
  assert.equal(out[0].quantity, -perPack);
  assert.ok(out[0].quantity_after >= 0, "a sale never leaves a negative shelf");
});
