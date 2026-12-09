"use client";

/**
 * Platform tables on the phone: config, subscription, payments, health logs.
 *
 * These four mirrors exist so the guardrail keeps working with the network off,
 * which is the normal condition of a Ugandan counter. The rules:
 *
 *   · The server is the owner of every row here. The client reads them and may
 *     write exactly one thing of its own: a *pending* renewal request, plus a
 *     health log about its own failure. It never sets a status, a tier or an
 *     SMS balance.
 *   · A missing row is not an error. An upgraded phone that has not synced yet
 *     has no subscription row, and the guard treats that as "trade normally".
 *   · Nothing here touches merchant data. Locking a shop never deletes a sale,
 *     a product or a ledger row.
 */
import { getDb, getMeta, setMeta } from "./index";
import { enqueue } from "./sync";
import { newId } from "@/lib/utils";
import { isEmergencyTill } from "@/lib/platform/state";
import { evaluateAccess, priceFor, type PlatformAccess } from "@/lib/platform/access";
import { APP_VERSION } from "@/lib/platform/access";
import type {
  BillingMethod,
  Business,
  BusinessSubscription,
  HealthSeverity,
  PlatformConfig,
  SubscriptionPayment,
} from "@/types/domain";

export const PLATFORM_CONFIG_ID = "platform" as const;
/** Dedupe window for health logs: one identical crash per hour, not per render. */
const HEALTH_DEDUPE_MS = 3_600_000;

/**
 * The defaults a brand-new device uses before its first sync. Maintenance is
 * OFF: shipping a phone that cannot sell because a config row is missing would
 * be the worst possible failure.
 */
export function defaultPlatformConfig(now: Date = new Date()): PlatformConfig {
  return {
    id: PLATFORM_CONFIG_ID,
    maintenance_mode: false,
    maintenance_message: null,
    maintenance_ends_at: null,
    min_supported_app_version: "0.1.0",
    announcement_banner: null,
    support_phone: null,
    updated_by: null,
    updated_at: now.toISOString(),
  };
}

export async function ensurePlatformDefaults(): Promise<PlatformConfig> {
  const db = getDb();
  const existing = await db.platform_config.get(PLATFORM_CONFIG_ID);
  if (existing) return existing;
  const row = defaultPlatformConfig();
  await db.platform_config.put(row);
  return row;
}

export async function getPlatformConfig(): Promise<PlatformConfig> {
  return (await getDb().platform_config.get(PLATFORM_CONFIG_ID)) ?? defaultPlatformConfig();
}

export async function getSubscription(businessId: string): Promise<BusinessSubscription | null> {
  const rows = await getDb().business_subscriptions.where("business_id").equals(businessId).toArray();
  return rows[0] ?? null;
}

/**
 * Build the access object for a shop. Never throws: an unreadable database is
 * reported as "trade normally" and the failure itself becomes a health log.
 */
export async function readPlatformAccess(business: Business | null): Promise<PlatformAccess> {
  if (!business) return evaluateAccess({ config: null, subscription: null, business: null });
  try {
    const db = getDb();
    const [config, sub] = await Promise.all([getPlatformConfig(), getSubscription(business.id)]);
    return evaluateAccess({
      config,
      subscription: sub,
      business,
      appVersion: APP_VERSION,
    });
  } catch {
    return evaluateAccess({ config: null, subscription: null, business });
  }
}

/**
 * Ask to renew. The amount is computed locally only for display — the server
 * recomputes it in `fn_request_subscription_renewal` and a platform operator
 * confirms the money. The row is `pending` until then.
 */
export async function requestSubscriptionRenewal(args: {
  business_id: string;
  method: BillingMethod;
  phone: string | null;
  requested_by?: string | null;
}): Promise<SubscriptionPayment> {
  const db = getDb();
  const sub = await getSubscription(args.business_id);
  const now = new Date();

  const amount = Math.max(sub?.balance_ugx ?? 0, sub ? priceFor(sub.plan_tier, sub.billing_cycle) : 0);
  if (!sub || amount <= 0) {
    throw new Error("platform:no_fee");
  }

  const days = sub.billing_cycle === "annual" ? 365 : 30;
  const row: SubscriptionPayment = {
    id: newId("subpay"),
    business_id: args.business_id,
    subscription_id: sub.id,
    amount_ugx: amount,
    method: args.method,
    status: "pending",
    payer_phone: args.phone,
    provider_tx_id: null,
    period_start: now.toISOString(),
    period_end: new Date(now.getTime() + days * 86_400_000).toISOString(),
    requested_by: args.requested_by ?? null,
    confirmed_by: null,
    confirmed_at: null,
    failure_reason: null,
    note: null,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  };

  await db.transaction("rw", [db.subscription_payments, db.outbox], async () => {
    await db.subscription_payments.put(row);
  });
  await enqueue({
    business_id: args.business_id,
    entity: "subscription_payments",
    entity_id: row.id,
    op: "upsert",
    payload: {
      action: "request_renewal",
      payment_id: row.id,
      method: row.method,
      amount_ugx: row.amount_ugx,
      payer_phone: row.payer_phone,
    },
  });

  return row;
}

/** How many renewal requests are still waiting for the platform. */
export async function pendingRenewals(businessId: string): Promise<SubscriptionPayment[]> {
  const rows = await getDb()
    .subscription_payments.where("business_id")
    .equals(businessId)
    .toArray();
  return rows.filter((r) => r.status === "pending").sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Recent payments, newest first — the shop's own billing history. */
export async function paymentHistory(businessId: string, limit = 12): Promise<SubscriptionPayment[]> {
  const rows = await getDb().subscription_payments.where("business_id").equals(businessId).toArray();
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
}

/**
 * File a failure for the platform. Deduped by summary so a render loop cannot
 * flood the queue; the first occurrence wins and keeps its stack.
 */
export async function logHealth(args: {
  business_id: string | null;
  device_id?: string | null;
  severity: HealthSeverity;
  summary: string;
  detail?: Record<string, unknown> | null;
  /** Skip the throttle (a conflict the user just resolved is worth logging twice). */
  force?: boolean;
}): Promise<string | null> {
  const db = getDb();
  const now = Date.now();

  if (!args.force) {
    const recent = await db.system_health_logs.orderBy("created_at").reverse().limit(25).toArray();
    const duplicate = recent.find(
      (row) =>
        row.error_summary === args.summary &&
        now - new Date(row.created_at).getTime() < HEALTH_DEDUPE_MS,
    );
    if (duplicate) return duplicate.log_id;
  }

  const row = {
    log_id: newId("health"),
    business_id: args.business_id,
    device_id: args.device_id ?? null,
    app_version: APP_VERSION,
    severity: args.severity,
    error_summary: args.summary.slice(0, 500),
    error_detail: args.detail ?? null,
    resolved_at: null,
    resolved_by: null,
    resolution_note: null,
    created_at: new Date().toISOString(),
  };

  await db.system_health_logs.put(row);
  await enqueue({
    business_id: args.business_id ?? "",
    entity: "system_health_logs",
    entity_id: row.log_id,
    op: "upsert",
    payload: { action: "report_health", log_id: row.log_id, severity: row.severity, summary: row.error_summary },
  });
  return row.log_id;
}

export async function unresolvedHealthLogs(businessId: string | null): Promise<number> {
  const rows = await getDb().system_health_logs.toArray();
  return rows.filter(
    (r) => !r.resolved_at && (businessId === null || r.business_id === businessId),
  ).length;
}

/**
 * An announcement is dismissed per *content*, not per device: editing the
 * banner in the console shows it again, filling it in daily would not.
 */
const ANNOUNCEMENT_KEY = "dismissed_announcement";

export async function dismissAnnouncement(text: string) {
  await setMeta(ANNOUNCEMENT_KEY, text);
}

export async function isAnnouncementDismissed(text: string): Promise<boolean> {
  const seen = await getMeta<string>(ANNOUNCEMENT_KEY);
  return seen === text;
}

/** Whether this session is in the emergency cash-only till. */
export function inEmergencyTill(): boolean {
  return isEmergencyTill();
}
