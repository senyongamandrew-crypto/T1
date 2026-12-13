/**
 * The pure rules of the Hub: plans, entitlements, subscription arithmetic, the
 * KPI roll-up, directory search and the payload the spoke receives.
 *
 * Nothing in this file touches the DOM, `localStorage` or the network, so the
 * whole of it is unit-tested in `tests/hub.test.ts` and reused unchanged by both
 * the local adapter and a future server.
 */
import {
  FEATURES,
  type AuditAction,
  type AuditEntry,
  type ContractIssue,
  type EntitlementOverrides,
  type Feature,
  type HealthSample,
  type MaintenanceScope,
  type OperatorRole,
  type Plan,
  type PlanTier,
  type PlatformMaintenance,
  type SubscriptionStatus,
  type SyncPayload,
  type Tenant,
} from "../types";

/* -------------------------------------------------------------------------- */
/*  Formatting (kept dependency-free so the hub bundles without the app)       */
/* -------------------------------------------------------------------------- */

export const ugx = (n: number): string =>
  `UGX ${Math.round(n).toLocaleString("en-UG")}`;

export const shortDate = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
};

export const dateTime = (iso: string | null): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export const relative = (iso: string | null, now = new Date()): string => {
  if (!iso) return "never";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "never";
  const diff = Math.round((then - now.getTime()) / 1000);
  const abs = Math.abs(diff);
  const label = abs < 60
    ? `${abs}s`
    : abs < 3600
      ? `${Math.round(abs / 60)}m`
      : abs < 86_400
        ? `${Math.round(abs / 3600)}h`
        : `${Math.round(abs / 86_400)}d`;
  return diff >= 0 ? `in ${label}` : `${label} ago`;
};

export const daysUntil = (iso: string | null, now = new Date()): number | null => {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - now.getTime()) / 86_400_000);
};

export const pct = (part: number, total: number): number =>
  total === 0 ? 0 : Math.round((part / total) * 100);

/* -------------------------------------------------------------------------- */
/*  Plans & entitlements                                                      */
/* -------------------------------------------------------------------------- */

export const PLAN_TIERS: PlanTier[] = ["starter", "growth", "pro", "custom"];

export const planOf = (plans: Plan[], planId: string): Plan | null =>
  plans.find((p) => p.id === planId) ?? null;

/**
 * The features a tenant actually holds: the plan's list, plus what the operator
 * granted this client, minus what they took away.
 *
 * Overrides exist because a shop that pays for Growth but needs one Pro feature
 * this month is a normal negotiation, not a new plan tier.
 */
export function effectiveFeatures(tenant: Tenant, plan: Plan | null): Feature[] {
  const base = new Set<Feature>(plan?.features ?? []);
  for (const f of tenant.entitlements.granted) base.add(f);
  for (const f of tenant.entitlements.revoked) base.delete(f);
  return FEATURES.filter((f) => base.has(f));
}

export function sanitiseOverrides(input: EntitlementOverrides): EntitlementOverrides {
  const known = new Set<string>(FEATURES);
  const unique = (list: Feature[]) => [...new Set(list)].filter((f) => known.has(f));
  const granted = unique(input.granted);
  const revoked = unique(input.revoked).filter((f) => !granted.includes(f));
  return { granted, revoked };
}

/** What the directory shows under "usage": seats and branches against the plan. */
export function usageOf(tenant: Tenant, plan: Plan | null) {
  const seatLimit = plan?.seatLimit ?? 0;
  const branchLimit = plan?.branchLimit ?? 0;
  return {
    seats: `${tenant.seats.used}/${seatLimit}`,
    branches: `${tenant.branches.used}/${branchLimit}`,
    seatsPct: pct(tenant.seats.used, seatLimit),
    branchesPct: pct(tenant.branches.used, branchLimit),
    atSeatLimit: seatLimit > 0 && tenant.seats.used >= seatLimit,
    atBranchLimit: branchLimit > 0 && tenant.branches.used >= branchLimit,
  };
}

/* -------------------------------------------------------------------------- */
/*  Subscription lifecycle                                                    */
/* -------------------------------------------------------------------------- */

export const STATUS_LABEL: Record<SubscriptionStatus, string> = {
  active: "Active",
  trial: "Trial",
  grace_period: "Grace period",
  suspended: "Suspended",
  expired: "Expired",
  cancelled: "Cancelled",
};

/** Statuses that mean "this shop can trade today". */
export const TRADING_STATUSES: SubscriptionStatus[] = ["active", "trial", "grace_period"];

export const isTrading = (s: SubscriptionStatus): boolean => TRADING_STATUSES.includes(s);

/**
 * The next renewal date for a plan, from today.
 *
 * Yearly plans keep the same day-of-year; monthly ones keep the day-of-month,
 * clamped to the month's length (31 Jan + 1 month = 28/29 Feb, not 3 March).
 */
export function nextRenewal(plan: Plan, from = new Date()): string {
  const d = new Date(from.getTime());
  if (plan.interval === "yearly") {
    d.setFullYear(d.getFullYear() + 1);
  } else {
    const day = d.getDate();
    d.setMonth(d.getMonth() + 1);
    if (d.getDate() < day) d.setDate(0);
  }
  return d.toISOString();
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

/** How the inspector explains the money side in one line. */
export function billingLine(tenant: Tenant, plan: Plan | null): string {
  if (!plan) return "No plan attached";
  if (tenant.status === "trial" && tenant.trialEndsAt) {
    const left = daysUntil(tenant.trialEndsAt) ?? 0;
    return `${plan.name} · trial ends ${shortDate(tenant.trialEndsAt)} (${left} day${left === 1 ? "" : "s"})`;
  }
  if (tenant.status === "grace_period" && tenant.graceUntil) {
    return `${plan.name} · grace until ${shortDate(tenant.graceUntil)}`;
  }
  if (tenant.status === "suspended") {
    return `${plan.name} · suspended ${shortDate(tenant.suspendedAt)} — ${tenant.suspendedReason ?? "no reason recorded"}`;
  }
  return `${plan.name} · ${ugx(plan.priceUgx)}/${plan.interval === "yearly" ? "yr" : "mo"} · renews ${shortDate(tenant.renewalAt)}`;
}

export type Kpis = {
  tenants: number;
  activeSubscriptions: number;
  trials: number;
  expiringSoon: number;
  grace: number;
  suspended: number;
  expired: number;
  cancelled: number;
  maintenanceActive: number;
  healthDown: number;
  healthDegraded: number;
  mrrUgx: number;
};

/**
 * The numbers on the overview.
 *
 * `expiringSoon` counts trials and active plans renewing inside 14 days — the
 * two things that turn into a support call if nobody looks.
 */
export function computeKpis(
  tenants: Tenant[],
  plans: Plan[],
  platform: PlatformMaintenance,
  health: HealthSample[],
  now = new Date(),
): Kpis {
  const by = (s: SubscriptionStatus) => tenants.filter((t) => t.status === s).length;
  const mrr = tenants.reduce((sum, t) => {
    if (!isTrading(t.status)) return sum;
    const plan = planOf(plans, t.planId);
    if (!plan) return sum;
    return sum + (plan.interval === "yearly" ? Math.round(plan.priceUgx / 12) : plan.priceUgx);
  }, 0);
  const expiring = tenants.filter((t) => {
    if (t.status === "trial" && t.trialEndsAt) {
      const d = daysUntil(t.trialEndsAt, now);
      return d !== null && d >= 0 && d <= 14;
    }
    if (t.status === "active") {
      const d = daysUntil(t.renewalAt, now);
      return d !== null && d >= 0 && d <= 14;
    }
    return false;
  }).length;

  const latest = new Map<string, HealthSample>();
  for (const sample of [...health].sort((a, b) => a.at.localeCompare(b.at))) {
    latest.set(sample.tenantId, sample);
  }
  const down = [...latest.values()].filter((s) => !s.ok).length;
  const degraded = [...latest.values()].filter((s) => s.ok && s.latencyMs > 800).length;

  return {
    tenants: tenants.length,
    activeSubscriptions: by("active"),
    trials: by("trial"),
    expiringSoon: expiring,
    grace: by("grace_period"),
    suspended: by("suspended"),
    expired: by("expired"),
    cancelled: by("cancelled"),
    maintenanceActive:
      (platform.active ? 1 : 0) + tenants.filter((t) => t.maintenance?.enabled).length,
    healthDown: down,
    healthDegraded: degraded,
    mrrUgx: mrr,
  };
}

/* -------------------------------------------------------------------------- */
/*  Maintenance                                                               */
/* -------------------------------------------------------------------------- */

export type MaintenanceState = {
  active: boolean;
  scope: "none" | "platform" | "tenant" | "feature";
  title: string | null;
  message: string | null;
  endsAt: string | null;
  allowAdminPreview: boolean;
  readOnly: boolean;
};

export function maintenanceFor(
  tenant: Tenant,
  platform: PlatformMaintenance,
  now = new Date(),
): MaintenanceState {
  const inWindow = (start: string, end: string | null) => {
    const s = new Date(start).getTime();
    const e = end ? new Date(end).getTime() : Number.POSITIVE_INFINITY;
    return now.getTime() >= s && now.getTime() <= e;
  };

  if (platform.active && inWindow(platform.startsAt, platform.endsAt)) {
    return {
      active: true,
      scope: "platform",
      title: platform.title,
      message: platform.message,
      endsAt: platform.endsAt,
      allowAdminPreview: platform.allowAdminPreview,
      readOnly: platform.readOnly,
    };
  }

  const own = tenant.maintenance;
  if (own?.enabled && inWindow(own.startsAt, own.endsAt)) {
    return {
      active: true,
      scope: own.scope === "feature" ? "feature" : "tenant",
      title: own.title,
      message: own.message,
      endsAt: own.endsAt,
      allowAdminPreview: own.allowAdminPreview,
      readOnly: own.readOnly,
    };
  }

  return {
    active: false,
    scope: "none",
    title: null,
    message: null,
    endsAt: null,
    allowAdminPreview: false,
    readOnly: false,
  };
}

export function maintenanceScopeLabel(scope: MaintenanceScope): string {
  return scope === "feature" ? "Selected features" : "Whole shop";
}

/* -------------------------------------------------------------------------- */
/*  Sync payload                                                              */
/* -------------------------------------------------------------------------- */

/** A cheap, stable digest: enough to diff two payloads without JSON compare. */
export function digestOf(featureList: Feature[], status: SubscriptionStatus, planVersion: number): string {
  const body = `${featureList.join(",")}|${status}|${planVersion}`;
  let hash = 2166136261;
  for (let i = 0; i < body.length; i += 1) {
    hash ^= body.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function buildSyncPayload(
  tenant: Tenant,
  plan: Plan | null,
  platform: PlatformMaintenance,
  now = new Date(),
): SyncPayload {
  const features = effectiveFeatures(tenant, plan);
  const maintenance = maintenanceFor(tenant, platform, now);
  return {
    schema: "hax.hub/v1",
    issuedAt: now.toISOString(),
    tenant: { id: tenant.id, accountNo: tenant.accountNo, name: tenant.name },
    subscription: {
      status: tenant.status,
      planId: tenant.planId,
      planTier: plan?.tier ?? "starter",
      renewalAt: tenant.renewalAt,
      // Five minutes: short enough that a suspension lands while the shop is
      // still open, long enough that a flaky signal is not a lockout.
      expiresAt: now.getTime() + 5 * 60_000,
    },
    entitlements: {
      features,
      branches: plan?.branchLimit ?? 0,
      seats: plan?.seatLimit ?? 0,
      planVersion: plan?.version ?? 0,
    },
    maintenance,
    digest: digestOf(features, tenant.status, plan?.version ?? 0),
  };
}

/**
 * A small validator, used by the "Test payload" button and by the check script.
 *
 * It is deliberately hand-written rather than a schema library: the Hub ships
 * with zero runtime dependencies, and this contract has eleven fields.
 */
export function validateSyncPayload(payload: SyncPayload): ContractIssue[] {
  const issues: ContractIssue[] = [];
  if (payload.schema !== "hax.hub/v1") issues.push({ field: "schema", message: "must be hax.hub/v1" });
  if (!payload.tenant.id) issues.push({ field: "tenant.id", message: "required" });
  if (!/^HAX-\d{4}$/.test(payload.tenant.accountNo))
    issues.push({ field: "tenant.accountNo", message: "must look like HAX-1042" });
  if (!["active", "trial", "grace_period", "suspended", "expired", "cancelled"].includes(payload.subscription.status))
    issues.push({ field: "subscription.status", message: "unknown status" });
  if (payload.subscription.expiresAt <= new Date(payload.issuedAt).getTime())
    issues.push({ field: "subscription.expiresAt", message: "must be after issuedAt" });
  for (const f of payload.entitlements.features) {
    if (!(FEATURES as readonly string[]).includes(f))
      issues.push({ field: "entitlements.features", message: `unknown feature ${f}` });
  }
  if (new Set(payload.entitlements.features).size !== payload.entitlements.features.length)
    issues.push({ field: "entitlements.features", message: "duplicates" });
  if (payload.maintenance.active && !payload.maintenance.title)
    issues.push({ field: "maintenance.title", message: "required while maintenance is active" });
  if (payload.maintenance.active && !payload.maintenance.readOnly && payload.maintenance.allowAdminPreview === false)
    issues.push({
      field: "maintenance",
      message: "inactive, non-read-only window with no preview is a no-op — check the flags",
    });
  if (!/^[0-9a-f]{8}$/.test(payload.digest)) issues.push({ field: "digest", message: "8 hex characters" });
  return issues;
}

/* -------------------------------------------------------------------------- */
/*  Directory search                                                          */
/* -------------------------------------------------------------------------- */

export type TenantFilter = {
  q?: string;
  status?: SubscriptionStatus | "all" | "trading" | "attention";
  planId?: string | "all";
  health?: "all" | "healthy" | "degraded" | "down";
  district?: string | "all";
  maintenance?: "all" | "on" | "off";
  /** How recently the phone last reported in. */
  sync?: "all" | "today" | "week" | "stale";
  /** Limits are measured against the client's plan, so plans are optional. */
  usage?: "all" | "seat_limit" | "branch_limit" | "over";
};

/**
 * Search the registry.
 *
 * Matches the things a support agent actually types: part of a business name, an
 * account number read off a receipt, an owner's phone, the district. Case- and
 * space-insensitive, because "kikuubo hardware" and "Kikuubo  Hardware" are the
 * same shop and the person typing is on a call.
 */
export function searchTenants(tenants: Tenant[], filter: TenantFilter, plans: Plan[] = []): Tenant[] {
  const needle = (filter.q ?? "").trim().toLowerCase();
  const squashed = needle.replace(/\s+/g, "");
  const now = Date.now();
  return tenants.filter((t) => {
    if (filter.status && filter.status !== "all") {
      if (filter.status === "trading" && !isTrading(t.status)) return false;
      if (
        filter.status === "attention" &&
        !["grace_period", "suspended", "expired"].includes(t.status)
      )
        return false;
      if (
        filter.status !== "trading" &&
        filter.status !== "attention" &&
        t.status !== filter.status
      )
        return false;
    }
    if (filter.planId && filter.planId !== "all" && t.planId !== filter.planId) return false;
    if (filter.health && filter.health !== "all" && t.health !== filter.health) return false;
    if (filter.district && filter.district !== "all" && t.district !== filter.district) return false;
    if (filter.maintenance === "on" && !t.maintenance?.enabled) return false;
    if (filter.maintenance === "off" && t.maintenance?.enabled) return false;

    if (filter.sync && filter.sync !== "all") {
      const ageHours = (now - new Date(t.lastSyncAt).getTime()) / 3_600_000;
      if (filter.sync === "today" && !(ageHours <= 24)) return false;
      if (filter.sync === "week" && !(ageHours > 24 && ageHours <= 24 * 7)) return false;
      if (filter.sync === "stale" && !(ageHours > 24 * 7)) return false;
    }

    if (filter.usage && filter.usage !== "all") {
      const plan = plans.find((p) => p.id === t.planId);
      if (!plan) return false;
      const atSeats = t.seats.used >= plan.seatLimit;
      const atBranches = t.branches.used >= plan.branchLimit;
      if (filter.usage === "seat_limit" && !atSeats) return false;
      if (filter.usage === "branch_limit" && !atBranches) return false;
      if (filter.usage === "over" && !(t.seats.used > plan.seatLimit || t.branches.used > plan.branchLimit))
        return false;
    }
    if (!needle) return true;
    const haystack = [
      t.name,
      t.accountNo,
      t.ownerName,
      t.ownerPhone,
      t.ownerEmail,
      t.district,
      t.category,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle) || haystack.replace(/\s+/g, "").includes(squashed);
  });
}

export function districtsOf(tenants: Tenant[]): string[] {
  return [...new Set(tenants.map((t) => t.district))].sort();
}

/* -------------------------------------------------------------------------- */
/*  Permissions inside the Hub                                                */
/* -------------------------------------------------------------------------- */

export type HubCapability =
  | "tenant.view"
  | "tenant.create"
  | "tenant.update"
  | "plan.change"
  | "plan.update"
  | "subscription.extend"
  | "subscription.suspend"
  | "subscription.activate"
  | "entitlement.change"
  | "maintenance.toggle"
  | "contract.test"
  | "audit.view";

/**
 * The Hub's own permission table — small on purpose.
 *
 * An auditor exists so that "read everything, change nothing" is a role and not
 * a promise. Support can run the desk (trials, grace, maintenance, access) but
 * cannot touch money or prices; only the founder edits a plan or deletes a
 * tenant.
 */
const CAPABILITIES: Record<OperatorRole, HubCapability[]> = {
  founder: [
    "tenant.view",
    "tenant.create",
    "tenant.update",
    "plan.change",
    "plan.update",
    "subscription.extend",
    "subscription.suspend",
    "subscription.activate",
    "entitlement.change",
    "maintenance.toggle",
    "contract.test",
    "audit.view",
  ],
  support: [
    "tenant.view",
    "tenant.update",
    "plan.change",
    "subscription.extend",
    "subscription.suspend",
    "subscription.activate",
    "entitlement.change",
    "maintenance.toggle",
    "contract.test",
    "audit.view",
  ],
  auditor: ["tenant.view", "audit.view"],
};

export function can(role: OperatorRole | null | undefined, capability: HubCapability): boolean {
  if (!role) return false;
  return CAPABILITIES[role].includes(capability);
}

export const ROLE_LABEL: Record<OperatorRole, string> = {
  founder: "Founder",
  support: "Support desk",
  auditor: "Auditor",
};

/* -------------------------------------------------------------------------- */
/*  Audit helpers                                                             */
/* -------------------------------------------------------------------------- */

export const ACTION_LABEL: Record<AuditAction, string> = {
  "tenant.create": "Tenant created",
  "tenant.update": "Tenant edited",
  "plan.change": "Plan changed",
  "plan.create": "Plan created",
  "plan.update": "Plan edited",
  "subscription.activate": "Subscription activated",
  "subscription.extend_trial": "Trial extended",
  "subscription.grace": "Grace period granted",
  "subscription.suspend": "Access suspended",
  "subscription.reactivate": "Access reactivated",
  "subscription.cancel": "Subscription cancelled",
  "entitlement.grant": "Feature granted",
  "entitlement.revoke": "Feature revoked",
  "maintenance.toggle": "Maintenance switched",
  "maintenance.schedule": "Maintenance scheduled",
  "operator.signin": "Operator signed in",
  "operator.signout": "Operator signed out",
  "contract.test": "Sync contract tested",
  "settings.update": "Hub setting changed",
};

export type AuditFilter = {
  q?: string;
  action?: AuditAction | "all";
  tenantId?: string | "all";
  operatorId?: string | "all";
  from?: string;
  to?: string;
};

export function searchAudit(entries: AuditEntry[], filter: AuditFilter): AuditEntry[] {
  const needle = (filter.q ?? "").trim().toLowerCase();
  return entries
    .filter((e) => {
      if (filter.action && filter.action !== "all" && e.action !== filter.action) return false;
      if (filter.tenantId === "platform") {
        if (e.tenantId) return false;
      } else if (filter.tenantId && filter.tenantId !== "all" && e.tenantId !== filter.tenantId) {
        return false;
      }
      if (filter.operatorId && filter.operatorId !== "all" && e.operatorId !== filter.operatorId)
        return false;
      if (filter.from && e.at < filter.from) return false;
      if (filter.to && e.at > filter.to) return false;
      if (!needle) return true;
      return [e.summary, e.entity, e.tenantName ?? "", e.operatorName, e.action]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** The human sentence under an audit row: what changed, in the operator's words. */
export function diffSummary(entry: AuditEntry): string {
  const keys = new Set([
    ...Object.keys(entry.before ?? {}),
    ...Object.keys(entry.after ?? {}),
  ]);
  const parts: string[] = [];
  for (const key of keys) {
    const before = entry.before?.[key];
    const after = entry.after?.[key];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    parts.push(`${key}: ${formatValue(before)} → ${formatValue(after)}`);
    if (parts.length === 3) break;
  }
  return parts.join(" · ");
}

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return "—";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** CSV export of the current view — the thing a support lead pastes into a report. */
export function auditCsv(entries: AuditEntry[]): string {
  const head = [
    "when",
    "operator",
    "role",
    "action",
    "scope",
    "tenant",
    "entity",
    "summary",
    "before",
    "after",
  ];
  const rows = entries.map((e) => [
    e.at,
    e.operatorName,
    e.operatorRole,
    e.action,
    e.scope,
    e.tenantName ?? "",
    e.entity,
    e.summary,
    e.before ? JSON.stringify(e.before) : "",
    e.after ? JSON.stringify(e.after) : "",
  ]);
  return [head, ...rows]
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
    .join("\n");
}

export function tenantsCsv(tenants: Tenant[], plans: Plan[]): string {
  const head = [
    "account",
    "business",
    "category",
    "district",
    "owner",
    "phone",
    "plan",
    "status",
    "renewal",
    "seats",
    "branches",
    "last_sync",
    "health",
    "maintenance",
  ];
  const rows = tenants.map((t) => {
    const plan = planOf(plans, t.planId);
    return [
      t.accountNo,
      t.name,
      t.category,
      t.district,
      t.ownerName,
      t.ownerPhone,
      plan?.name ?? t.planId,
      t.status,
      t.renewalAt,
      `${t.seats.used}/${plan?.seatLimit ?? 0}`,
      `${t.branches.used}/${plan?.branchLimit ?? 0}`,
      t.lastSyncAt,
      t.health,
      t.maintenance?.enabled ? "on" : "off",
    ];
  });
  return [head, ...rows]
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
    .join("\n");
}
