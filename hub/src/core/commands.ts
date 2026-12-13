/**
 * Every write the Hub can make, as one pure function.
 *
 * `applyCommand(data, operator, command)` returns the next data set plus the
 * audit rows the change produced — nothing else. Both adapters run it: the local
 * one in the browser, the future server one behind a REST endpoint. That means
 * the audit log cannot be forgotten by a screen, and the rules a support agent
 * is held to are the same rules whether the Hub is offline or talking to Postgres.
 */
import {
  type AuditAction,
  type AuditEntry,
  type BusinessCategory,
  type ContractIssue,
  type Feature,
  type Operator,
  type Plan,
  type PlatformMaintenance,
  type SubscriptionStatus,
  type SyncPayload,
  type HealthSample,
  type PlatformEvent,
  type ReleaseNote,
  type Tenant,
  type TenantMaintenance,
} from "../types";
import {
  addDays,
  buildSyncPayload,
  can,
  type HubCapability,
  maintenanceFor,
  nextRenewal,
  sanitiseOverrides,
  validateSyncPayload,
} from "./hub";

export class HubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubError";
  }
}

export type HubData = {
  operators: Operator[];
  plans: Plan[];
  tenants: Tenant[];
  platform: PlatformMaintenance;
  health: HealthSample[];
  events: PlatformEvent[];
  audit: AuditEntry[];
  releases: ReleaseNote[];
};

export type NewTenantInput = {
  name: string;
  category: BusinessCategory;
  district: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  planId: string;
  startTrial: boolean;
  seats: number;
  branches: number;
  notes: string;
};

export type TenantPatch = Partial<
  Pick<
    Tenant,
    "name" | "category" | "district" | "ownerName" | "ownerPhone" | "ownerEmail" | "notes"
  >
> & { seats?: number; branches?: number };

export type PlanPatch = Partial<
  Pick<
    Plan,
    "name" | "tier" | "priceUgx" | "branchLimit" | "seatLimit" | "trialDays" | "notes" | "features" | "interval"
  >
>;

export type NewPlanInput = {
  name: string;
  tier: Plan["tier"];
  priceUgx: number;
  interval: Plan["interval"];
  branchLimit: number;
  seatLimit: number;
  trialDays: number;
  notes: string;
  features: Feature[];
};

export type HubCommand =
  | { type: "tenant.create"; input: NewTenantInput }
  | { type: "tenant.update"; tenantId: string; patch: TenantPatch }
  | { type: "plan.change"; tenantId: string; planId: string }
  | { type: "plan.create"; input: NewPlanInput }
  | { type: "plan.update"; planId: string; patch: PlanPatch }
  | {
      type: "subscription.activate";
      tenantId: string;
      planId: string;
      trial: boolean;
    }
  | { type: "subscription.extend_trial"; tenantId: string; days: number }
  | { type: "subscription.grace"; tenantId: string; days: number; reason: string }
  | { type: "subscription.suspend"; tenantId: string; reason: string }
  | { type: "subscription.reactivate"; tenantId: string }
  | { type: "subscription.cancel"; tenantId: string; reason: string }
  | { type: "entitlements.set"; tenantId: string; granted: Feature[]; revoked: Feature[] }
  | { type: "maintenance.set"; tenantId: string; maintenance: TenantMaintenance | null }
  | { type: "maintenance.platform"; patch: Partial<PlatformMaintenance> }
  | { type: "contract.test"; tenantId: string };

export type Applied = {
  data: HubData;
  audit: AuditEntry[];
  /** Words for the toast. */
  message: string;
  /** Payload returned to the caller for the contract test. */
  result?: { payload: SyncPayload; issues: ContractIssue[] };
};

const uid = (prefix: string): string => {
  const rnd =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(16).slice(2, 10);
  return `${prefix}-${rnd}`;
};

const nowIso = (now: Date) => now.toISOString();

const featureList = (list: Feature[] | undefined): Feature[] => [...new Set(list ?? [])].sort();

function requireTenant(data: HubData, tenantId: string): Tenant {
  const t = data.tenants.find((x) => x.id === tenantId);
  if (!t) throw new HubError("That client is no longer in the registry. Refresh and try again.");
  return t;
}

function requirePlan(data: HubData, planId: string): Plan {
  const p = data.plans.find((x) => x.id === planId);
  if (!p) throw new HubError("That plan does not exist.");
  return p;
}

const audit = (
  operator: Operator,
  action: AuditAction,
  scope: "platform" | "tenant",
  tenant: Tenant | null,
  entity: string,
  summary: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  at: string,
): AuditEntry => ({
  id: uid("au"),
  at,
  operatorId: operator.id,
  operatorName: operator.name,
  operatorRole: operator.role,
  action,
  scope,
  tenantId: tenant?.id ?? null,
  tenantName: tenant?.name ?? null,
  entity,
  summary,
  before,
  after,
});

function guard(operator: Operator, capability: HubCapability): void {
  if (!can(operator.role, capability))
    throw new HubError(
      `Your role (${operator.role}) cannot perform this action. Ask a founder to do it, or sign in with an account that can.`,
    );
}

const replaceTenant = (data: HubData, next: Tenant): HubData => ({
  ...data,
  tenants: data.tenants.map((t) => (t.id === next.id ? next : t)),
});

/**
 * Putting a tenant back on the road after a gap: a fresh billing period counted
 * from today, and every trace of the interruption cleared. The prior status is
 * in the audit row, not in the record — the record describes now.
 */
function activated(tenant: Tenant, plan: Plan, status: SubscriptionStatus, now: Date): Tenant {
  return {
    ...tenant,
    status,
    renewalAt: nextRenewal(plan, now),
    graceUntil: null,
    suspendedAt: null,
    suspendedReason: null,
    trialEndsAt: status === "trial" ? addDays(now.toISOString(), plan.trialDays) : null,
  };
}

export function applyCommand(
  data: HubData,
  operator: Operator,
  command: HubCommand,
  now = new Date(),
): Applied {
  const at = nowIso(now);

  switch (command.type) {
    /* ------------------------------------------------------------------ */
    case "tenant.create": {
      guard(operator, "tenant.create");
      const input = command.input;
      const plan = requirePlan(data, input.planId);
      if (!input.name.trim()) throw new HubError("A business name is required.");
      if (!input.ownerName.trim()) throw new HubError("The owner's name is required.");
      if (!/^\+?[0-9 ()-]{9,}$/.test(input.ownerPhone.trim()))
        throw new HubError("Enter a phone number the owner actually answers.");
      const highest = data.tenants.reduce((max, t) => {
        const n = Number(t.accountNo.replace(/\D/g, ""));
        return Number.isFinite(n) ? Math.max(max, n) : max;
      }, 1000);
      const accountNo = `HAX-${highest + 1}`;
      const base: Tenant = {
        id: uid("t"),
        accountNo,
        name: input.name.trim(),
        category: input.category,
        district: input.district.trim() || "Kampala",
        ownerName: input.ownerName.trim(),
        ownerPhone: input.ownerPhone.trim(),
        ownerEmail: input.ownerEmail.trim(),
        planId: plan.id,
        status: input.startTrial ? "trial" : "active",
        billingStartedAt: at,
        renewalAt: input.startTrial ? addDays(at, plan.trialDays) : nextRenewal(plan, now),
        trialEndsAt: input.startTrial ? addDays(at, plan.trialDays) : null,
        graceUntil: null,
        suspendedAt: null,
        suspendedReason: null,
        seats: { used: Math.max(1, input.seats) },
        branches: { used: Math.max(1, input.branches) },
        entitlements: { granted: [], revoked: [] },
        maintenance: null,
        lastActiveAt: at,
        lastSyncAt: at,
        syncLatencyMs: 0,
        health: "degraded",
        notes: input.notes.trim(),
        createdAt: at,
      };
      return {
        data: { ...data, tenants: [base, ...data.tenants] },
        audit: [
          audit(
            operator,
            "tenant.create",
            "tenant",
            base,
            "tenant",
            `${base.name} onboarded on ${plan.name}${input.startTrial ? " (trial)" : ""}`,
            null,
            { accountNo, plan: plan.name, status: base.status, owner: base.ownerName },
            at,
          ),
        ],
        message: `${base.name} added as ${accountNo}.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "tenant.update": {
      guard(operator, "tenant.update");
      const tenant = requireTenant(data, command.tenantId);
      const p = command.patch;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const next: Tenant = { ...tenant };

      const set = <K extends keyof Tenant>(key: K, value: Tenant[K], label: string) => {
        if (JSON.stringify(tenant[key]) === JSON.stringify(value)) return;
        before[label] = tenant[key];
        after[label] = value;
        next[key] = value;
      };

      if (p.name !== undefined) {
        if (!p.name.trim()) throw new HubError("The business name cannot be blank.");
        set("name", p.name.trim(), "name");
      }
      if (p.ownerName !== undefined) {
        if (!p.ownerName.trim()) throw new HubError("The owner's name cannot be blank.");
        set("ownerName", p.ownerName.trim(), "ownerName");
      }
      if (p.ownerPhone !== undefined) set("ownerPhone", p.ownerPhone.trim(), "ownerPhone");
      if (p.ownerEmail !== undefined) set("ownerEmail", p.ownerEmail.trim(), "ownerEmail");
      if (p.district !== undefined) set("district", p.district.trim(), "district");
      if (p.category !== undefined) set("category", p.category, "category");
      if (p.notes !== undefined) set("notes", p.notes, "notes");
      if (p.seats !== undefined) {
        if (p.seats < 1) throw new HubError("A branch needs at least one seat.");
        set("seats", { used: p.seats }, "seats");
      }
      if (p.branches !== undefined) {
        if (p.branches < 1) throw new HubError("A client needs at least one branch.");
        set("branches", { used: p.branches }, "branches");
      }
      if (Object.keys(after).length === 0)
        throw new HubError("Nothing changed — edit a field before saving.");

      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "tenant.update",
            "tenant",
            next,
            "tenant",
            `Profile updated: ${Object.keys(after).join(", ")}`,
            before,
            after,
            at,
          ),
        ],
        message: "Client profile saved.",
      };
    }

    /* ------------------------------------------------------------------ */
    case "plan.change": {
      guard(operator, "plan.change");
      const tenant = requireTenant(data, command.tenantId);
      const plan = requirePlan(data, command.planId);
      if (tenant.planId === plan.id) throw new HubError(`${tenant.name} is already on ${plan.name}.`);
      const old = requirePlan(data, tenant.planId);
      const next: Tenant = {
        ...tenant,
        planId: plan.id,
        // A downgrade below current usage is allowed but flagged in the note the
        // operator sees, because silently deleting branches is not our call.
        renewalAt:
          tenant.status === "active" || tenant.status === "trial"
            ? nextRenewal(plan, now)
            : tenant.renewalAt,
      };
      const over = tenant.branches.used > plan.branchLimit || tenant.seats.used > plan.seatLimit;
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "plan.change",
            "tenant",
            next,
            "tenant.plan",
            `Plan ${old.name} → ${plan.name}${over ? " (usage now exceeds the new limits)" : ""}`,
            { plan: old.name, priceUgx: old.priceUgx },
            { plan: plan.name, priceUgx: plan.priceUgx },
            at,
          ),
        ],
        message: over
          ? `${next.name} is on ${plan.name}, but is over its limit — trim seats or branches.`
          : `${next.name} moved to ${plan.name}.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "plan.create": {
      guard(operator, "plan.update");
      const input = command.input;
      if (!input.name.trim()) throw new HubError("Give the plan a name a client would recognise.");
      if (data.plans.some((p) => p.name.toLowerCase() === input.name.trim().toLowerCase()))
        throw new HubError("A plan with that name already exists.");
      if (input.priceUgx < 0) throw new HubError("A price cannot be negative.");
      if (input.branchLimit < 1 || input.seatLimit < 1)
        throw new HubError("Every plan needs at least one branch and one seat.");
      const plan: Plan = {
        id: uid("plan"),
        tier: input.tier,
        name: input.name.trim(),
        priceUgx: Math.round(input.priceUgx),
        interval: input.interval,
        branchLimit: input.branchLimit,
        seatLimit: input.seatLimit,
        features: featureList(input.features) as Feature[],
        trialDays: input.trialDays,
        notes: input.notes.trim(),
        version: 1,
        updatedAt: at,
      };
      return {
        data: { ...data, plans: [...data.plans, plan] },
        audit: [
          audit(
            operator,
            "plan.create",
            "platform",
            null,
            plan.id,
            `${plan.name} created at ${plan.priceUgx} UGX/${plan.interval === "yearly" ? "year" : "month"}`,
            null,
            { name: plan.name, priceUgx: plan.priceUgx, tier: plan.tier, features: plan.features.length },
            at,
          ),
        ],
        message: `${plan.name} is available to assign to a client.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "plan.update": {
      guard(operator, "plan.update");
      const plan = requirePlan(data, command.planId);
      const p = command.patch;
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      const next: Plan = { ...plan };

      const set = <K extends keyof Plan>(key: K, value: Plan[K], label: string) => {
        if (JSON.stringify(plan[key]) === JSON.stringify(value)) return;
        before[label] = plan[key];
        after[label] = value;
        next[key] = value;
      };

      if (p.name !== undefined) set("name", p.name.trim(), "name");
      if (p.tier !== undefined) set("tier", p.tier, "tier");
      if (p.priceUgx !== undefined) {
        if (p.priceUgx < 0) throw new HubError("A price cannot be negative.");
        set("priceUgx", Math.round(p.priceUgx), "priceUgx");
      }
      if (p.branchLimit !== undefined) {
        if (p.branchLimit < 1) throw new HubError("Every plan needs at least one branch.");
        set("branchLimit", p.branchLimit, "branchLimit");
      }
      if (p.seatLimit !== undefined) {
        if (p.seatLimit < 1) throw new HubError("Every plan needs at least one seat.");
        set("seatLimit", p.seatLimit, "seatLimit");
      }
      if (p.trialDays !== undefined) {
        if (p.trialDays < 0 || p.trialDays > 90) throw new HubError("Trials run 0–90 days.");
        set("trialDays", p.trialDays, "trialDays");
      }
      if (p.notes !== undefined) set("notes", p.notes, "notes");
      if (p.interval !== undefined) set("interval", p.interval, "interval");
      if (p.features !== undefined) set("features", featureList(p.features) as Feature[], "features");
      if (Object.keys(after).length === 0) throw new HubError("Nothing changed on this plan.");

      next.version = plan.version + 1;
      next.updatedAt = at;

      return {
        data: { ...data, plans: data.plans.map((x) => (x.id === plan.id ? next : x)) },
        audit: [
          audit(
            operator,
            "plan.update",
            "platform",
            null,
            plan.id,
            `${plan.name} updated (now v${next.version})`,
            before,
            after,
            at,
          ),
        ],
        message: `${next.name} saved as version ${next.version}. Spokes pick it up on their next sync.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "subscription.activate": {
      guard(operator, "subscription.activate");
      const tenant = requireTenant(data, command.tenantId);
      const plan = requirePlan(data, command.planId);
      const status: SubscriptionStatus = command.trial ? "trial" : "active";
      const next = activated({ ...tenant, planId: plan.id }, plan, status, now);
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "subscription.activate",
            "tenant",
            next,
            "tenant.status",
            command.trial
              ? `Trial started on ${plan.name} — ${plan.trialDays} days`
              : `Subscription activated on ${plan.name}`,
            { status: tenant.status },
            {
              status,
              plan: plan.name,
              renewalAt: next.renewalAt,
              trialEndsAt: next.trialEndsAt,
            },
            at,
          ),
        ],
        message: command.trial
          ? `Trial running until ${new Date(next.trialEndsAt ?? at).toDateString()}.`
          : `Active on ${plan.name}; next renewal ${new Date(next.renewalAt).toDateString()}.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "subscription.extend_trial": {
      guard(operator, "subscription.extend");
      const tenant = requireTenant(data, command.tenantId);
      if (tenant.status !== "trial")
        throw new HubError("Only a trial can be extended. Activate the client first.");
      if (command.days < 1 || command.days > 60) throw new HubError("Extend by 1–60 days.");
      const from = tenant.trialEndsAt && new Date(tenant.trialEndsAt) > now ? tenant.trialEndsAt : at;
      const trialEndsAt = addDays(from, command.days);
      const next: Tenant = { ...tenant, trialEndsAt, renewalAt: trialEndsAt };
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "subscription.extend_trial",
            "tenant",
            next,
            "tenant.trialEndsAt",
            `Trial extended by ${command.days} day${command.days === 1 ? "" : "s"}`,
            { trialEndsAt: tenant.trialEndsAt },
            { trialEndsAt },
            at,
          ),
        ],
        message: `Trial now ends ${new Date(trialEndsAt).toDateString()}.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "subscription.grace": {
      guard(operator, "subscription.extend");
      const tenant = requireTenant(data, command.tenantId);
      if (tenant.status === "cancelled")
        throw new HubError("This client cancelled. Reactivate before granting grace.");
      if (command.days < 1 || command.days > 30) throw new HubError("Grace runs 1–30 days.");
      if (!command.reason.trim()) throw new HubError("Say why grace is being granted — it goes in the log.");
      const graceUntil = addDays(at, command.days);
      const next: Tenant = {
        ...tenant,
        status: "grace_period",
        graceUntil,
        suspendedAt: null,
        suspendedReason: null,
      };
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "subscription.grace",
            "tenant",
            next,
            "tenant.status",
            `${command.days} days of grace: ${command.reason.trim()}`,
            { status: tenant.status },
            { status: "grace_period", graceUntil },
            at,
          ),
        ],
        message: `Grace until ${new Date(graceUntil).toDateString()} — shop stays open.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "subscription.suspend": {
      guard(operator, "subscription.suspend");
      const tenant = requireTenant(data, command.tenantId);
      if (tenant.status === "suspended") throw new HubError("This client is already suspended.");
      if (!command.reason.trim())
        throw new HubError("A suspension needs a reason. The owner will ask, and the log will be read.");
      const next: Tenant = {
        ...tenant,
        status: "suspended",
        suspendedAt: at,
        suspendedReason: command.reason.trim(),
      };
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "subscription.suspend",
            "tenant",
            next,
            "tenant.status",
            `Access suspended: ${command.reason.trim()}`,
            { status: tenant.status },
            { status: "suspended", suspendedAt: at, suspendedReason: command.reason.trim() },
            at,
          ),
        ],
        message: `${next.name} is suspended. The spoke blocks writes on its next sync.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "subscription.reactivate": {
      guard(operator, "subscription.activate");
      const tenant = requireTenant(data, command.tenantId);
      if (["active", "trial"].includes(tenant.status))
        throw new HubError("This client is already trading.");
      const plan = requirePlan(data, tenant.planId);
      const next = activated(tenant, plan, "active", now);
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "subscription.reactivate",
            "tenant",
            next,
            "tenant.status",
            `Reactivated on ${plan.name}`,
            { status: tenant.status, suspendedReason: tenant.suspendedReason },
            { status: "active", renewalAt: next.renewalAt },
            at,
          ),
        ],
        message: `${next.name} is live again; next renewal ${new Date(next.renewalAt).toDateString()}.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "subscription.cancel": {
      guard(operator, "subscription.suspend");
      const tenant = requireTenant(data, command.tenantId);
      if (tenant.status === "cancelled") throw new HubError("Already cancelled.");
      if (!command.reason.trim()) throw new HubError("Record why they left — win-back calls start here.");
      const next: Tenant = { ...tenant, status: "cancelled", trialEndsAt: null, graceUntil: null };
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            "subscription.cancel",
            "tenant",
            next,
            "tenant.status",
            `Cancelled: ${command.reason.trim()}`,
            { status: tenant.status },
            { status: "cancelled" },
            at,
          ),
        ],
        message: `${next.name} cancelled. Data is retained for 90 days.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "entitlements.set": {
      guard(operator, "entitlement.change");
      const tenant = requireTenant(data, command.tenantId);
      const plan = requirePlan(data, tenant.planId);
      const nextOverrides = sanitiseOverrides({
        granted: command.granted,
        revoked: command.revoked,
      });
      const beforeGranted = tenant.entitlements.granted;
      const beforeRevoked = tenant.entitlements.revoked;
      if (
        JSON.stringify(featureList(beforeGranted)) === JSON.stringify(featureList(nextOverrides.granted)) &&
        JSON.stringify(featureList(beforeRevoked)) === JSON.stringify(featureList(nextOverrides.revoked))
      )
        throw new HubError("Those entitlements are already set that way.");
      const next: Tenant = { ...tenant, entitlements: nextOverrides };
      const added = nextOverrides.granted.filter((f) => !beforeGranted.includes(f));
      const removed = nextOverrides.revoked.filter((f) => !beforeRevoked.includes(f));
      const action: AuditAction = removed.length > added.length ? "entitlement.revoke" : "entitlement.grant";
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            action,
            "tenant",
            next,
            "tenant.entitlements",
            [
              added.length ? `granted ${added.join(", ")}` : "",
              removed.length ? `revoked ${removed.join(", ")}` : "",
            ]
              .filter(Boolean)
              .join("; ") || `overrides cleared (plan ${plan.name})`,
            { granted: beforeGranted, revoked: beforeRevoked },
            { granted: nextOverrides.granted, revoked: nextOverrides.revoked },
            at,
          ),
        ],
        message: "Entitlements saved. The client sees the change on its next sync.",
      };
    }

    /* ------------------------------------------------------------------ */
    case "maintenance.set": {
      guard(operator, "maintenance.toggle");
      const tenant = requireTenant(data, command.tenantId);
      const m = command.maintenance;
      if (m && m.enabled) {
        if (!m.title.trim()) throw new HubError("Give the window a title — it is the screen the shop sees.");
        if (!m.message.trim()) throw new HubError("The message is what customers read. Write it in plain words.");
        if (m.scope === "feature" && m.features.length === 0)
          throw new HubError("Pick at least one feature to pause, or switch the whole shop.");
        if (m.endsAt && new Date(m.endsAt) <= new Date(m.startsAt))
          throw new HubError("The window has to end after it starts.");
      }
      const next: Tenant = { ...tenant, maintenance: m };
      const scheduled = !!m?.enabled && new Date(m.startsAt).getTime() > now.getTime() + 60_000;
      const state = maintenanceFor(next, data.platform, now);
      return {
        data: replaceTenant(data, next),
        audit: [
          audit(
            operator,
            scheduled ? "maintenance.schedule" : "maintenance.toggle",
            "tenant",
            next,
            "tenant.maintenance",
            !m?.enabled
              ? "Maintenance switched off"
              : scheduled
                ? `Window scheduled for ${new Date(m.startsAt).toISOString()}`
                : `${m.scope === "feature" ? `Features paused: ${m.features.join(", ")}` : "Whole shop"} — ${state.readOnly ? "read-only" : "blocked"}`,
            { maintenance: tenant.maintenance?.enabled ? "on" : "off" },
            { maintenance: m?.enabled ? "on" : "off", endsAt: m?.endsAt ?? null },
            at,
          ),
        ],
        message: !m?.enabled
          ? `${next.name} is open again.`
          : `${next.name} is in a maintenance window${m.endsAt ? ` until ${new Date(m.endsAt).toLocaleString()}` : ""}.`,
      };
    }

    /* ------------------------------------------------------------------ */
    case "maintenance.platform": {
      guard(operator, "maintenance.toggle");
      const p = command.patch;
      const next: PlatformMaintenance = {
        ...data.platform,
        ...p,
        updatedBy: operator.name,
        updatedAt: at,
      };
      if (next.active) {
        if (!next.title.trim()) throw new HubError("Give the platform window a title.");
        if (!next.message.trim()) throw new HubError("Write the message every shop will read.");
        if (next.endsAt && new Date(next.endsAt) <= new Date(next.startsAt))
          throw new HubError("The window has to end after it starts.");
      }
      const before = {
        active: data.platform.active,
        title: data.platform.title,
        readOnly: data.platform.readOnly,
      };
      const after = { active: next.active, title: next.title, readOnly: next.readOnly };
      const changed = JSON.stringify(before) !== JSON.stringify(after) || JSON.stringify(p) !== "{}";
      if (!changed) throw new HubError("Nothing changed.");
      return {
        data: { ...data, platform: next },
        audit: [
          audit(
            operator,
            "maintenance.toggle",
            "platform",
            null,
            "platform.maintenance",
            next.active
              ? `Platform ${next.readOnly ? "read-only" : "blocked"} window — ${next.title}`
              : "Platform maintenance cleared",
            before,
            after,
            at,
          ),
        ],
        message: next.active
          ? "Platform window is live. Every tenant's next sync carries it."
          : "Platform maintenance cleared for every tenant.",
      };
    }

    /* ------------------------------------------------------------------ */
    case "contract.test": {
      guard(operator, "contract.test");
      const tenant = requireTenant(data, command.tenantId);
      const plan = requirePlan(data, tenant.planId);
      const payload = buildSyncPayload(tenant, plan, data.platform, now);
      const issues = validateSyncPayload(payload);
      return {
        data,
        audit: [
          audit(
            operator,
            "contract.test",
            "tenant",
            tenant,
            "sync.hax.hub/v1",
            issues.length
              ? `Contract test failed: ${[...new Set(issues.map((i) => i.field))].join(", ")}`
              : `Contract test passed (digest ${payload.digest})`,
            null,
            { issues: issues.length, digest: payload.digest },
            at,
          ),
        ],
        message: issues.length
          ? `Payload rejected: ${issues[0].message}.`
          : "Payload is valid against hax.hub/v1.",
        result: { payload, issues },
      };
    }
  }
}
