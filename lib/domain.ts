/**
 * Domain vocabulary shared by the client (Dexie), the Postgres schema
 * (supabase/migrations) and the UI. Keep these values in sync with the SQL
 * CHECK constraints — the array order is also the display order.
 */

import type { TranslationKey } from "@/lib/i18n";

export const USER_ROLES = ["owner", "manager", "cashier"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const PAYMENT_METHODS = [
  "cash",
  "mtn_momo",
  "airtel_money",
  "credit",
  "escrow",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const SALE_STATUSES = [
  "completed",
  "parked",
  "voided",
  "refunded",
] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];

export const SYNC_STATUSES = ["pending", "synced", "conflict"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export const STOCK_MOVEMENT_TYPES = [
  "opening_balance",
  "purchase_in",
  "sale_out",
  "return_in",
  "adjustment",
  "damage",
  "expiry_writeoff",
  "transfer_in",
  "transfer_out",
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const EXPENSE_CATEGORIES = [
  "stock_purchase",
  "rent",
  "utilities",
  "transport",
  "salaries",
  "airtime_data",
  "licensing",
  "tax",
  "security",
  "other",
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const CREDIT_ENTRY_TYPES = [
  "credit_sale",
  "repayment",
  "adjustment",
  "writeoff",
] as const;
export type CreditEntryType = (typeof CREDIT_ENTRY_TYPES)[number];

export const MOMO_PROVIDERS = ["mtn", "airtel"] as const;
export type MomoProvider = (typeof MOMO_PROVIDERS)[number];

export const MOMO_MESSAGE_STATUSES = [
  "parsed",
  "needs_review",
  "matched",
  "ignored",
] as const;
export type MomoMessageStatus = (typeof MOMO_MESSAGE_STATUSES)[number];

export const EFRIS_STATUSES = [
  "pending",
  "submitted",
  "accepted",
  "rejected",
  "not_required",
] as const;
export type EfrisStatus = (typeof EFRIS_STATUSES)[number];

export const ESCROW_STATUSES = [
  "held",
  "released",
  "refunded",
  "disputed",
  "expired",
] as const;
export type EscrowStatus = (typeof ESCROW_STATUSES)[number];

export const SHIFT_STATUSES = ["open", "closed", "flagged"] as const;

export const AUDIT_ACTIONS = [
  "insert",
  "update",
  "delete",
  "void",
  "refund",
  "login",
  "logout",
  "sync_conflict",
  "permission_denied",
  "price_change",
  "stock_adjustment",
  "shift_close",
  "cash_variance",
  /* URA-facing actions: a lender may ask, so they must be provable. */
  "vat_registration",
  "efris_submitted",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const TAX_KINDS = ["vat", "income", "presumptive", "local_levy", "withholding"] as const;
export type TaxKind = (typeof TAX_KINDS)[number];

/* -------------------------------------------------------------------------- */
/* Display metadata                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Payment rails keep their colour and their short code, but the words come from
 * the dictionary: "Kukopa" is a Luganda word that half the country reads as
 * "deni", and a receipt must be readable in the language the buyer chose.
 */
export const PAYMENT_META: Record<
  PaymentMethod,
  { tone: "mtn" | "airtel" | "cash" | "credit" | "escrow" }
> = {
  cash: { tone: "cash" },
  mtn_momo: { tone: "mtn" },
  airtel_money: { tone: "airtel" },
  credit: { tone: "credit" },
  escrow: { tone: "escrow" },
};

export const PAYMENT_LABEL_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cash",
  mtn_momo: "pay.mtn",
  airtel_money: "pay.airtel",
  credit: "pay.credit",
  escrow: "pay.escrow",
};

export const PAYMENT_SHORT_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cashShort",
  mtn_momo: "pay.mtnShort",
  airtel_money: "pay.airtelShort",
  credit: "pay.creditShort",
  escrow: "pay.escrowShort",
};

export const PAYMENT_RAIL_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cashRail",
  mtn_momo: "pay.mtnRail",
  airtel_money: "pay.airtelRail",
  credit: "pay.creditShort",
  escrow: "pay.escrowShort",
};

export const EXPENSE_LABEL_KEY: Record<ExpenseCategory, TranslationKey> = {
  stock_purchase: "cat.stock_purchase",
  rent: "cat.rent",
  utilities: "cat.utilities",
  transport: "cat.transport",
  salaries: "cat.salaries",
  airtime_data: "cat.airtime_data",
  licensing: "cat.licensing",
  tax: "cat.tax",
  security: "cat.security",
  other: "cat.other",
};

export const MOVEMENT_LABEL_KEY: Record<StockMovementType, TranslationKey> = {
  opening_balance: "move.opening_balance",
  purchase_in: "move.purchase_in",
  sale_out: "move.sale_out",
  return_in: "move.return_in",
  adjustment: "move.adjustment",
  damage: "move.damage",
  expiry_writeoff: "move.expiry_writeoff",
  transfer_in: "move.transfer_in",
  transfer_out: "move.transfer_out",
};

export const ROLE_LABEL_KEY: Record<UserRole, TranslationKey> = {
  owner: "role.owner",
  manager: "role.manager",
  cashier: "role.cashier",
};

export const ROLE_META: Record<
  UserRole,
  { label: string; description: string; permissionCount: number }
> = {
  owner: {
    label: "Owner",
    description: "Full access: profit, cost prices, voids, staff and settings.",
    permissionCount: 34,
  },
  manager: {
    label: "Manager",
    description: "Runs the branch: stock, credit, expenses. No net profit or staff removal.",
    permissionCount: 24,
  },
  cashier: {
    label: "Cashier",
    description: "Sells and receives payment. Cannot void sales or see cost prices.",
    permissionCount: 8,
  },
};

/* -------------------------------------------------------------------------- */
/* Permissions — mirrors lib/rbac.ts and the Postgres RLS policies            */
/* -------------------------------------------------------------------------- */

export const PERMISSIONS = [
  "sale.create",
  "sale.discount",
  "sale.void",
  "sale.view_history",
  "product.create",
  "product.edit",
  "product.delete",
  "product.view_cost",
  "stock.adjust",
  "stock.transfer",
  "supplier.order",
  "customer.create",
  "credit.give",
  "credit.writeoff",
  "expense.create",
  "expense.view",
  "momo.reconcile",
  "efris.submit",
  "escrow.release",
  "report.profit",
  "report.view",
  "staff.manage",
  "settings.manage",
  "audit.view",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  owner: [...PERMISSIONS],
  manager: [
    "sale.create",
    "sale.discount",
    "sale.void",
    "sale.view_history",
    "product.create",
    "product.edit",
    "product.view_cost",
    "stock.adjust",
    "stock.transfer",
    "supplier.order",
    "customer.create",
    "credit.give",
    "credit.writeoff",
    "expense.create",
    "expense.view",
    "momo.reconcile",
    "efris.submit",
    "escrow.release",
    "report.view",
    "audit.view",
  ],
  cashier: [
    "sale.create",
    "sale.view_history",
    "customer.create",
    "credit.give",
    "escrow.release",
  ],
};

/** Module-level access used to grey-out navigation instead of 404-ing. */
export const TAB_ACCESS: Record<string, Permission> = {
  home: "report.view",
  sell: "sale.create",
  stock: "stock.adjust",
  ledgers: "expense.view",
  growth: "report.view",
};
