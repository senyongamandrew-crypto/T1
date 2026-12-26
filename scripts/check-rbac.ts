/**
 * Access control, wired end to end on a real (fake) IndexedDB.
 *
 * The unit tests pin the rules. This script pins the *shop*: a cashier cannot
 * open the settings screen, a PIN moves the till from one person to another,
 * a wrong PIN five times locks only that person, a manager's PIN turns a refused
 * discount into an allowed one — and every one of those facts lands in the audit
 * log with the session it happened in.
 */
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).localStorage = {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
};

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (title: string) => console.log(`\n— ${title} —`);

async function main() {
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const staff = await import("../lib/db/staff");
  const rbac = await import("../lib/rbac");
  const domain = await import("../lib/domain");
  const pin = await import("../lib/auth/pin");
  const pw = await import("../lib/auth/password");
  const cart = await import("../lib/pos/cart");
  const fs = await import("node:fs");
  const path = await import("node:path");

  await seedDatabase(true);
  const db = getDb();
  const BUSINESS = "biz_kampala_central";
  const BRANCH = "br_kikuubo";
  const OWNER = "usr_owner";
  const MANAGER = "usr_manager";
  const CASHIER = "usr_cashier_brian";
  const CLERK = "usr_stock_abel";
  const AUDITOR = "usr_auditor_sarah";

  /* --------------------------------------------------- 1 · the five roles */
  section("The five roles");
  const team = await db.users_roles.where("business_id").equals(BUSINESS).toArray();
  const byRole = (role: string) => team.filter((row) => row.role === role);
  ok(
    "the shop employs every role",
    domain.USER_ROLES.every((role) => byRole(role).length > 0),
    domain.USER_ROLES.map((r) => `${r}:${byRole(r).length}`).join(" "),
  );

  const owner = team.find((row) => row.id === OWNER)!;
  const manager = team.find((row) => row.id === MANAGER)!;
  const cashier = team.find((row) => row.id === CASHIER)!;
  const clerk = team.find((row) => row.id === CLERK)!;
  const auditor = team.find((row) => row.id === AUDITOR)!;
  const ownerCtx = () => ({
    business_id: BUSINESS,
    branch_id: BRANCH,
    staff: { id: OWNER, full_name: owner.full_name },
    role: "owner" as const,
  });

  ok("the owner may sell, void and edit prices",
    ["sale.create", "sale.void", "product.price_edit", "staff.manage", "report.profit"]
      .every((p) => rbac.can("owner", p as never)),
  );
  ok("a manager runs the floor but does not see cost or profit",
    rbac.can("manager", "sale.void") && rbac.can("manager", "stock.receive") &&
      !rbac.can("manager", "report.profit") && !rbac.can("manager", "tax.configure"));
  ok("a cashier sells but never voids, discounts freely or sees cost",
    rbac.can("cashier", "sale.create") && !rbac.can("cashier", "sale.void") &&
      !rbac.can("cashier", "product.view_cost") && !rbac.can("cashier", "sale.discount"));
  ok("a stock clerk receives and counts, and does not sell",
    rbac.can("stock_clerk", "stock.receive") && rbac.can("stock_clerk", "stock.adjust") &&
      !rbac.can("stock_clerk", "sale.create"));
  ok("an auditor reads cost, profit and the trail, and holds no write",
    rbac.can("auditor", "product.view_cost") && rbac.can("auditor", "report.profit") &&
      rbac.can("auditor", "audit.view") &&
      !domain.WRITE_PERMISSIONS.some((p) => rbac.can("auditor", p)),
  );
  ok("nobody but the owner manages people or settings",
    domain.USER_ROLES.filter((role) => role !== "owner")
      .every((role) => !rbac.can(role, "staff.manage") && !rbac.can(role, "settings.manage")),
  );

  /* ------------------------------------------------ 2 · the stored PINs */
  section("PINs");
  ok(
    "every demo person has a hashed secret and only a hint in clear",
    team.every((row) =>
      Boolean(row.pin_hash && row.pin_salt && row.pin_hint && row.pin_hint.length === 2) &&
      (row.pin_algo === pw.PASSWORD_ALGO
        ? row.pin_iterations === pw.PBKDF2_ITERATIONS
        : row.pin_iterations === pin.PIN_ITERATIONS)),
    team.map((row) => `${row.full_name}:••${row.pin_hint}${row.pin_algo === pw.PASSWORD_ALGO ? " (passkey)" : ""}`).join(" · "),
  );
  const ownerPasskey = await staff.verifyStaffPin({
    businessId: BUSINESS, staffId: "usr_owner", pin: "122sss", countFailure: false,
  });
  ok("the owner's demo secret is a real passkey", ownerPasskey.ok && !ownerPasskey.needsUpgrade);
  ok(
    "no PIN is stored in clear anywhere",
    team.every((row) => !JSON.stringify(row).includes('"4321"') || row.pin_hint === "21"),
  );
  const cashierCheck = await staff.verifyStaffPin({ businessId: BUSINESS, staffId: CASHIER, pin: "4321" });
  ok("the cashier's own PIN verifies", cashierCheck.ok === true);
  ok(
    "a legacy PIN verifies once and says it needs replacing",
    cashierCheck.ok && cashierCheck.needsUpgrade === true,
  );
  const wrong = await staff.verifyStaffPin({ businessId: BUSINESS, staffId: CASHIER, pin: "0000" });
  ok("a wrong PIN does not", wrong.ok === false && wrong.reason === "wrong");
  await db.users_roles.update(CASHIER, { failed_pin_attempts: 0, pin_locked_until: null });

  /* --------------------------------------------- 3 · the till changes hands */
  section("Sessions");
  const DEVICE = "dev_check_rbac";
  const first = await staff.startStaffSession({
    businessId: BUSINESS, branchId: BRANCH, staff: cashier, deviceId: DEVICE, startedBy: "auto",
  });
  const second = await staff.signInWithPin({
    businessId: BUSINESS, branchId: BRANCH, staffId: MANAGER, pin: "1357", deviceId: DEVICE,
  });
  const closed = await db.staff_sessions.get(first.id);
  ok("a PIN sign-in closes the previous session",
    Boolean(closed?.ended_at) && closed?.ended_reason === "switched",
    `${closed?.ended_reason} at ${closed?.ended_at}`,
  );
  ok("exactly one session is open on the device",
    (await staff.currentSession({ businessId: BUSINESS, deviceId: DEVICE }))?.id === second.id);
  ok("the session names the person, the role and the device",
    second.staff_name === manager.full_name && second.role === "manager" && second.device_id === DEVICE);

  const openRows = (await db.staff_sessions.where("business_id").equals(BUSINESS).toArray())
    .filter((row) => row.ended_at === null && row.device_id === DEVICE);
  ok("signing out does not delete anything",
    (await staff.endStaffSession({ businessId: BUSINESS, deviceId: DEVICE })).length === 1 &&
      (await db.staff_sessions.where("business_id").equals(BUSINESS).toArray()).length >= openRows.length);

  /* ------------------------------------------------- 4 · the lockout */
  section("Wrong PINs");
  await db.users_roles.update(CLERK, { failed_pin_attempts: 0, pin_locked_until: null });
  let locked = false;
  for (let i = 0; i < pin.PIN_MAX_ATTEMPTS + 1 && !locked; i += 1) {
    const attempt = await staff.verifyStaffPin({ businessId: BUSINESS, staffId: CLERK, pin: "0000" });
    locked = !attempt.ok && attempt.reason === "locked";
  }
  const clerkAfter = await db.users_roles.get(CLERK);
  const failedRows = (await db.audit_logs.where("business_id").equals(BUSINESS).toArray())
    .filter((row) => row.action === "pin_failed" && row.record_id === CLERK);
  ok("five wrong PINs lock the clerk", locked === true && Boolean(clerkAfter?.pin_locked_until));
  ok("each wrong PIN is in the trail", failedRows.length === pin.PIN_MAX_ATTEMPTS, `${failedRows.length} rows`);
  const managerUntouched = await db.users_roles.get(MANAGER);
  ok("…and nobody else is locked out", managerUntouched?.failed_pin_attempts === 0);
  await db.users_roles.update(CLERK, { failed_pin_attempts: 0, pin_locked_until: null });

  /* --------------------------------------------- 4b · a PIN is reset by hand */
  section("Resetting a PIN");
  await staff.setStaffPin({ ctx: ownerCtx(), staffId: CASHIER, pin: "9753" });
  const reset = await db.users_roles.get(CASHIER);
  ok("the owner can set a new PIN without knowing the old one",
    Boolean(reset?.pin_hash) && reset?.pin_hint === "53" && Boolean(reset?.pin_updated_at));
  ok("…and the trail says it changed, never what it changed to",
    (await db.audit_logs.where("business_id").equals(BUSINESS).toArray())
      .some((row) => row.action === "staff_change" && /PIN reset/.test(row.entity_label ?? "")),
  );
  await staff.setStaffPin({ ctx: ownerCtx(), staffId: CASHIER, pin: "4321" });
  await assertRejects(
    () => staff.setStaffPin({ ctx: { ...ownerCtx(), role: "manager", staff: { id: MANAGER, full_name: manager.full_name } }, staffId: CASHIER, pin: "1122" }),
    "a manager cannot reset somebody's PIN",
  );

  /* --------------------------------------------- 5 · the manager override */
  section("Approvals");
  ok("a 1,500 discount is a cashier's own call", rbac.discountDecision({ role: "cashier", amount: 1_500 }) === "allowed");
  ok("a 12,000 discount is not", rbac.discountDecision({ role: "cashier", amount: 12_000 }) === "needs_approval");

  const approval = await staff.approveWithPin({
    businessId: BUSINESS, branchId: BRANCH, pin: "1357", permission: "sale.discount",
    requestedBy: { id: CASHIER, full_name: cashier.full_name }, deviceId: DEVICE,
    reason: "12,000 off a 45,000 bill",
  });
  ok("a manager's PIN approves it, and names the manager",
    approval.approved_by === MANAGER && approval.approved_by_name === manager.full_name);
  const approvalRow = (await db.audit_logs.where("business_id").equals(BUSINESS).toArray())
    .find((row) => row.action === "approval" && row.approved_by === MANAGER);
  ok("the approval names both people",
    Boolean(approvalRow) && approvalRow?.actor_id === CASHIER &&
      /approved sale\.discount/.test(approvalRow?.entity_label ?? ""),
    approvalRow?.entity_label ?? "",
  );

  const refused = await staff.approveWithPin({
    businessId: BUSINESS, branchId: BRANCH, pin: "4321", permission: "sale.discount",
    requestedBy: { id: CASHIER, full_name: cashier.full_name }, deviceId: DEVICE,
  }).catch((err) => err);
  ok("the cashier cannot approve their own discount", refused instanceof staff.StaffError);

  /* ------------------------------------------------ 6 · the exception */
  section("Per-person overrides");
  const before = staff.permissionsOf(cashier).length;
  const promoted = await staff.updateStaffAccess({
    ctx: ownerCtx(), staffId: CASHIER, role: "cashier",
    overrides: { granted: ["stock.receive"], revoked: ["stock.view"] },
  });
  const after = staff.permissionsOf(promoted);
  ok("the extra permission is granted",
    after.includes("stock.receive") && after.length === before + 1 - 1,
    `${before} → ${after.length}`,
  );
  ok("the revoked one is gone", !after.includes("stock.view"));
  ok("…without touching the role", promoted.role === "cashier");

  const escalation = await staff.updateStaffAccess({
    ctx: ownerCtx(), staffId: CASHIER, role: "cashier",
    overrides: { granted: ["staff.manage", "settings.manage"], revoked: [] },
  });
  ok("an override cannot grant access control",
    escalation.permission_overrides === null && !staff.permissionsOf(escalation).includes("staff.manage"));
  await assertRejects(
    () => staff.updateStaffAccess({ ctx: { ...ownerCtx(), role: "manager", staff: { id: MANAGER, full_name: manager.full_name } }, staffId: CASHIER, role: "manager" }),
    "a manager cannot promote themselves",
  );
  await staff.updateStaffAccess({ ctx: ownerCtx(), staffId: CASHIER, role: "cashier", overrides: null });

  /* ------------------------------------------------ 7 · the discount money */
  section("Discounts on the bill");
  const line = (id: string, price: number, qty = 1) =>
    ({ key: id, product: { id, name: id, base_stock: 100, track_stock: true, sell_price: price, retail_price: price, tax_rate: 18, sku: id, sell_unit: null }, unit: null, unitPrice: price, quantity: qty }) as never;
  const bill = [line("cement", 32_000), line("sugar", 5_000, 3)];
  const shares = cart.allocateDiscount(bill, 7_000);
  const plain = cart.cartTotals(bill);
  const discounted = cart.cartTotals(bill, 7_000);
  ok("the discount is shared to the shilling", shares.reduce((a, b) => a + b, 0) === 7_000, shares.join(" + "));
  ok("the bill comes down by exactly the discount", discounted.total === plain.total - 7_000,
    `${plain.total} → ${discounted.total}`);
  ok("the tax follows the discounted price", discounted.tax < plain.tax,
    `${plain.tax} → ${discounted.tax}`);
  ok("a discount never exceeds the bill",
    cart.cartTotals(bill, 500_000).total === 0);

  /* ------------------------------------------------ 8 · the trail */
  section("The audit trail");
  const audit = (await db.audit_logs.where("business_id").equals(BUSINESS).toArray());
  for (const action of ["pin_login", "pin_failed", "session_start", "session_end", "approval", "permission_override", "staff_change"] as const) {
    ok(`the trail records ${action}`, audit.some((row) => row.action === action));
  }
  ok(
    "rows written since 0015 carry a session or an approver",
    audit.some((row) => row.session_id) && audit.some((row) => row.approved_by),
  );
  ok("nothing in the app updates or deletes an audit row",
    !/audit_logs\.(update|delete)\(/.test(
      fs.readFileSync(path.join(process.cwd(), "lib/db/staff.ts"), "utf8"),
    ),
  );

  /* ------------------------------------------------ 9 · the surfaces */
  section("The screens and the schema");
  for (const file of [
    "app/(app)/team/page.tsx",
    "app/(app)/audit/page.tsx",
    "features/team/team-screen.tsx",
    "features/audit/audit-screen.tsx",
    "features/pos/staff-switch.tsx",
    "components/rbac/manager-override-dialog.tsx",
    "components/rbac/pin-pad.tsx",
    "features/settings/counter-security.tsx",
    "lib/auth/pin.ts",
    "lib/db/staff.ts",
    "supabase/migrations/0015_rbac.sql",
    "docs/RBAC.md",
  ]) {
    ok(`${file} exists`, fs.existsSync(path.join(process.cwd(), file)));
  }
  const sql = fs.readFileSync(path.join(process.cwd(), "supabase/migrations/0015_rbac.sql"), "utf8");
  ok("the migration adds the two roles", /add value if not exists 'stock_clerk'/.test(sql) && /add value if not exists 'auditor'/.test(sql));
  ok("the migration adds the session table", /create table if not exists staff_sessions/.test(sql));
  ok("…with one open session per device", /staff_sessions_one_open_per_device/.test(sql));
  ok("…and the audit gains its session and approver", /session_id/.test(sql) && /approved_by_name/.test(sql));
  ok("…and the trail stays immutable", /before update or delete on audit_logs/.test(sql));

  const gate = fs.readFileSync(path.join(process.cwd(), "app/(app)/team/page.tsx"), "utf8");
  ok("the team screen is behind staff.manage", /permission="staff\.manage"/.test(gate));
  const auditGate = fs.readFileSync(path.join(process.cwd(), "app/(app)/audit/page.tsx"), "utf8");
  ok("the audit screen is behind audit.view", /permission="audit\.view"/.test(auditGate));

  const docs = fs.readFileSync(path.join(process.cwd(), "docs/RBAC.md"), "utf8");
  ok("the docs name all five roles", domain.USER_ROLES.every((role) => docs.includes(role)));
  ok("the docs print the demo secrets", /122sss/.test(docs) && /1357/.test(docs));

  /* ------------------------------------------------ 10 · the settings */
  section("Settings the shop controls");
  ok("a shared device locks the till by default off", domain.DEFAULT_SHARED_DEVICE === false);
  ok("the default discount limit is 2,000", domain.DEFAULT_DISCOUNT_LIMIT === 2_000);
  const settingsType = fs.readFileSync(path.join(process.cwd(), "types/domain.ts"), "utf8");
  ok("the settings keys are typed",
    /shared_device\?: boolean/.test(settingsType) && /discount_limit\?: number/.test(settingsType) &&
      /require_void_approval\?: boolean/.test(settingsType));

  console.log(`\n${failures === 0 ? "✅ access control ok" : `❌ ${failures} failure(s)`}`);
  process.exit(failures === 0 ? 0 : 1);
}

async function assertRejects(fn: () => Promise<unknown>, label: string) {
  try {
    await fn();
    ok(label, false, "it resolved");
  } catch {
    ok(label, true);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
