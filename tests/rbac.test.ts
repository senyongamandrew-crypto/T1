/**
 * Access control, pinned where it can hurt.
 *
 * Four layers:
 *
 *   1. **The PIN** — hashing is deterministic, salted per person, and a wrong
 *      guess is counted: five of them lock that *person*, not that phone.
 *   2. **The matrix** — the owner can fix anything, nobody else can hand out
 *      access, the auditor never writes, and a cashier is strictly weaker than a
 *      manager. Overrides bend it in exactly two directions.
 *   3. **The decisions** — a discount above the limit needs a manager, and only
 *      somebody senior can be that manager.
 *   4. **The records** — a session opens, closes and is never deleted; an
 *      approval names its approver; a PIN failure leaves a row behind.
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
  clear: () => void memory.clear(),
};

/* -------------------------------------------------------------------------- */
/* 1 · the PIN                                                                 */
/* -------------------------------------------------------------------------- */

test("SHA-256 is the real one, on the vectors everyone quotes", async () => {
  const { sha256Hex } = await import("../lib/auth/sha256.ts");
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("a PIN is salted per person and never stored in clear", async () => {
  const { hashPin, saltFor, verifyPin, PIN_LENGTH, PIN_ITERATIONS } = await import("../lib/auth/pin.ts");

  assert.equal(PIN_LENGTH, 4);
  assert.equal(PIN_ITERATIONS, 6000, "cheap enough for a phone, dear enough to slow a guess");

  const a = hashPin("1234", saltFor("usr_a"));
  const b = hashPin("1234", saltFor("usr_b"));
  assert.equal(a.hash.length, 64);
  assert.equal(a.salt.length, 32);
  assert.notEqual(a.hash, b.hash, "the same PIN on two people must not hash the same");
  assert.ok(!a.hash.includes("1234"));
  assert.deepEqual(hashPin("1234", saltFor("usr_a")).hash, a.hash, "hashing is deterministic");

  assert.equal(verifyPin("1234", a), true);
  assert.equal(verifyPin("1235", a), false);
  assert.equal(verifyPin("", a), false);
});

test("five wrong PINs lock that person out for five minutes", async () => {
  const { afterFailedAttempt, attemptsLeft, isLocked, NO_LOCK, PIN_MAX_ATTEMPTS, PIN_LOCK_MINUTES } = await import(
    "../lib/auth/pin.ts"
  );
  const now = new Date("2026-03-02T09:00:00.000Z");

  assert.equal(PIN_MAX_ATTEMPTS, 5);
  assert.equal(PIN_LOCK_MINUTES, 5);
  assert.equal(isLocked(NO_LOCK, now), false);

  let state = NO_LOCK;
  for (let i = 1; i <= 4; i += 1) {
    const next = afterFailedAttempt(state, now);
    assert.equal(next.attempts, i);
    assert.equal(next.justLocked, false);
    assert.equal(isLocked(next, now), false, `attempt ${i} must not lock`);
    assert.equal(attemptsLeft(next, now), 5 - i);
    state = next;
  }
  const fifth = afterFailedAttempt(state, now);
  assert.equal(fifth.justLocked, true);
  assert.equal(isLocked(fifth, now), true);
  assert.equal(attemptsLeft(fifth, now), 0);

  // The lock is a window, not a life sentence.
  const later = new Date(now.getTime() + 6 * 60_000);
  assert.equal(isLocked(fifth, later), false);
});

/* -------------------------------------------------------------------------- */
/* 2 · the matrix                                                              */
/* -------------------------------------------------------------------------- */

test("the five roles hold exactly the permissions docs/RBAC.md claims", async () => {
  const { PERMISSIONS, ROLE_PERMISSIONS, USER_ROLES, PERMISSION_GROUPS, WRITE_PERMISSIONS } = await import(
    "../lib/domain.ts"
  );
  const { effectivePermissions } = await import("../lib/rbac.ts");

  assert.deepEqual([...USER_ROLES], ["owner", "manager", "cashier", "stock_clerk", "auditor"]);

  const owner = effectivePermissions("owner");
  assert.equal(owner.size, PERMISSIONS.length, "the owner can fix anything");
  assert.ok(owner.has("staff.manage") && owner.has("settings.manage") && owner.has("report.profit"));

  for (const role of USER_ROLES) {
    const perms = effectivePermissions(role);
    if (role !== "owner") {
      assert.equal(perms.has("staff.manage"), false, `${role} must not manage staff`);
      assert.equal(perms.has("settings.manage"), false, `${role} must not manage settings`);
    }
  }

  const manager = effectivePermissions("manager");
  assert.equal(manager.has("report.profit"), false, "profit is the owner's");
  assert.equal(manager.has("tax.configure"), false, "tax configuration is the owner's");
  assert.ok(manager.has("sale.void") && manager.has("stock.receive") && manager.has("audit.view"));

  const cashier = effectivePermissions("cashier");
  assert.ok(cashier.has("sale.create") && cashier.has("stock.view"));
  assert.equal(cashier.has("product.view_cost"), false, "a cashier never sees cost or margin");
  assert.equal(cashier.has("sale.void"), false);
  assert.equal(cashier.has("audit.view"), false);
  for (const p of cashier) assert.ok(manager.has(p), `cashier holds ${p}, so a manager must too`);

  const clerk = effectivePermissions("stock_clerk");
  assert.equal(clerk.has("sale.create"), false, "a stock clerk does not sell");
  assert.ok(clerk.has("stock.receive") && clerk.has("stock.adjust") && clerk.has("product.edit"));
  assert.equal(clerk.has("product.view_cost"), false);

  const auditor = effectivePermissions("auditor");
  assert.ok(auditor.has("product.view_cost") && auditor.has("report.profit") && auditor.has("audit.view"));
  const writes = new Set<string>(WRITE_PERMISSIONS);
  for (const p of auditor) assert.equal(writes.has(p), false, `the auditor must not hold write permission ${p}`);

  // Every permission is on the settings screen exactly once, or the owner
  // cannot hand it out.
  const grouped = PERMISSION_GROUPS.flatMap((g) => g.permissions);
  assert.equal(grouped.length, PERMISSIONS.length);
  assert.deepEqual([...grouped].sort(), [...PERMISSIONS].sort());
  assert.equal(new Set(grouped).size, grouped.length, "no permission appears twice");

  // And the matrix itself is stored as data, so a role never drifts silently.
  assert.equal(ROLE_PERMISSIONS.owner.length, PERMISSIONS.length);
});

test("overrides grant and revoke, but never hand out access control", async () => {
  const { effectivePermissions, sanitiseOverrides } = await import("../lib/rbac.ts");
  const { PERMISSIONS } = await import("../lib/domain.ts");

  const granted = effectivePermissions("cashier", { granted: ["stock.receive", "product.price_edit"], revoked: [] });
  assert.ok(granted.has("stock.receive"), "one trusted cashier may receive a delivery");
  assert.ok(granted.has("sale.create"), "and keeps the till");

  const revoked = effectivePermissions("manager", { granted: [], revoked: ["sale.void"] });
  assert.equal(revoked.has("sale.void"), false, "a manager can be stopped from voiding");
  assert.ok(revoked.has("stock.receive"), "without losing the rest of the job");
  assert.ok(!revoked.has("staff.manage"));

  // The two permissions that would let the grantee re-grant cannot be granted.
  const escalation = sanitiseOverrides("cashier", { granted: ["staff.manage", "settings.manage"], revoked: [] }, PERMISSIONS);
  assert.deepEqual(escalation.granted, []);

  // Garbage in the JSONB (or an old permission from a previous build) is dropped.
  const rubbish = sanitiseOverrides("cashier", { granted: ["not.a.permission" as never], revoked: ["sale.create"] }, PERMISSIONS);
  assert.equal(rubbish.granted.length, 0);
  assert.ok(rubbish.revoked.includes("sale.create"));
});

test("a discount above the limit needs a manager, and only some can approve", async () => {
  const { canApprove, discountDecision } = await import("../lib/rbac.ts");
  const { DEFAULT_DISCOUNT_LIMIT } = await import("../lib/domain.ts");
  assert.equal(DEFAULT_DISCOUNT_LIMIT, 2000);

  assert.equal(discountDecision({ role: "cashier", amount: 0 }), "allowed");
  assert.equal(discountDecision({ role: "cashier", amount: 2_000 }), "allowed");
  assert.equal(discountDecision({ role: "cashier", amount: 2_001 }), "needs_approval");
  assert.equal(discountDecision({ role: "manager", amount: 50_000 }), "allowed");
  assert.equal(discountDecision({ role: "stock_clerk", amount: 500 }), "allowed");
  assert.equal(
    discountDecision({ role: "cashier", overrides: { granted: ["sale.discount"], revoked: [] }, amount: 99_000 }),
    "allowed",
    "an override that gives the discount permission removes the limit too",
  );

  assert.equal(canApprove("owner", "sale.discount"), true);
  assert.equal(canApprove("owner", "settings.manage"), true);
  assert.equal(canApprove("manager", "sale.void"), true);
  assert.equal(canApprove("manager", "staff.manage"), false, "a manager cannot approve access control");
  assert.equal(canApprove("cashier", "sale.discount"), false);
  assert.equal(canApprove("auditor", "sale.discount"), false);
  assert.equal(canApprove(null, "sale.discount"), false);
});

test("a discount comes off before tax, and the lines add back up", async () => {
  const { cartTotals, allocateDiscount } = await import("../lib/pos/cart.ts");

  const product = (id: string, price: number, rate = 18) =>
    ({
      id,
      name: id,
      base_stock: 100,
      track_stock: true,
      sell_price: price,
      retail_price: price,
      tax_rate: rate,
      sku: id,
      sell_unit: null,
    }) as never;

  const lines = [
    { key: "a", product: product("cement", 32_000), unit: null, unitPrice: 32_000, quantity: 1 },
    { key: "b", product: product("sugar", 5_000), unit: null, unitPrice: 5_000, quantity: 3 },
  ];

  const shares = allocateDiscount(lines as never, 7_000);
  assert.equal(shares.reduce((a, b) => a + b, 0), 7_000, "the parts are the whole");
  assert.ok(shares[0] > shares[1], "the dearer line carries more of it");
  assert.deepEqual(allocateDiscount(lines as never, 0), [0, 0]);
  assert.equal(
    allocateDiscount(lines as never, 999_999).reduce((a, b) => a + b, 0),
    47_000,
    "never more than the bill",
  );

  const withVat = cartTotals(lines as never);
  const discounted = cartTotals(lines as never, 7_000);
  assert.equal(withVat.total, 47_000);
  assert.equal(discounted.discount, 7_000);
  assert.equal(discounted.total, 40_000);
  assert.ok(discounted.tax < withVat.tax, "tax is charged on what the customer actually paid");
});

/* -------------------------------------------------------------------------- */
/* 3 · the records                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The business that actually employs all five kinds of person.
 *
 * These tests write to one shared IndexedDB, and the session test above creates
 * its own shop. Picking "the first business" would find one with an owner and
 * nothing else, so pick by team instead of by insertion order.
 */
let seeded = false;
async function teamBusiness() {
  const { getDb } = await import("../lib/db/index.ts");
  if (!seeded) {
    // The sample shop is where the five roles and the six PINs live. Loaded
    // explicitly (not `seedIfNeeded`) because the session test above already
    // created a shop of its own, which makes boot-time seeding a no-op.
    const { seedDatabase } = await import("../lib/db/seed/index.ts");
    await seedDatabase(true);
    seeded = true;
  }
  const db = getDb();
  for (const business of await db.businesses.toArray()) {
    const team = await db.users_roles.where("business_id").equals(business.id).toArray();
    if (
      team.some((row) => row.role === "owner") &&
      team.some((row) => row.role === "manager" && row.is_active) &&
      team.some((row) => row.role === "cashier" && row.is_active)
    ) {
      return { business, team };
    }
  }
  throw new Error("no business in the seed has an owner, a manager and a cashier");
}

test("sessions open, hand over and never disappear", async () => {
  const { createBusiness } = await import("../lib/db/onboarding.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const staff = await import("../lib/db/staff.ts");
  const { hashPin, saltFor } = await import("../lib/auth/pin.ts");

  const made = await createBusiness({
    profile: {
      name: "Kikuubo Access Test",
      ownerName: "Ssemakula Andrew",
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
    deviceId: "dev_access",
  });
  const db = getDb();

  const owner = await db.users_roles.get(made.ownerRoleId);
  assert.ok(owner);
  const ownerPin = hashPin("2468", saltFor(owner.id));
  await db.users_roles.update(owner.id, {
    pin_hash: ownerPin.hash,
    pin_salt: ownerPin.salt,
    pin_iterations: ownerPin.iterations,
    pin_hint: "68",
  });

  const managerId = "usr_access_manager";
  const managerPin = hashPin("1357", saltFor(managerId));
  await db.users_roles.put({
    ...owner,
    id: managerId,
    user_id: managerId,
    full_name: "Namuli Patricia",
    phone: "+256774200119",
    role: "manager",
    branch_id: null,
    pin_hash: managerPin.hash,
    pin_salt: managerPin.salt,
    pin_iterations: managerPin.iterations,
    pin_hint: "57",
    permission_overrides: null,
    failed_pin_attempts: 0,
    pin_locked_until: null,
  });

  const first = await staff.startStaffSession({
    businessId: made.businessId,
    branchId: made.branchId,
    staff: { ...owner, pin_hash: ownerPin.hash },
    deviceId: "dev_access",
    startedBy: "auto",
  });
  assert.equal((await staff.currentSession({ businessId: made.businessId, deviceId: "dev_access" }))?.id, first.id);

  // Handing the phone over closes the first session rather than editing it.
  const second = await staff.signInWithPin({
    businessId: made.businessId,
    branchId: made.branchId,
    staffId: managerId,
    pin: "1357",
    deviceId: "dev_access",
  });
  assert.equal(second.staff_id, managerId);
  assert.equal(second.started_by, "pin");
  const after = await db.staff_sessions.get(first.id);
  assert.ok(after?.ended_at, "the previous session ended");
  assert.equal(after?.ended_reason, "switched");
  const open = await staff.currentSession({ businessId: made.businessId, deviceId: "dev_access" });
  assert.equal(open?.id, second.id, "exactly one open session per device");

  const logins = await db.audit_logs.where("business_id").equals(made.businessId).toArray();
  assert.ok(logins.some((row) => row.action === "session_start"));
  assert.ok(logins.some((row) => row.action === "pin_login" && row.session_id === second.id));

  await staff.endStaffSession({ businessId: made.businessId, deviceId: "dev_access" });
  assert.equal(await staff.currentSession({ businessId: made.businessId, deviceId: "dev_access" }), null);
  assert.equal(
    (await db.staff_sessions.where("business_id").equals(made.businessId).toArray()).length,
    2,
    "signing out closes a session; it does not delete one",
  );
});

test("a wrong PIN is counted, recorded, and locks only that person", async () => {
  const { getDb } = await import("../lib/db/index.ts");
  const staff = await import("../lib/db/staff.ts");
  const { hashPin, saltFor, PIN_MAX_ATTEMPTS } = await import("../lib/auth/pin.ts");
  const db = getDb();

  const { business, team: rows } = await teamBusiness();
  const cashier = rows.find((row) => row.role === "cashier" && row.pin_hash);
  const manager = rows.find((row) => row.role === "manager" && row.pin_hash);
  assert.ok(cashier && manager, "the seed gives every demo person a PIN");

  // Clear any counter a previous test left behind.
  await db.users_roles.update(cashier.id, { failed_pin_attempts: 0, pin_locked_until: null });

  let lastError: unknown = null;
  for (let i = 0; i < PIN_MAX_ATTEMPTS; i += 1) {
    lastError = await staff
      .signInWithPin({
        businessId: business.id,
        branchId: "",
        staffId: cashier.id,
        pin: "0000",
        deviceId: "dev_guess",
      })
      .catch((err) => err);
  }
  assert.ok(lastError instanceof staff.StaffError);
  assert.equal((lastError as InstanceType<typeof staff.StaffError>).code, "locked");

  const locked = await db.users_roles.get(cashier.id);
  assert.equal(locked?.failed_pin_attempts, PIN_MAX_ATTEMPTS);
  assert.ok(locked?.pin_locked_until, "the lock has an expiry");
  const failedRows = (await db.audit_logs.where("business_id").equals(business.id).toArray()).filter(
    (row) => row.action === "pin_failed" && row.record_id === cashier.id,
  );
  assert.equal(failedRows.length, PIN_MAX_ATTEMPTS, "every wrong guess leaves a row");

  // The manager is untouched: a lockout is per person, not per phone.
  const untouched = await db.users_roles.get(manager.id);
  assert.equal(untouched?.failed_pin_attempts, 0);
  assert.equal(untouched?.pin_locked_until, null);

  // A lock expires rather than being cleared by a reset of the app.
  await db.users_roles.update(cashier.id, {
    pin_locked_until: new Date(Date.now() - 1000).toISOString(),
  });
  const check = await staff.verifyStaffPin({ businessId: business.id, staffId: cashier.id, pin: "4321" });
  assert.equal(check.ok, true);
  const cleared = await db.users_roles.get(cashier.id);
  assert.equal(cleared?.failed_pin_attempts, 0);
});

test("an override names the manager, and a cashier cannot be the manager", async () => {
  const { getDb } = await import("../lib/db/index.ts");
  const staff = await import("../lib/db/staff.ts");
  const { hashPin, saltFor } = await import("../lib/auth/pin.ts");
  const db = getDb();

  const { business, team: rows } = await teamBusiness();
  const cashier = rows.find((row) => row.role === "cashier");
  const manager = rows.find((row) => row.role === "manager");
  assert.ok(cashier && manager);

  // Give the cashier a known PIN so the "wrong person" case is a *valid* PIN.
  const cashierPin = hashPin("8642", saltFor(cashier.id));
  await db.users_roles.update(cashier.id, {
    pin_hash: cashierPin.hash,
    pin_salt: cashierPin.salt,
    pin_iterations: cashierPin.iterations,
    failed_pin_attempts: 0,
    pin_locked_until: null,
  });

  const approval = await staff.approveWithPin({
    businessId: business.id,
    branchId: "",
    pin: "1357",
    permission: "sale.discount",
    requestedBy: { id: cashier.id, full_name: cashier.full_name },
    deviceId: "dev_counter",
    reason: "10,000 off a 45,000 bill",
  });
  assert.equal(approval.approved_by_name, manager.full_name);
  assert.equal(approval.permission, "sale.discount");

  const approvalRow = (await db.audit_logs.where("business_id").equals(business.id).toArray()).find(
    (row) => row.action === "approval" && row.approved_by === manager.id,
  );
  assert.ok(approvalRow, "the approval is in the trail");
  assert.equal(approvalRow?.actor_id, cashier.id, "with both names on it");

  // A cashier's own PIN cannot approve, and nobody is locked out for the attempt.
  const refused = await staff
    .approveWithPin({
      businessId: business.id,
      branchId: "",
      pin: "8642",
      permission: "sale.discount",
      requestedBy: { id: cashier.id, full_name: cashier.full_name },
      deviceId: "dev_counter",
    })
    .catch((err) => err);
  assert.ok(refused instanceof staff.StaffError);
  assert.equal((refused as InstanceType<typeof staff.StaffError>).code, "wrong_pin");
  const cashierAfter = await db.users_roles.get(cashier.id);
  assert.equal(cashierAfter?.failed_pin_attempts, 0, "trying a PIN for approval charges nobody");
});

test("only the owner changes access, and the last owner cannot be demoted", async () => {
  const { getDb } = await import("../lib/db/index.ts");
  const staff = await import("../lib/db/staff.ts");
  const db = getDb();

  const { business, team: rows } = await teamBusiness();
  const owner = rows.find((row) => row.role === "owner");
  const manager = rows.find((row) => row.role === "manager");
  const cashier = rows.find((row) => row.role === "cashier");
  assert.ok(owner && manager && cashier);

  const ctx = (role: typeof owner.role, id: string, name: string) => ({
    business_id: business.id,
    branch_id: "",
    staff: { id, full_name: name },
    role,
  });

  // A manager cannot set a PIN or change a role.
  await assert.rejects(
    () => staff.setStaffPin({ ctx: ctx("manager", manager.id, manager.full_name), staffId: cashier.id, pin: "1111" }),
    /Only the owner/,
  );
  await assert.rejects(
    () =>
      staff.updateStaffAccess({
        ctx: ctx("manager", manager.id, manager.full_name),
        staffId: cashier.id,
        role: "manager",
      }),
    /Only the owner/,
  );

  // The owner can, and the change is audited with both states.
  const updated = await staff.updateStaffAccess({
    ctx: ctx("owner", owner.id, owner.full_name),
    staffId: cashier.id,
    role: "stock_clerk",
    overrides: { granted: ["stock.receive"], revoked: [] },
  });
  assert.equal(updated.role, "stock_clerk");
  assert.deepEqual(updated.permission_overrides, { granted: ["stock.receive"], revoked: [] });
  assert.deepEqual(staff.permissionsOf(updated).includes("stock.receive"), true);
  assert.equal(staff.permissionsOf(updated).includes("sale.create"), false);

  const changeRow = (await db.audit_logs.where("business_id").equals(business.id).toArray()).find(
    (row) => row.action === "permission_override" && row.record_id === cashier.id,
  );
  assert.ok(changeRow);
  assert.equal((changeRow?.before as { role: string }).role, "cashier");
  assert.equal((changeRow?.after as { role: string }).role, "stock_clerk");

  // Put them back, and prove the shop cannot lose its last owner.
  await staff.updateStaffAccess({ ctx: ctx("owner", owner.id, owner.full_name), staffId: cashier.id, role: "cashier" });
  await assert.rejects(
    () => staff.updateStaffAccess({ ctx: ctx("owner", owner.id, owner.full_name), staffId: owner.id, role: "manager" }),
    /at least one owner/,
  );

  // And the owner cannot set a PIN that is not four digits.
  await assert.rejects(
    () => staff.setStaffPin({ ctx: ctx("owner", owner.id, owner.full_name), staffId: cashier.id, pin: "12" }),
    /four digits/,
  );
});
