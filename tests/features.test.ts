/**
 * The feature switchboard, pinned — including the rule that matters at 3am:
 * switching a feature off must not take a shop's data with it.
 *
 * Four layers:
 *
 *   1. **Presets** — a category's recommendation is the starting selection, and
 *      an unknown category still lands on a working shop.
 *   2. **The gate** — `useFeature()`'s rule, tested as the function it is: on AND
 *      entitled, and omitted entitlement means "no gate".
 *   3. **Migration** — a shop with a category and no config is seeded from the
 *      preset; a shop whose owner emptied the list stays empty; a trade change
 *      re-seeds; the plan's allow-list survives all three.
 *   4. **The writer** — on a real (fake) IndexedDB: seeded once, written only
 *      when something changed, and never a delete. Stock, batches, tickets and
 *      sales are counted before and after every toggle.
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

import {
  applyCategoryPreset,
  isEntitled,
  isFeatureEnabled,
  migrateFeatureConfig,
  setFeature,
  toggleFeature,
  withCategory,
  type ShopFeatureConfig,
} from "../lib/features/config.ts";
import { CATEGORY_PRESETS, FEATURE_KEYS } from "../lib/features/registry.ts";
import type { Business, UserRoleRecord } from "../types/domain.ts";

const CONFIG: ShopFeatureConfig = {
  categoryId: "retail",
  enabledFeatures: ["barcode_scanning", "multi_pack_units"],
  updatedAt: "2026-11-01T08:00:00.000Z",
};

/* ------------------------------------------------------------- 1. presets */

test("a preset is the starting selection for its trade, and a copy of it", () => {
  // Registry order — the same order a stored config is normalised into.
  assert.deepEqual(applyCategoryPreset("pharmacy"), [
    "barcode_scanning",
    "multi_pack_units",
    "expiry_tracking",
  ]);
  // A bay is a ticket, the car is identified by its plate, the attendant is paid
  // on the work, and the bay board is what the gate watches — registry order.
  assert.deepEqual(applyCategoryPreset("carwash_garage"), [
    "vehicle_compatibility",
    "commission_tracking",
    "service_tickets",
    "service_bays",
  ]);

  // Every one of the 21 trades starts with something; nobody gets an empty till.
  for (const preset of CATEGORY_PRESETS) {
    assert.ok(applyCategoryPreset(preset.id).length > 0, `${preset.id} starts empty`);
  }

  // The caller gets a copy: editing the returned array cannot rewrite the registry.
  const pharmacy = applyCategoryPreset("pharmacy");
  pharmacy.push("table_tabs");
  assert.deepEqual(applyCategoryPreset("pharmacy"), [
    "barcode_scanning",
    "multi_pack_units",
    "expiry_tracking",
  ]);

  // A category nobody has heard of is still a working shop.
  assert.deepEqual(applyCategoryPreset("astrology"), applyCategoryPreset("hybrid"));
});

/* ---------------------------------------------------------------- 2. gate */

test("a feature is usable only when it is on and entitled; no allow-list means no gate", () => {
  assert.equal(isFeatureEnabled(CONFIG, "barcode_scanning"), true);
  assert.equal(isFeatureEnabled(CONFIG, "weight_selling"), false);

  const gated: ShopFeatureConfig = { ...CONFIG, entitledFeatures: ["barcode_scanning"] };
  assert.equal(isFeatureEnabled(gated, "barcode_scanning"), true);
  assert.equal(isFeatureEnabled(gated, "multi_pack_units"), false, "switched on, but the plan does not cover it");
  assert.equal(isEntitled(gated, "weight_selling"), false);

  // Clearing the gate restores everything the owner had already switched on.
  const { entitledFeatures: _dropped, ...ungated } = gated;
  assert.equal(isFeatureEnabled(ungated, "multi_pack_units"), true);

  // An empty allow-list is a real gate, not "omitted".
  assert.equal(isFeatureEnabled({ ...CONFIG, entitledFeatures: [] }, "barcode_scanning"), false);
});

/* -------------------------------------------------------------- 3. toggles */

test("toggling flips one switch, immutably, in registry order", () => {
  const on = toggleFeature(CONFIG, "weight_selling", "2026-11-02T08:00:00.000Z");
  assert.deepEqual(on.enabledFeatures, ["barcode_scanning", "weight_selling", "multi_pack_units"]);
  assert.equal(on.updatedAt, "2026-11-02T08:00:00.000Z");
  // The original is untouched.
  assert.deepEqual(CONFIG.enabledFeatures, ["barcode_scanning", "multi_pack_units"]);

  const off = toggleFeature(on, "barcode_scanning", "2026-11-03T08:00:00.000Z");
  assert.deepEqual(off.enabledFeatures, ["weight_selling", "multi_pack_units"]);

  // Clicking a switch that is already where it is changes nothing at all.
  const again = setFeature(off, "weight_selling", true, "2026-11-04T08:00:00.000Z");
  assert.equal(again, off, "no-op toggle returns the same object");
  assert.equal(again.updatedAt, "2026-11-03T08:00:00.000Z");

  // Order is the registry's, not the click order: enabling twice cannot duplicate.
  const twice = toggleFeature(toggleFeature(CONFIG, "table_tabs", "x"), "table_tabs", "y");
  assert.deepEqual(twice.enabledFeatures, CONFIG.enabledFeatures);
  const every = FEATURE_KEYS.reduce(
    (acc, key) => toggleFeature(acc, key, "now"),
    { ...CONFIG, enabledFeatures: [] as ShopFeatureConfig["enabledFeatures"] },
  );
  assert.deepEqual(every.enabledFeatures, [...FEATURE_KEYS]);
});

test("the plan can stop a feature being switched on, but never a switch being turned off", () => {
  const gated: ShopFeatureConfig = { ...CONFIG, entitledFeatures: ["barcode_scanning"] };

  const refused = setFeature(gated, "weight_selling", true, "2026-11-05T08:00:00.000Z");
  assert.equal(refused, gated, "not entitled: the switch does not move");

  // A feature already on but not entitled can still be hidden by the owner.
  const hidden = setFeature(gated, "multi_pack_units", false, "2026-11-05T08:00:00.000Z");
  assert.deepEqual(hidden.enabledFeatures, ["barcode_scanning"]);
});

/* ------------------------------------------------------------ 4. migration */

test("a shop with a category and no switchboard is seeded from its preset", () => {
  const { config, migrated } = migrateFeatureConfig(undefined, "salon", "2026-11-06T08:00:00.000Z");
  assert.equal(migrated, true);
  assert.equal(config.categoryId, "salon");
  assert.deepEqual(config.enabledFeatures, applyCategoryPreset("salon"));
  assert.equal(config.updatedAt, "2026-11-06T08:00:00.000Z");
  assert.equal("entitledFeatures" in config, false, "no gate is written when nobody set one");

  const empty = migrateFeatureConfig({}, "retail", "2026-11-06T08:00:00.000Z");
  assert.equal(empty.migrated, true);
  assert.deepEqual(empty.config.enabledFeatures, applyCategoryPreset("retail"));
});

test("a config that is already clean is returned untouched — boot is not an edit", () => {
  const clean: ShopFeatureConfig = {
    categoryId: "pharmacy",
    enabledFeatures: ["barcode_scanning", "expiry_tracking"],
    updatedAt: "2026-10-01T08:00:00.000Z",
  };
  const { config, migrated } = migrateFeatureConfig(clean, "pharmacy", "2026-12-01T08:00:00.000Z");
  assert.equal(migrated, false);
  assert.deepEqual(config, clean);
  assert.equal(config.updatedAt, "2026-10-01T08:00:00.000Z");
});

test("an owner's choices survive migration; only what is impossible is repaired", () => {
  // Everything off is a decision, not a missing value.
  const off = migrateFeatureConfig(
    { categoryId: "retail", enabledFeatures: [], updatedAt: "2026-10-01T08:00:00.000Z" },
    "retail",
    "2026-12-01T08:00:00.000Z",
  );
  assert.equal(off.migrated, false);
  assert.deepEqual(off.config.enabledFeatures, []);

  // A partial list keeps exactly what the owner chose.
  const partial = migrateFeatureConfig(
    { categoryId: "retail", enabledFeatures: ["table_tabs"], updatedAt: "2026-10-01T08:00:00.000Z" },
    "retail",
    "2026-12-01T08:00:00.000Z",
  );
  assert.deepEqual(partial.config.enabledFeatures, ["table_tabs"]);

  // Junk from an older build is dropped once, and reported as a write.
  const junk = migrateFeatureConfig(
    { categoryId: "retail", enabledFeatures: ["barcode_scanning", "teleport", "barcode_scanning"] },
    "retail",
    "2026-12-01T08:00:00.000Z",
  );
  assert.equal(junk.migrated, true);
  assert.deepEqual(junk.config.enabledFeatures, ["barcode_scanning"]);

  // A non-array is the same as nothing at all.
  const broken = migrateFeatureConfig({ categoryId: "retail", enabledFeatures: "yes" }, "retail", "n");
  assert.deepEqual(broken.config.enabledFeatures, applyCategoryPreset("retail"));
});

test("changing trade re-seeds the switches and keeps the plan's allow-list", () => {
  const before: ShopFeatureConfig = {
    categoryId: "pharmacy",
    enabledFeatures: ["barcode_scanning", "expiry_tracking"],
    entitledFeatures: ["barcode_scanning", "weight_selling"],
    updatedAt: "2026-10-01T08:00:00.000Z",
  };

  const { config, migrated } = migrateFeatureConfig(before, "hardware", "2026-12-02T08:00:00.000Z");
  assert.equal(migrated, true);
  assert.equal(config.categoryId, "hardware");
  assert.deepEqual(config.enabledFeatures, applyCategoryPreset("hardware"));
  assert.deepEqual(config.entitledFeatures, ["barcode_scanning", "weight_selling"]);

  const switched = withCategory(before, "liquor", "2026-12-03T08:00:00.000Z");
  assert.equal(switched.categoryId, "liquor");
  assert.deepEqual(switched.enabledFeatures, applyCategoryPreset("liquor"));
  assert.deepEqual(switched.entitledFeatures, ["barcode_scanning", "weight_selling"]);
  assert.equal(switched.updatedAt, "2026-12-03T08:00:00.000Z");
});

test("a trade the module system has never heard of is not rewritten by it", () => {
  const stored = {
    categoryId: "supermarket",
    enabledFeatures: ["weight_selling"],
    updatedAt: "2026-10-01T08:00:00.000Z",
  };

  const same = migrateFeatureConfig(stored, "retail", "2026-12-01T08:00:00.000Z");
  assert.equal(same.config.categoryId, "supermarket", "the fine-grained trade is kept");
  assert.deepEqual(same.config.enabledFeatures, ["weight_selling"], "and so are the switches");
  assert.equal(same.migrated, false, "a clean config is not rewritten on every boot");

  // Even the legacy column moving underneath it does not touch a newer trade.
  const moved = migrateFeatureConfig(stored, "pharmacy", "2026-12-02T08:00:00.000Z");
  assert.equal(moved.config.categoryId, "supermarket");
  assert.deepEqual(moved.config.enabledFeatures, ["weight_selling"]);
});

/* --------------------------------------------------------- 5. the storage */

test("offline: seeded once, written only on a real change, and never a delete", async () => {
  const { default: Dexie } = await import("dexie");
  const { getDb } = await import("../lib/db/index.ts");
  const { ensureFeatureConfig, readFeatureConfig, setEntitledFeatures, setFeatureEnabled } = await import(
    "../lib/db/features.ts"
  );
  const { DB_NAME } = await import("../lib/db/schema.ts");

  await Dexie.delete(DB_NAME);
  const db = getDb();
  const at = "2026-12-01T08:00:00.000Z";

  const business = {
    id: "biz_features",
    name: "Nakawa Pharmacy",
    category: "pharmacy",
    settings: {} as Business["settings"],
    created_at: at,
    updated_at: at,
    deleted_at: null,
  } as unknown as Business;
  await db.businesses.put(business);

  /* A shop's worth of rows that a feature switch must never touch. */
  await db.products.bulkPut([
    { id: "prd_1", business_id: business.id, name: "Panadol 500mg", track_stock: true },
    { id: "prd_2", business_id: business.id, name: "Coartem 24", track_stock: true },
  ] as never);
  await db.stock_batches.bulkPut([
    { id: "bat_1", business_id: business.id, product_id: "prd_1", expiry_date: "2027-04-30", remaining_base_qty: 40 },
  ] as never);
  await db.sales.bulkPut([
    { id: "sale_1", business_id: business.id, receipt_no: "0001", status: "completed" },
  ] as never);
  await db.service_tickets.bulkPut([
    { id: "tkt_1", business_id: business.id, ticket_no: "T-0001", stage: "queued" },
  ] as never);

  const rows = async () => ({
    products: await db.products.toArray(),
    batches: await db.stock_batches.toArray(),
    sales: await db.sales.toArray(),
    tickets: await db.service_tickets.toArray(),
  });
  const before = await rows();

  /* 1. Seeded from the category, on the business row, once. */
  const seeded = await ensureFeatureConfig(business);
  assert.deepEqual(seeded.settings.featureConfig?.enabledFeatures, applyCategoryPreset("pharmacy"));
  assert.equal(seeded.settings.featureConfig?.categoryId, "pharmacy");
  assert.equal(seeded.updated_at, at, "a migration does not bump the activity order");
  assert.deepEqual(
    (await db.businesses.get(business.id))?.settings.featureConfig,
    seeded.settings.featureConfig,
    "the seed is persisted, not just computed",
  );
  assert.equal(await db.outbox.count(), 0, "a derived default needs no queue");
  assert.equal(await db.audit_logs.count(), 0, "…and no audit row");

  /* 2. The next boot reads, and writes nothing. */
  const stored = (await db.businesses.get(business.id)) as Business;
  const second = await ensureFeatureConfig(stored);
  assert.equal(second, stored, "an existing config is returned untouched");

  /* 3. An owner switches expiry tracking off. */
  const actor = {
    id: "usr_1",
    full_name: "Nakato",
    role: "owner",
    last_device_id: null,
  } as unknown as UserRoleRecord;
  const off = await setFeatureEnabled({
    business: stored,
    key: "expiry_tracking",
    enabled: false,
    actor,
    now: "2026-12-02T09:00:00.000Z",
  });
  assert.deepEqual(off.settings.featureConfig?.enabledFeatures, ["barcode_scanning", "multi_pack_units"]);
  assert.equal(isFeatureEnabled(readFeatureConfig(off), "expiry_tracking"), false);
  assert.equal(await db.audit_logs.count(), 1, "the hand that flipped it is recorded");
  assert.equal(await db.outbox.count(), 1, "and the change reaches the back office");

  /* 4. THE RULE: every row is still there, byte for byte. */
  assert.deepEqual(await rows(), before, "no product, batch, sale or ticket was touched");

  /* 5. Clicking a switch that is already on costs nothing. */
  const noop = await setFeatureEnabled({
    business: off,
    key: "barcode_scanning",
    enabled: true,
    actor,
    now: "2026-12-02T09:05:00.000Z",
  });
  assert.equal(noop, off, "nothing changed, nothing written");
  assert.equal(await db.audit_logs.count(), 1);
  assert.equal(await db.outbox.count(), 1);

  /* 6. The Hub gates a plan: the switch stays on, the feature stops being usable. */
  const gated = await setEntitledFeatures({
    business: off,
    entitled: ["barcode_scanning", "weight_selling"],
    now: "2026-12-03T09:00:00.000Z",
  });
  const gatedConfig = readFeatureConfig(gated);
  assert.ok(gatedConfig.enabledFeatures.includes("multi_pack_units"), "the owner's switch is kept");
  assert.equal(isFeatureEnabled(gatedConfig, "multi_pack_units"), false, "but the plan hides it");
  assert.equal(isFeatureEnabled(gatedConfig, "barcode_scanning"), true);

  /* 7. Paying lifts the gate; the feature comes back without re-ticking it. */
  const paid = await setEntitledFeatures({
    business: gated,
    entitled: undefined,
    now: "2026-12-04T09:00:00.000Z",
  });
  assert.equal("entitledFeatures" in (paid.settings.featureConfig ?? {}), false);
  assert.equal(isFeatureEnabled(readFeatureConfig(paid), "multi_pack_units"), true);

  /* 8. Changing trade re-seeds the switches, keeps the gate, keeps the data. */
  const moved = { ...paid, category: "hardware" } as unknown as Business;
  const hardware = await ensureFeatureConfig(moved);
  assert.equal(hardware.settings.featureConfig?.categoryId, "hardware");
  assert.deepEqual(hardware.settings.featureConfig?.enabledFeatures, applyCategoryPreset("hardware"));
  assert.deepEqual(await rows(), before, "a new trade is a new switchboard, not a new database");

  await db.close();
});

test("a whole selection saves in one write — and an empty one is a real answer", async () => {
  const { getDb } = await import("../lib/db/index.ts");
  const { readFeatureConfig, saveFeatureSelection } = await import("../lib/db/features.ts");

  const db = getDb();
  await db.open();
  const business = (await db.businesses.get("biz_features")) as Business;
  const outboxBefore = await db.outbox.count();

  const saved = await saveFeatureSelection({
    business,
    categoryId: "supermarket",
    enabledFeatures: ["barcode_scanning", "expiry_tracking"],
    now: "2026-12-06T09:00:00.000Z",
  });
  assert.equal(saved.settings.featureConfig?.categoryId, "supermarket", "the fine-grained trade is kept");
  assert.deepEqual(saved.settings.featureConfig?.enabledFeatures, ["barcode_scanning", "expiry_tracking"]);
  assert.equal(await db.outbox.count(), outboxBefore + 1, "one write, one queue entry");

  // "Everything off" is stored as everything off, not as a missing value.
  const none = await saveFeatureSelection({
    business: saved,
    categoryId: "supermarket",
    enabledFeatures: [],
    now: "2026-12-06T09:05:00.000Z",
  });
  assert.deepEqual(readFeatureConfig(none).enabledFeatures, []);
  assert.equal(none.settings.featureConfig?.enabledFeatures.length, 0);

  // Junk from a caller is dropped, never stored.
  const cleaned = await saveFeatureSelection({
    business: none,
    categoryId: "supermarket",
    enabledFeatures: ["weight_selling", "teleport" as never, "barcode_scanning"],
    now: "2026-12-06T09:10:00.000Z",
  });
  assert.deepEqual(cleaned.settings.featureConfig?.enabledFeatures, ["barcode_scanning", "weight_selling"]);

  // The critical rule, again: the shop's data is not part of the selection.
  assert.equal(await db.products.count(), 2);
  assert.equal(await db.sales.count(), 1);
  assert.equal(await db.stock_batches.count(), 1);

  await db.close();
});
