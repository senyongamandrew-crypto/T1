/**
 * The v5 → v7 IndexedDB upgrade, proven on a fake database.
 *
 * A phone in Kikuubo may be holding a v5 store: `product_batches` with
 * `quantity`/`cost_price`, no selling units, no base units. Opening the new app
 * must move those rows into `stock_batches` — with the base-unit names filled
 * in and nothing lost — instead of dropping the shop's batch history.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

// Dexie reads `indexedDB` when its module is evaluated, so the globals have to
// exist before anything from lib/db is imported.
(globalThis as unknown as { indexedDB: unknown }).indexedDB = indexedDB;
(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = IDBKeyRange;
(globalThis as unknown as { window: unknown }).window = globalThis;

test("a v5 shelf upgrades to stock_batches with its history intact", async () => {
  // Imported here, not at the top, so Dexie sees the fake IndexedDB globals.
  const { default: Dexie } = await import("dexie");
  const { HaxDatabase } = await import("../lib/db/index.ts");
  const { DB_NAME, STORES_V5 } = await import("../lib/db/schema.ts");

  // 1. A phone from before this migration: only the v5 tables exist.
  const legacy = new Dexie(DB_NAME);
  legacy.version(5).stores(STORES_V5);
  await legacy.open();
  await legacy.table("product_batches").put({
    id: "bat_legacy_1",
    business_id: "biz_1",
    branch_id: "br_1",
    product_id: "prd_posho",
    batch_no: "B-2041",
    quantity: 50_000,
    cost_price: 3.6,
    expiry_date: null,
    received_at: "2025-11-20",
    created_at: "2025-11-20T08:00:00.000Z",
  });
  legacy.close();

  // 2. The current app opens the same database.
  const db = new HaxDatabase();
  await db.open();

  const rows = await db.stock_batches.toArray();
  assert.equal(rows.length, 1, "the legacy batch survived the upgrade");

  const [batch] = rows;
  assert.equal(batch.batch_number, "B-2041", "batch_no became batch_number");
  assert.equal(batch.initial_base_qty, 50_000, "quantity became initial_base_qty");
  assert.equal(batch.remaining_base_qty, 50_000, "quantity became remaining_base_qty");
  assert.equal(batch.buying_cost_per_base_unit, 3.6, "cost_price became the per-base cost");
  assert.equal(batch.supplier_id, null);
  assert.equal(batch.sync_status, "synced");

  // 3. The old store is gone, and the new tables exist and are writable.
  assert.equal(
    db.tables.some((t) => t.name === "product_batches"),
    false,
    "product_batches is dropped after the copy",
  );
  await db.product_units.put({
    id: "pu_1",
    business_id: "biz_1",
    branch_id: null,
    product_id: "prd_posho",
    unit_name: "Quarter Kg (250g)",
    unit_name_lg: null,
    base_unit_multiplier: 250,
    retail_price: 1_000,
    wholesale_price: null,
    wholesale_min_qty: null,
    barcode: null,
    is_default_sale_unit: false,
    sort_order: 1,
    is_active: true,
    sync_status: "pending",
    version: 1,
    created_at: "2025-12-01T00:00:00.000Z",
    updated_at: "2025-12-01T00:00:00.000Z",
    deleted_at: null,
    last_device_id: null,
  });
  const units = await db.product_units.where("product_id").equals("prd_posho").toArray();
  assert.equal(units.length, 1);
  assert.equal(units[0].base_unit_multiplier, 250);

  await db.close();
  await Dexie.delete(DB_NAME);
});
