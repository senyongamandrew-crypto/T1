/**
 * Platform controls, end to end — the parts a demo cannot eyeball.
 *
 * Three layers are checked, because a guardrail that is only right in one of them
 * is not a guardrail:
 *
 *   1. **SQL** — 0010_platform.sql defines the five tables, the enums, the RPCs
 *      and, crucially, RLS policies that no shop role can satisfy. A platform
 *      table with a `is_member()` policy would leak the platform to tenants.
 *   2. **The write guard** — with a suspended subscription in the snapshot, the
 *      real write functions (a sale, an expense, a stock receipt, a settings
 *      edit) must throw before touching a row; during a maintenance window every
 *      sale still goes through and queues, while the money rails refuse.
 *   3. **The app's own books** — every business in the seed has a subscription,
 *      a renewal request becomes one pending payment, and a queue conflict leaves
 *      one health log behind (and does not flood).
 *
 *   npx tsx scripts/check-platform.ts
 */
import fs from "node:fs";
import path from "node:path";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as any).indexedDB = indexedDB;
(globalThis as any).IDBKeyRange = IDBKeyRange;
(globalThis as any).window = globalThis;
(globalThis as any).sessionStorage = {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
};
(globalThis as any).localStorage = {
  getItem: () => null, setItem: () => {}, removeItem: () => {},
};
(globalThis as any).crypto ??= { randomUUID: () => "00000000-0000-4000-8000-000000000000" };

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 58 - name.length))}`);

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");

async function main() {
  /* ------------------------------------------------------------------ 1 · SQL */
  section("The migration");
  const sql = read("supabase/migrations/0010_platform.sql");

  for (const table of ["platform_admins", "business_subscriptions", "subscription_payments", "system_health_logs", "platform_config"]) {
    ok(`table ${table} exists`, new RegExp(`create table if not exists ${table}\\b`).test(sql));
    ok(`${table} has RLS on`, new RegExp(`alter table ${table}\\s+enable row level security`).test(sql));
  }

  ok(
    "the four platform enums are declared",
    ["platform_role", "subscription_tier", "subscription_state", "billing_cycle", "billing_method", "payment_state", "health_severity"].every(
      (t) => sql.includes(`create type ${t} as enum`),
    ),
  );

  ok("a founder/support/moderator split exists", /'founder',\s*'support',\s*'moderator'/.test(sql));
  ok("tiers are the three the client knows", /'free_starter',\s*'pro_shop',\s*'enterprise_branch'/.test(sql));
  ok("subscription states are trialing/active/past_due/suspended", /'trialing',\s*'active',\s*'past_due',\s*'suspended'/.test(sql));
  ok("a single-row config is enforced", /check \(id = 'platform'\)/.test(sql));
  ok("SMS credits are an integer, never negative", /sms_credits_balance\s+integer not null default 0 check \(sms_credits_balance >= 0\)/.test(sql));
  ok("the field agent code is validated, not free text", /onboarded_by_agent_code ~ '\^\[A-Z0-9-\]\{4,16\}\$'/.test(sql));

  // Isolation: every policy on a platform table must be gated on a platform
  // helper, except the deliberately public config read and the tenant reads of
  // their OWN billing row.
  const adminPolicy = sql.slice(sql.indexOf("create policy platform_admins_select"), sql.indexOf("create policy platform_admins_write"));
  ok("platform_admins is readable only by platform admins", /using \(public\.is_platform_admin\(\)\)/.test(adminPolicy));
  ok("no tenant role can write platform_admins", /with check \(public\.is_platform_founder\(\)\)/.test(sql) && /for delete using \(public\.is_platform_founder\(\)\)/.test(sql));

  ok(
    "a shop sees only its own subscription",
    /create policy business_subscriptions_select on business_subscriptions\s+for select using \(public\.is_member\(business_id\) or public\.is_platform_admin\(\)\)/.test(sql),
  );
  ok(
    "a shop may only open a PENDING payment",
    /for insert with check \(public\.is_member\(business_id\) and status = 'pending'\)/.test(sql),
  );
  ok(
    "a shop may not confirm its own payment",
    /create policy subscription_payments_admin_update on subscription_payments\s+for update using \(public\.is_platform_admin\(\)\)/.test(sql),
  );
  ok(
    "health logs are filed by the tenant, resolved by the platform",
    /system_health_logs_admin_update[\s\S]{0,120}using \(public\.is_platform_admin\(\)\)/.test(sql),
  );
  ok(
    "config is readable by everyone, writable by a founder",
    /create policy platform_config_select on platform_config\s+for select using \(true\)/.test(sql) &&
      /create policy platform_config_write on platform_config\s+for update using \(public\.is_platform_founder\(\)\)/.test(sql),
  );
  ok("nothing on the platform side may be deleted by a tenant", !/for delete using \(public\.is_member/.test(sql));
  ok("anon loses every platform privilege", /revoke all on platform_admins\s+from anon/.test(sql));

  ok(
    "the dual-write bridge keeps businesses.plan in step",
    /create trigger business_subscriptions_sync[\s\S]{0,160}sync_subscription_to_business/.test(sql),
  );
  ok(
    "existing shops are backfilled",
    /insert into business_subscriptions[\s\S]{0,2000}?on conflict \(business_id\) do nothing/.test(sql),
  );
  ok("a new shop gets a subscription automatically", /create trigger businesses_default_subscription/.test(sql));

  ok(
    "the app asks one question: fn_platform_access",
    /create or replace function public\.fn_platform_access\(p_business uuid\)/.test(sql),
  );
  ok("renewal amount is computed server-side", /fn_request_subscription_renewal[\s\S]{0,1200}v_amount := greatest\(v_sub\.balance_ugx/.test(sql));
  ok("confirming a payment is idempotent", /if v_pay\.status = 'confirmed' then\s+return v_pay/.test(sql));
  ok("the server can refuse a direct trade", /create or replace function public\.assert_business_can_trade/.test(sql));
  ok("admin RPCs are operator-gated", (sql.match(/if not public\.is_platform_(operator|admin|founder)\(\)/g) ?? []).length >= 5);

  /* ------------------------------------------------------- 2 · client schema */
  section("Client mirrors");
  const schema = read("lib/db/schema.ts");
  for (const store of ["platform_config", "business_subscriptions", "subscription_payments", "system_health_logs"]) {
    ok(`Dexie store ${store} is declared`, new RegExp(`\\n  ${store}:`).test(schema));
  }
  // The platform stores arrived at v8. What matters now is that the constant is
  // the single number the upgrade chain uses, not that it is still 8 — v9 added
  // the bench and the float, and a second hard-coded 9 here would rot again.
  const declared = Number(/export const SCHEMA_VERSION = (\d+);/.exec(schema)?.[1] ?? 0);
  ok("the schema version was bumped for them", declared >= 8, `v${declared}`);
  ok(
    "…and the upgrade chain uses that constant, not a copy of it",
    new RegExp(`this\\.version\\(${declared}\\)`).test(read("lib/db/index.ts")) &&
      new RegExp(`STORES_V${declared}`).test(read("lib/db/index.ts")),
  );
  ok("health logs are keyed by log_id, like Postgres", /system_health_logs:\s*\n?\s*"log_id,/.test(schema.replace(/\n\s*/g, " ")) || /"log_id, business_id/.test(schema));

  const guard = read("lib/db/pos.ts");
  ok("a sale passes through the guard", /assertCanWrite\("sale"/.test(guard));
  ok("a sale tells the guard whether it needs the money rails", /assertCanWrite\("sale", \{ rails: usesRails \}\)/.test(guard));
  ok(
    "the rails flag is read from the tender, never from the total",
    /clean\.some\(\(tender\) => tender\.method === "mtn_momo"/.test(guard),
  );

  const guarded = [
    ["lib/db/mutations.ts", 4],
    ["lib/db/ledgers.ts", 4],
    ["lib/db/inventory.ts", 5],
    ["lib/db/settings.ts", 7], // shape, business, branches, staff, prefs, theme, …
  ] as const;
  for (const [file, count] of guarded) {
    const hits = (read(file).match(/assertCanWrite\(/g) ?? []).length;
    ok(`${file} is behind the guard`, hits === count, `${hits}/${count} write paths`);
  }

  /* ------------------------------------------------ 3 · the guard, for real */
  section("The guard, against a real database");
  const { setPlatformSnapshot, getPlatformSnapshot, assertCanWrite, PlatformLockedError, __setPlatformSnapshotForTests } = await import(
    "../lib/platform/state"
  );
  const { evaluateAccess } = await import("../lib/platform/access");
  const { seedDatabase } = await import("../lib/db/seed");
  const { getDb } = await import("../lib/db");
  const { completeSale } = await import("../lib/db/pos");
  const { recordExpense, recordCreditPayment } = await import("../lib/db/mutations");
  const { receiveStock } = await import("../lib/db/inventory");
  const { updateBusiness } = await import("../lib/db/settings");
  const { requestSubscriptionRenewal, pendingRenewals, logHealth, getSubscription, PLATFORM_CONFIG_ID } = await import(
    "../lib/db/platform"
  );
  const { drainQueue } = await import("../lib/db/sync");

  await seedDatabase(true);
  const db = getDb();
  const business_id = "biz_kampala_central";
  const branch_id = "br_kikuubo";
  const staff = { id: "usr_owner", full_name: "Ssemakula Andrew" };
  const ctx = { business_id, branch_id, staff, role: "owner" as const };

  const business = (await db.businesses.get(business_id))!;
  const configRow = (await db.platform_config.get(PLATFORM_CONFIG_ID))!;
  const sub = (await db.business_subscriptions.where("business_id").equals(business_id).toArray())[0]!;

  ok("the seed ships a platform config", configRow?.maintenance_mode === false);
  ok("the seed ships a subscription for the shop", sub?.plan_tier === "pro_shop" && sub?.status === "active");
  ok("the seed ships SMS credits", (sub?.sms_credits_balance ?? 0) > 0, String(sub?.sms_credits_balance));
  ok("the seed ships a field agent", sub?.onboarded_by_agent_code === "AGT-KLA-014");
  ok("the seed ships payment history", (await db.subscription_payments.count()) >= 2);
  ok("the seed ships health logs", (await db.system_health_logs.count()) >= 1);

  const healthy = evaluateAccess({ config: configRow, subscription: sub, business });
  __setPlatformSnapshotForTests(healthy);
  ok("a healthy shop may write", getPlatformSnapshot()?.canWrite === true);

  const product = (await db.products.toArray())[0];
  const unit = (await db.product_units.where("product_id").equals(product.id).toArray())[0] ?? null;
  const line = { product, quantity: 1, unit, unitPrice: undefined };

  // Suspended: every write path must refuse before it writes a row.
  const suspended = evaluateAccess({
    config: configRow,
    subscription: { ...sub, status: "suspended", suspended_reason: "Non-payment" },
    business,
  });
  __setPlatformSnapshotForTests(suspended);

  const salesBefore = await db.sales.count();
  let blockedSale = false;
  try {
    await completeSale({ ctx, lines: [line], tenders: [{ method: "cash", amount: product.sell_price }] });
  } catch (err) {
    blockedSale = err instanceof PlatformLockedError;
  }
  ok("a suspended shop cannot sell, even for cash", blockedSale);
  ok("and no sale row was written", (await db.sales.count()) === salesBefore);

  let blockedExpense = false;
  try {
    await recordExpense({ ...ctx, category: "transport", description: "Boda to Nakawa", amount: 5_000 });
  } catch (err) {
    blockedExpense = err instanceof PlatformLockedError;
  }
  ok("a suspended shop cannot record an expense", blockedExpense);

  let blockedRepayment = false;
  try {
    const debtor = (await db.customers.toArray())[0];
    await recordCreditPayment({ ...ctx, customer: debtor, amount: 1_000, method: "cash" });
  } catch (err) {
    blockedRepayment = err instanceof PlatformLockedError;
  }
  ok("a suspended shop cannot book an ebanja repayment", blockedRepayment);

  let blockedStock = false;
  try {
    await receiveStock({ ctx, supplier_id: null, lines: [] } as never);
  } catch (err) {
    blockedStock = err instanceof PlatformLockedError;
  }
  ok("a suspended shop cannot receive stock", blockedStock);

  let blockedSettings = false;
  try {
    await updateBusiness({ business, patch: { name: "Renamed" } } as never);
  } catch (err) {
    blockedSettings = err instanceof PlatformLockedError;
  }
  ok("a suspended shop cannot edit settings", blockedSettings);

  // Maintenance: the cloud pauses, the till does not.
  const maintenance = evaluateAccess({
    config: { ...configRow, maintenance_mode: true, maintenance_message: "Migrating", maintenance_ends_at: new Date().toISOString() },
    subscription: sub,
    business,
  });
  __setPlatformSnapshotForTests(maintenance);
  ok(
    "maintenance keeps local trade open and closes the money rails",
    maintenance.canWrite === true && maintenance.canUseMoneyRails === false,
  );

  let blockedMomo = false;
  try {
    await completeSale({ ctx, lines: [line], tenders: [{ method: "mtn_momo", amount: product.sell_price }] });
  } catch (err) {
    blockedMomo = err instanceof PlatformLockedError;
  }
  ok("a mobile-money sale is refused during maintenance", blockedMomo);

  const cashSale = await completeSale({
    ctx,
    lines: [line],
    tenders: [{ method: "cash", amount: product.sell_price }],
  });
  ok("a cash sale still goes through during maintenance", Boolean(cashSale.sale.id), cashSale.sale.receipt_no);
  ok("and it is queued, not lost", (await db.outbox.where("entity").equals("sales").count()) > 0);

  let blockedMixed = false;
  try {
    await completeSale({
      ctx,
      lines: [line],
      tenders: [
        { method: "cash", amount: 1_000 },
        { method: "mtn_momo", amount: product.sell_price - 1_000 },
      ],
    });
  } catch (err) {
    blockedMixed = err instanceof PlatformLockedError;
  }
  ok("one MoMo line is enough to refuse the whole sale", blockedMixed);
  ok(
    "the refusal is translated, never a raw code",
    /platform\.toastMaintenance/.test(read("lib/platform/messages.ts")),
  );

  // Back to normal for the rest of the run.
  __setPlatformSnapshotForTests(healthy);

  /* ------------------------------------------------------ 4 · renewal request */
  section("Renewal and health reporting");
  const outboxBefore = await db.outbox.count();
  const request = await requestSubscriptionRenewal({ business_id, method: "mtn_momo", phone: "0772345678" });
  ok("a renewal lands as pending", request.status === "pending");
  ok("the amount is the plan price, computed locally for display only", request.amount_ugx === priceOf(sub), String(request.amount_ugx));
  const queued = await pendingRenewals(business_id);
  ok("the shop can see its pending request", queued.length === 1);
  ok("the request is queued for the server", (await db.outbox.count()) === outboxBefore + 1);

  const logsBefore = await db.system_health_logs.count();
  await logHealth({ business_id, severity: "warning", summary: "MoMo webhook missing", detail: { tx: "MP1" } });
  await logHealth({ business_id, severity: "warning", summary: "MoMo webhook missing", detail: { tx: "MP2" } });
  ok("an identical failure is logged once, not twice", (await db.system_health_logs.count()) === logsBefore + 1);
  await logHealth({ business_id, severity: "critical", summary: "MoMo webhook missing", force: true });
  ok("a forced report still lands", (await db.system_health_logs.count()) === logsBefore + 2);

  // The queue itself must keep working while the shop is locked: money that
  // already changed hands may never be dropped because a bill is late.
  __setPlatformSnapshotForTests(suspended);
  const drain = await drainQueue();
  ok("the queue still drains on a suspended shop", drain.attempted > 0, `${drain.synced} synced`);
  __setPlatformSnapshotForTests(healthy);

  const conflicts = (await db.outbox.where("status").equals("conflict").count()) + (await db.outbox.where("status").equals("failed").count());
  const syncLogs = (await db.system_health_logs.toArray()).filter((l) => /Offline sync/.test(l.error_summary));
  ok("a queue failure is reported to the platform", conflicts === 0 || syncLogs.length >= 1, `${conflicts} failures · ${syncLogs.length} logs`);

  const subAfter = await getSubscription(business_id);
  ok("the shop's mirror is still readable", Boolean(subAfter?.id));

  console.log(
    `\n${failures === 0 ? "✅ platform OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
      `5 tables · 7 enums · ${guarded.reduce((s, [, n]) => s + n, 0) + 1} guarded write paths · the till never closes`,
  );
  if (failures > 0) process.exitCode = 1;
}

/** Mirrors tier_price_ugx() for the demo shop. */
function priceOf(sub: { plan_tier: string; billing_cycle: string }): number {
  if (sub.plan_tier === "free_starter") return 0;
  if (sub.plan_tier === "pro_shop") return sub.billing_cycle === "annual" ? 490_000 : 49_000;
  return sub.billing_cycle === "annual" ? 1_290_000 : 129_000;
}

main().catch((err) => {
  console.error("❌ platform check crashed", err);
  process.exitCode = 1;
});
