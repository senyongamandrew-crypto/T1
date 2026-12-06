/**
 * Headless smoke test of the offline layer: seeds a real IndexedDB (fake)
 * and runs every query shape the UI uses. Catches missing Dexie indexes,
 * bad store definitions and broken sync logic without a browser.
 */
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

// Minimal browser surface for the client modules.
(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
};
(globalThis as any).crypto ??= { randomUUID: () => "00000000-0000-4000-8000-000000000000" };

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { drainQueue, enqueue } = await import("../lib/db/sync");

  const t0 = Date.now();
  await seedDatabase(true);
  console.log(`seeded in ${Date.now() - t0}ms`);

  const db = getDb();
  const counts: Record<string, number> = {};
  for (const t of db.tables) counts[t.name] = await t.count();
  console.log(counts);

  // Query shapes used by the hooks/components
  const branch = "br_kikuubo";
  const sales = await db.sales.where("branch_id").equals(branch).toArray();
  const ids = sales.slice(0, 5).map((s) => s.id);
  const items = await db.sale_items.where("sale_id").anyOf(ids).toArray();
  const pays = await db.payments.where("sale_id").anyOf(ids).toArray();
  const levels = await db.stock_levels.where("branch_id").equals(branch).toArray();
  const products = await db.products.where("business_id").equals("biz_kampala_central").toArray();
  const queue = await db.outbox.where("status").equals("pending").sortBy("created_at");
  const ledger = await db.customers_credit_ledger.toArray();
  const recent = await db.sales.orderBy("sale_at").reverse().limit(6).toArray();
  const compound = await db.sales.where("[branch_id+sale_at]").between([branch, ""], [branch, "\uffff"]).count();

  console.log({
    sales: sales.length, items: items.length, payments: pays.length,
    levels: levels.length, products: products.length, queue: queue.length,
    ledger: ledger.length, recent: recent.length, compound,
  });

  // Sync queue: enqueue + drain
  await enqueue({
    business_id: "biz_kampala_central", entity: "sales",
    entity_id: sales[0].id, op: "upsert", payload: { total: sales[0].total },
  });
  const before = await db.outbox.where("status").equals("pending").count();
  const summary = await drainQueue();
  const after = await db.outbox.where("status").equals("pending").count();
  const conflicts = await db.outbox.where("status").equals("conflict").count();
  console.log("sync:", { before, summary, after, conflicts });

  const row = await db.sales.get(sales[0].id);
  console.log("first sale sync_status after drain:", row?.sync_status);

  const fails: string[] = [];
  if (sales.length === 0) fails.push("no sales seeded");
  if (levels.length !== products.length) fails.push("stock levels missing for some products");
  if (after !== 0) fails.push("queue did not drain");
  if (conflicts < 1) fails.push("seeded conflict was not preserved");
  if (compound !== sales.length) fails.push("compound index mismatch");
  if (fails.length) { console.error("FAILED:", fails); process.exit(1); }
  console.log("\n✅ offline layer + sync queue OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
