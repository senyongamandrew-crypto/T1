/**
 * Dexie schema — the offline mirror of the Postgres database.
 *
 * Rules:
 *  - Table names match the Postgres table names exactly (1:1 sync mapping).
 *  - Index every field the UI filters or sorts on, so a shop with 5,000
 *    products still opens instantly on a 1GB-RAM Android.
 *  - Compound indexes use Dexie's `[a+b]` syntax, e.g. `[branch_id+sale_at]`.
 *  - No index on JSON blobs (settings/payload) — they are read as whole rows.
 */
import type Dexie from "dexie";

export const DB_NAME = "hax_v1";
/**
 * v6 renamed `product_batches` to `stock_batches` and added selling units and
 * category templates. v7 drops the legacy store once its rows have been copied
 * (Dexie cannot rename a store in place, so the copy needs both alive).
 * v8 adds the platform mirrors — config, subscription, payments, health — so a
 * shop with no network still knows whether it may trade.
 * v9 adds the service shapes: `service_tickets` (a chair, a workbench) and
 * `float_shifts` (an agent's float). Purely additive — no store changes shape,
 * so a phone upgrade keeps every row it had.
 * v10 adds `supplier_invoices`. v11 adds the tax pair — `tax_rules` (what the
 * rate was, for what, between which dates) and `tax_postings` (the ledger rows a
 * sale or purchase wrote). Both additive; no existing store changes shape, so a
 * phone upgrade keeps every row it had.
 * v12 adds `staff_sessions` — who was signed in on which device, from when to
 * when. Additive again: a phone on v11 gains the store with every row intact,
 * and the session record starts with the first person who signs in after the
 * upgrade.
 * v13 adds `crate_deposits`, v14 adds `testers`, v15 adds
 * `shelf_locations` and v16 adds the loyalty pair (`loyalty_config`,
 * `loyalty_ledger`) — all additive, each frozen in its own snapshot so a phone
 * upgrades one version at a time. The shelf and loyalty columns that ride on
 * `products` and `sales` are optional fields, so no existing store changes shape.
 */
export const SCHEMA_VERSION = 21;

/** Dexie store definitions: "primaryKey,index1,index2,[compound+index]" */
export const STORES = {
  businesses: "id, name",
  branches: "id, business_id, is_default, code",
  users_roles: "id, business_id, user_id, role, branch_id",
  categories: "id, business_id, sort_order",
  products:
    "id, business_id, sku, barcode, name, category_id, base_unit, [business_id+is_active]",
  /** Sellable packages per product: single piece, quarter kg, sack, carton. */
  product_units:
    "id, business_id, branch_id, product_id, barcode, is_default_sale_unit, [product_id+sort_order], [business_id+barcode], [branch_id+product_id]",
  /** Which fields a shop type sees (expiry, batches, sizes, fractions). */
  category_templates: "code, sort_order",
  stock_levels: "id, business_id, branch_id, product_id, [branch_id+product_id]",
  stock_batches:
    "id, business_id, branch_id, product_id, supplier_id, batch_number, expiry_date, received_at, [branch_id+product_id], [branch_id+expiry_date], [business_id+supplier_id]",
  stock_movements:
    "id, business_id, branch_id, product_id, movement_type, reference_id, occurred_at, sync_status, [branch_id+occurred_at]",
  sales:
    "id, business_id, branch_id, receipt_no, sale_at, status, customer_id, sync_status, client_uuid, [branch_id+sale_at], [business_id+status]",
  sale_items: "id, sale_id, business_id, product_id, [sale_id+product_id]",
  /** v13: refundable empties. One row per line that left with a deposit. */
  crate_deposits:
    "id, business_id, branch_id, sale_id, product_id, status, held_at, [branch_id+status], [customer_id+status]",
  /** v14: sealed stock opened as a tester, and how it ended. */
  testers:
    "id, business_id, branch_id, product_id, status, opened_at, [branch_id+status], [product_id+status]",
  /**
   * v15: where stock physically lives — "A3-M2", "Cold Drinks".
   *
   * Indexed by branch and by the code, because both questions are asked on
   * every visit to the map: "what shelves does this branch have?" and "is this
   * code already taken?".
   */
  shelf_locations:
    "id, business_id, branch_id, bin_code, is_active, [branch_id+is_active], [business_id+bin_code]",
  /**
   * v16: one rules row per branch, and the append-only points ledger.
   *
   * The ledger is indexed by customer and time — "this person's history" is a
   * range scan — and by sale, because a void must find the points a bill moved
   * without reading the whole table on a slow phone.
   */
  loyalty_config: "id, business_id, branch_id, is_active, [business_id+branch_id]",
  loyalty_ledger:
    "id, business_id, branch_id, customer_id, sale_id, type, occurred_at, [customer_id+occurred_at], [branch_id+occurred_at], [sale_id]",
  /**
   * v17: the promise that goes with a device, and the serial that carries it.
   *
   * Records are indexed by the serial (the only way a counter finds one) and by
   * the sale (a void must close them without scanning the branch). Policies are
   * per branch, because the same phone can be backed differently in two towns.
   */
  warranty_policies:
    "id, business_id, branch_id, is_active, [branch_id+is_active], [business_id+is_active]",
  warranty_records:
    "id, business_id, branch_id, serial_imei, product_id, sale_id, customer_id, status, end_date, [branch_id+status], [business_id+serial_imei], [sale_id], [customer_id+status]",
  /**
   * v17: a device offered against a new purchase. Indexed by ticket number (the
   * customer's receipt quotes it), by IMEI (so one phone cannot be traded twice)
   * and by the linked sale (a void must hand the credit back).
   */
  trade_ins:
    "id, business_id, branch_id, ticket_no, status, customer_id, imei, linked_sale_id, [branch_id+status], [business_id+imei], [linked_sale_id]",
  /**
   * v18: the core charge. The rule is the product's promise to take the old
   * part back; the entry is the money actually held on one bill. Both are indexed
   * by product and status, because the returns board is "what is still out?" and
   * the till asks "does this product carry a core?" on every tap.
   */
  core_deposit_rules:
    "id, business_id, product_id, is_active, [business_id+product_id]",
  core_ledger_entries:
    "id, business_id, branch_id, sale_id, product_id, customer_id, status, due_date, [branch_id+status], [sale_id], [customer_id+status]",
  /**
   * v19: per-page and per-minute work. The service is a price list; the session
   * is a person at a machine, indexed by station and by the bills that paid for
   * it. Both are read live on the board, so the indexes match those questions:
   * "what is running at this counter?" and "what is stopped and still unpaid?".
   */
  metered_services:
    "id, business_id, branch_id, product_id, billing_mode, is_active, [branch_id+billing_mode]",
  timed_sessions:
    "id, business_id, branch_id, service_id, station_name, status, sale_id, [branch_id+status], [sale_id]",
  /**
   * v20: the restaurant pass, the recipe book, the forecourt and the pumps.
   *
   * Five stores for order slips: the stations on the pass, the table's running
   * order (the tab and its lines), and the slips fired to a station with their
   * items. They are read live — "what is on the board at Kitchen?" and "what has
   * this tab already fired?" — so those are the compound indexes.
   */
  order_stations: "id, business_id, branch_id, name, sort_order, [branch_id+name]",
  table_tabs: "id, business_id, branch_id, status, opened_at, sale_id, [branch_id+status]",
  table_tab_lines: "id, business_id, branch_id, tab_id, product_id, [tab_id], [tab_id+station_id]",
  order_slips:
    "id, business_id, branch_id, tab_id, station_id, status, sent_at, [branch_id+status], [tab_id], [station_id+status]",
  order_slip_items: "id, business_id, branch_id, slip_id, tab_line_id, product_id, [slip_id], [tab_line_id]",
  /** v20: the recipe (a yield) and the raw materials that make it. */
  recipes: "id, business_id, branch_id, output_product_id, [branch_id], [output_product_id]",
  recipe_ingredients: "id, business_id, branch_id, recipe_id, raw_product_id, [recipe_id], [raw_product_id]",
  /** v20: service bays, the per-vehicle price list, and the vehicles in them. */
  service_bays: "id, business_id, branch_id, status, bay_type, sort_order, [branch_id+status]",
  bay_tariffs: "id, business_id, branch_id, product_id, [branch_id+product_id]",
  bay_jobs:
    "id, business_id, branch_id, bay_id, status, started_at, sale_id, [branch_id+status], [bay_id+status], [sale_id]",
  /** v20: tanks, nozzles and each attendant's meter reading. */
  fuel_tanks: "id, business_id, branch_id, product_id, name, [branch_id]",
  pump_nozzles: "id, business_id, branch_id, tank_id, nozzle_code, [tank_id], [branch_id+nozzle_code]",
  pump_shift_readings:
    "id, business_id, branch_id, nozzle_id, shift_id, solved_at, [branch_id+shift_id], [nozzle_id], [branch_id+solved_at]",
  /** v20: what the bays owe the people who did the work. */
  staff_commissions:
    "id, business_id, branch_id, staff_id, status, source_id, [branch_id+status], [staff_id+status], [source_id]",
  payments:
    "id, business_id, branch_id, sale_id, customer_id, expense_id, method, paid_at, direction, sync_status, reconciled",
  customers: "id, business_id, phone, name, [business_id+phone]",
  customers_credit_ledger:
    "id, business_id, branch_id, customer_id, entry_type, occurred_at, sync_status, [customer_id+occurred_at]",
  expenses:
    "id, business_id, branch_id, category, spent_at, sync_status, [branch_id+spent_at]",
  momo_parsed_messages:
    "id, business_id, provider, status, message_at, transaction_id",
  efris_tax_records: "id, business_id, branch_id, sale_id, status, submitted_at",
  escrow_transactions: "id, business_id, branch_id, sale_id, status, held_at",
  audit_logs: "id, business_id, branch_id, action, table_name, created_at, [business_id+created_at]",
  devices: "id, business_id, last_seen_at",
  suppliers: "id, business_id, name, [business_id+name]",
  purchase_orders:
    "id, business_id, branch_id, supplier_id, status, po_no, created_at, [business_id+status]",
  tax_obligations: "id, business_id, kind, due_date, status",
  shifts:
    "id, business_id, branch_id, status, opened_at, opened_by, [branch_id+opened_at]",
  /** v9: jobs on a bench — braids, a repair, a passport photo. */
  service_tickets:
    "id, business_id, branch_id, stage, customer_phone, assigned_to, opened_at, [business_id+stage], [branch_id+opened_at]",
  /**
   * v10: what the shop owes a supplier.
   *
   * A delivery on account is a debt with a due date and a balance that moves
   * down in parts — not an expense, because nothing left the till.
   */
  supplier_invoices:
    "id, business_id, branch_id, supplier_id, status, due_date, po_id, received_at, [business_id+status], [business_id+due_date]",
  /**
   * v11: the tax configuration, one rule per scope per window.
   *
   * Indexed by scope so the resolver can pull "every product rule" in one read,
   * and by `[business_id+effective_from]` so "which rule was live on this date"
   * is a range scan rather than a full table read on a slow phone.
   */
  tax_rules:
    "id, business_id, scope, scope_id, tax_class, effective_from, is_active, [business_id+scope], [business_id+effective_from]",
  /**
   * v11: the tax ledger. One row per class/rate per transaction, never per item,
   * so a 40-line sale writes at most a handful of rows.
   */
  tax_postings:
    "id, business_id, branch_id, source_type, source_id, direction, posted_at, period, rule_id, [business_id+period], [business_id+posted_at], [branch_id+posted_at], [source_type+source_id]",
  /**
   * v12: one row per person per stretch of time on a device.
   *
   * Indexed by device so "is anyone signed in here?" is one read, and by staff so
   * "what did this cashier do today?" is a range scan. The table is append-only
   * in practice: a session ends (ended_at set), it is never deleted.
   */
  staff_sessions:
    "id, business_id, branch_id, staff_id, device_id, started_at, ended_at, [business_id+started_at], [staff_id+started_at], [device_id+started_at]",
  /** v9: an agent's float, from opening count to cash-up. */
  float_shifts:
    "id, business_id, branch_id, status, opened_at, [branch_id+opened_at], [business_id+status]",
  /** Client-only: the write-ahead queue that drains to Postgres. */
  outbox: "id, business_id, entity, entity_id, status, created_at, [status+created_at]",
  /** Platform mirrors: read-mostly, owned by the server. See 0010_platform.sql. */
  platform_config: "id",
  business_subscriptions: "id, business_id, status, plan_tier, [business_id+status]",
  subscription_payments:
    "id, business_id, subscription_id, status, created_at, [business_id+created_at]",
  system_health_logs:
    "log_id, business_id, severity, created_at, resolved_at, [business_id+created_at]",
  /**
   * v21: the QR menu, the CRM and the SMS wallet.
   *
   * Four stores because they answer four different questions: which codes exist
   * and where they point (`qr_stations`), which welcome reward is still unspent
   * (`reward_redemptions`), what was sent and to whom (`sms_campaigns`,
   * `sms_messages`), and what the public page should show (`public_menus`).
   *
   * The reward table is indexed by code — the till types six characters and must
   * find the row without scanning a shop's history — and by status, because the
   * campaign guardrail asks "how many unspent rewards are out there?".
   */
  qr_stations:
    "id, business_id, branch_id, code, is_active, [business_id+code], [branch_id+is_active]",
  reward_redemptions:
    "id, business_id, branch_id, code, customer_id, status, issued_at, expires_at, [business_id+code], [business_id+status], [customer_id+issued_at]",
  sms_campaigns: "id, business_id, status, scheduled_at, [business_id+status]",
  sms_messages: "id, business_id, campaign_id, phone, status, [campaign_id], [business_id+status]",
  public_menus: "id, business_id, slug, published_at, [business_id], [slug]",
  /** Client-only: seed version, session prefs, last pull cursor. */
  meta: "key",
} satisfies Record<string, string>;

/** The v5 shape, kept so an existing phone can be upgraded in place. */
export const STORES_V5 = {
  ...STORES,
  products: "id, business_id, sku, barcode, name, category_id, [business_id+is_active]",
  product_batches:
    "id, business_id, branch_id, product_id, expiry_date, received_at, [branch_id+product_id], [branch_id+expiry_date]",
} as Record<string, string>;

/** v6: the new stores exist alongside the legacy one being copied out of. */
export const STORES_V6 = {
  ...STORES,
  product_batches: "id, business_id, branch_id, product_id, expiry_date, received_at",
} as Record<string, string>;

/**
 * v7: the legacy store is dropped. Dexie deletes a store by mapping it to
 * `null` — omitting it from the map would leave the data behind.
 */
export const STORES_V7 = {
  ...STORES,
  product_batches: null,
} as Record<string, string | null>;

export type TableName = keyof typeof STORES;

/**
 * Tables the Cashier role must not be able to read locally.
 * Mirrors the RLS policies in supabase/migrations/0002_rls.sql.
 */
export const CASHIER_RESTRICTED_TABLES: TableName[] = ["audit_logs"];

export const SYNCABLE_TABLES: TableName[] = [
  "branches",
  "users_roles",
  "categories",
  "products",
  "product_units",
  "stock_levels",
  "stock_batches",
  "stock_movements",
  "suppliers",
  "purchase_orders",
  "sales",
  "sale_items",
  "crate_deposits",
  "testers",
  "shelf_locations",
  "loyalty_config",
  "loyalty_ledger",
  "warranty_policies",
  "warranty_records",
  "trade_ins",
  "core_deposit_rules",
  "core_ledger_entries",
  "metered_services",
  "timed_sessions",
  "order_stations",
  "table_tabs",
  "table_tab_lines",
  "order_slips",
  "order_slip_items",
  "recipes",
  "recipe_ingredients",
  "service_bays",
  "bay_tariffs",
  "bay_jobs",
  "fuel_tanks",
  "pump_nozzles",
  "pump_shift_readings",
  "payments",
  "customers",
  "customers_credit_ledger",
  "expenses",
  "momo_parsed_messages",
  "efris_tax_records",
  "tax_rules",
  "tax_postings",
  "staff_sessions",
  "escrow_transactions",
  "shifts",
  "service_tickets",
  "float_shifts",
  "audit_logs",
];

/** v8: the platform mirrors, additive only — no store changes shape. */
export const STORES_V8 = { ...STORES } as Record<string, string | null>;

/**
 * v9: service tickets and float shifts.
 *
 * Kept as its own name (rather than reading `STORES` directly) so a future store
 * rename cannot silently rewrite what this version meant — the same reason v5-v8
 * each froze their shape.
 */
export const STORES_V9: Record<string, string | null> = Object.fromEntries(
  // v9 had no payables store. Dropping the key from this snapshot is what keeps
  // the v9 → v10 upgrade a single, predictable step.
  Object.entries(STORES).filter(([store]) => store !== "supplier_invoices"),
);

/**
 * v10: supplier invoices (payables). Additive — no existing store changes.
 *
 * `STORES_V9` above is a *snapshot* of the schema as it was at v9: it must not
 * grow the new store, or an old database would be upgraded twice.
 *
 * Frozen the same way once v11 arrived: a v10 phone must not be handed the tax
 * stores a version early.
 */
export const STORES_V10: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(
    ([store]) => store !== "tax_rules" && store !== "tax_postings",
  ),
);

/** v11: tax rules and tax postings. Additive — no existing store changes. */
export const STORES_V11: Record<string, string | null> = Object.fromEntries(
  // Frozen once v12 arrived: a v11 phone must not be handed the session store.
  Object.entries(STORES).filter(([store]) => store !== "staff_sessions"),
);

/**
 * v12: staff sessions (access control + shift accountability). Additive.
 *
 * Frozen once v13 arrived: a v12 phone must not be handed the deposit table and
 * then have to upgrade twice.
 */
export const STORES_V12: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(([store]) => store !== "crate_deposits"),
);

/**
 * v13: refundable empties (`crate_deposits`). Additive — no store changes.
 *
 * Frozen once v14 arrived: a v13 phone must not be handed the tester table.
 */
export const STORES_V13: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(([store]) => store !== "testers"),
);

/** v14: tester / opened stock (`testers`). Additive — no store changes. */
export const STORES_V14: Record<string, string | null> = Object.fromEntries(
  // Frozen once v15 arrived: a v14 phone must not be handed the shelf store.
  Object.entries(STORES).filter(([store]) => store !== "shelf_locations"),
);

/**
 * v15: shelf / aisle locations (`shelf_locations`). Additive — the shelf
 * columns on `products` are optional and need no store change, so a phone
 * upgrading here keeps every product row and simply gains a place to point it at.
 */
export const STORES_V15: Record<string, string | null> = Object.fromEntries(
  // Frozen once v16 arrived: a v15 phone must not be handed the loyalty stores.
  Object.entries(STORES).filter(([store]) => store !== "loyalty_config" && store !== "loyalty_ledger"),
);

/**
 * v16: loyalty (`loyalty_config`, `loyalty_ledger`). Additive — a shop with no
 * programme simply has two empty tables, and turning the feature off keeps every
 * point a customer ever earned.
 *
 * Frozen once v17 arrived: a v16 phone must not be handed the warranty and
 * trade-in stores a version early.
 */
export const STORES_V16: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(
    ([store]) =>
      store !== "warranty_policies" && store !== "warranty_records" && store !== "trade_ins",
  ),
);

/**
 * v17: warranty records and trade-ins. Additive — a shop that sells nothing
 * serialised has three empty tables, and turning either switch off keeps every
 * promise already made and every device already taken in.
 *
 * Frozen once v18 arrived: a v17 phone must not be handed the core-exchange
 * stores a version early.
 */
export const STORES_V17: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(
    ([store]) => store !== "core_deposit_rules" && store !== "core_ledger_entries",
  ),
);

/**
 * v18: core deposits. Additive — a shop that sells no parts with a core simply
 * has two empty tables, and the switch off stops new core charges without
 * touching a deposit already held.
 *
 * Frozen once v19 arrived: a v18 phone must not be handed the metered stores a
 * version early.
 */
export const STORES_V18: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(
    ([store]) => store !== "metered_services" && store !== "timed_sessions",
  ),
);

/** The fourteen stores v20 adds, named once so v19 can exclude them. */
const STORES_V20_ONLY = new Set([
  "order_stations",
  "table_tabs",
  "table_tab_lines",
  "order_slips",
  "order_slip_items",
  "recipes",
  "recipe_ingredients",
  "service_bays",
  "bay_tariffs",
  "bay_jobs",
  "fuel_tanks",
  "pump_nozzles",
  "pump_shift_readings",
  "staff_commissions",
]);

/**
 * v19: per-page and per-minute work. Additive — a shop that sells no metered
 * service has two empty tables, and the switch off hides the calculator and the
 * board without touching a price list or a session already stored.
 *
 * Frozen once v20 arrived: a v19 phone must not be handed the restaurant,
 * recipe, bay and pump stores a version early.
 */
export const STORES_V19: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(([store]) => !STORES_V20_ONLY.has(store)),
);

/** The five stores v21 adds, named once so v20 can exclude them. */
const STORES_V21_ONLY = new Set([
  "qr_stations",
  "reward_redemptions",
  "sms_campaigns",
  "sms_messages",
  "public_menus",
]);

/**
 * v20: the kitchen pass, the recipe book, the service bays and the fuel pumps.
 * Additive — a duka keeps thirteen empty tables, and every switch off hides its
 * screens without touching a slip, a recipe, a bay or a meter already written.
 *
 * Frozen once v21 arrived: a v20 phone must not be handed the marketing stores
 * a version early.
 */
export const STORES_V20: Record<string, string | null> = Object.fromEntries(
  Object.entries(STORES).filter(([store]) => !STORES_V21_ONLY.has(store)),
);

/**
 * v21: the marketing module. Additive — a shop that never opens it has five
 * empty tables, and switching it off (or dropping back to the base plan) hides
 * the screens without deleting a code, a reward or a sent message.
 */
export const STORES_V21 = { ...STORES } as Record<string, string | null>;

export function buildStores(db: Dexie) {
  return STORES;
}
