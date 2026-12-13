/**
 * The Hub's rules, tested without a browser.
 *
 * These run under `tsx --test`, the same runner as the shop app's tests, but they
 * import nothing from the shop app: the Hub is a separate product and its rules
 * have to stand on their own.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { FEATURES, type AuditEntry, type Plan, type Tenant } from "../hub/src/types";
import {
  ACTION_LABEL,
  auditCsv,
  buildSyncPayload,
  can,
  computeKpis,
  daysUntil,
  effectiveFeatures,
  maintenanceFor,
  nextRenewal,
  searchAudit,
  searchTenants,
  tenantsCsv,
  ugx,
  usageOf,
  validateSyncPayload,
  type HubCapability,
} from "../hub/src/core/hub";
import { applyCommand, HubError, type HubData } from "../hub/src/core/commands";
import { OPERATORS, PLANS, TENANTS, seedHealth } from "../hub/src/core/seed";
import { renderOverview } from "../hub/src/ui/screens/overview";
import { renderTenants, renderInspector } from "../hub/src/ui/screens/tenants";
import { renderBilling } from "../hub/src/ui/screens/billing";
import { renderMaintenance } from "../hub/src/ui/screens/maintenance";
import { renderContract } from "../hub/src/ui/screens/contract";
import { renderAudit } from "../hub/src/ui/screens/audit";
import { renderSettings } from "../hub/src/ui/screens/settings";
import { renderModal } from "../hub/src/ui/modals";
import type { HubState } from "../hub/src/state/store";
import { EVENTS, AUDIT, RELEASES, PLATFORM_MAINTENANCE } from "../hub/src/core/seed";

const founder = OPERATORS.find((o) => o.role === "founder")!;
const support = OPERATORS.find((o) => o.role === "support")!;
const auditor = OPERATORS.find((o) => o.role === "auditor")!;

function dataset(): HubData {
  const tenants = TENANTS.map((t) => ({ ...t, entitlements: { ...t.entitlements } }));
  return {
    operators: OPERATORS.map((o) => ({ ...o })),
    plans: PLANS.map((p) => ({ ...p, features: [...p.features] })),
    tenants,
    platform: { ...PLATFORM_MAINTENANCE },
    health: seedHealth(tenants),
    events: EVENTS.map((e) => ({ ...e })),
    audit: AUDIT.map((a) => ({ ...a })),
    releases: RELEASES.map((r) => ({ ...r })),
  };
}

const tenantById = (data: HubData, id: string): Tenant => {
  const t = data.tenants.find((x) => x.id === id);
  assert.ok(t, `missing tenant ${id}`);
  return t;
};

const planById = (data: HubData, id: string): Plan => {
  const p = data.plans.find((x) => x.id === id);
  assert.ok(p, `missing plan ${id}`);
  return p;
};

/* -------------------------------------------------------------------------- */
/*  Seed                                                                      */
/* -------------------------------------------------------------------------- */

test("seed: every tenant points at a real plan and has a valid shape", () => {
  const data = dataset();
  assert.ok(data.tenants.length >= 12, "the demo registry should be substantial");
  for (const t of data.tenants) {
    assert.match(t.accountNo, /^HAX-\d{4}$/);
    assert.ok(data.plans.some((p) => p.id === t.planId), `${t.name} references ${t.planId}`);
    assert.ok(t.ownerPhone.length > 6);
    for (const f of [...t.entitlements.granted, ...t.entitlements.revoked]) {
      assert.ok((FEATURES as readonly string[]).includes(f), `${f} is not a platform feature`);
    }
  }
  const statuses = new Set(data.tenants.map((t) => t.status));
  for (const s of ["active", "trial", "grace_period", "suspended", "expired", "cancelled"]) {
    assert.ok(statuses.has(s as never), `the seed should demonstrate the ${s} state`);
  }
});

test("seed: health samples exist for every tenant", () => {
  const data = dataset();
  for (const t of data.tenants) {
    assert.ok(data.health.some((h) => h.tenantId === t.id), `${t.name} has no heartbeat`);
  }
});

/* -------------------------------------------------------------------------- */
/*  Plans & entitlements                                                      */
/* -------------------------------------------------------------------------- */

test("effective features apply grants and revocations on top of the plan", () => {
  const data = dataset();
  const base = tenantById(data, "t-gg");
  const plan = planById(data, base.planId);
  const plain: Tenant = { ...base, entitlements: { granted: [], revoked: [] } };
  assert.deepEqual(effectiveFeatures(plain, plan), FEATURES.filter((f) => plan.features.includes(f)));

  const revoked = effectiveFeatures({ ...base, entitlements: { granted: [], revoked: ["tax"] } }, plan);
  assert.ok(!revoked.includes("tax"));

  const granted = effectiveFeatures({ ...base, entitlements: { granted: ["efris"], revoked: [] } }, plan);
  assert.ok(granted.includes("efris"));

  const both = effectiveFeatures({ ...base, entitlements: { granted: ["efris"], revoked: ["efris"] } }, plan);
  assert.ok(!both.includes("efris"), "a revocation beats a grant for the same feature");
});

test("usage reports limits and flags a tenant that has outgrown its plan", () => {
  const data = dataset();
  const t = tenantById(data, "t-kabalagala");
  const plan = planById(data, t.planId);
  const usage = usageOf(t, plan);
  assert.equal(usage.seats, `${t.seats.used}/${plan.seatLimit}`);
  assert.equal(usage.atSeatLimit, true);
});

test("monthly renewal clamps the day instead of skipping a month", () => {
  const plan: Plan = { ...planById(dataset(), "plan-starter"), interval: "monthly" };
  const renewed = new Date(nextRenewal(plan, new Date("2026-01-31T10:00:00Z")));
  assert.equal(renewed.getUTCMonth(), 1, "January + 1 month must land in February");
  assert.ok(renewed.getUTCDate() <= 29);
});

/* -------------------------------------------------------------------------- */
/*  Permissions                                                               */
/* -------------------------------------------------------------------------- */

test("roles: support runs the desk, founder owns the money, auditor owns nothing", () => {
  const check = (role: "founder" | "support" | "auditor", capability: HubCapability) => can(role, capability);
  assert.equal(check("support", "subscription.suspend"), true);
  assert.equal(check("support", "plan.update"), false);
  assert.equal(check("support", "tenant.create"), false);
  assert.equal(check("auditor", "maintenance.toggle"), false);
  assert.equal(check("auditor", "audit.view"), true);
  assert.equal(check("founder", "plan.update"), true);
  assert.equal(can(null, "tenant.view"), false);
});

test("a command the role cannot run is refused before anything changes", () => {
  const data = dataset();
  assert.throws(
    () => applyCommand(data, auditor, { type: "subscription.suspend", tenantId: "t-gg", reason: "test" }),
    (error: unknown) => error instanceof HubError && /cannot perform/i.test(error.message),
  );
  assert.throws(
    () => applyCommand(data, support, { type: "plan.update", planId: "plan-pro", patch: { priceUgx: 1 } }),
    HubError,
  );
});

/* -------------------------------------------------------------------------- */
/*  Subscription lifecycle                                                    */
/* -------------------------------------------------------------------------- */

test("suspend requires a reason, blocks the shop and records before/after", () => {
  const data = dataset();
  assert.throws(
    () => applyCommand(data, support, { type: "subscription.suspend", tenantId: "t-gg", reason: "  " }),
    /reason/i,
  );

  const before = tenantById(data, "t-gg");
  const applied = applyCommand(data, support, {
    type: "subscription.suspend",
    tenantId: "t-gg",
    reason: "Invoice 44 is 30 days late",
  });
  const after = tenantById(applied.data, "t-gg");
  assert.equal(after.status, "suspended");
  assert.equal(after.suspendedReason, "Invoice 44 is 30 days late");
  assert.equal(applied.audit.length, 1);
  const row = applied.audit[0]!;
  assert.equal(row.action, "subscription.suspend");
  assert.equal(row.operatorId, support.id);
  assert.equal(row.tenantId, "t-gg");
  assert.deepEqual(row.before, { status: before.status });
  assert.equal((row.after as { status: string }).status, "suspended");
});

test("reactivation starts a fresh period and clears the interruption", () => {
  const data = dataset();
  const applied = applyCommand(data, support, { type: "subscription.reactivate", tenantId: "t-sunrise" });
  const t = tenantById(applied.data, "t-sunrise");
  assert.equal(t.status, "active");
  assert.equal(t.suspendedReason, null);
  assert.equal(t.suspendedAt, null);
  assert.ok(new Date(t.renewalAt) > new Date(), "renewal must be in the future");
});

test("trial extension adds from the later of today and the current end", () => {
  const data = dataset();
  const t = tenantById(data, "t-mirembe");
  const applied = applyCommand(data, support, {
    type: "subscription.extend_trial",
    tenantId: t.id,
    days: 7,
  });
  const next = tenantById(applied.data, t.id);
  const delta = daysUntil(next.trialEndsAt, new Date(t.trialEndsAt!)) ?? 0;
  assert.equal(delta, 7);
  assert.equal(next.renewalAt, next.trialEndsAt);
});

test("grace refuses to run without a reason and keeps the shop trading", () => {
  const data = dataset();
  assert.throws(
    () => applyCommand(data, support, { type: "subscription.grace", tenantId: "t-gg", days: 7, reason: "" }),
    /why grace/i,
  );
  const applied = applyCommand(data, support, {
    type: "subscription.grace",
    tenantId: "t-gg",
    days: 5,
    reason: "Cash-flow, promised Friday",
  });
  const t = tenantById(applied.data, "t-gg");
  assert.equal(t.status, "grace_period");
  assert.ok(t.graceUntil);
  assert.match(applied.message, /Grace until/);
});

test("activation sets the renewal from the plan interval", () => {
  const data = dataset();
  const applied = applyCommand(data, founder, {
    type: "subscription.activate",
    tenantId: "t-kasese",
    planId: "plan-growth",
    trial: false,
  });
  const t = tenantById(applied.data, "t-kasese");
  assert.equal(t.status, "active");
  const days = daysUntil(t.renewalAt) ?? 0;
  assert.ok(days >= 27 && days <= 32, `monthly renewal should be ~30 days out, got ${days}`);
});

test("plan change is audited with the price that moved", () => {
  const data = dataset();
  const applied = applyCommand(data, support, {
    type: "plan.change",
    tenantId: "t-delta",
    planId: "plan-growth",
  });
  const t = tenantById(applied.data, "t-delta");
  assert.equal(t.planId, "plan-growth");
  const row = applied.audit[0]!;
  assert.equal(row.action, "plan.change");
  assert.equal((row.before as { plan: string }).plan, "Starter");
  assert.equal((row.after as { plan: string }).plan, "Growth");
  assert.throws(
    () => applyCommand(applied.data, support, { type: "plan.change", tenantId: "t-delta", planId: "plan-growth" }),
    /already on/i,
  );
});

test("plan edits bump the version so spokes can tell", () => {
  const data = dataset();
  const plan = planById(data, "plan-growth");
  const applied = applyCommand(data, founder, {
    type: "plan.update",
    planId: plan.id,
    patch: { priceUgx: 130_000 },
  });
  const next = planById(applied.data, plan.id);
  assert.equal(next.priceUgx, 130_000);
  assert.equal(next.version, plan.version + 1);
  assert.match(applied.message, /version/);
});

test("creating a plan refuses a duplicate name", () => {
  const data = dataset();
  const input = {
    name: "Starter",
    tier: "starter" as const,
    priceUgx: 10_000,
    interval: "monthly" as const,
    branchLimit: 1,
    seatLimit: 2,
    trialDays: 7,
    notes: "",
    features: ["pos" as const],
  };
  assert.throws(() => applyCommand(data, founder, { type: "plan.create", input }), /already exists/i);
  const applied = applyCommand(data, founder, { type: "plan.create", input: { ...input, name: "Kiosk" } });
  assert.ok(applied.data.plans.some((p) => p.name === "Kiosk"));
  assert.equal(applied.audit[0]!.action, "plan.create");
});

test("entitlement changes are audited per direction", () => {
  const data = dataset();
  const granted = applyCommand(data, support, {
    type: "entitlements.set",
    tenantId: "t-delta",
    granted: ["efris"],
    revoked: [],
  });
  assert.equal(granted.audit[0]!.action, "entitlement.grant");
  assert.ok(tenantById(granted.data, "t-delta").entitlements.granted.includes("efris"));

  // A grant for one feature and a revocation for another travel together.
  const mixed = applyCommand(granted.data, support, {
    type: "entitlements.set",
    tenantId: "t-gg",
    granted: ["efris"],
    revoked: ["tax"],
  });
  const overrides = tenantById(mixed.data, "t-gg").entitlements;
  assert.deepEqual(overrides.granted, ["efris"]);
  assert.deepEqual(overrides.revoked, ["tax"]);
});

test("tenant creation issues the next account number and audits who did it", () => {
  const data = dataset();
  const highest = Math.max(...data.tenants.map((t) => Number(t.accountNo.slice(4))));
  const applied = applyCommand(data, founder, {
    type: "tenant.create",
    input: {
      name: "Nakawa Farm Supply",
      category: "agro_inputs",
      district: "Kampala",
      ownerName: "Sarah Nabbosa",
      ownerPhone: "+256 701 234 567",
      ownerEmail: "sarah@nakawa.ug",
      planId: "plan-growth",
      startTrial: true,
      seats: 2,
      branches: 1,
      notes: "Referred by G&G",
    },
  });
  const created = applied.data.tenants[0]!;
  assert.equal(created.accountNo, `HAX-${highest + 1}`);
  assert.equal(created.status, "trial");
  assert.ok(created.trialEndsAt);
  assert.equal(applied.audit[0]!.action, "tenant.create");
  assert.equal(applied.audit[0]!.tenantName, "Nakawa Farm Supply");
});

/* -------------------------------------------------------------------------- */
/*  Maintenance                                                               */
/* -------------------------------------------------------------------------- */

test("maintenance windows: platform wins over a client window", () => {
  const data = dataset();
  const now = new Date("2026-06-01T12:00:00Z");
  const windowed = applyCommand(data, support, {
    type: "maintenance.set",
    tenantId: "t-kasese",
    maintenance: {
      enabled: true,
      title: "Stock take",
      message: "Back at six.",
      startsAt: new Date(now.getTime() - 60_000).toISOString(),
      endsAt: new Date(now.getTime() + 3_600_000).toISOString(),
      scope: "tenant",
      features: [],
      allowAdminPreview: true,
      readOnly: true,
      updatedBy: "Aisha Nakato",
      updatedAt: now.toISOString(),
    },
  });
  const tenant = tenantById(windowed.data, "t-kasese");
  const state = maintenanceFor(tenant, windowed.data.platform, now);
  assert.equal(state.active, true);
  assert.equal(state.scope, "tenant");
  assert.equal(state.readOnly, true);

  const platformOn: HubData = {
    ...windowed.data,
    platform: { ...windowed.data.platform, active: true, startsAt: new Date(now.getTime() - 1000).toISOString(), endsAt: null },
  };
  assert.equal(maintenanceFor(tenant, platformOn.platform, now).scope, "platform");
});

test("a window with no message is refused", () => {
  const data = dataset();
  assert.throws(
    () =>
      applyCommand(data, support, {
        type: "maintenance.set",
        tenantId: "t-gg",
        maintenance: {
          enabled: true,
          title: "Update",
          message: "   ",
          startsAt: new Date().toISOString(),
          endsAt: null,
          scope: "tenant",
          features: [],
          allowAdminPreview: false,
          readOnly: true,
          updatedBy: support.name,
          updatedAt: new Date().toISOString(),
        },
      }),
    /message/i,
  );
});

test("platform switch is audited at platform scope", () => {
  const data = dataset();
  const applied = applyCommand(data, founder, {
    type: "maintenance.platform",
    patch: { active: true, readOnly: true, title: "Upgrade", message: "Back by six." },
  });
  assert.equal(applied.data.platform.active, true);
  assert.equal(applied.audit[0]!.scope, "platform");
  assert.equal(applied.audit[0]!.tenantId, null);
});

/* -------------------------------------------------------------------------- */
/*  Sync contract                                                             */
/* -------------------------------------------------------------------------- */

test("payload: features follow entitlements and maintenance follows the clock", () => {
  const data = dataset();
  const tenant = tenantById(data, "t-ntinda");
  const payload = buildSyncPayload(tenant, planById(data, tenant.planId), data.platform);
  assert.equal(payload.schema, "hax.hub/v1");
  assert.equal(payload.tenant.accountNo, tenant.accountNo);
  assert.equal(payload.maintenance.active, true, "the seeded Ntinda window should be live");
  assert.ok(payload.subscription.expiresAt > Date.now());
  assert.deepEqual(validateSyncPayload(payload), []);
});

test("payload validation catches a broken account number and a stale expiry", () => {
  const data = dataset();
  const tenant = tenantById(data, "t-gg");
  const payload = buildSyncPayload(tenant, planById(data, tenant.planId), data.platform);
  const broken = {
    ...payload,
    tenant: { ...payload.tenant, accountNo: "1001" },
    subscription: { ...payload.subscription, expiresAt: Date.now() - 1000 },
  };
  const issues = validateSyncPayload(broken);
  assert.ok(issues.some((i) => i.field === "tenant.accountNo"));
  assert.ok(issues.some((i) => i.field === "subscription.expiresAt"));
});

test("contract test writes one audit row and returns the payload", () => {
  const data = dataset();
  const applied = applyCommand(data, support, { type: "contract.test", tenantId: "t-gg" });
  assert.ok(applied.result);
  assert.equal(applied.result!.issues.length, 0);
  assert.equal(applied.audit.length, 1);
  assert.equal(applied.audit[0]!.action, "contract.test");
  assert.equal(applied.data.audit.length, data.audit.length, "the caller appends the row");
});

/* -------------------------------------------------------------------------- */
/*  Search, KPIs, exports                                                     */
/* -------------------------------------------------------------------------- */

test("search matches name, account number, owner, phone and district", () => {
  const data = dataset();
  assert.equal(searchTenants(data.tenants, { q: "kikuubo" }).length, 1);
  assert.equal(searchTenants(data.tenants, { q: "HAX-1042" }).length, 1);
  assert.equal(searchTenants(data.tenants, { q: "namutebi" }).length, 1);
  assert.equal(searchTenants(data.tenants, { q: "772 411" }).length, 1);
  assert.ok(searchTenants(data.tenants, { q: "kampala" }).length >= 4);
  // Case and spacing do not matter.
  assert.equal(searchTenants(data.tenants, { q: "  G&G   WHOLE " }).length, 1);
});

test("filters compose and the attention filter is the call list", () => {
  const data = dataset();
  const grace = searchTenants(data.tenants, { status: "grace_period" });
  assert.ok(grace.length >= 1);
  assert.ok(grace.every((t) => t.status === "grace_period"));

  const attention = searchTenants(data.tenants, { status: "attention" });
  assert.ok(attention.every((t) => ["grace_period", "suspended", "expired"].includes(t.status)));

  const down = searchTenants(data.tenants, { health: "down" });
  assert.ok(down.length >= 2);

  const combo = searchTenants(data.tenants, { status: "trading", district: "Kampala" });
  assert.ok(combo.every((t) => t.district === "Kampala"));
  assert.equal(searchTenants(data.tenants, { q: "no-such-shop-anywhere" }).length, 0);

  const stale = searchTenants(data.tenants, { sync: "stale" });
  assert.ok(stale.every((t) => Date.now() - new Date(t.lastSyncAt).getTime() > 7 * 86_400_000));
  assert.ok(stale.some((t) => t.name === "Kasese Workshop & Welding"));
  const quietWeek = searchTenants(data.tenants, { sync: "week" });
  assert.ok(quietWeek.some((t) => t.name === "Lyantonde Grain Millers"));

  const overLimit = searchTenants(data.tenants, { usage: "over" }, data.plans);
  assert.ok(overLimit.every((t) => {
    const plan = data.plans.find((p) => p.id === t.planId)!;
    return t.seats.used > plan.seatLimit || t.branches.used > plan.branchLimit;
  }));
  const atSeats = searchTenants(data.tenants, { usage: "seat_limit" }, data.plans);
  assert.ok(atSeats.length >= 1);
});

test("KPIs add up to the registry", () => {
  const data = dataset();
  const k = computeKpis(data.tenants, data.plans, data.platform, data.health);
  assert.equal(k.tenants, data.tenants.length);
  const counted = data.tenants.filter((t) => t.status === "active").length;
  assert.equal(k.activeSubscriptions, counted);
  assert.ok(k.mrrUgx > 0);
  assert.ok(k.expiringSoon >= 1, "the seed includes a trial inside 14 days");
});

test("audit search filters by action, tenant and free text", () => {
  const data = dataset();
  const suspends = searchAudit(data.audit, { action: "subscription.suspend" });
  assert.ok(suspends.length >= 1);
  assert.ok(suspends.every((e) => e.action === "subscription.suspend"));

  const forTenant = searchAudit(data.audit, { tenantId: "t-ntinda" });
  assert.ok(forTenant.every((e) => e.tenantId === "t-ntinda"));

  const text = searchAudit(data.audit, { q: "grace" });
  assert.ok(text.length >= 1);

  const sorted = searchAudit(data.audit, {});
  assert.equal(sorted[0]!.at >= sorted[sorted.length - 1]!.at, true, "newest first");
});

test("CSV export quotes commas and quotes in business names", () => {
  const data = dataset();
  const nasty: Tenant = { ...tenantById(data, "t-gg"), name: 'G&G, "Wholesale"' };
  const csv = tenantsCsv([nasty], data.plans);
  assert.match(csv, /"G&G, ""Wholesale"""/);
  assert.match(csv, /"HAX-1001"/);
  const audit = auditCsv(data.audit.slice(0, 2));
  assert.equal(audit.split("\n").length, 3);
});

test("formatting helpers do not lie", () => {
  assert.equal(ugx(45_000), "UGX 45,000");
  assert.equal(daysUntil(new Date(Date.now() + 2 * 86_400_000).toISOString()), 2);
});

/* -------------------------------------------------------------------------- */
/*  Rendering (string level, no DOM)                                          */
/* -------------------------------------------------------------------------- */

function stateWith(overrides: Partial<HubState["ui"]> = {}): HubState {
  return {
    status: "ready",
    error: null,
    session: {
      operatorId: founder.id,
      name: founder.name,
      email: founder.email,
      role: founder.role,
      startedAt: new Date().toISOString(),
    },
    data: dataset(),
    ui: {
      screen: "overview",
      tenantId: null,
      modal: { kind: "none" },
      toast: null,
      busy: false,
      filter: {
        q: "",
        status: "all",
        planId: "all",
        health: "all",
        district: "all",
        maintenance: "all",
        sync: "all",
        usage: "all",
      },
      auditFilter: { q: "", action: "all", tenantId: "all", operatorId: "all" },
      billingTab: "attention",
      contractTenantId: "t-gg",
      navOpen: false,
      ...overrides,
    },
  };
}

const screens = [
  ["overview", renderOverview],
  ["tenants", renderTenants],
  ["billing", renderBilling],
  ["maintenance", renderMaintenance],
  ["contract", renderContract],
  ["audit", renderAudit],
  ["settings", (s: HubState) => renderSettings(s, { mode: "local", label: "test store", canReset: true })],
] as const;

test("every screen renders real content, with no undefined leaking into markup", () => {
  for (const [name, render] of screens) {
    const markup = render(stateWith()).value;
    assert.ok(markup.length > 500, `${name} rendered almost nothing`);
    assert.ok(!markup.includes("undefined"), `${name} printed undefined`);
    assert.ok(!markup.includes("[object Object]"), `${name} printed an object`);
    assert.ok(!markup.includes("NaN"), `${name} printed NaN`);
    assert.ok(markup.includes("class="), `${name} has no markup`);
  }
});

test("overview names the shops that need a call", () => {
  const markup = renderOverview(stateWith()).value;
  assert.ok(markup.includes("Needs attention"));
  assert.ok(markup.includes("Lyantonde Grain Millers"), "a shop that is offline must appear");
  assert.ok(markup.includes("Spoke health"));
});

test("directory renders the filter controls and every client", () => {
  const markup = renderTenants(stateWith()).value;
  for (const t of dataset().tenants) {
    const escaped = t.name.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    assert.ok(markup.includes(escaped), `${t.name} missing from the directory`);
  }
  assert.ok(markup.includes("Status"));
  assert.ok(markup.includes("Export CSV"));
});

test("inspector renders subscription, entitlements, maintenance and audit sections", () => {
  const markup = renderInspector(stateWith({ tenantId: "t-ntinda" })).value;
  assert.ok(markup.includes("Ntinda Pharmacy Plus"));
  assert.ok(!markup.includes("undefined"));
  assert.ok(markup.includes("Entitlements"));
  assert.ok(markup.includes("Maintenance"));
  assert.ok(markup.includes("Sync & contract"));
  assert.ok(markup.includes("Danger zone"));
  assert.ok(markup.includes("Stock take"), "the live window should be visible in the inspector");
});

test("a client with no window renders the schedule affordance, not a broken panel", () => {
  const markup = renderInspector(stateWith({ tenantId: "t-gg" })).value;
  assert.ok(markup.includes("Schedule a window"));
});

test("audit screen lists the log and its filters", () => {
  const markup = renderAudit(stateWith({ screen: "audit" })).value;
  assert.ok(markup.includes("Audit log"));
  assert.ok(markup.includes("Append-only"));
  assert.ok(markup.includes("Export CSV"));
});

test("contract screen shows the payload and the field reference", () => {
  const markup = renderContract(stateWith({ screen: "contract" })).value;
  assert.ok(markup.includes("hax.hub/v1"));
  assert.ok(markup.includes("entitlements.features"));
  assert.ok(markup.includes("Fleet check"));
  assert.ok(markup.includes("schema"));
});

test("every modal renders without leaking undefined", () => {
  const modals: HubState["ui"]["modal"][] = [
    { kind: "add-tenant" },
    { kind: "edit-tenant", tenantId: "t-gg" },
    { kind: "change-plan", tenantId: "t-gg" },
    { kind: "edit-plan", planId: "plan-pro" },
    { kind: "new-plan" },
    { kind: "trial", tenantId: "t-mirembe" },
    { kind: "grace", tenantId: "t-gg" },
    { kind: "suspend", tenantId: "t-gg" },
    { kind: "cancel", tenantId: "t-gg" },
    { kind: "maintenance", tenantId: "t-kasese" },
    { kind: "platform-maintenance" },
    { kind: "audit-detail", entryId: AUDIT[0]!.id },
    { kind: "reset-demo" },
    {
      kind: "confirm",
      title: "Confirm",
      body: "Because",
      confirmLabel: "Do it",
      tone: "danger",
      command: { type: "subscription.reactivate", tenantId: "t-sunrise" },
    },
  ];
  for (const modal of modals) {
    const markup = renderModal(stateWith({ modal })).value;
    assert.ok(markup.length > 200, `${modal.kind} rendered nothing`);
    assert.ok(!markup.includes("undefined"), `${modal.kind} printed undefined`);
    assert.ok(!markup.includes("NaN"), `${modal.kind} printed NaN`);
  }
});

test("HTML from a client name is escaped everywhere it is printed", () => {
  const base = dataset();
  const hostile: Tenant = {
    ...tenantById(base, "t-gg"),
    name: '<img src=x onerror="alert(1)">',
    notes: "<script>alert(2)</script>",
  };
  const data = { ...base, tenants: [hostile, ...base.tenants] };
  const state = { ...stateWith({ tenantId: hostile.id }), data };
  const drawer = renderInspector(state).value;
  assert.ok(!drawer.includes("<img src=x"), "the drawer must escape the business name");
  assert.ok(drawer.includes("&lt;img src=x"));
  const directory = renderTenants({ ...state, ui: { ...state.ui, tenantId: null } }).value;
  assert.ok(!directory.includes("<script>alert(2)</script>"));
});

test("audit labels exist for every action the engine can emit", () => {
  const used: AuditEntry["action"][] = [
    "tenant.create",
    "tenant.update",
    "plan.create",
    "plan.change",
    "plan.update",
    "subscription.activate",
    "subscription.extend_trial",
    "subscription.grace",
    "subscription.suspend",
    "subscription.reactivate",
    "subscription.cancel",
    "entitlement.grant",
    "entitlement.revoke",
    "maintenance.toggle",
    "maintenance.schedule",
    "operator.signin",
    "operator.signout",
    "contract.test",
  ];
  for (const action of used) assert.ok(ACTION_LABEL[action], `no label for ${action}`);
});
