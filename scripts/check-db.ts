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
  // A conflict now also queues a report to the platform (system_health_logs), so
  // "drained" means every merchant op landed — the health report is allowed to be
  // the one thing still waiting, and it must exist.
  const pendingRows = await db.outbox.where("status").equals("pending").toArray();
  // Ordered replay means a conflict legitimately holds back the rest of its
  // entity: the server refused a parent row, so pushing its children would
  // create dangling records. "Drained" therefore means "nothing is waiting that
  // could have gone" — every remaining merchant op must belong to an entity the
  // queue is deliberately holding.
  const stuckEntities = new Set(
    (await db.outbox.where("status").anyOf("conflict", "failed").toArray()).map((op) => op.entity),
  );
  const heldBehindStuck = pendingRows.filter(
    (op) => op.entity !== "system_health_logs" && stuckEntities.has(op.entity),
  );
  const after = pendingRows.filter(
    (op) => op.entity !== "system_health_logs" && !stuckEntities.has(op.entity),
  ).length;
  const healthQueued = pendingRows.some((op) => op.entity === "system_health_logs");
  const conflicts = await db.outbox.where("status").equals("conflict").count();
  console.log("sync:", { before, summary, after, held: heldBehindStuck.length, conflicts });

  const row = await db.sales.get(sales[0].id);
  console.log("first sale sync_status after drain:", row?.sync_status);

  const fails: string[] = [];
  if (sales.length === 0) fails.push("no sales seeded");
  if (levels.length !== products.length) fails.push("stock levels missing for some products");
  if (after !== 0) fails.push("queue did not drain");
  if (heldBehindStuck.length > 0 && conflicts === 0) fails.push("ops were held with no conflict to justify it");
  if (!healthQueued) fails.push("a conflict did not leave a health report");
  if (conflicts < 1) fails.push("seeded conflict was not preserved");
  if (compound !== sales.length) fails.push("compound index mismatch");

  /* Device revocation — a lost phone must stop being trusted, and the record
     of who removed it has to survive. */
  const { revokeDevice } = await import("../lib/db/settings");
  const business = (await db.businesses.toArray())[0];
  const owner = (await db.users_roles.where("business_id").equals(business.id).toArray()).find(
    (u) => u.role === "owner",
  )!;
  const devices = await db.devices.where("business_id").equals(business.id).toArray();
  const spare = devices.find((d) => d.id !== "dev_techo_kkb");
  if (!spare) fails.push("no second device to revoke");
  if (spare) {
    const auditsBefore = await db.audit_logs.count();
    const gone = await revokeDevice({
      business,
      deviceId: spare.id,
      currentDeviceId: "dev_techo_kkb",
      actor: owner,
    });
    if (!gone || (await db.devices.get(spare.id))) fails.push("revoked device still exists");
    if ((await db.audit_logs.count()) !== auditsBefore + 1) fails.push("device revocation wrote no audit row");
    const op = (await db.outbox.toArray()).find((o) => o.entity === "devices" && o.op === "delete");
    if (!op) fails.push("device revocation did not queue a delete");

    const current = await revokeDevice({
      business,
      deviceId: "dev_techo_kkb",
      currentDeviceId: "dev_techo_kkb",
      actor: owner,
    });
    if (current !== null || !(await db.devices.get("dev_techo_kkb")))
      fails.push("the phone in hand can revoke itself");
  }
  /* Conflict resolution — the drawer offers "push again" and "discard", so the
     two functions behind those buttons must actually settle the row. */
  const { retryOp, discardConflict } = await import("../lib/db/sync");
  const conflict = (await db.outbox.toArray()).find((o) => o.status === "conflict");
  if (!conflict) fails.push("no conflicted op to resolve");
  if (conflict) {
    await retryOp(conflict.id);
    if ((await db.outbox.get(conflict.id))?.status !== "pending") fails.push("retry did not requeue the op");
    await db.outbox.update(conflict.id, { status: "conflict" });
    await discardConflict(conflict.id);
    if (await db.outbox.get(conflict.id)) fails.push("discard left the op in the queue");
    const entityTable = (db as unknown as Record<string, { get: (k: string) => Promise<any> }>)[conflict.entity];
    const row = entityTable ? await entityTable.get(conflict.entity_id) : null;
    if (row && row.sync_status === "conflict") fails.push("discard left the row flagged conflict");
  }

  if (fails.length) { console.error("FAILED:", fails); process.exit(1); }
  console.log("\n✅ offline layer + sync queue OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
