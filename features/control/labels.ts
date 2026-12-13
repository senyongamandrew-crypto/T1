import { BUSINESS_CATEGORIES, type BusinessCategory, type HealthSeverity, type PlanCode, type SubscriptionState, type SubscriptionTier } from "@/types/domain";
import { categoryLabelKey } from "@/lib/categories/registry";
import type { TranslationKey } from "@/lib/i18n";

/** Shared vocabulary for the console — one place, so the tabs cannot disagree. */

export const STATUS_KEY: Record<SubscriptionState, TranslationKey> = {
  trialing: "control.status.trialing",
  active: "control.status.active",
  past_due: "control.status.pastDue",
  suspended: "control.status.suspended",
};

export const STATUS_TONE: Record<SubscriptionState, "success" | "info" | "warning" | "danger" | "muted"> = {
  trialing: "info",
  active: "success",
  past_due: "warning",
  suspended: "danger",
};

export const TIER_KEY: Record<SubscriptionTier, TranslationKey> = {
  free_starter: "control.tier.starter",
  pro_shop: "control.tier.growth",
  enterprise_branch: "control.tier.pro",
};

export const PLAN_KEY: Record<PlanCode, TranslationKey> = {
  starter: "control.tier.starter",
  growth: "control.tier.growth",
  pro: "control.tier.pro",
};

export const SEVERITY_KEY: Record<HealthSeverity, TranslationKey> = {
  critical: "control.severity.critical",
  warning: "control.severity.warning",
};

export const SEVERITY_TONE: Record<HealthSeverity, "danger" | "warning"> = {
  critical: "danger",
  warning: "warning",
};

/**
 * Category → label key, derived from the registry rather than retyped.
 *
 * The console used to hold its own seven-entry map, which meant a new category
 * shipped with a blank chip in the founder's console and a translated chip in
 * the shop. `categoryLabelKey` is the single naming rule.
 */
export const CATEGORY_KEY: Record<BusinessCategory, TranslationKey> = Object.fromEntries(
  BUSINESS_CATEGORIES.map((code) => [code, categoryLabelKey(code)]),
) as Record<BusinessCategory, TranslationKey>;

export const ACTION_KEY: Record<string, TranslationKey> = {
  trial_extended: "control.action.trialExtended",
  sms_topped_up: "control.action.smsToppedUp",
  renewal_recorded: "control.action.renewalRecorded",
  suspended: "control.action.suspended",
  reactivated: "control.action.reactivated",
  maintenance_on: "control.action.maintenanceOn",
  maintenance_off: "control.action.maintenanceOff",
  announcement_set: "control.action.announcementSet",
  min_version_set: "control.action.minVersionSet",
  config_updated: "control.action.configUpdated",
  health_resolved: "control.action.healthResolved",
  translation_approved: "control.action.translationApproved",
  translation_rejected: "control.action.translationRejected",
};

export function actionLabel(action: string, t: (key: TranslationKey) => string): string {
  const key = ACTION_KEY[action];
  return key ? t(key) : action;
}
