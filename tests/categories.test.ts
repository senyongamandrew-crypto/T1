/**
 * The category registry and the two shapes it unlocked, pinned.
 *
 * Four layers, because they fail for different reasons:
 *
 *   1. **Resolution** — essentials cannot be switched off, add-ons only apply
 *      where the category offers them, junk from a stale settings blob is
 *      dropped, and the four legacy presets stay derived from the module list.
 *   2. **Storage** — a v8 phone upgrades to v9 with every row intact and two new
 *      (empty) stores. Additive means additive.
 *   3. **Tickets** — a real ticket on a real (fake) IndexedDB: numbered per
 *      branch, advanced forward only, cancelled not deleted, audited and queued.
 *   4. **Float** — the hand-over arithmetic, and the two refusals that stop a
 *      shift from being a fiction (two open shifts, closing twice).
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

test("modules resolve from the category, never from a stale settings blob", async () => {
  const { resolveModules, presetsFromModules, presetsFor, moduleChoices } = await import("../lib/categories/registry.ts");
  const { sanitiseModules } = await import("../lib/categories/modules.ts");

  // Essentials survive an add-ons list that leaves them out.
  assert.deepEqual(resolveModules("pharmacy", { addons: [] }), ["expiry", "batches"]);
  // …and an add-on the category does not offer is ignored rather than applied.
  assert.deepEqual(resolveModules("retail", { addons: ["grading"] }), []);
  // An add-on it does offer is kept.
  assert.ok(resolveModules("boutique", { addons: ["grading"] }).includes("grading"));
  // Junk degrades to fewer panels, never to a crash.
  assert.deepEqual(resolveModules("salon", { addons: "nonsense" }), ["service_tickets"]);
  assert.deepEqual(sanitiseModules([null, 3, "teleport", "grading", "grading"]), ["grading"]);
  // An unknown category is a retail shop.
  assert.deepEqual(resolveModules("astrology", {}), []);

  // The legacy four booleans are the module list, not a second opinion.
  assert.deepEqual(presetsFromModules(resolveModules("pharmacy", {})), {
    expiry: true,
    batches: true,
    variants: false,
    bulk_to_unit: false,
  });
  assert.equal(presetsFor("retail", {}).expiry, false);
  // Onboarding's confirmed answer still wins where it exists.
  assert.equal(presetsFor("retail", { presets: { expiry: true } }).expiry, true);

  // The settings list leads with what the shape cannot live without.
  const choices = moduleChoices("workshop", {});
  assert.equal(choices[0].id, "service_tickets");
  assert.equal(choices[0].essential, true);
});

test("a v8 phone upgrades to the current schema keeping every row, and gains the new stores", async () => {
  const { default: Dexie } = await import("dexie");
  const { HaxDatabase } = await import("../lib/db/index.ts");
  const { DB_NAME, STORES_V8, SCHEMA_VERSION } = await import("../lib/db/schema.ts");

  // 1. Yesterday's app: v8, with a shop's worth of rows in it.
  const v8 = new Dexie(DB_NAME);
  v8.version(8).stores(STORES_V8);
  await v8.open();
  await v8.table("businesses").put({ id: "biz_1", name: "Nakawa Provisions", category: "retail", settings: {} });
  await v8.table("products").put({ id: "prd_1", business_id: "biz_1", name: "Sugar 1kg", track_stock: true });
  await v8.table("sales").put({ id: "sale_1", business_id: "biz_1", receipt_no: "0001" });
  v8.close();

  // 2. Today's app opens the same database.
  const db = new HaxDatabase();
  await db.open();

  assert.equal(db.verno, SCHEMA_VERSION);
  assert.ok(SCHEMA_VERSION >= 9, `bench stores arrived at v9, now v${SCHEMA_VERSION}`);
  assert.equal(await db.businesses.count(), 1, "the business survived");
  assert.equal(await db.products.count(), 1, "the catalogue survived");
  assert.equal(await db.sales.count(), 1, "the sales history survived");
  assert.equal(await db.service_tickets.count(), 0, "the bench starts empty");
  assert.equal(await db.float_shifts.count(), 0, "the float starts empty");

  // 3. And the new stores are writable without touching the old ones.
  await db.service_tickets.add({
    id: "tkt_1",
    business_id: "biz_1",
    branch_id: "br_1",
    ticket_no: "T-0001",
    customer_name: "Aisha N.",
    customer_phone: null,
    service_name: "Knotless braids",
    description: null,
    item_description: null,
    assigned_to: null,
    stage: "queued",
    estimated_total: 45_000,
    deposit_paid: 10_000,
    due_at: null,
    opened_at: new Date().toISOString(),
    closed_at: null,
    opened_by: "usr_1",
    opened_by_name: "Nakato",
    note: null,
    sync_status: "pending",
    version: 1,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    deleted_at: null,
    last_device_id: null,
  });
  assert.equal(await db.service_tickets.count(), 1);
  assert.equal(await db.products.count(), 1, "an unrelated store was not disturbed");

  // Closed, not deleted: the later tests use the same database through the
  // app's singleton, and deleting it would pull the floor out from under them.
  db.close();
});

test("tickets are numbered per branch, advance forward only, and are never deleted", async () => {
  const { createTicket, advanceTicket, openTickets, closedTickets, ServiceError } = await import("../lib/db/services.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const db = getDb();

  const ctx = {
    business_id: "biz_1",
    branch_id: "br_salon",
    staff: { id: "usr_1", full_name: "Nakato Aisha" },
    role: "owner" as const,
  };
  const actor = {
    id: "usr_1",
    business_id: "biz_1",
    user_id: "usr_1",
    role: "owner" as const,
  } as never;

  const first = await createTicket({
    ctx,
    draft: { customer_name: "Aisha N.", service_name: "Knotless braids", estimated_total: 45_000, deposit_paid: 10_000 },
  });
  const second = await createTicket({
    ctx,
    draft: { customer_name: "Brian K.", service_name: "Screen replacement", item_description: "Tecno Spark 8", estimated_total: 120_000 },
  });

  assert.equal(first.ticket_no, "T-0001");
  assert.equal(second.ticket_no, "T-0002");
  assert.equal(first.stage, "queued");
  assert.equal(first.deposit_paid, 10_000);

  // Validation is specific, not "invalid input".
  await assert.rejects(
    () => createTicket({ ctx, draft: { customer_name: "A", service_name: "Braids", estimated_total: 1_000 } }),
    (err: unknown) => err instanceof ServiceError && err.message === "ticket.error.name",
  );
  await assert.rejects(
    () =>
      createTicket({
        ctx,
        draft: { customer_name: "Aisha", customer_phone: "12345", service_name: "Braids", estimated_total: 1_000 },
      }),
    (err: unknown) => err instanceof ServiceError && err.message === "ticket.error.phone",
  );

  // A deposit bigger than the estimate is a typo, and it is refused here rather
  // than by Postgres hours later on sync.
  await assert.rejects(
    () =>
      createTicket({
        ctx,
        draft: { customer_name: "Aisha", service_name: "Braids", estimated_total: 10_000, deposit_paid: 15_000 },
      }),
    (err: unknown) => err instanceof ServiceError && err.message === "ticket.error.deposit",
  );

  const moved = await advanceTicket({ ctx, ticket: first, stage: "in_progress", actor });
  assert.equal(moved.stage, "in_progress");
  assert.equal(moved.version, first.version + 1, "the sync version moved with the change");

  const waiting = await advanceTicket({ ctx, ticket: moved, stage: "waiting_parts", actor });
  const cancelled = await advanceTicket({ ctx, ticket: waiting, stage: "cancelled", actor });
  assert.ok(cancelled.closed_at, "cancelling stamps a closing time");

  // A finished ticket cannot walk backwards: that is a refund question, and
  // refunds belong to the till where the money is.
  await assert.rejects(
    () => advanceTicket({ ctx, ticket: cancelled, stage: "ready", actor }),
    (err: unknown) => err instanceof ServiceError && err.message === "ticket.error.closed",
  );

  // The bench holds the open job; the drawer holds the cancelled one.
  const open = await openTickets("br_salon");
  const closed = await closedTickets("br_salon");
  assert.deepEqual(open.map((t) => t.ticket_no), ["T-0002"]);
  assert.deepEqual(closed.map((t) => t.ticket_no), ["T-0001"]);
  assert.equal(await db.service_tickets.where("branch_id").equals("br_salon").count(), 2, "nothing was deleted");

  // Every write left a trail: the audit row and the outbox op.
  const audits = await db.audit_logs.where("table_name").equals("service_tickets").toArray();
  assert.equal(audits.length, 5, "create ×2, advance ×3");
  const queued = await db.outbox.where("entity").equals("service_tickets").count();
  assert.ok(queued >= 5, `queued for sync: ${queued}`);
});

test("the float balances or it does not, and never opens twice", async () => {
  const { floatMath } = await import("../lib/float.ts");
  const { openFloatShift, openShift, closeFloatShift, FloatError } = await import("../lib/db/float.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const db = getDb();

  // Opening 100k, 8k commission, 20k sent to the owner → 88k should be in hand.
  assert.deepEqual(floatMath({ opening_float: 100_000, commissions: 8_000, withdrawals: 20_000, counted: 88_000 }), {
    expected: 88_000,
    variance: 0,
    balanced: true,
  });
  assert.equal(floatMath({ opening_float: 100_000, commissions: 0, withdrawals: 0, counted: 97_500 }).variance, -2_500);

  const ctx = {
    business_id: "biz_2",
    branch_id: "br_2",
    staff: { id: "usr_2", full_name: "Wasswa" },
    role: "cashier" as const,
  };

  const shift = await openFloatShift({ ctx, opening_float: 100_000 });
  assert.equal(shift.status, "open");
  assert.equal((await openShift("br_2"))?.id, shift.id);

  // Two open shifts on one branch would make the hand-over meaningless.
  await assert.rejects(
    () => openFloatShift({ ctx, opening_float: 50_000 }),
    (err: unknown) => err instanceof FloatError && err.message === "float.error.open",
  );

  const closed = await closeFloatShift({ ctx, shift, counted: 97_500 });
  assert.equal(closed.status, "closed");
  assert.equal(closed.variance, -2_500, "a short shift is recorded, not rounded away");

  await assert.rejects(
    () => closeFloatShift({ ctx, shift: closed, counted: 1 }),
    (err: unknown) => err instanceof FloatError && err.message === "float.error.closed",
  );

  const audits = await db.audit_logs.where("table_name").equals("float_shifts").toArray();
  assert.equal(audits.length, 2, "opened, then closed");
  // Rows come back in key order, not write order, so find the closure by what it
  // says rather than by position.
  const closures = audits.filter((row) => /Float closed/.test(row.entity_label ?? ""));
  assert.equal(closures.length, 1);
  assert.match(closures[0].entity_label ?? "", /variance UGX -2,500/);
});

test("a salon sells work with no shelf, and a new service is creatable", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { saveProduct } = await import("../lib/db/catalog.ts");
  const { completeSale } = await import("../lib/db/pos.ts");
  const { getDb } = await import("../lib/db/index.ts");

  const signup = {
    profile: {
      name: "Nakato Beauty Bench",
      ownerName: "Nakato Aisha",
      category: "salon" as const,
      district: "Kampala",
      phone: "0771234567",
      tin: null,
      logoEmoji: "💇",
      logoUrl: null,
    },
    branch: { name: "Main chair" },
    locale: "en" as const,
    collection: null,
    presets: { expiry: false, batches: false, variants: false, bulk_to_unit: false },
    stock: { mode: "catalog" as const },
    staff: [],
    deviceId: "dev_salon",
  };
  const { businessId, branchId, ownerRoleId } = await createBusiness(signup);
  const db = getDb();

  // The seeded braids are work: a price, no shelf, no batch.
  const products = await db.products.where("business_id").equals(businessId).toArray();
  const services = products.filter((p) => !p.track_stock);
  assert.ok(services.length > 0, "the salon catalogue should carry at least one service");
  for (const service of services) {
    const levels = await db.stock_levels.where("product_id").equals(service.id).count();
    assert.equal(levels, 0, `${service.name} opened a shelf it should not have`);
  }

  // …and the owner can add another one from the product sheet, with the opening
  // count ignored even if the form sends it.
  const ctx = { business_id: businessId, branch_id: branchId, staff: { id: ownerRoleId, full_name: "Nakato Aisha" }, role: "owner" as const };
  const saved = await saveProduct({
    ctx,
    productId: null,
    draft: {
      name: "Gel manicure",
      sku: "SVC-MANI",
      category_id: null,
      supplier_id: null,
      unit: "pcs",
      base_unit: "pcs",
      track_stock: false,
      reorder_level: 5,
      expiry_tracked: false,
      tax_rate: 18,
      vat_class: "standard",
    },
    units: [
      {
        id: null as never,
        unit_name: "set",
        base_unit_multiplier: 1,
        retail_price: 25_000,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        is_default_sale_unit: true,
      } as never,
    ],
    opening: { quantity: 4, multiplier: 1, totalCost: 0, expiryDate: null, batchNumber: null },
  });

  const manicure = await db.products.get(saved.productId);
  assert.ok(manicure);
  assert.equal(manicure.track_stock, false, "a service must not track stock");
  assert.equal(manicure.reorder_level, 0, "a reorder level on work is a false warning");
  assert.equal(await db.stock_levels.where("product_id").equals(manicure.id).count(), 0);
  assert.equal(await db.stock_batches.where("product_id").equals(manicure.id).count(), 0);

  // The till rings it up at zero on hand, and no movement is written.
  const movementsBefore = await db.stock_movements.where("business_id").equals(businessId).count();
  const unit = await db.product_units
    .where("product_id")
    .equals(manicure.id)
    .filter((u) => u.is_default_sale_unit)
    .first();
  const sold = await completeSale({
    ctx,
    lines: [{ product: manicure, quantity: 1, unit }],
    tenders: [{ method: "cash", amount: 25_000 }],
  });
  assert.equal(sold.sale.status, "completed");
  assert.equal(sold.total, 25_000);
  assert.equal(
    await db.stock_movements.where("business_id").equals(businessId).count(),
    movementsBefore,
    "selling work must not move stock",
  );
});
