import type { Permission, UserRole } from "@/lib/domain";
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

/** Guard messages shown when a restricted control is tapped. */
export const RBAC_DENIALS: Record<string, string> = {
  "sale.void":
    "Only an Owner or Manager can void a sale. A Cashier must call the Manager.",
  "product.view_cost":
    "Cost prices and margins are hidden from Cashier accounts to protect shop profit.",
  "report.profit":
    "Net profit is visible to the Owner only.",
  "staff.manage": "Staff accounts can only be changed by the Owner.",
  "product.delete": "Products are archived, never deleted. Owner only.",
  "credit.writeoff": "Writing off a debt needs an Owner or Manager approval.",
  "momo.reconcile": "MoMo reconciliation is a Manager/Owner task.",
  "settings.manage": "Business settings are locked to the Owner.",
};

export function denialMessage(permission: Permission): string {
  return (
    RBAC_DENIALS[permission] ??
    "Your role does not allow this action. Please ask the Owner for access."
  );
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
