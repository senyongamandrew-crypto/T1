/**
 * The platform guardrail, pinned.
 *
 * These tests answer one question each, and every one of them is a way a shop
 * loses money if the answer is wrong:
 *
 *   1. a normal, paid-up shop sells;
 *   2. maintenance pauses the cloud and the money rails, never the till;
 *   3. a suspension locks writes and says why;
 *   4. a lapsed trial locks; a lapsed period gets a grace week first;
 *   5. a device that has never synced (no config, no subscription) still sells;
 *   6. an old build is warned, not blocked, because blocking a cash counter
 *      costs more than the version does;
 *   7. the version compare and the price table match the SQL.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  APP_VERSION,
  PAST_DUE_GRACE_DAYS,
  compareVersions,
  daysUntil,
  evaluateAccess,
  lockMessageKey,
  priceFor,
  PLAN_TO_TIER,
  TIER_SMS_CREDITS,
  TIER_TO_PLAN,
} from "../lib/platform/access.ts";
import type { Business, BusinessSubscription, PlatformConfig } from "../types/domain.ts";

const NOW = new Date("2025-12-06T09:00:00.000Z");
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString();

function config(over: Partial<PlatformConfig> = {}): PlatformConfig {
  return {
    id: "platform",
    maintenance_mode: false,
    maintenance_message: null,
    maintenance_ends_at: null,
    min_supported_app_version: "0.1.0",
    announcement_banner: null,
    support_phone: null,
    updated_by: null,
    updated_at: NOW.toISOString(),
    ...over,
  };
}

function subscription(over: Partial<BusinessSubscription> = {}): BusinessSubscription {
  return {
    id: "sub_1",
    business_id: "biz_1",
    plan_tier: "pro_shop",
    status: "active",
    billing_cycle: "monthly",
    trial_ends_at: null,
    current_period_start: inDays(-12),
    current_period_end: inDays(18),
    amount_ugx: 49_000,
    balance_ugx: 0,
    sms_credits_balance: 180,
    sms_credits_reset_at: inDays(18),
    onboarded_by_agent_code: "AGT-KLA-014",
    suspended_at: null,
    suspended_reason: null,
    last_payment_at: inDays(-12),
    created_at: inDays(-360),
    updated_at: inDays(-12),
    ...over,
  };
}

function business(over: Partial<Business> = {}): Business {
  return {
    id: "biz_1",
    name: "Sample Shop",
    legal_name: null,
    tin: null,
    category: "retail",
    currency: "UGX",
    timezone: "Africa/Kampala",
    district: "Kampala",
    address: null,
    phone: null,
    email: null,
    owner_user_id: "usr_owner",
    logo_emoji: "🏪",
    logo_url: null,
    efris_enabled: false,
    efris_device_id: null,
    closing_time: null,
    plan: "growth",
    plan_status: "active",
    trial_ends_at: null,
    settings: {},
    created_at: inDays(-360),
    updated_at: inDays(-1),
    deleted_at: null,
    ...over,
  };
}

test("a paid-up shop trades normally", () => {
  const access = evaluateAccess({ config: config(), subscription: subscription(), business: business(), now: NOW });
  assert.equal(access.state, "ok");
  assert.equal(access.canWrite, true);
  assert.equal(access.canUseMoneyRails, true);
  assert.equal(access.subscription.plan, "growth");
  assert.equal(access.subscription.smsCredits, 180);
  assert.equal(access.subscription.agentCode, "AGT-KLA-014");
  assert.equal(access.needsUpdate, false);
});

test("maintenance pauses the cloud, never the till", () => {
  const access = evaluateAccess({
    config: config({ maintenance_mode: true, maintenance_message: "Migrating to a faster server", maintenance_ends_at: inDays(0.05) }),
    subscription: subscription(),
    business: business(),
    now: NOW,
  });
  assert.equal(access.state, "maintenance");
  assert.equal(access.canWrite, true, "the shop keeps selling in IndexedDB");
  assert.equal(access.canUseMoneyRails, false, "MoMo and escrow need the server to confirm");
  assert.equal(access.maintenance.message, "Migrating to a faster server");
  assert.ok(access.maintenance.resumesAt);
  assert.equal(access.lockReason, null, "maintenance is not a billing problem");
});

test("maintenance outranks a suspension — nobody trades during a migration", () => {
  const access = evaluateAccess({
    config: config({ maintenance_mode: true }),
    subscription: subscription({ status: "suspended" }),
    business: business(),
    now: NOW,
  });
  assert.equal(access.state, "maintenance");
  assert.equal(lockMessageKey(null), "platform.lockedPastDue");
});

test("a suspension locks writes, explains itself and never touches the queue", () => {
  const access = evaluateAccess({
    config: config(),
    subscription: subscription({ status: "suspended", suspended_reason: "Non-payment for 45 days" }),
    business: business(),
    now: NOW,
  });
  assert.equal(access.state, "locked");
  assert.equal(access.canWrite, false);
  assert.equal(access.canUseMoneyRails, false);
  assert.equal(access.lockReason, "suspended");
  assert.equal(lockMessageKey(access.lockReason), "platform.lockedSuspended");
});

test("a trial that ran out locks, and says so in its own words", () => {
  const access = evaluateAccess({
    config: config(),
    subscription: subscription({ status: "trialing", trial_ends_at: inDays(-1) }),
    business: business({ plan_status: "trial", trial_ends_at: inDays(-1) }),
    now: NOW,
  });
  assert.equal(access.state, "locked");
  assert.equal(access.lockReason, "trial_expired");
  assert.equal(lockMessageKey(access.lockReason), "platform.lockedTrial");
  assert.equal(access.subscription.trialDaysLeft, -1);
});

test("a trial with a day left still trades", () => {
  const access = evaluateAccess({
    config: config(),
    subscription: subscription({ status: "trialing", trial_ends_at: inDays(1) }),
    business: business(),
    now: NOW,
  });
  assert.equal(access.state, "ok");
  assert.equal(access.subscription.trialDaysLeft, 1);
});

test("a late payment gets exactly one grace week, then locks", () => {
  const inside = evaluateAccess({
    config: config(),
    subscription: subscription({ status: "past_due", current_period_end: inDays(-2), balance_ugx: 49_000 }),
    business: business(),
    now: NOW,
  });
  assert.equal(inside.state, "grace");
  assert.equal(inside.canWrite, true, "a MoMo transfer takes a day, not a week");
  assert.equal(inside.subscription.graceDaysLeft, PAST_DUE_GRACE_DAYS - 2);
  assert.equal(inside.subscription.balanceOwed, 49_000);

  const outside = evaluateAccess({
    config: config(),
    subscription: subscription({ status: "past_due", current_period_end: inDays(-(PAST_DUE_GRACE_DAYS + 1)), balance_ugx: 49_000 }),
    business: business(),
    now: NOW,
  });
  assert.equal(outside.state, "locked");
  assert.equal(outside.lockReason, "past_due");
  assert.equal(lockMessageKey(outside.lockReason), "platform.lockedPastDue");
});

test("a phone that has never synced still sells", () => {
  const access = evaluateAccess({ config: null, subscription: null, business: business({ plan_status: "trial", trial_ends_at: null }), now: NOW });
  assert.equal(access.state, "ok");
  assert.equal(access.canWrite, true);
  assert.equal(access.needsUpdate, false, "no config means no minimum version to fail");
});

test("a shop with no subscription row falls back to the legacy plan columns", () => {
  const access = evaluateAccess({
    config: config(),
    subscription: null,
    business: business({ plan: "starter", plan_status: "cancelled" }),
    now: NOW,
  });
  assert.equal(access.state, "locked");
  assert.equal(access.lockReason, "suspended");
  assert.equal(access.subscription.plan, "starter");
  assert.equal(access.subscription.tier, "free_starter");
});

test("an old build is told to update, but is not bricked", () => {
  const access = evaluateAccess({
    config: config({ min_supported_app_version: "9.0.0" }),
    subscription: subscription(),
    business: business(),
    now: NOW,
    appVersion: APP_VERSION,
  });
  assert.equal(access.needsUpdate, true);
  assert.equal(access.canWrite, true, "a cash counter is worth more than the release notes");
  assert.equal(access.minSupportedVersion, "9.0.0");
});

test("versions compare numerically, not as strings", () => {
  assert.equal(compareVersions("1.10.0", "1.9.9"), 1);
  assert.equal(compareVersions("1.0.0", "1.0"), 0);
  assert.equal(compareVersions("1.2.0-beta", "1.2.0"), 0);
  assert.equal(compareVersions("0.9.9", "1.0.0"), -1);
});

test("day maths is whole days, and survives null", () => {
  assert.equal(daysUntil(inDays(3), NOW), 3);
  assert.equal(daysUntil(inDays(-3), NOW), -3);
  assert.equal(daysUntil(null, NOW), null);
  assert.equal(daysUntil("not a date", NOW), null);
});

test("the tier list matches the SQL enums and prices", () => {
  assert.equal(TIER_TO_PLAN.free_starter, "starter");
  assert.equal(TIER_TO_PLAN.pro_shop, "growth");
  assert.equal(TIER_TO_PLAN.enterprise_branch, "pro");
  assert.equal(PLAN_TO_TIER.growth, "pro_shop");
  assert.equal(priceFor("pro_shop", "monthly"), 49_000);
  assert.equal(priceFor("pro_shop", "annual"), 490_000);
  assert.equal(priceFor("enterprise_branch", "annual"), 1_290_000);
  assert.equal(priceFor("free_starter", "monthly"), 0);
  assert.deepEqual(
    { free: TIER_SMS_CREDITS.free_starter, pro: TIER_SMS_CREDITS.pro_shop, ent: TIER_SMS_CREDITS.enterprise_branch },
    { free: 30, pro: 300, ent: 2_000 },
  );
});
