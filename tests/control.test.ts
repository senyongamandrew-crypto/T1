/**
 * The platform console, pinned.
 *
 * Two layers, tested separately because they fail differently:
 *
 *   1. `lib/control/metrics.ts` — the arithmetic a founder reads as money. MRR
 *      counts paid subscriptions only, annual plans by the month, and a trial
 *      that expires today is "expiring", not "expired".
 *   2. `lib/control/repository.ts` — the door and the audit trail. A moderator
 *      can read the whole platform and write none of it; a suspension without a
 *      reason is refused; every accepted write leaves a row behind.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as unknown as { indexedDB: unknown }).indexedDB = indexedDB;
(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = IDBKeyRange;
(globalThis as unknown as { window: unknown }).window = globalThis;

/** A localStorage good enough for the console's session key and seed marker. */
const memory = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, String(value)),
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
};

const NOW = new Date("2026-12-06T09:00:00.000Z");

test("MRR counts paid subscriptions only, annual plans by the month", async () => {
  const { mrrOf } = await import("../lib/control/metrics.ts");

  assert.equal(mrrOf({ status: "active", amount_ugx: 49_000, billing_cycle: "monthly" }), 49_000);
  assert.equal(mrrOf({ status: "active", amount_ugx: 490_000, billing_cycle: "annual" }), 40_833);
  assert.equal(mrrOf({ status: "trialing", amount_ugx: 49_000, billing_cycle: "monthly" }), 0, "a trial pays nothing");
  assert.equal(mrrOf({ status: "past_due", amount_ugx: 49_000, billing_cycle: "monthly" }), 0, "arrears are not revenue");
  assert.equal(mrrOf({ status: "suspended", amount_ugx: 129_000, billing_cycle: "monthly" }), 0);
});

test("the overview adds the platform up without counting anyone twice", async () => {
  const { buildControlTenants } = await import("../lib/control/seed.ts");
  const { computeOverview } = await import("../lib/control/metrics.ts");

  const tenants = buildControlTenants(NOW);
  const overview = computeOverview({ tenants, health: [], translations: [], now: NOW });

  assert.equal(overview.businesses_total, tenants.length);
  assert.equal(overview.subscriptions_active, tenants.filter((row) => row.status === "active").length);
  assert.equal(overview.trials_total, tenants.filter((row) => row.status === "trialing").length);
  assert.equal(
    overview.accounts_suspended,
    tenants.filter((row) => row.status === "suspended").length,
    "suspended accounts are counted, not hidden",
  );
  assert.equal(
    overview.mrr_ugx,
    tenants.reduce((sum, row) => sum + (row.status === "active" ? (row.billing_cycle === "annual" ? Math.round(row.amount_ugx / 12) : row.amount_ugx) : 0), 0),
  );
  assert.ok(overview.mrr_ugx > 0, "the sample platform actually earns something");
  assert.ok(overview.trials_expiring_7d <= overview.trials_total);
});

test("the seed is a believable platform: ten districts, five agents, every state", async () => {
  const { buildControlTenants, CONTROL_SEED_VERSION } = await import("../lib/control/seed.ts");
  const tenants = buildControlTenants(NOW);

  assert.ok(CONTROL_SEED_VERSION >= 1);
  assert.equal(new Set(tenants.map((row) => row.business_id)).size, tenants.length, "business ids are unique");
  assert.ok(new Set(tenants.map((row) => row.district)).size >= 8);
  assert.ok(new Set(tenants.map((row) => row.agent_code)).size >= 4);
  for (const state of ["active", "trialing", "past_due", "suspended"]) {
    assert.ok(tenants.some((row) => row.status === state), `the seed carries a ${state} shop`);
  }
  assert.ok(tenants.some((row) => row.business_id === "biz_kampala_central"), "the device's own shop is on the list");
});

test("the directory searches by phone digits and filters by risk", async () => {
  const { buildControlTenants } = await import("../lib/control/seed.ts");
  const { filterTenants, isAtRisk } = await import("../lib/control/metrics.ts");
  const tenants = buildControlTenants(NOW);
  const target = tenants[3];

  assert.ok(filterTenants(tenants, { query: target.name.slice(0, 5) }).some((row) => row.business_id === target.business_id));
  assert.deepEqual(
    filterTenants(tenants, { query: target.owner_phone.replace(/\D/g, "").slice(-7) }).map((row) => row.business_id),
    [target.business_id],
  );
  const risky = filterTenants(tenants, { status: "at_risk" });
  assert.ok(risky.length > 0);
  assert.ok(risky.every((row) => isAtRisk(row.status)));
});

test("health breaks down by severity and app version", async () => {
  const { buildControlHealth } = await import("../lib/control/seed.ts");
  const { healthBreakdown } = await import("../lib/control/metrics.ts");
  const rows = buildControlHealth(NOW);
  const groups = healthBreakdown(rows);

  assert.equal(
    groups.reduce((sum, group) => sum + group.occurrences, 0),
    rows.length,
    "nothing is lost in the grouping",
  );
  assert.ok(groups.some((group) => group.severity === "critical"));
  assert.ok(groups.length >= 2, "more than one app version is reporting");
});

test("the console refuses an anonymous caller before it reads a single row", async () => {
  const repo = await import("../lib/control/repository.ts");

  await assert.rejects(() => repo.listTenants(), repo.NotPlatformAdminError);
  await assert.rejects(() => repo.getOverview(), repo.NotPlatformAdminError);
  await assert.rejects(() => repo.extendTrial("biz_kampala_central", 7), repo.NotPlatformAdminError);
});

test("a founder can extend a trial, and the audit trail says who and why", async () => {
  const repo = await import("../lib/control/repository.ts");
  await repo.signInControlAdmin("adm_founder");

  const before = await repo.getTenant("biz_kampala_central");
  assert.ok(before);
  await repo.suspendTenant("biz_kampala_central", "Non-payment for six weeks");
  const suspended = await repo.getTenant("biz_kampala_central");
  assert.equal(suspended?.status, "suspended");

  const reactivated = await repo.reactivateTenant("biz_kampala_central", "Paid in full by MoMo");
  assert.notEqual(reactivated.status, "suspended");

  const extended = await repo.extendTrial("biz_kampala_central", 14, "Support call with the owner");
  assert.ok(extended.trial_ends_at, "the trial now has an end date");

  const actions = await repo.listActions(50);
  const mine = actions.filter((action) => action.business_id === "biz_kampala_central");
  assert.ok(mine.length >= 3);
  assert.ok(mine.every((action) => action.admin_name.includes("Andrew")), "the founder is named on every row");
  assert.ok(mine.some((action) => action.reason?.includes("six weeks")));
});

test("a suspension without a reason is refused, and nothing changes", async () => {
  const repo = await import("../lib/control/repository.ts");
  await assert.rejects(() => repo.suspendTenant("biz_kampala_central", "  short  "), repo.ControlValidationError);
  const tenant = await repo.getTenant("biz_kampala_central");
  assert.notEqual(tenant?.status, "suspended");
});

test("a mobile-money renewal needs the provider transaction id", async () => {
  const repo = await import("../lib/control/repository.ts");
  await assert.rejects(
    () => repo.recordRenewal({ businessId: "biz_kampala_central", amount: 49_000, method: "mtn_momo" }),
    repo.ControlValidationError,
  );
  const renewed = await repo.recordRenewal({
    businessId: "biz_kampala_central",
    amount: 49_000,
    method: "mtn_momo",
    providerTxId: "MP2601.1234.A56789",
  });
  assert.equal(renewed.status, "active");
});

test("SMS top-ups are capped, so a fat finger cannot hand out a million credits", async () => {
  const repo = await import("../lib/control/repository.ts");
  await assert.rejects(() => repo.topUpSms("biz_kampala_central", 0), repo.ControlValidationError);
  await assert.rejects(() => repo.topUpSms("biz_kampala_central", 250_000), repo.ControlValidationError);
  const after = await repo.topUpSms("biz_kampala_central", 300, "Support goodwill");
  assert.ok(after.sms_credits >= 300);
});

test("a moderator reads the whole platform and writes none of it", async () => {
  const repo = await import("../lib/control/repository.ts");
  await repo.signInControlAdmin("adm_moderator");

  const tenants = await repo.listTenants();
  assert.ok(tenants.length > 0, "read access is granted");

  await assert.rejects(() => repo.extendTrial(tenants[0].business_id, 7), repo.NotPlatformOperatorError);
  await assert.rejects(
    () => repo.updateControlConfig({ maintenance_mode: true }, "A moderator cannot open a window"),
    repo.NotPlatformOperatorError,
  );
});

test("the switchboard validates the version string before it reaches a phone", async () => {
  const repo = await import("../lib/control/repository.ts");
  await repo.signInControlAdmin("adm_support");

  await assert.rejects(() => repo.updateControlConfig({ min_supported_app_version: "latest" }), repo.ControlValidationError);
  const config = await repo.updateControlConfig(
    { min_supported_app_version: "1.0.1", announcement_banner: "New: supplier deliveries" },
    "Rolling out the delivery build",
  );
  assert.equal(config.min_supported_app_version, "1.0.1");
  assert.equal(config.announcement_banner, "New: supplier deliveries");

  const off = await repo.updateControlConfig({ maintenance_mode: false }, "Window closed");
  assert.equal(off.maintenance_mode, false);
});

test("desk work is audited too: resolving a log and reviewing a translation", async () => {
  const repo = await import("../lib/control/repository.ts");
  await repo.signInControlAdmin("adm_founder");

  const health = await repo.listHealth();
  const open = health.find((row) => !row.resolved_at);
  assert.ok(open, "the seed has something to fix");
  const resolved = await repo.resolveHealth([open.log_id], "Fixed by the 1.0.1 build");
  assert.equal(resolved, 1);
  assert.ok((await repo.listHealth()).find((row) => row.log_id === open.log_id)?.resolved_at);

  const pending = (await repo.listTranslations()).find((row) => row.status === "pending");
  assert.ok(pending, "the seed has something to review");
  const approved = await repo.reviewTranslation(pending.id, true, "Correct Luganda for a shop counter");
  assert.equal(approved.status, "approved");
  assert.ok(approved.reviewed_at);
});

test("signing out closes the console door again", async () => {
  const repo = await import("../lib/control/repository.ts");
  assert.ok(await repo.peekControlAdmin());
  await repo.signOutControlAdmin();
  assert.equal(await repo.peekControlAdmin(), null);
  await assert.rejects(() => repo.listActions(), repo.NotPlatformAdminError);
});
