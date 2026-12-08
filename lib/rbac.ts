import type { Permission, UserRole } from "@/lib/domain";
import { translate, type TranslationKey } from "@/lib/i18n";
import { ROLE_PERMISSIONS } from "@/lib/domain";

/**
 * Client-side RBAC. This is a UX guard only — every rule below is also
 * enforced in Postgres (RLS + triggers) because a cashier can tamper with
 * the JS bundle on a rooted device. See supabase/migrations/0002_rls.sql.
 */

export function can(role: UserRole | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function canAny(role: UserRole | undefined | null, permissions: Permission[]): boolean {
  return permissions.some((p) => can(role, p));
}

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
  "report.profit": "deny.report.profit",
  "staff.manage": "deny.staff.manage",
  "product.delete": "deny.product.delete",
  "credit.writeoff": "deny.credit.writeoff",
  "momo.reconcile": "deny.momo.reconcile",
  "settings.manage": "deny.settings.manage",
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
 * reaches the Cashier's device cache (defence in depth — the server also
 * restricts the columns via RLS).
 */
export function redactForRole<T extends Record<string, unknown>>(
  row: T,
  role: UserRole,
): T {
  if (role !== "cashier") return row;
  const clone: Record<string, unknown> = { ...row };
  for (const key of ["cost_price", "avg_cost", "unit_cost", "line_cost", "margin"]) {
    if (key in clone) clone[key] = null;
  }
  return clone as T;
}
