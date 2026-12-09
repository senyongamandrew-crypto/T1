/**
 * The platform-owner console's vocabulary.
 *
 * These types describe the *platform* view of a tenant, not the tenant's own
 * records: a directory row carries business facts (plan, arrears, last sync,
 * how many products it has) and never a customer's name, phone or balance.
 * Support does not need a shop's customer list to answer a support call.
 */
import type { BusinessCategory, BillingCycle, BillingMethod, HealthSeverity, PlanCode, PlatformRole, SubscriptionState, SubscriptionTier } from "./domain";

/** Who is signed in to the console. Mirrors `fn_whoami_platform_admin()`. */
export type ControlAdmin = {
  admin_id: string;
  full_name: string;
  role: PlatformRole;
  email: string;
  /** Last time this admin opened the console (audit trail). */
  last_seen_at: string | null;
};

/**
 * A row in the tenant directory. Denormalised on purpose: the console renders
 * 200 shops without a fan-out query per row, and every field is one an operator
 * may see.
 */
export type ControlTenant = {
  business_id: string;
  name: string;
  category: BusinessCategory;
  district: string;
  owner_name: string;
  owner_phone: string;
  /** The legacy plan code, kept so the console and the shop agree. */
  plan: PlanCode;
  plan_tier: SubscriptionTier;
  status: SubscriptionState;
  billing_cycle: BillingCycle;
  trial_ends_at: string | null;
  current_period_end: string | null;
  amount_ugx: number;
  balance_ugx: number;
  sms_credits: number;
  agent_code: string | null;
  suspended_reason: string | null;
  created_at: string;
  /** Diagnostics for support, not surveillance. */
  last_sync_at: string | null;
  app_version: string | null;
  stock_items: number;
  sales_count: number;
  staff_count: number;
};

export type PlatformOverview = {
  businesses_total: number;
  subscriptions_active: number;
  trials_total: number;
  trials_expiring_7d: number;
  accounts_at_risk: number;
  accounts_suspended: number;
  /** Whole shillings: monthly plans once, annual plans 1/12. */
  mrr_ugx: number;
  sms_credits_total: number;
  open_health_logs: number;
  critical_health_logs: number;
  translations_pending: number;
  /** Not in the SQL view: computed from the feed so the header can trend it. */
  health_24h: number;
};

/** One console health row: a log plus the business label it belongs to. */
export type ControlHealthRow = {
  log_id: string;
  business_id: string | null;
  business_name: string;
  app_version: string | null;
  severity: HealthSeverity;
  error_summary: string;
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
  device_id: string | null;
};

/** Severity × app-version grouping, as `v_platform_health` returns it. */
export type HealthBreakdownRow = {
  severity: HealthSeverity;
  app_version: string;
  occurrences: number;
  open_count: number;
  last_seen_at: string;
};

/** Signups per field agent, as `v_platform_agents` returns it. */
export type AgentRow = {
  agent_code: string;
  signups: number;
  active_paid: number;
  trials: number;
  at_risk: number;
  first_signup_at: string;
  /** Not in the view: the districts this agent has signed shops in. */
  districts: string[];
};

export type TranslationState = "pending" | "approved" | "rejected";

export type TranslationSuggestion = {
  id: string;
  locale: string;
  key: string;
  value: string;
  current_value: string | null;
  business_id: string | null;
  business_name: string | null;
  agent_code: string | null;
  district: string | null;
  submitted_name: string | null;
  status: TranslationState;
  reviewed_at: string | null;
  review_note: string | null;
  created_at: string;
};

/** An admin action, append-only. The console shows the last few per tenant. */
export type PlatformAction = {
  id: string;
  admin_name: string;
  admin_role: PlatformRole;
  action: string;
  business_id: string | null;
  target_label: string | null;
  reason: string | null;
  /** Snapshot of the fields the action changed, for the audit trail. */
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  created_at: string;
};

/** What a tenant extension may be: the three the prompt allows, no free text. */
export const TRIAL_EXTENSIONS = [7, 14, 30] as const;
export type TrialExtension = (typeof TRIAL_EXTENSIONS)[number];

/** Preset SMS top-up packs, in credits. */
export const SMS_TOP_UP_PACKS = [100, 300, 1_000] as const;

export type BillingMethodOption = BillingMethod;
