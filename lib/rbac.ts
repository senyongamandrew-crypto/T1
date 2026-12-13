/**
 * Client-side RBAC.
 *
 * This is a UX guard, not the security boundary — every rule below is also
 * enforced in Postgres (RLS + triggers) because a cashier can tamper with the JS
 * bundle on a rooted device. See `supabase/migrations/0002_rls.sql` and
 * `0015_rbac.sql`.
 *
 * The model has three layers, applied in order:
 *
 *   role → base permission set (the matrix in `lib/domain.ts`)
 *        → per-staff overrides (granted / revoked, stored on the staff row)
 *        → the session (who is signed in right now, on this device)
 *
 * Overrides can only ever move a person *within* what their role is trusted for
 * plus explicit grants the owner made; `sanitiseOverrides` refuses a grant that
 * the editor is not allowed to hand out, and refuses revoking the last owner's
 * `staff.manage`. A revoked permission always wins over a granted one, because
 * the safe reading of a conflicting configuration is "no".
 */
import type { Permission, UserRole } from "@/lib/domain";
import { ROLE_PERMISSIONS, WRITE_PERMISSIONS, DEFAULT_DISCOUNT_LIMIT } from "@/lib/domain";
import { translate, type TranslationKey } from "@/lib/i18n";

/** What an owner can change about one person, on top of their role. */
export type PermissionOverrides = {
  /** Extra permissions this person holds on top of their role. */
  granted: Permission[];
  /** Permissions taken away from them, even though the role has them. */
  revoked: Permission[];
};

export const NO_OVERRIDES: PermissionOverrides = { granted: [], revoked: [] };

export function hasOverrides(overrides: PermissionOverrides | null | undefined): boolean {
  return Boolean(overrides && (overrides.granted.length > 0 || overrides.revoked.length > 0));
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

export function can(role: UserRole | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/** The role's set with the person's own exceptions applied. */
export function effectivePermissions(
  role: UserRole | undefined | null,
  overrides?: PermissionOverrides | null,
): Set<Permission> {
  const set = new Set<Permission>(role ? ROLE_PERMISSIONS[role] ?? [] : []);
  if (overrides) {
    for (const permission of overrides.revoked) set.delete(permission);
    // A revocation wins: granting and revoking the same permission means no.
    for (const permission of overrides.granted) {
      if (!overrides.revoked.includes(permission)) set.add(permission);
    }
  }
  return set;
}

export function canWith(
  role: UserRole | undefined | null,
  overrides: PermissionOverrides | null | undefined,
  permission: Permission,
): boolean {
  return effectivePermissions(role, overrides).has(permission);
}

export function canAny(role: UserRole | undefined | null, permissions: Permission[]): boolean {
  return permissions.some((p) => can(role, p));
}

/** True when the person can change anything at all (the auditor cannot). */
export function hasAnyWrite(
  role: UserRole | undefined | null,
  overrides?: PermissionOverrides | null,
): boolean {
  const set = effectivePermissions(role, overrides);
  return WRITE_PERMISSIONS.some((p) => set.has(p));
}

/**
 * Overrides an owner is actually allowed to save.
 *
 * Rules, all of them enforced here rather than in the form:
 *  · nobody may be granted a permission that is not in the vocabulary;
 *  · `staff.manage` and `settings.manage` stay with the owner — a manager cannot
 *    be handed the ability to rewrite the payroll by the owner's mistake;
 *  · an owner's own `staff.manage` cannot be revoked, because a shop with nobody
 *    who can fix access is locked out of its own records;
 *  · duplicates are collapsed.
 */
export function sanitiseOverrides(
  targetRole: UserRole,
  input: PermissionOverrides | null | undefined,
  vocabulary: readonly Permission[],
): PermissionOverrides {
  if (!input) return { granted: [], revoked: [] };
  const valid = new Set(vocabulary);
  const granted = [...new Set(input.granted)].filter(
    (p) => valid.has(p) && p !== "staff.manage" && p !== "settings.manage",
  );
  const revoked = [...new Set(input.revoked)].filter((p) => valid.has(p));
  if (targetRole === "owner") {
    const keepOwn: Permission[] = revoked.filter(
      (p) => p === "staff.manage" || p === "settings.manage",
    );
    return { granted, revoked: revoked.filter((p) => !keepOwn.includes(p)) };
  }
  return { granted, revoked };
}

/** One line of plain English (or Luganda) describing a person's access. */
export function describeAccess(
  role: UserRole,
  overrides: PermissionOverrides | null | undefined,
  t?: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  const extra = overrides?.granted.length ?? 0;
  const removed = overrides?.revoked.length ?? 0;
  const label = t ? t(`role.${role}` as TranslationKey) : role;
  if (!extra && !removed) return label;
  const parts = [label];
  if (extra) parts.push(t ? t("rbac.plusExtra", { n: extra }) : `+${extra}`);
  if (removed) parts.push(t ? t("rbac.minusExtra", { n: removed }) : `−${removed}`);
  return parts.join(" · ");
}

/* -------------------------------------------------------------------------- */
/* Sensitive-action policies                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Discount policy: a cashier may take off up to the shop's limit without asking.
 * Above it, the counter needs a manager's PIN — which is the requirement, and
 * also how a shop discovers that its cashier has been giving "family price" all
 * month.
 */
export type DiscountDecision = "allowed" | "needs_approval" | "denied";

export function discountDecision(args: {
  role: UserRole;
  overrides?: PermissionOverrides | null;
  /** Whole shillings being taken off the bill. */
  amount: number;
  /** `business.settings.discount_limit`, already resolved by the caller. */
  limit?: number;
}): DiscountDecision {
  const amount = Math.max(0, Math.round(args.amount));
  if (amount === 0) return "allowed";
  if (canWith(args.role, args.overrides, "sale.discount")) return "allowed";
  const limit = Math.max(0, Math.round(args.limit ?? DEFAULT_DISCOUNT_LIMIT));
  return amount <= limit ? "allowed" : "needs_approval";
}

/** Can this person approve someone else's restricted action with a PIN? */
export function canApprove(role: UserRole | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  if (role === "owner") return true;
  // A manager may approve the counter emergencies, never access to the payroll.
  if (role !== "manager") return false;
  return (
    permission === "sale.void" ||
    permission === "sale.discount" ||
    permission === "product.price_edit" ||
    permission === "stock.adjust" ||
    permission === "credit.writeoff" ||
    permission === "expense.create"
  );
}

/* -------------------------------------------------------------------------- */
/* Denial copy                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Guard messages shown when a restricted control is tapped.
 *
 * These are keys rather than sentences: a cashier who has switched the app to
 * Runyankore should not be refused in English. `denialMessage` is kept for the
 * server-ish call sites that have no translator (logs, tests); components use
 * `denialKey` with their own `t`.
 */
export const RBAC_DENIAL_KEYS: Record<string, TranslationKey> = {
  "sale.void": "deny.sale.void",
  "product.view_cost": "deny.product.view_cost",
  "product.price_edit": "deny.product.price_edit",
  "stock.receive": "deny.stock.receive",
  "report.profit": "deny.report.profit",
  "staff.manage": "deny.staff.manage",
  "audit.view": "deny.audit.view",
  "product.delete": "deny.product.delete",
  "credit.writeoff": "deny.credit.writeoff",
  "momo.reconcile": "deny.momo.reconcile",
  "settings.manage": "deny.settings.manage",
  "tax.configure": "deny.tax.configure",
  "tax.export": "deny.tax.export",
};

export function denialKey(permission: Permission): TranslationKey {
  return RBAC_DENIAL_KEYS[permission] ?? "deny.generic";
}

export function denialMessage(
  permission: Permission,
  t?: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  const key = denialKey(permission);
  if (t) return t(key);
  return translate(key);
}

/**
 * Cashier-safe redaction helper: strip cost fields before a payload ever
 * reaches a device that is not allowed to see them (defence in depth — the
 * server also restricts the columns via RLS).
 */
export function redactForRole<T extends Record<string, unknown>>(
  row: T,
  role: UserRole,
  overrides?: PermissionOverrides | null,
): T {
  if (canWith(role, overrides, "product.view_cost")) return row;
  const clone: Record<string, unknown> = { ...row };
  for (const key of ["cost_price", "avg_cost", "unit_cost", "line_cost", "margin"]) {
    if (key in clone) clone[key] = null;
  }
  return clone as T;
}
