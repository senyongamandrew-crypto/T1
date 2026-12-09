/**
 * The platform guardrail, as pure functions.
 *
 * A shop's phone must answer three questions before it opens the till:
 *
 *   1. Is the platform in a maintenance window?  (config.maintenance_mode)
 *   2. Is this shop allowed to trade?            (business_subscriptions)
 *   3. Is this build too old to talk to it?      (config.min_supported_app_version)
 *
 * The answers arrive from `fn_platform_access()` and are mirrored into IndexedDB
 * so they survive a day offline. Everything in this file is a pure function of
 * (config, subscription, business, now, app version) — no React, no Dexie — so
 * the rules can be tested at the boundary where money is lost.
 *
 * THE RULE THAT MATTERS
 * A lapsed subscription locks *writes*, never data, and never the drain queue: a
 * sale that already happened on a phone is real money and must reach the server
 * even if the shop has not paid this month. The queue keeps draining in every
 * state below.
 */
import type { Business, BusinessSubscription, PlanCode, PlatformConfig, SubscriptionTier } from "@/types/domain";

/** The build this bundle is. Compared with `platform_config.min_supported_app_version`. */
export const APP_VERSION = "1.0.0";

/**
 * Days a shop keeps trading after a period lapses (`past_due`) before the till
 * locks. Seven days is one market week: long enough for a MoMo transfer to
 * clear, short enough to be a real consequence.
 */
export const PAST_DUE_GRACE_DAYS = 7;

export type AccessState =
  /** Trading normally. */
  | "ok"
  /** Payment is late but inside the grace window: banner, still writable. */
  | "grace"
  /**
   * Platform-wide maintenance: the *cloud* is closed (sync, money rails, new
   * devices). The shop's till is not — see `canWrite` below.
   */
  | "maintenance"
  /** This shop may not write until it renews. Data stays readable. */
  | "locked";

export type LockReason = "suspended" | "trial_expired" | "past_due";

export type PlatformAccess = {
  state: AccessState;
  /** May the app write to its local database? False only when the shop is locked. */
  canWrite: boolean;
  /**
   * May the app touch the money rails — MTN/Airtel collection and escrow?
   * False during maintenance, because those need the cloud to confirm that the
   * money actually moved. Cash and ebanja are local and stay open.
   */
  canUseMoneyRails: boolean;
  /** Why the till is limited; `null` when trading normally. */
  lockReason: LockReason | null;
  /** Everything the screens need, already resolved — no screen re-derives it. */
  maintenance: {
    active: boolean;
    message: string | null;
    /** When the platform expects to be back. Null = unknown. */
    resumesAt: string | null;
  };
  subscription: {
    tier: SubscriptionTier | null;
    /** The legacy plan the rest of the app already understands. */
    plan: PlanCode | null;
    status: BusinessSubscription["status"] | null;
    /** Arrears, in whole shillings. Zero when nothing is owed. */
    balanceOwed: number;
    periodEndsAt: string | null;
    trialEndsAt: string | null;
    trialDaysLeft: number | null;
    graceDaysLeft: number | null;
    /** Automated ebanja reminder SMS left in this period. */
    smsCredits: number | null;
    agentCode: string | null;
  };
  /** True when this build is below the platform minimum. */
  needsUpdate: boolean;
  minSupportedVersion: string;
  /** A platform announcement, if one is set. */
  announcement: string | null;
  /** Phone number a locked shop should call. */
  supportPhone: string | null;
};

const DAY_MS = 86_400_000;

/** Whole days from `now` until `iso`; negative when it has passed. */
export function daysUntil(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  return Math.ceil((then - now.getTime()) / DAY_MS);
}

/**
 * Dotted-numeric compare: `1.10.0 > 1.9.9`. Anything after `-` is ignored, so a
 * "1.2.0-beta" build is treated as 1.2.0 rather than as unparsable.
 */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split("-")[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
  const left = parts(a);
  const right = parts(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export const TIER_TO_PLAN: Record<SubscriptionTier, PlanCode> = {
  free_starter: "starter",
  pro_shop: "growth",
  enterprise_branch: "pro",
};

export const PLAN_TO_TIER: Record<PlanCode, SubscriptionTier> = {
  starter: "free_starter",
  growth: "pro_shop",
  pro: "enterprise_branch",
};

/** Mirrors `tier_price_ugx()` in 0010_platform.sql. One price list, two readers. */
export const TIER_PRICE_UGX: Record<SubscriptionTier, { monthly: number; annual: number }> = {
  free_starter: { monthly: 0, annual: 0 },
  pro_shop: { monthly: 49_000, annual: 490_000 },
  enterprise_branch: { monthly: 129_000, annual: 1_290_000 },
};

/** Mirrors `tier_sms_credits()`. */
export const TIER_SMS_CREDITS: Record<SubscriptionTier, number> = {
  free_starter: 30,
  pro_shop: 300,
  enterprise_branch: 2_000,
};

export function priceFor(tier: SubscriptionTier, cycle: BusinessSubscription["billing_cycle"]): number {
  return TIER_PRICE_UGX[tier][cycle];
}

/**
 * The one decision function.
 *
 * Order matters: maintenance outranks billing (nobody may trade during a
 * migration), a suspension outranks a trial (an admin acted deliberately), and a
 * missing subscription never locks a shop we know nothing about.
 */
export function evaluateAccess(input: {
  config: PlatformConfig | null | undefined;
  subscription: BusinessSubscription | null | undefined;
  /** Used only as a fallback for devices that predate platform billing. */
  business?: Business | null;
  now?: Date;
  appVersion?: string;
}): PlatformAccess {
  const now = input.now ?? new Date();
  const appVersion = input.appVersion ?? APP_VERSION;
  const config = input.config ?? null;
  const sub = input.subscription ?? null;
  const business = input.business ?? null;

  // A device that has never synced has no config and no subscription: it trades
  // offline exactly as it did before this feature existed.
  const minSupportedVersion = config?.min_supported_app_version ?? APP_VERSION;
  const needsUpdate = compareVersions(appVersion, minSupportedVersion) < 0;

  const legacyPlan = business?.plan ?? (sub ? TIER_TO_PLAN[sub.plan_tier] : null);
  const legacyStatus = business?.plan_status ?? null;

  const tier = sub?.plan_tier ?? (legacyPlan ? PLAN_TO_TIER[legacyPlan] : null);
  const status = sub?.status ?? (legacyStatus === "cancelled" ? "suspended" : legacyStatus === "past_due" ? "past_due" : legacyStatus === "trial" ? "trialing" : legacyStatus ? "active" : null);

  const trialEndsAt = sub?.trial_ends_at ?? business?.trial_ends_at ?? null;
  const periodEndsAt = sub?.current_period_end ?? null;
  const trialDaysLeft = status === "trialing" ? daysUntil(trialEndsAt, now) : null;
  const balanceOwed = Math.max(0, sub?.balance_ugx ?? 0);

  const base = {
    subscription: {
      tier,
      plan: legacyPlan,
      status,
      balanceOwed,
      periodEndsAt,
      trialEndsAt,
      trialDaysLeft,
      graceDaysLeft: null as number | null,
      smsCredits: sub?.sms_credits_balance ?? null,
      agentCode: sub?.onboarded_by_agent_code ?? null,
    },
    needsUpdate,
    minSupportedVersion,
    announcement: config?.announcement_banner ?? null,
    supportPhone: config?.support_phone ?? null,
  };

  // 1 · Maintenance pauses the cloud, never the counter.
  //
  // A maintenance window is a platform-side operation (a migration, a bad deploy
  // being rolled back). It has no business stopping a duka from selling a bar of
  // soap: the phone already holds the stock, the ledger and the ebanja book, so
  // every local write stays open and the queue drains when the window ends. What
  // does stop is anything that *requires* the server to have vetted it — sync,
  // new-device activation, and the MoMo/Airtel/escrow rails.
  if (config?.maintenance_mode) {
    return {
      ...base,
      state: "maintenance",
      canWrite: true,
      canUseMoneyRails: false,
      lockReason: null,
      maintenance: {
        active: true,
        message: config.maintenance_message,
        resumesAt: config.maintenance_ends_at,
      },
    };
  }

  const maintenance = { active: false, message: null, resumesAt: null };

  // 2 · An explicit suspension locks writes immediately. No grace: an admin
  // chose it, and the reason is shown to the shop.
  if (status === "suspended") {
    return {
      ...base,
      state: "locked",
      canWrite: false,
      canUseMoneyRails: false,
      lockReason: "suspended",
      maintenance,
    };
  }

  // 3 · A trial that ran out without a plan behind it.
  if (status === "trialing" && trialEndsAt && new Date(trialEndsAt).getTime() < now.getTime()) {
    return {
      ...base,
      state: "locked",
      canWrite: false,
      canUseMoneyRails: false,
      lockReason: "trial_expired",
      maintenance,
    };
  }

  // 4 · Late payment: trade through the grace window, then lock.
  if (status === "past_due") {
    const anchor = periodEndsAt ?? trialEndsAt;
    const graceLeft = anchor ? PAST_DUE_GRACE_DAYS + (daysUntil(anchor, now) ?? 0) : PAST_DUE_GRACE_DAYS;
    if (anchor && graceLeft <= 0) {
      return {
        ...base,
        state: "locked",
        canWrite: false,
        canUseMoneyRails: false,
        lockReason: "past_due",
        maintenance,
      };
    }
    return {
      ...base,
      state: "grace",
      canWrite: true,
      canUseMoneyRails: true,
      lockReason: null,
      maintenance,
      subscription: { ...base.subscription, graceDaysLeft: Math.max(0, graceLeft) },
    };
  }

  return {
    ...base,
    state: "ok",
    canWrite: true,
    canUseMoneyRails: true,
    lockReason: null,
    maintenance,
  };
}

/** The state a screen should describe, in one word, for the banner. */
export function accessTone(access: PlatformAccess): "ok" | "warning" | "danger" {
  if (access.state === "ok") return "ok";
  if (access.state === "grace") return "warning";
  return "danger";
}

/**
 * The message a write attempt gets when the guard refuses it. Kept here (not in
 * a component) so the POS, the ledgers and the stock screen all say the same
 * thing, and the tests can assert it.
 */
export function lockMessageKey(reason: LockReason | null): "platform.lockedSuspended" | "platform.lockedTrial" | "platform.lockedPastDue" {
  if (reason === "suspended") return "platform.lockedSuspended";
  if (reason === "trial_expired") return "platform.lockedTrial";
  return "platform.lockedPastDue";
}
