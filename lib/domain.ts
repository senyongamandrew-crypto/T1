/**
 * Domain vocabulary shared by the client (Dexie), the Postgres schema
 * (supabase/migrations) and the UI. Keep these values in sync with the SQL
 * CHECK constraints — the array order is also the display order.
 */

import type { TranslationKey } from "@/lib/i18n";

/**
 * The five shapes of person who touches a shop's records.
 *
 * Two of them were added when access control grew up: a **stock clerk** who is
 * accountable for the shelf but must not be able to sell it or see the margin on
 * it, and an **auditor** who may read everything and change nothing. They are not
 * "manager with a bit less" — the point of each is the permission it *lacks*.
 */
export const USER_ROLES = ["owner", "manager", "cashier", "stock_clerk", "auditor"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Roles that may run the shop rather than only serve at the counter. */
export const MANAGER_ROLES: UserRole[] = ["owner", "manager"];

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
  /**
   * A device taken in against the bill. No cash moved, but the shop received an
   * asset worth exactly the ticket — so it settles the bill like any other rail,
   * and the drawer never counts it.
   */
  "trade_in",
  "credit",
  "escrow",
  /**
   * No money moved. Stock became a tester, or a cost was recorded at the moment
   * it was incurred — the row exists so the P&L is true, not so a drawer opened.
   */
  "internal",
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
  /** Free samples, counter testers and demo stock: cost out, no sale. */
  "marketing",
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
  /* Access control: who signed in, who was refused, who approved what. */
  "pin_login",
  "pin_failed",
  /* Passkeys: a wrong secret, and a secret being set or reset. */
  "password_failed",
  "password_change",
  "session_start",
  "session_end",
  "approval",
  "staff_change",
  "permission_override",
  /* Marketing: the menu published, a reward issued and spent, a blast sent. */
  "menu_published",
  "reward_issued",
  "reward_redeemed",
  "campaign_sent",
  "sms_opt_out",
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
  { tone: "mtn" | "airtel" | "cash" | "bank" | "credit" | "escrow" | "internal" | "trade_in" }
> = {
  cash: { tone: "cash" },
  mtn_momo: { tone: "mtn" },
  airtel_money: { tone: "airtel" },
  bank_transfer: { tone: "bank" },
  trade_in: { tone: "trade_in" },
  credit: { tone: "credit" },
  escrow: { tone: "escrow" },
  internal: { tone: "internal" },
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
  trade_in: "pay.tradeIn",
  credit: "pay.credit",
  escrow: "pay.escrow",
  internal: "pay.internal",
};

export const PAYMENT_SHORT_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cashShort",
  mtn_momo: "pay.mtnShort",
  airtel_money: "pay.airtelShort",
  bank_transfer: "pay.bankShort",
  trade_in: "pay.tradeInShort",
  credit: "pay.creditShort",
  escrow: "pay.escrowShort",
  internal: "pay.internalShort",
};

export const PAYMENT_RAIL_KEY: Record<PaymentMethod, TranslationKey> = {
  cash: "pay.cashRail",
  mtn_momo: "pay.mtnRail",
  airtel_money: "pay.airtelRail",
  bank_transfer: "pay.bankRail",
  trade_in: "pay.tradeInRail",
  credit: "pay.creditShort",
  escrow: "pay.escrowShort",
  internal: "pay.internalRail",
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
  marketing: "cat.marketing",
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
  manager: "role.storeManager",
  cashier: "role.cashier",
  stock_clerk: "role.stockClerk",
  auditor: "role.auditor",
};

/**
 * Role copy lives in the dictionary, not here — a cashier reading Luganda
 * should read what their role can do in Luganda.
 */
export const ROLE_META: Record<UserRole, { labelKey: TranslationKey; descKey: TranslationKey; shortKey: TranslationKey }> = {
  owner: { labelKey: "role.owner", descKey: "role.ownerDesc", shortKey: "role.ownerShort" },
  manager: { labelKey: "role.storeManager", descKey: "role.managerDesc", shortKey: "role.managerShort" },
  cashier: { labelKey: "role.cashier", descKey: "role.cashierDesc", shortKey: "role.cashierShort" },
  stock_clerk: { labelKey: "role.stockClerk", descKey: "role.stockClerkDesc", shortKey: "role.stockClerkShort" },
  auditor: { labelKey: "role.auditor", descKey: "role.auditorDesc", shortKey: "role.auditorShort" },
};

/**
 * A shift is opened and closed by a person, on a device, in a session. This is
 * the shape of that session — declared here because the audit row, the shift row
 * and the UI badge all point at it.
 */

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
  /** Changing a shelf price. Separate from editing the product on purpose. */
  "product.price_edit",
  "stock.view",
  "stock.adjust",
  /** Taking a delivery in, landed — different from counting the shelf. */
  "stock.receive",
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
  /** The QR menu, the customer directory, rewards and SMS campaigns. */
  "marketing.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];


/**
 * The sentence the settings screen shows for each permission, as literals.
 *
 * Written out rather than built from the id (`perm.${id}`) because the i18n audit
 * only sees literals, and a permission whose label nobody can find is a tick box
 * with no explanation next to it.
 */
export const PERMISSION_LABELS: Record<Permission, TranslationKey> = {
  "sale.create": "perm.sale.create",
  "sale.discount": "perm.sale.discount",
  "sale.void": "perm.sale.void",
  "sale.view_history": "perm.sale.view_history",
  "product.create": "perm.product.create",
  "product.edit": "perm.product.edit",
  "product.delete": "perm.product.delete",
  "product.view": "perm.product.view",
  "product.view_cost": "perm.product.view_cost",
  "product.price_edit": "perm.product.price_edit",
  "stock.view": "perm.stock.view",
  "stock.adjust": "perm.stock.adjust",
  "stock.receive": "perm.stock.receive",
  "stock.transfer": "perm.stock.transfer",
  "shift.open": "perm.shift.open",
  "shift.close": "perm.shift.close",
  "supplier.order": "perm.supplier.order",
  "customer.create": "perm.customer.create",
  "credit.give": "perm.credit.give",
  "credit.view": "perm.credit.view",
  "credit.writeoff": "perm.credit.writeoff",
  "tax.view": "perm.tax.view",
  "tax.configure": "perm.tax.configure",
  "tax.export": "perm.tax.export",
  "expense.create": "perm.expense.create",
  "expense.view": "perm.expense.view",
  "momo.reconcile": "perm.momo.reconcile",
  "efris.submit": "perm.efris.submit",
  "escrow.release": "perm.escrow.release",
  "report.profit": "perm.report.profit",
  "report.view": "perm.report.view",
  "staff.manage": "perm.staff.manage",
  "settings.manage": "perm.settings.manage",
  "audit.view": "perm.audit.view",
  "marketing.manage": "perm.marketing.manage",
};

/**
 * The permission matrix as a person reads it — grouped by the job it belongs to,
 * not by the order the table happens to define.
 *
 * The settings screen renders these groups as toggles and `scripts/check-rbac.ts`
 * asserts that every permission appears exactly once, so a new permission cannot
 * be added to the matrix and then quietly go missing from the screen where the
 * owner hands it out.
 */
export const PERMISSION_GROUPS: { key: string; labelKey: TranslationKey; permissions: Permission[] }[] = [
  {
    key: "selling",
    labelKey: "perm.group.selling",
    permissions: ["sale.create", "sale.discount", "sale.void", "sale.view_history"],
  },
  {
    key: "stock",
    labelKey: "perm.group.stock",
    permissions: [
      "product.view",
      "product.view_cost",
      "product.create",
      "product.edit",
      "product.delete",
      "product.price_edit",
      "stock.view",
      "stock.adjust",
      "stock.receive",
      "stock.transfer",
      "supplier.order",
    ],
  },
  {
    key: "money",
    labelKey: "perm.group.money",
    permissions: [
      "credit.give",
      "credit.view",
      "credit.writeoff",
      "expense.create",
      "expense.view",
      "shift.open",
      "shift.close",
      "momo.reconcile",
      "efris.submit",
      "escrow.release",
    ],
  },
  {
    key: "reports",
    labelKey: "perm.group.reports",
    permissions: ["report.view", "report.profit", "tax.view", "tax.configure", "tax.export"],
  },
  {
    key: "people",
    labelKey: "perm.group.people",
    permissions: ["customer.create", "staff.manage", "settings.manage", "audit.view"],
  },
  {
    key: "marketing",
    labelKey: "perm.group.marketing",
    permissions: ["marketing.manage"],
  },
];

/**
 * The permission matrix — the single source of truth for what a role may do.
 *
 * Read it as the columns of the table in `docs/RBAC.md`. The rules that keep it
 * honest are asserted by `scripts/check-rbac.ts`, not by hope:
 *
 *   · the owner holds every permission (there is always someone who can fix it);
 *   · nobody but the owner holds `staff.manage` or `settings.manage`;
 *   · the auditor holds **no** permission that writes, at all;
 *   · the cashier's set is a strict subset of the manager's.
 *
 * Per-staff overrides (`users_roles.permission_overrides`) are applied on top of
 * this matrix by `lib/rbac.ts` — never instead of it.
 */
export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  owner: [...PERMISSIONS],
  /**
   * A store manager runs the shop floor: stock, deliveries, ebanja debtors,
   * expenses, discounts, voids, cash-up and MoMo. What stays with the owner is
   * money that leaves the business or names on the payroll — profit margin, the
   * tax return, staff and settings.
   */
  manager: [
    "sale.create",
    "sale.discount",
    "sale.void",
    "sale.view_history",
    "marketing.manage",
    "product.create",
    "product.edit",
    "product.price_edit",
    "product.view",
    "product.view_cost",
    "stock.view",
    "stock.adjust",
    "stock.receive",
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
  /**
   * A cashier sells, looks stock up and closes their own shift. No cost prices,
   * no voids, no discounts above the shop's limit — those need a manager's PIN,
   * not a hidden button.
   */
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
  /**
   * A stock clerk is accountable for what is on the shelf: receiving deliveries,
   * counting, transferring between branches, and fixing the catalogue. They
   * cannot sell, and they do not see what the shop paid for the goods they count
   * unless the owner grants it explicitly.
   */
  stock_clerk: [
    "product.create",
    "product.edit",
    "product.view",
    "stock.view",
    "stock.adjust",
    "stock.receive",
    "stock.transfer",
    "supplier.order",
    "report.view",
  ],
  /**
   * An auditor (an accountant, a lender's field officer, the owner's spouse) may
   * read the books — including margin and the tax return — and may not change a
   * single row. `audit.view` is theirs; every write permission is absent.
   */
  auditor: [
    "product.view",
    "product.view_cost",
    "stock.view",
    "credit.view",
    "expense.view",
    "tax.view",
    "report.profit",
    "report.view",
    "sale.view_history",
    "audit.view",
  ],
};

/**
 * Permissions that change money or records. The auditor must hold none of them,
 * and `check-rbac` asserts exactly that.
 */
export const WRITE_PERMISSIONS: Permission[] = [
  "sale.create",
  "sale.discount",
  "sale.void",
  "product.create",
  "product.edit",
  "product.delete",
  "product.price_edit",
  "stock.adjust",
  "stock.receive",
  "stock.transfer",
  "shift.open",
  "shift.close",
  "supplier.order",
  "customer.create",
  "credit.give",
  "credit.writeoff",
  "tax.configure",
  "expense.create",
  "momo.reconcile",
  "efris.submit",
  "escrow.release",
  "staff.manage",
  "settings.manage",
];

/**
 * The permissions a manager may be asked to approve with their PIN when someone
 * else lacks them. These are the counter emergencies — not "log in as me".
 */
export const OVERRIDABLE_PERMISSIONS: Permission[] = [
  "sale.void",
  "sale.discount",
  "product.price_edit",
  "stock.adjust",
  "credit.writeoff",
  "expense.create",
];

/**
 * Defaults for the two policies a shop sets once: what a cashier may discount
 * without asking, and whether the counter device locks behind a PIN. Stored in
 * `businesses.settings`, read through `lib/rbac.ts`.
 */
export const DEFAULT_DISCOUNT_LIMIT = 2_000;
export const DEFAULT_SHARED_DEVICE = false;

/** Module-level access used to grey-out navigation instead of 404-ing. */
export const TAB_ACCESS: Record<string, Permission> = {
  home: "report.view",
  sell: "sale.create",
  stock: "stock.view",
  ledgers: "credit.view",
  growth: "tax.view",
  settings: "settings.manage",
};
