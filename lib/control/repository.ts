"use client";

/**
 * The control console's only data door.
 *
 * Every function in this file starts with `requireAdmin()` (reads) or
 * `requireOperator()` (writes). That is the "verify on the layout *and* on every
 * query" rule made mechanical: the layout gate is a convenience, this module is
 * the enforcement. A component that somehow renders outside the gate still
 * cannot read a tenant, because `requireAdmin` throws first.
 *
 * In production each function is one Supabase call to the definer RPCs in
 * `supabase/migrations/0011_control_center.sql` (`fn_platform_tenants`,
 * `fn_admin_suspend_business`, …). In this build it is the seeded local platform
 * in `hax_control`, and — for the tenant that also exists on this device — the
 * change is mirrored into the merchant database so the guardrail can be seen
 * working end to end.
 */
import { getControlDb } from "./db";
import {
  buildControlActions,
  buildControlAdmins,
  buildControlConfig,
  buildControlHealth,
  buildControlTenants,
  buildTranslations,
  CONTROL_META_KEYS,
  CONTROL_SEED_VERSION,
} from "./seed";
import { agentSummary, computeOverview, filterTenants, type TenantFilters } from "./metrics";
import { getDb } from "@/lib/db";
import type { PlatformConfig, SubscriptionState } from "@/types/domain";
import type {
  AgentRow,
  ControlAdmin,
  ControlHealthRow,
  ControlTenant,
  PlatformAction,
  PlatformOverview,
  TranslationSuggestion,
} from "@/types/control";
import type { BillingMethod } from "@/types/domain";

/** Thrown when a console session is not a verified platform admin. */
export class NotPlatformAdminError extends Error {
  constructor(message = "Not a platform admin") {
    super(message);
    this.name = "NotPlatformAdminError";
  }
}

/** Thrown when a role may read the console but not change it. */
export class NotPlatformOperatorError extends Error {
  constructor(message = "Founder or support only") {
    super(message);
    this.name = "NotPlatformOperatorError";
  }
}

export class ControlValidationError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "ControlValidationError";
  }
}

const ADMIN_STORAGE_KEY = "hax_control_admin";

/* -------------------------------------------------------------------------- */
/* seed                                                                        */
/* -------------------------------------------------------------------------- */

let seeded = false;

/**
 * Builds the demo platform once per database version. Idempotent, and it never
 * touches `hax_v1`.
 */
export async function ensureControlSeed(force = false): Promise<void> {
  const db = getControlDb();
  if (seeded && !force) return;

  const marker = await getSeedVersion();
  if (!force && marker === CONTROL_SEED_VERSION) {
    seeded = true;
    return;
  }

  const now = new Date();
  const tenants = buildControlTenants(now);
  await db.transaction("rw", db.tables, async () => {
    await Promise.all([db.admins.clear(), db.tenants.clear(), db.health.clear(), db.translations.clear(), db.actions.clear()]);
    await db.admins.bulkPut(buildControlAdmins());
    await db.tenants.bulkPut(tenants);
    await db.health.bulkPut(buildControlHealth(now, tenants));
    await db.translations.bulkPut(buildTranslations(now, tenants));
    await db.actions.bulkPut(buildControlActions(now));
    await db.config.put(buildControlConfig(now));
  });

  await setSeedVersion(CONTROL_SEED_VERSION);
  seeded = true;
}

async function seedMeta(): Promise<Record<string, unknown>> {
  // Kept in localStorage rather than a table: the console's seed marker is a
  // property of this browser, not of the platform data.
  try {
    return JSON.parse(window.localStorage.getItem("hax_control_meta") ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function getSeedVersion(): Promise<number | null> {
  const meta = await seedMeta();
  const value = meta[CONTROL_META_KEYS.version];
  return typeof value === "number" ? value : null;
}

async function setSeedVersion(version: number) {
  try {
    const meta = await seedMeta();
    window.localStorage.setItem(
      "hax_control_meta",
      JSON.stringify({ ...meta, [CONTROL_META_KEYS.version]: version, [CONTROL_META_KEYS.seededAt]: new Date().toISOString() }),
    );
  } catch {
    /* storage disabled: seeding simply runs again next time */
  }
}

/** Wipes and rebuilds the demo platform. Audited like any other admin action. */
export async function resetControlPlatform(admin: ControlAdmin): Promise<void> {
  await ensureControlSeed(true);
  await audit(admin, { action: "platform_reseeded", reason: "Demo platform rebuilt from the console." });
}

/* -------------------------------------------------------------------------- */
/* session                                                                     */
/* -------------------------------------------------------------------------- */

/** Who is signed in, or null. Never throws — the gate needs a nullable answer. */
export async function peekControlAdmin(): Promise<ControlAdmin | null> {
  await ensureControlSeed();
  const db = getControlDb();
  let id: string | null = null;
  try {
    id = window.localStorage.getItem(ADMIN_STORAGE_KEY);
  } catch {
    id = null;
  }
  if (!id) return null;
  const admin = await db.admins.get(id);
  return admin ?? null;
}

/**
 * Sign in. In this build the operator picks a seeded identity; in production this
 * is Supabase Auth followed by `fn_whoami_platform_admin()`, and a session that
 * does not resolve to an active `platform_admins` row is refused before any UI
 * mounts.
 */
export async function signInControlAdmin(adminId: string): Promise<ControlAdmin> {
  await ensureControlSeed();
  const admin = await getControlDb().admins.get(adminId);
  if (!admin) throw new NotPlatformAdminError();
  try {
    window.localStorage.setItem(ADMIN_STORAGE_KEY, admin.admin_id);
  } catch {
    /* a browser with storage off cannot keep a session; that is its own problem */
  }
  return admin;
}

export async function signOutControlAdmin(): Promise<void> {
  try {
    window.localStorage.removeItem(ADMIN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** The operator identities the sign-in screen may offer. */
export async function listControlAdmins(): Promise<ControlAdmin[]> {
  await ensureControlSeed();
  const rows = await getControlDb().admins.toArray();
  const rank = (role: ControlAdmin["role"]) => (role === "founder" ? 0 : role === "support" ? 1 : 2);
  return rows.sort((a, b) => rank(a.role) - rank(b.role) || a.full_name.localeCompare(b.full_name));
}

export async function requireAdmin(): Promise<ControlAdmin> {
  const admin = await peekControlAdmin();
  if (!admin) throw new NotPlatformAdminError();
  return admin;
}

/** Writes need founder or support — the same split as `is_platform_operator()`. */
export async function requireOperator(): Promise<ControlAdmin> {
  const admin = await requireAdmin();
  if (admin.role === "moderator") throw new NotPlatformOperatorError();
  return admin;
}

/* -------------------------------------------------------------------------- */
/* reads                                                                       */
/* -------------------------------------------------------------------------- */

export async function listTenants(): Promise<ControlTenant[]> {
  await requireAdmin();
  const rows = await getControlDb().tenants.toArray();
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function searchTenants(filters: TenantFilters): Promise<ControlTenant[]> {
  return filterTenants(await listTenants(), filters);
}

export async function getTenant(businessId: string): Promise<ControlTenant | null> {
  await requireAdmin();
  return (await getControlDb().tenants.get(businessId)) ?? null;
}

export async function getOverview(now: Date = new Date()): Promise<PlatformOverview> {
  await requireAdmin();
  const [tenants, health, translations] = await Promise.all([
    getControlDb().tenants.toArray(),
    getControlDb().health.toArray(),
    getControlDb().translations.toArray(),
  ]);
  return computeOverview({ tenants, health, translations, now });
}

export async function listHealth(): Promise<ControlHealthRow[]> {
  await requireAdmin();
  const rows = await getControlDb().health.toArray();
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function listTranslations(): Promise<TranslationSuggestion[]> {
  await requireAdmin();
  const rows = await getControlDb().translations.toArray();
  return rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === "pending" ? -1 : 1;
    return b.created_at.localeCompare(a.created_at);
  });
}

export async function listAgents(): Promise<AgentRow[]> {
  return agentSummary(await listTenants());
}

export async function listActions(limit = 20): Promise<PlatformAction[]> {
  await requireAdmin();
  const rows = await getControlDb().actions.toArray();
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
}

export async function getControlConfig(): Promise<PlatformConfig> {
  await requireAdmin();
  return (await getControlDb().config.get("platform")) ?? buildControlConfig();
}

/* -------------------------------------------------------------------------- */
/* writes                                                                      */
/* -------------------------------------------------------------------------- */

async function audit(
  admin: ControlAdmin,
  entry: {
    action: string;
    business_id?: string | null;
    target_label?: string | null;
    reason?: string | null;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  },
): Promise<void> {
  const db = getControlDb();
  await db.actions.put({
    id: `act_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    admin_name: admin.full_name,
    admin_role: admin.role,
    action: entry.action,
    business_id: entry.business_id ?? null,
    target_label: entry.target_label ?? null,
    reason: entry.reason ?? null,
    created_at: new Date().toISOString(),
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}

async function putTenant(next: ControlTenant): Promise<ControlTenant> {
  await getControlDb().tenants.put(next);
  await mirrorToMerchant(next);
  return next;
}

/**
 * Push the parts of a platform change the merchant app owns into the mirror on
 * this device (only when the shop is actually here). This is what makes the
 * console demonstrable: suspend the sample shop and its till locks in the next
 * tab; open a maintenance window and every shop on this browser says so.
 */
async function mirrorToMerchant(tenant: ControlTenant): Promise<void> {
  try {
    const merchant = getDb();
    const business = await merchant.businesses.get(tenant.business_id);
    if (!business) return;

    const rows = await merchant.business_subscriptions
      .where("business_id")
      .equals(tenant.business_id)
      .toArray();
    const row = rows[0];
    if (!row) return;

    await merchant.business_subscriptions.put({
      ...row,
      plan_tier: tenant.plan_tier,
      status: tenant.status,
      trial_ends_at: tenant.trial_ends_at,
      current_period_end: tenant.current_period_end,
      amount_ugx: tenant.amount_ugx,
      balance_ugx: tenant.balance_ugx,
      sms_credits_balance: tenant.sms_credits,
      suspended_reason: tenant.suspended_reason,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // No merchant database on this device (SSR, private mode, or a console-only
    // deployment): the console still works, it just has nothing to mirror to.
  }
}

/** Extend a trial by 7, 14 or 30 days. The same three the SQL function accepts. */
export async function extendTrial(businessId: string, days: 7 | 14 | 30, reason?: string): Promise<ControlTenant> {
  const admin = await requireOperator();
  const tenant = await getTenantOrThrow(businessId);
  if (![7, 14, 30].includes(days)) throw new ControlValidationError("days", "A trial extension is 7, 14 or 30 days.");

  const base = tenant.trial_ends_at ? new Date(tenant.trial_ends_at) : new Date();
  const anchor = base.getTime() > Date.now() ? base : new Date();
  const end = new Date(anchor.getTime() + days * 86_400_000).toISOString();

  const next = await putTenant({
    ...tenant,
    status: "trialing",
    trial_ends_at: end,
    current_period_end: end,
    suspended_reason: null,
  });
  await audit(admin, {
    action: "trial_extended",
    business_id: businessId,
    target_label: `${days} days`,
    reason: reason?.trim() || null,
    before: { trial_ends_at: tenant.trial_ends_at, status: tenant.status },
    after: { trial_ends_at: end, status: next.status },
  });
  return next;
}

/** Add reminder-SMS credits (1 … 100,000). */
export async function topUpSms(businessId: string, credits: number, reason?: string): Promise<ControlTenant> {
  const admin = await requireOperator();
  const tenant = await getTenantOrThrow(businessId);
  const amount = Math.round(credits);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000) {
    throw new ControlValidationError("credits", "A top-up is between 1 and 100,000 credits.");
  }

  const next = await putTenant({ ...tenant, sms_credits: tenant.sms_credits + amount });
  await audit(admin, {
    action: "sms_topped_up",
    business_id: businessId,
    target_label: String(amount),
    reason: reason?.trim() || null,
    before: { sms_credits: tenant.sms_credits },
    after: { sms_credits: next.sms_credits },
  });
  return next;
}

/**
 * Record a renewal the founder has verified against a MoMo/Airtel statement.
 * A mobile-money renewal without a transaction id is refused: the whole point is
 * that the money is provable.
 */
export async function recordRenewal(args: {
  businessId: string;
  amount: number;
  method: BillingMethod;
  providerTxId?: string | null;
  reason?: string;
}): Promise<ControlTenant> {
  const admin = await requireOperator();
  const tenant = await getTenantOrThrow(args.businessId);
  const amount = Math.round(args.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new ControlValidationError("amount", "The amount must be positive.");
  if ((args.method === "mtn_momo" || args.method === "airtel_money") && !args.providerTxId?.trim()) {
    throw new ControlValidationError("tx", "A mobile-money renewal needs the provider transaction id.");
  }

  const periodDays = tenant.billing_cycle === "annual" ? 365 : 30;
  const start = tenant.current_period_end && new Date(tenant.current_period_end) > new Date() ? new Date(tenant.current_period_end) : new Date();
  const end = new Date(start.getTime() + periodDays * 86_400_000).toISOString();

  const next = await putTenant({
    ...tenant,
    status: "active",
    balance_ugx: Math.max(0, tenant.balance_ugx - amount),
    current_period_end: end,
    suspended_reason: null,
  });
  await audit(admin, {
    action: "renewal_recorded",
    business_id: args.businessId,
    target_label: `UGX ${amount.toLocaleString("en-UG")}`,
    reason: [args.reason?.trim(), args.providerTxId?.trim() ? `tx ${args.providerTxId.trim()}` : null]
      .filter(Boolean)
      .join(" · ") || null,
    before: { status: tenant.status, balance_ugx: tenant.balance_ugx },
    after: { status: next.status, current_period_end: end },
  });
  return next;
}

/** Suspend a shop. The reason is mandatory and is shown to the shop. */
export async function suspendTenant(businessId: string, reason: string): Promise<ControlTenant> {
  const admin = await requireOperator();
  const tenant = await getTenantOrThrow(businessId);
  const clean = reason.trim();
  if (clean.length < 8) throw new ControlValidationError("reason", "A suspension needs a reason of at least 8 characters.");

  const next = await putTenant({ ...tenant, status: "suspended", suspended_reason: clean });
  await audit(admin, {
    action: "suspended",
    business_id: businessId,
    target_label: clean,
    reason: clean,
    before: { status: tenant.status },
    after: { status: next.status },
  });
  return next;
}

export async function reactivateTenant(businessId: string, reason?: string): Promise<ControlTenant> {
  const admin = await requireOperator();
  const tenant = await getTenantOrThrow(businessId);
  const trialLeft = tenant.trial_ends_at ? new Date(tenant.trial_ends_at).getTime() > Date.now() : false;
  const status: SubscriptionState = trialLeft ? "trialing" : "active";

  const next = await putTenant({
    ...tenant,
    status,
    suspended_reason: null,
    current_period_end:
      tenant.current_period_end && new Date(tenant.current_period_end).getTime() > Date.now()
        ? tenant.current_period_end
        : new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });
  await audit(admin, {
    action: "reactivated",
    business_id: businessId,
    target_label: status,
    reason: reason?.trim() || null,
    before: { status: tenant.status },
    after: { status },
  });
  return next;
}

export async function resolveHealth(logIds: string[], note?: string): Promise<number> {
  const admin = await requireOperator();
  const db = getControlDb();
  const now = new Date().toISOString();
  let count = 0;
  for (const id of logIds) {
    const row = await db.health.get(id);
    if (!row || row.resolved_at) continue;
    await db.health.put({ ...row, resolved_at: now, resolution_note: note?.trim() || "Resolved from the console." });
    count += 1;
  }
  if (count > 0) {
    await audit(admin, {
      action: "health_resolved",
      target_label: `${count} log${count === 1 ? "" : "s"}`,
      reason: note?.trim() || null,
    });
  }
  return count;
}

export async function reviewTranslation(id: string, approve: boolean, note?: string): Promise<TranslationSuggestion> {
  const admin = await requireOperator();
  const db = getControlDb();
  const row = await db.translations.get(id);
  if (!row) throw new ControlValidationError("missing", "No such suggestion.");
  const next: TranslationSuggestion = {
    ...row,
    status: approve ? "approved" : "rejected",
    reviewed_at: new Date().toISOString(),
    review_note: note?.trim() || null,
  };
  await db.translations.put(next);
  await audit(admin, {
    action: approve ? "translation_approved" : "translation_rejected",
    target_label: `${row.locale}:${row.key}`,
    reason: note?.trim() || null,
    before: { value: row.current_value },
    after: { value: row.value },
  });
  return next;
}

/**
 * The platform switchboard: maintenance window, announcement, minimum version.
 * Every field is mirrored into the merchant database on this device, so the
 * guardrail the shops see is the same row the founder just changed.
 */
export async function updateControlConfig(
  patch: Partial<Pick<PlatformConfig, "maintenance_mode" | "maintenance_message" | "maintenance_ends_at" | "min_supported_app_version" | "announcement_banner" | "support_phone">>,
  reason?: string,
): Promise<PlatformConfig> {
  const admin = await requireOperator();
  const db = getControlDb();
  const before = (await db.config.get("platform")) ?? buildControlConfig();

  if (patch.min_supported_app_version !== undefined && !/^\d+\.\d+\.\d+$/.test(patch.min_supported_app_version.trim())) {
    throw new ControlValidationError("version", "Use a version like 1.0.0.");
  }
  if (patch.announcement_banner !== undefined && (patch.announcement_banner ?? "").length > 280) {
    throw new ControlValidationError("announcement", "An announcement is at most 280 characters.");
  }
  if (patch.maintenance_message !== undefined && (patch.maintenance_message ?? "").length > 280) {
    throw new ControlValidationError("message", "The maintenance notice is at most 280 characters.");
  }

  const next: PlatformConfig = {
    ...before,
    ...patch,
    min_supported_app_version:
      patch.min_supported_app_version !== undefined
        ? patch.min_supported_app_version.trim()
        : before.min_supported_app_version,
    updated_by: admin.admin_id,
    updated_at: new Date().toISOString(),
  };
  await db.config.put(next);

  const action =
    patch.maintenance_mode === true
      ? "maintenance_on"
      : patch.maintenance_mode === false
        ? "maintenance_off"
        : patch.announcement_banner !== undefined
          ? "announcement_set"
          : patch.min_supported_app_version !== undefined
            ? "min_version_set"
            : "config_updated";

  await audit(admin, {
    action,
    reason: reason?.trim() || null,
    before: { ...before } as Record<string, unknown>,
    after: { ...next } as Record<string, unknown>,
  });

  await mirrorConfigToMerchant(next);
  return next;
}

async function mirrorConfigToMerchant(config: PlatformConfig): Promise<void> {
  try {
    await getDb().platform_config.put(config);
  } catch {
    /* console-only deployment, or no merchant database on this device */
  }
}

async function getTenantOrThrow(businessId: string): Promise<ControlTenant> {
  const tenant = await getControlDb().tenants.get(businessId);
  if (!tenant) throw new ControlValidationError("missing", "No such business.");
  return tenant;
}
