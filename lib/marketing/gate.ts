/**
 * Who may open the marketing module, and what "off" means.
 *
 * The QR menu, lead capture and SMS blasts are the only parts of Hax that cannot
 * work with the radio off: a customer's phone is not the shop's phone, and a
 * bulk SMS leaves the building. They are therefore the only parts sold as an
 * add-on — and the gate is checked here, once, rather than sprinkled through the
 * screens.
 *
 * Three independent reasons keep the module shut:
 *
 *   · **the plan** — Starter is the offline-first till; Growth and Pro carry the
 *     online add-ons. A shop that drops to Starter keeps every code it issued
 *     (a promise to a customer is not the plan's to withdraw) but cannot send.
 *   · **the role** — owner and manager only. A cashier can redeem a reward at
 *     the till without being able to read the customer list.
 *   · **the switch** — `settings.marketing.enabled === false`, for an owner who
 *     bought the tier and does not want the module in their face.
 *
 * None of this touches the till, stock, ledgers or the shift: those read only
 * their own tables, which exist on every plan.
 */

import type { Business, MarketingSettings } from "@/types/domain";
import type { UserRole } from "@/lib/domain";
import { PLAN_TO_TIER, TIER_SMS_CREDITS } from "@/lib/platform/access";
import type { PlanCode } from "@/types/domain";

/** Plans that include the online marketing add-on. */
export const MARKETING_PLANS: PlanCode[] = ["growth", "pro"];

export function planAllowsMarketing(plan: PlanCode | null | undefined): boolean {
  return Boolean(plan && MARKETING_PLANS.includes(plan));
}

export type MarketingAccess =
  | { allowed: true }
  | { allowed: false; reason: "plan" | "role" | "off" };

export function marketingAccess(args: {
  business: Pick<Business, "plan" | "plan_status" | "settings"> | null | undefined;
  role: UserRole | null | undefined;
}): MarketingAccess {
  const { business, role } = args;
  if (!business || !role || (role !== "owner" && role !== "manager")) {
    return { allowed: false, reason: "role" };
  }
  if (business.plan_status === "cancelled" || !planAllowsMarketing(business.plan)) {
    return { allowed: false, reason: "plan" };
  }
  if (business.settings?.marketing?.enabled === false) {
    return { allowed: false, reason: "off" };
  }
  return { allowed: true };
}

/** The sender ID a Ugandan aggregator would accept: letters and digits only. */
export const DEFAULT_SENDER_ID = "HAX";
export const DEFAULT_REWARD_LABEL = "a free soft drink on your next visit";
export const DEFAULT_REWARD_DAYS = 7;
/** Nothing leaves between these hours, in the shop's local time. */
export const DEFAULT_QUIET_HOURS = { start: 21, end: 7 };

/** A slug from the shop's name: "Nakato's Bar & Grill" → "nakatos-bar-grill". */
export function slugify(input: string): string {
  const base = String(input ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return base || "shop";
}

/**
 * The module's settings with every default filled in.
 *
 * Called on read, never written back wholesale: an owner who has set nothing
 * still gets a working QR menu, and the first edit persists only what changed.
 * The SMS wallet starts at whatever the plan's tier includes, so a shop that
 * buys Growth can send its first campaign without a top-up.
 */
export function marketingSettingsOf(
  business: Pick<Business, "name" | "plan" | "settings"> | null | undefined,
): Required<Omit<MarketingSettings, "quiet_hours">> & { quiet_hours: { start: number; end: number } } {
  const row = business?.settings?.marketing ?? {};
  const tier = business?.plan ? PLAN_TO_TIER[business.plan] : null;
  const starterCredits = tier ? TIER_SMS_CREDITS[tier] : 0;
  return {
    enabled: row.enabled !== false,
    slug: row.slug?.trim() || slugify(business?.name ?? "shop"),
    reward_label: row.reward_label?.trim() || DEFAULT_REWARD_LABEL,
    reward_expiry_days:
      Number.isFinite(row.reward_expiry_days) && Number(row.reward_expiry_days) > 0
        ? Math.min(60, Math.round(Number(row.reward_expiry_days)))
        : DEFAULT_REWARD_DAYS,
    sms_sender_id: (row.sms_sender_id ?? DEFAULT_SENDER_ID).toUpperCase().slice(0, 11) || DEFAULT_SENDER_ID,
    sms_credits_balance:
      Number.isFinite(row.sms_credits_balance) ? Math.max(0, Math.round(Number(row.sms_credits_balance))) : starterCredits,
    quiet_hours: {
      start: row.quiet_hours?.start ?? DEFAULT_QUIET_HOURS.start,
      end: row.quiet_hours?.end ?? DEFAULT_QUIET_HOURS.end,
    },
    auto_publish: row.auto_publish !== false,
  };
}
