/**
 * The drawer gate: a sale belongs to a shift and to a person.
 *
 * Three promises are checked here, because each fails silently on its own:
 *
 *   1. **Opening a shop hashes a real passkey.** The onboarding form asks for
 *      six-plus characters; the row must carry PBKDF2, not the legacy chain,
 *      and must verify through the same function the till calls.
 *   2. **The word for the counter comes from the trade** — "Bartender" for a
 *      bar — unless the owner typed their own, and Settings normalises it.
 *   3. **A completed sale names the drawer and the operator.** A sale outside a
 *      shift is null; with a shift open it carries both ids, which is what makes
 *      a cash-up explainable.
 *
 * plus the one rule that must not regress: an owner resetting somebody's passkey
 * has to prove it is them.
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

const PRESETS = { expiry: false, batches: true, variants: false, bulk_to_unit: true };

function signUp(overrides: Record<string, unknown> = {}) {
  return {
    profile: {
      name: "Kikuubo Bar",
      ownerName: "Ssemakula Andrew",
      category: "food_beverage" as const,
      district: "Kampala",
      phone: "0772401882",
      tin: null,
      logoEmoji: "🍺",
      logoUrl: null,
    },
    branch: { name: "Main Branch" },
    locale: "en" as const,
    collection: null,
    presets: PRESETS,
    features: { categoryId: "liquor", enabledFeatures: [] as string[] },
    stock: { mode: "skip" as const },
    staff: [],
    ownerPassword: "kikuubo7",
    deviceId: "dev_test",
    ...overrides,
  };
}

test("onboarding hashes the owner's passkey with PBKDF2 and greets them as a Bartender", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { verifyStaffPin, hasPasskey } = await import("../lib/db/staff.ts");
  const { PASSWORD_ALGO } = await import("../lib/auth/password.ts");

  const input = signUp();
  const { businessId, ownerRoleId } = await createBusiness(input as never);
  const db = getDb();

  const business = await db.businesses.get(businessId);
  assert.equal(business?.operator_label, "Bartender", "a liquor trade calls the counter Bartender");

  const owner = await db.users_roles.get(ownerRoleId);
  assert.ok(owner, "the owner row exists");
  assert.equal(owner.pin_algo, PASSWORD_ALGO, "a new owner must not be seeded on the legacy hasher");
  assert.equal(hasPasskey(owner), true);
  assert.notEqual(owner.pin_hash, "kikuubo7", "the plaintext never reaches the row");

  const good = await verifyStaffPin({ businessId, staffId: ownerRoleId, pin: "kikuubo7" });
  assert.equal(good.ok, true);
  if (good.ok) assert.equal(good.needsUpgrade, false, "PBKDF2 row needs no upgrade");

  const bad = await verifyStaffPin({ businessId, staffId: ownerRoleId, pin: "kikuubo8" });
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.equal(bad.reason, "wrong");
    assert.equal(bad.attemptsLeft, 4, "one wrong try leaves four");
  }
});

test("an owner's typed label beats the trade's suggestion, and Settings normalises it", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { updateBusiness } = await import("../lib/db/settings.ts");

  const { businessId, ownerRoleId } = await createBusiness(
    signUp({ operatorLabel: "  Head   Bartender " }) as never,
  );
  const db = getDb();
  const business = await db.businesses.get(businessId);
  assert.equal(business?.operator_label, "Head Bartender", "trimmed, one space between words");

  const owner = await db.users_roles.get(ownerRoleId);
  assert.ok(business && owner);

  await updateBusiness({
    business,
    patch: { operator_label: "  Counter   Attendant  " },
    actor: owner,
  });
  const after = await db.businesses.get(businessId);
  assert.equal(after?.operator_label, "Counter Attendant");

  // Creation writes a "businesses" row too, so pick the edit — and use
  // `.filter().toArray()` rather than `.first()`, whose order Dexie does not
  // promise on a compound predicate.
  const audits = await db.audit_logs
    .filter((row) => row.table_name === "businesses" && row.record_id === businessId)
    .toArray();
  const audit = audits.find((row) => row.before !== null);
  assert.ok(audit, "a label change is audited");
  assert.equal((audit.after as { operator_label?: string }).operator_label, "Counter Attendant");
  assert.equal((audit.before as { operator_label?: string }).operator_label, "Head Bartender");
});

test("a completed sale is stamped with the open shift and the operator", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { openShift } = await import("../lib/db/mutations.ts");
  const { completeSale } = await import("../lib/db/pos.ts");

  const { businessId, branchId, ownerRoleId } = await createBusiness(signUp() as never);
  const db = getDb();
  const owner = await db.users_roles.get(ownerRoleId);
  assert.ok(owner);

  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: owner.id, full_name: owner.full_name },
    role: owner.role,
    device_id: "dev_test",
    session_id: "sess_test",
  };

  const { id: shiftId } = await openShift({ ...ctx, opening_float: 100_000 });

  // Skip the catalogue: this test is about the two stamps, so the line is a
  // service with no stock behind it.
  const product = {
    id: "prod_test_service",
    business_id: businessId,
    name: "Bottle deposit",
    sku: null,
    barcode: null,
    category: null,
    unit: "piece",
    cost_price: 0,
    selling_price: 5_000,
    tax_class: "standard",
    is_service: true,
    is_active: true,
    track_stock: false,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    deleted_at: null,
    sync_status: "pending",
    version: 1,
    last_device_id: null,
    synced_at: null,
  } as never;

  const completed = await completeSale({
    ctx,
    lines: [{ product, quantity: 1, unitPrice: 5_000 } as never],
    tenders: [{ method: "cash", amount: 5_000 } as never],
  });

  assert.equal(completed.sale.shift_id, shiftId, "the bill names the drawer it was rung on");
  assert.equal(completed.sale.operator_id, owner.id, "the bill names the person at the till");
});

test("resetting a passkey needs the actor's own passkey, and a typo there does not lock them", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const { resetStaffPassword, verifyStaffPin } = await import("../lib/db/staff.ts");

  const { businessId, branchId, ownerRoleId } = await createBusiness(
    signUp({
      staff: [{ fullName: "Okello Brian", phone: "0701123456", role: "cashier", password: "till4821" }],
    }) as never,
  );
  const db = getDb();
  const owner = await db.users_roles.get(ownerRoleId);
  assert.ok(owner);
  const cashier = (await db.users_roles.where("business_id").equals(businessId).toArray()).find(
    (row) => row.role === "cashier",
  );
  assert.ok(cashier, "the invited cashier has a row");

  const ctx = {
    business_id: businessId,
    branch_id: branchId,
    staff: { id: owner.id, full_name: owner.full_name },
    role: owner.role,
    device_id: "dev_test",
    session_id: "sess_test",
  };

  await assert.rejects(
    () =>
      resetStaffPassword({
        ctx,
        staffId: cashier.id,
        password: "newpass99",
        actorPassword: "notmypass",
      }),
    /not your passkey/i,
  );

  // The wrong confirmation did not charge the owner a failure.
  const stillOwner = await verifyStaffPin({
    businessId,
    staffId: owner.id,
    pin: "kikuubo7",
    countFailure: false,
  });
  assert.equal(stillOwner.ok, true);

  await resetStaffPassword({
    ctx,
    staffId: cashier.id,
    password: "newpass99",
    actorPassword: "kikuubo7",
  });

  const fresh = await verifyStaffPin({ businessId, staffId: cashier.id, pin: "newpass99" });
  assert.equal(fresh.ok, true, "the cashier can now sign in with the new passkey");

  const audit = await db.audit_logs
    .filter((row) => row.action === "password_change" && row.record_id === cashier.id)
    .first();
  assert.ok(audit, "the reset is in the trail");
});

test("the demo owner ships a real passkey, not a PIN with a longer hat", async () => {
  const { buildSeed } = await import("../lib/db/seed/build.ts");
  const { verifyPassword, PASSWORD_ALGO, PBKDF2_ITERATIONS } = await import("../lib/auth/password.ts");

  const bundle = buildSeed();
  const owner = bundle.users_roles.find((row) => row.role === "owner");
  assert.ok(owner, "the demo shop has an owner");
  assert.equal(owner.pin_algo, PASSWORD_ALGO, "the owner row is on the PBKDF2 hasher");
  assert.equal(owner.pin_iterations, PBKDF2_ITERATIONS);
  assert.equal(owner.pin_hint, "ss", "only the last two characters are readable");

  const good = await verifyPassword("122sss", {
    hash: owner.pin_hash ?? "",
    salt: owner.pin_salt ?? "AAAAAAAAAAAAAAAAAAAAAA==",
    iterations: owner.pin_iterations,
    algo: owner.pin_algo ?? "",
  });
  assert.equal(good.ok, true, "the printed demo passkey verifies");
  assert.equal(good.needsUpgrade, false);

  const bad = await verifyPassword("122ssz", {
    hash: owner.pin_hash ?? "",
    salt: owner.pin_salt ?? "AAAAAAAAAAAAAAAAAAAAAA==",
    iterations: owner.pin_iterations,
    algo: owner.pin_algo ?? "",
  });
  assert.equal(bad.ok, false);
});

test("the app opens empty: demo mode is off, and a leftover sample shop is retired once", async () => {
  const seed = await import("../lib/db/seed/index.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const db = getDb();

  assert.equal(seed.FRESH_START_ON_LOAD, false, "the build opens as a real, empty shop");
  assert.equal(seed.SEED_VERSION, 16, "the marketing dataset is the current bump");

  // 1. A fresh device: nothing to retire, and nothing is invented on boot.
  for (const table of db.tables) if (table.name !== "meta") await table.clear();
  await db.meta.clear();
  assert.equal(await seed.retireSampleShopOnce(), false);
  const boot = await seed.seedIfNeeded();
  assert.equal(boot.seeded, false, "an empty device is not handed a fake shop");
  assert.equal((await db.businesses.count()), 0, "…and it lands on onboarding");

  // 2. A device that only ever had the showroom shop: it is removed, once.
  await seed.seedDatabase(true);
  await db.meta.delete(seed.DEMO_RETIRED_KEY);
  const retired = await seed.retireSampleShopOnce();
  assert.equal(retired, true, "the leftover sample shop is removed");
  assert.equal((await db.businesses.count()), 0, "not one tenant is left behind");
  assert.equal(await db.meta.get(seed.SESSION_META_KEY), undefined, "the session no longer names a dead shop");
  assert.equal(await db.meta.get(seed.DEMO_RETIRED_KEY).then((row) => row?.value), true);
  assert.equal(await seed.retireSampleShopOnce(), false, "the retirement happens once, not every open");

  // 3. A shop of the owner's own is never touched, even with the sample beside it.
  await seed.seedDatabase(true);
  await db.meta.delete(seed.DEMO_RETIRED_KEY);
  const at = new Date().toISOString();
  await db.businesses.put({
    id: "biz_real",
    name: "Real Shop",
    legal_name: null,
    tin: null,
    category: "retail",
    currency: "UGX",
    timezone: "Africa/Kampala",
    district: "Kampala",
    address: null,
    phone: null,
    email: null,
    owner_user_id: "usr_owner",
    logo_emoji: "🏪",
    logo_url: null,
    efris_enabled: false,
    efris_device_id: null,
    closing_time: "20:00",
    plan: "growth",
    plan_status: "trial",
    trial_ends_at: at,
    settings: {},
    created_at: at,
    updated_at: at,
    deleted_at: null,
    sync_status: "pending",
    version: 1,
    last_device_id: null,
    synced_at: null,
  } as never);
  assert.equal(await seed.retireSampleShopOnce(), false, "a real shop blocks the wipe");
  assert.ok(await db.businesses.get("biz_real"), "the owner's shop survives");
  assert.ok(await db.businesses.get(seed.SAMPLE_BUSINESS_ID), "…and so does the sample it sits beside");

  // 4. The sample shop is still one deliberate tap away, and a deliberate load is
  //    never "retired" on the next open.
  const loaded = await seed.loadSampleShop();
  assert.equal(loaded.seeded, true);
  assert.ok(await db.businesses.get(seed.SAMPLE_BUSINESS_ID));
  assert.equal(await seed.retireSampleShopOnce(), false, "asking for the sample keeps it");

  const owner = await db.users_roles.get("usr_owner");
  assert.equal(owner?.pin_hint, "ss", "the sample owner secret is unchanged");
  assert.equal(owner?.pin_algo, "pbkdf2-sha256");
});
