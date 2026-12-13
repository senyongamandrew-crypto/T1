/**
 * Domain vocabulary shared by the client (Dexie), the Postgres schema
 * (supabase/migrations) and the UI. Keep these values in sync with the SQL
 * CHECK constraints — the array order is also the display order.
 */

import type { TranslationKey } from "@/lib/i18n";

export const USER_ROLES = ["owner", "manager", "cashier"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/**
 * Business categories.
 *
 * Re-exported from `types/domain.ts`, which owns the union because the union is
 * a column type. It used to be declared twice — once for the UI here, once for
 * the rows there — and adding a category to only one of them produced a chip the
 * wizard could render and the database could not store. One definition now:
 * `types/domain.ts`, interpreted by `lib/categories/registry.ts`.
 */
export { BUSINESS_CATEGORIES, type BusinessCategory } from "@/types/domain";

export const PLANS = ["starter", "growth", "pro"] as const;
export type PlanCode = (typeof PLANS)[number];
export type PlanStatus = "trial" | "active" | "past_due" | "cancelled";

/** What each plan costs and includes — shown on the settings page. */
export const PLAN_META: Record<
  PlanCode,
  { labelKey: TranslationKey; priceUgx: number; branchLimit: number | null; blurbKey: TranslationKey }
> = {
  starter: { labelKey: "plan.starter", priceUgx: 0, branchLimit: 1, blurbKey: "plan.starterBlurb" },
  growth: { labelKey: "plan.growth", priceUgx: 49_000, branchLimit: 5, blurbKey: "plan.growthBlurb" },
  pro: { labelKey: "plan.pro", priceUgx: 129_000, branchLimit: null, blurbKey: "plan.proBlurb" },
};

export const PAYMENT_METHODS = [
  "cash",
  "mtn_momo",
  "airtel_money",
  /** Bank transfer — Absa, Stanbic, Centenary, DFCU: a real settlement, slow to confirm. */
  "bank_transfer",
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
  /* Tax configuration: what rate applied to what, and who decided it. */
  "tax_rule_change",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const TAX_KINDS = ["vat", "income", "presumptive", "local_levy", "withholding"] as const;
export type TaxKind = (typeof TAX_KINDS)[number];

/* -------------------------------------------------------------------------- */
/* Display metadata                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Payment rails keep their colour and their short code, but the words come from
 * the dictionary: "Ebanja" is the word a Ugandan shop uses for a customer's debt
 * and "Kwewola" for giving goods on credit, so a receipt must be readable in the
 * language the buyer chose — never a hard-coded English word.
 */
export const PAYMENT_META: Record<
  PaymentMethod,
  { tone: "mtn" | "airtel" | "cash" | "bank" | "credit" | "escrow" }
> = {
  cash: { tone: "cash" },
  mtn_momo: { tone: "mtn" },
  airtel_money: { tone: "airtel" },
  bank_transfer: { tone: "bank" },
  credit: { tone: "credit" },
  escrow: { tone: "escrow" },
};

/**
 * Rails where the customer's money passes through someone else's ledger before
 * it reaches the shop, so the proof is a reference number, not a hand.
 * Cash needs none; a MoMo SMS ID or an Absa slip number does.
 */
export const REFERENCED_METHODS = ["mtn_momo", "airtel_money", "bank_transfer"] as const;
export type ReferencedMethod = (typeof REFERENCED_METHODS)[number];
export const isReferencedMethod = (method: PaymentMethod): method is ReferencedMethod =>
  (REFERENCED_METHODS as readonly string[]).includes(method);

export const PAYMENT_LABEL_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cash",
  mtn_momo: "pay.mtn",
  airtel_money: "pay.airtel",
  bank_transfer: "pay.bank",
  credit: "pay.credit",
  escrow: "pay.escrow",
};

export const PAYMENT_SHORT_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cashShort",
  mtn_momo: "pay.mtnShort",
  airtel_money: "pay.airtelShort",
  bank_transfer: "pay.bankShort",
  credit: "pay.creditShort",
  escrow: "pay.escrowShort",
};

export const PAYMENT_RAIL_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cashRail",
  mtn_momo: "pay.mtnRail",
  airtel_money: "pay.airtelRail",
  bank_transfer: "pay.bankRail",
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

/**
 * Role copy lives in the dictionary, not here — a cashier reading Luganda
 * should read what their role can do in Luganda.
 */
export const ROLE_META: Record<UserRole, { labelKey: TranslationKey; descKey: TranslationKey }> = {
  owner: { labelKey: "role.owner", descKey: "role.ownerDesc" },
  manager: { labelKey: "role.manager", descKey: "role.managerDesc" },
  cashier: { labelKey: "role.cashier", descKey: "role.cashierDesc" },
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
  "product.view",
  "product.view_cost",
  "stock.view",
  "stock.adjust",
  "stock.transfer",
  "shift.open",
  "shift.close",
  "supplier.order",
  "customer.create",
  "credit.give",
  "credit.view",
  "credit.writeoff",
  "tax.view",
  "tax.configure",
  "tax.export",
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
  /**
   * A manager runs the shop floor: stock, ebanja debtors, expenses, cash-up and
   * MoMo. What stays with the owner is money that leaves the business or names
   * on the payroll — profit margin, tax tools, staff and settings.
   */
  manager: [
    "sale.create",
    "sale.discount",
    "sale.void",
    "sale.view_history",
    "product.create",
    "product.edit",
    "product.view",
    "product.view_cost",
    "stock.view",
    "stock.adjust",
    "stock.transfer",
    "shift.open",
    "shift.close",
    "supplier.order",
    "customer.create",
    "credit.give",
    "credit.view",
    "credit.writeoff",
    "expense.create",
    "expense.view",
    "momo.reconcile",
    "efris.submit",
    "escrow.release",
    "report.view",
    "audit.view",
  ],
  /** A cashier sells, looks stock up and closes their own shift. Nothing else. */
  cashier: [
    "sale.create",
    "sale.view_history",
    "product.view",
    "stock.view",
    "shift.open",
    "shift.close",
    "customer.create",
    "credit.give",
    "escrow.release",
  ],
};

/** Module-level access used to grey-out navigation instead of 404-ing. */
export const TAB_ACCESS: Record<string, Permission> = {
  home: "report.view",
  sell: "sale.create",
  stock: "stock.view",
  ledgers: "credit.view",
  growth: "tax.view",
  settings: "settings.manage",
};
