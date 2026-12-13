/**
 * The Hub's vocabulary.
 *
 * This file is the contract between the Hub Control Panel and everything that
 * speaks to it: the local adapter that ships with the app, the HTTP adapter that
 * would talk to a real backend, the seed data, and the payload the spoke (the
 * shop app) receives.
 *
 * It deliberately shares **nothing** with the shop app's types. The Hub knows a
 * tenant as a row with a plan, entitlements and a maintenance flag; it does not
 * know what a product, a sale or a receipt is. That is the whole point of the
 * separation: the operator's screen must not be able to grow a "sell" button by
 * importing the shop's model.
 */

/* -------------------------------------------------------------------------- */
/*  Operators & sessions                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Who is allowed in the Hub.
 *
 * `founder`   — everything, including the money: plans, prices, suspensions.
 * `support`   — the desk: look, extend a trial, flip maintenance, reset access.
 *               Cannot change a plan's price or delete a tenant.
 * `auditor`   — read-only. Sees everything, changes nothing; the role exists so
 *               a lender or an accountant can be given a login without a pen.
 */
export type OperatorRole = "founder" | "support" | "auditor";

export type Operator = {
  id: string;
  name: string;
  email: string;
  role: OperatorRole;
  /** Last successful sign-in, ISO. Null until the first one. */
  lastSeenAt: string | null;
};

export type Session = {
  operatorId: string;
  name: string;
  email: string;
  role: OperatorRole;
  /** When this session started, ISO. Sessions are audited on the way in and out. */
  startedAt: string;
};

/* -------------------------------------------------------------------------- */
/*  Plans                                                                      */
/* -------------------------------------------------------------------------- */

export type PlanTier = "starter" | "growth" | "pro" | "custom";

/**
 * What a plan (or an override) can switch on.
 *
 * These are platform entitlements, not the shop app's internal modules. The app
 * receives them in the sync payload and decides what to draw; the Hub never
 * needs to know that `expiry` is a table in IndexedDB.
 */
export const FEATURES = [
  "pos",
  "inventory",
  "multi_unit",
  "ledgers",
  "growth",
  "tax",
  "team",
  "audit",
  "multi_branch",
  "efris",
  "ussd",
  "api_access",
] as const;

export type Feature = (typeof FEATURES)[number];

export type Plan = {
  id: string;
  tier: PlanTier;
  name: string;
  /** Whole shillings per interval. 0 = free forever. */
  priceUgx: number;
  interval: "monthly" | "yearly";
  branchLimit: number;
  seatLimit: number;
  features: Feature[];
  /** Days of trial granted when a tenant is put on this plan. */
  trialDays: number;
  notes: string;
  /** Bumped on every edit; the payload carries it so the spoke can tell. */
  version: number;
  updatedAt: string;
};

/* -------------------------------------------------------------------------- */
/*  Tenants                                                                    */
/* -------------------------------------------------------------------------- */

export type SubscriptionStatus =
  | "active"
  | "trial"
  | "grace_period"
  | "suspended"
  | "expired"
  | "cancelled";

export const SUBSCRIPTION_STATUSES: SubscriptionStatus[] = [
  "active",
  "trial",
  "grace_period",
  "suspended",
  "expired",
  "cancelled",
];

export type BusinessCategory =
  | "retail"
  | "pharmacy"
  | "hardware"
  | "boutique"
  | "wholesale"
  | "agro_inputs"
  | "food_beverage"
  | "salon"
  | "workshop"
  | "momo_agent"
  | "hybrid";

export type HealthStatus = "healthy" | "degraded" | "down";

/** Per-tenant feature exceptions, applied on top of the plan. */
export type EntitlementOverrides = {
  granted: Feature[];
  revoked: Feature[];
};

export type MaintenanceScope = "tenant" | "feature";

/**
 * A maintenance window aimed at one tenant (or at some of its features).
 *
 * `allowAdminPreview` lets the owner keep looking at their own data read-only
 * during the window; `readOnly` blocks writes even for them. Both are optional
 * so a shop can be fully open while the operator works on something else.
 */
export type TenantMaintenance = {
  enabled: boolean;
  title: string;
  message: string;
  startsAt: string;
  endsAt: string | null;
  scope: MaintenanceScope;
  features: Feature[];
  allowAdminPreview: boolean;
  readOnly: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type Tenant = {
  id: string;
  /** Human account number the support desk reads out loud, e.g. HAX-1042. */
  accountNo: string;
  name: string;
  category: BusinessCategory;
  district: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  planId: string;
  status: SubscriptionStatus;
  /** Billing is "active" since this date; the renewal is derived from it. */
  billingStartedAt: string;
  renewalAt: string;
  trialEndsAt: string | null;
  graceUntil: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
  seats: { used: number };
  branches: { used: number };
  entitlements: EntitlementOverrides;
  maintenance: TenantMaintenance | null;
  lastActiveAt: string;
  lastSyncAt: string;
  syncLatencyMs: number;
  health: HealthStatus;
  notes: string;
  createdAt: string;
};

/* -------------------------------------------------------------------------- */
/*  Platform-wide controls                                                     */
/* -------------------------------------------------------------------------- */

export type PlatformMaintenance = {
  active: boolean;
  title: string;
  message: string;
  startsAt: string;
  endsAt: string | null;
  allowAdminPreview: boolean;
  readOnly: boolean;
  updatedBy: string;
  updatedAt: string;
};

export type ReleaseNote = {
  version: string;
  at: string;
  summary: string;
  changes: string[];
};

/* -------------------------------------------------------------------------- */
/*  Health                                                                     */
/* -------------------------------------------------------------------------- */

export type HealthSample = {
  id: string;
  tenantId: string;
  at: string;
  latencyMs: number;
  pendingOps: number;
  conflicts: number;
  ok: boolean;
  note: string | null;
};

export type PlatformEvent = {
  id: string;
  at: string;
  severity: "info" | "warning" | "critical";
  tenantId: string | null;
  message: string;
};

/* -------------------------------------------------------------------------- */
/*  Audit                                                                      */
/* -------------------------------------------------------------------------- */

export type AuditAction =
  | "tenant.create"
  | "tenant.update"
  | "plan.change"
  | "plan.create"
  | "plan.update"
  | "subscription.activate"
  | "subscription.extend_trial"
  | "subscription.grace"
  | "subscription.suspend"
  | "subscription.reactivate"
  | "subscription.cancel"
  | "entitlement.grant"
  | "entitlement.revoke"
  | "maintenance.toggle"
  | "maintenance.schedule"
  | "operator.signin"
  | "operator.signout"
  | "contract.test"
  | "settings.update";

export type AuditScope = "platform" | "tenant";

/**
 * One immutable row.
 *
 * There is no `updatedAt` and no delete path anywhere in the Hub: a mistake is a
 * new row that says what was corrected. `before`/`after` hold the smallest
 * useful diff, not whole objects — an audit log that stores blobs is an audit
 * log nobody reads.
 */
export type AuditEntry = {
  id: string;
  at: string;
  operatorId: string;
  operatorName: string;
  operatorRole: OperatorRole;
  action: AuditAction;
  scope: AuditScope;
  tenantId: string | null;
  tenantName: string | null;
  entity: string;
  summary: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

/* -------------------------------------------------------------------------- */
/*  The sync contract (what the spoke receives)                                */
/* -------------------------------------------------------------------------- */

/**
 * The payload the shop app polls (or is pushed) to learn what it may do today.
 *
 * Kept small and stable: a phone on a 2G connection in Gulu receives this and
 * nothing else. Everything in it is derived from the tenant row, the plan and
 * the two maintenance switches — never stored twice.
 */
export type SyncPayload = {
  schema: "hax.hub/v1";
  issuedAt: string;
  tenant: {
    id: string;
    accountNo: string;
    name: string;
  };
  subscription: {
    status: SubscriptionStatus;
    planId: string;
    planTier: PlanTier;
    renewalAt: string;
    /** Epoch ms the app should stop trusting this payload and re-poll. */
    expiresAt: number;
  };
  entitlements: {
    features: Feature[];
    branches: number;
    seats: number;
    planVersion: number;
  };
  maintenance: {
    active: boolean;
    scope: "none" | "platform" | "tenant" | "feature";
    title: string | null;
    message: string | null;
    endsAt: string | null;
    allowAdminPreview: boolean;
    readOnly: boolean;
  };
  /** Sorted feature list this payload was built from; lets the app diff cheaply. */
  digest: string;
};

export type ContractIssue = { field: string; message: string };
