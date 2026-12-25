/**
 * Core exchange — the write path.
 *
 * A core charge is money the shop **holds**, and every function here is about
 * moving that hold from one honest state to another:
 *
 *   1. **`saveCoreRule`** — the product promises a window and a value. One live
 *      rule per product; turning the switch off keeps every deposit already held.
 *   2. **`buildCoreEntries`** — called by `completeSale` inside the sale's own
 *      transaction: the bill carries the deposit (`core_total`, never `subtotal`),
 *      and one entry per line says who owes which part back, by when.
 *   3. **`returnCore`** — a part comes through the door: the money goes back
 *      through the same rail it came in (a `payments` row with `direction: "out"`
 *      so the cash-up sees it), and the old part becomes stock in the
 *      Scrap / Rebuild bucket instead of vanishing.
 *   4. **`forfeitCore`** — the window closed and the part never came: only an
 *      Owner/Manager PIN may keep a customer's money, and what is kept is
 *      recognised as income on the entry itself rather than hidden in a drawer.
 *
 * Nothing here deletes a ledger row: a returned, refunded or forfeited core stays
 * readable, because "we kept 80 000 in cores last quarter" must still be true
 * after the money has moved.
 */
import { getDb } from "@/lib/db";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { featureOn } from "@/lib/db/features";
import { newId } from "@/lib/utils";
import type { Approval } from "@/lib/db/staff";
import type { PaymentMethod, UserRole } from "@/lib/domain";
import type {
  CoreDepositRule,
  CoreLedgerEntry,
  CreditEntry,
  Customer,
  Payment,
  Product,
  ProductSellingUnit,
  StockLevel,
  StockMovement,
} from "@/types/domain";
import {
  cleanCoreRule,
  coreDepositFor,
  dueDateFor,
  forfeitProblem,
  forfeitable,
  refundFor,
  returnProblem,
  scrapPartName,
  scrapSku,
  sortForBoard,
  statusAfterReturn,
  type CoreRuleDraft,
} from "@/lib/core-exchange/ledger";

const nowIso = () => new Date().toISOString();

export type CoreCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class CoreExchangeError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "CoreExchangeError";
  }
}

const syncColumns = (at: string) => ({
  sync_status: "pending" as const,
  version: 1,
  created_at: at,
  updated_at: at,
  deleted_at: null,
  last_device_id: null,
});

const outboxRow = (businessId: string, entity: string, entityId: string, payload: unknown) => ({
  id: newId("op"),
  business_id: businessId,
  entity,
  entity_id: entityId,
  op: "upsert" as const,
  payload,
  status: "pending" as const,
  attempts: 0,
  last_error: null,
  created_at: nowIso(),
  synced_at: null,
});

/**
 * Every live rule for a shop, keyed by product — one read on the checkout path.
 *
 * The feature switch is read here, not in the UI: switched off, the till charges
 * no core even if a rule is still stored (and every deposit already held keeps
 * its window, because those are entries, not rules).
 */
export async function coreRulesForBusiness(
  businessId: string,
): Promise<Map<string, CoreDepositRule>> {
  const db = getDb();
  const business = await db.businesses.get(businessId);
  if (!featureOn(business, "core_exchange_ledger")) return new Map();
  const rows = await db
    .core_deposit_rules.where("business_id")
    .equals(businessId)
    .toArray();
  const live = rows.filter((row) => row.deleted_at === null && row.is_active);
  return new Map(live.map((row) => [row.product_id, row]));
}

export async function coreRuleForProduct(
  businessId: string,
  productId: string,
): Promise<CoreDepositRule | null> {
  const rows = await getDb()
    .core_deposit_rules.where("[business_id+product_id]")
    .equals([businessId, productId])
    .toArray();
  return rows.find((row) => row.deleted_at === null) ?? null;
}

async function assertManager(approval: Approval | null | undefined): Promise<Approval> {
  if (!approval || !approval.approved_by) {
    throw new CoreExchangeError(
      "permission",
      "Keeping a customer's deposit needs an Owner or Manager PIN.",
    );
  }
  const person = await getDb().users_roles.get(approval.approved_by);
  if (!person || !person.is_active) {
    throw new CoreExchangeError("permission", "The approving manager is not on this shop's team.");
  }
  if (person.role !== "owner" && person.role !== "manager") {
    throw new CoreExchangeError("permission", "Only an Owner or Manager can keep a core deposit.");
  }
  return approval;
}

/* ------------------------------------------------------------------ rules */

/**
 * Save (or retire) the core rule on a product.
 *
 * `is_active: false` stops new bills asking for a core. It is not a delete: the
 * row stays, so a deposit held on last month's alternator still knows its window.
 */
export async function saveCoreRule(args: {
  ctx: CoreCtx;
  productId: string;
  draft: CoreRuleDraft;
}): Promise<CoreDepositRule> {
  assertCanWrite("settings");
  const { ctx } = args;
  if (!can(ctx.role, "stock.adjust")) {
    throw new CoreExchangeError("permission", "Only an Owner or Manager can set a core charge.");
  }
  let cleaned: CoreRuleDraft;
  try {
    cleaned = cleanCoreRule(args.draft);
  } catch (error) {
    throw new CoreExchangeError("invalid", (error as Error).message);
  }

  const db = getDb();
  const product = await db.products.get(args.productId);
  if (!product || product.deleted_at !== null || product.business_id !== ctx.business_id) {
    throw new CoreExchangeError("missing", "That product is not in this shop's catalogue.");
  }

  const at = nowIso();
  const existing = await coreRuleForProduct(ctx.business_id, args.productId);
  const next: CoreDepositRule = {
    id: existing?.id ?? newId("cor"),
    business_id: ctx.business_id,
    product_id: args.productId,
    core_value_ugx: cleaned.core_value_ugx,
    return_window_days: cleaned.return_window_days,
    condition_notes: cleaned.condition_notes,
    is_active: cleaned.is_active !== false,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", [db.core_deposit_rules, db.audit_logs, db.outbox], async () => {
    await db.core_deposit_rules.put(next);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "core_deposit_rules",
      record_id: next.id,
      entity_label: `Core rule · ${product.name}`,
      before: existing
        ? {
            core_value_ugx: existing.core_value_ugx,
            return_window_days: existing.return_window_days,
            is_active: existing.is_active,
          }
        : null,
      after: {
        core_value_ugx: next.core_value_ugx,
        return_window_days: next.return_window_days,
        is_active: next.is_active,
      },
      reason: next.is_active ? "Core exchange set" : "Core exchange switched off",
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "core_deposit_rules", next.id, next));
  });

  return next;
}

/* ------------------------------------------------------- checkout (shared) */

export type CoreSaleLine = {
  product: Pick<Product, "id" | "name">;
  quantity: number;
  rule: CoreDepositRule;
  unit_value_ugx: number;
  amount_ugx: number;
};

/** The core-carrying lines of a basket, priced by the rules — pure, no writes. */
export function coreLinesFor(
  lines: readonly { product: Pick<Product, "id" | "name">; quantity: number }[],
  rules: Map<string, CoreDepositRule>,
): CoreSaleLine[] {
  const out: CoreSaleLine[] = [];
  for (const line of lines) {
    const rule = rules.get(line.product.id);
    if (!rule) continue;
    const qty = Math.round(line.quantity);
    if (qty <= 0) continue;
    const amount = coreDepositFor(rule, qty);
    if (amount <= 0) continue;
    out.push({
      product: line.product,
      quantity: qty,
      rule,
      unit_value_ugx: Math.round(rule.core_value_ugx),
      amount_ugx: amount,
    });
  }
  return out;
}

/**
 * The ledger rows a bill creates — one per core-carrying line.
 *
 * Called inside `completeSale`'s transaction with the receipt already issued, so
 * the board's "ring this mechanic" row quotes the number on their paper receipt.
 */
export function buildCoreEntries(args: {
  ctx: CoreCtx;
  saleId: string;
  receiptNo: string;
  customer: Pick<Customer, "id" | "name" | "phone"> | null;
  at: string;
  lines: readonly CoreSaleLine[];
}): CoreLedgerEntry[] {
  return args.lines.map((line) => ({
    id: newId("clg"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    sale_id: args.saleId,
    receipt_no: args.receiptNo,
    customer_id: args.customer?.id ?? null,
    customer_name: args.customer?.name ?? null,
    customer_phone: args.customer?.phone ?? null,
    product_id: line.product.id,
    product_name: line.product.name,
    core_part_name: line.rule.condition_notes
      ? `${line.product.name} · ${line.rule.condition_notes}`
      : line.product.name,
    expected_value_ugx: line.amount_ugx,
    unit_value_ugx: line.unit_value_ugx,
    qty_owed: line.quantity,
    qty_returned: 0,
    refunded_ugx: 0,
    status: "AWAITING_CORE",
    forfeited_ugx: undefined,
    due_date: dueDateFor(args.at, line.rule.return_window_days),
    returned_at: null,
    received_by: null,
    received_by_name: null,
    refund_method: null,
    forfeited_at: null,
    approved_by: null,
    approved_by_name: null,
    note: null,
    ...syncColumns(args.at),
  }));
}

/* -------------------------------------------------------------- the board */

export type CoreBoard = {
  entries: CoreLedgerEntry[];
  /** Entries still expecting a part, newest promise first. */
  open: CoreLedgerEntry[];
  /** Every entry this branch ever wrote, for the Ledgers income strip. */
  all: CoreLedgerEntry[];
};

export async function coreBoard(branchId: string, nowIsoString = nowIso()): Promise<CoreBoard> {
  const all = await getDb()
    .core_ledger_entries.where("branch_id")
    .equals(branchId)
    .toArray();
  const alive = all.filter((row) => row.deleted_at === null);
  const open = sortForBoard(
    alive.filter((row) => row.status === "AWAITING_CORE"),
    nowIsoString,
  );
  return {
    entries: [...alive].sort((a, b) => b.created_at.localeCompare(a.created_at)),
    open,
    all: alive,
  };
}

export async function coreEntriesForSale(saleId: string): Promise<CoreLedgerEntry[]> {
  const rows = await getDb().core_ledger_entries.where("sale_id").equals(saleId).toArray();
  return rows.filter((row) => row.deleted_at === null);
}

/* --------------------------------------------------------------- the return */

export type CoreReturnResult = {
  entry: CoreLedgerEntry;
  refundUgx: number;
  payment: Payment | null;
  credit: CreditEntry | null;
  scrap: { product: Product; level: StockLevel; movement: StockMovement } | null;
};

/** The rails a core refund may use — the till's method picker iterates this. */
export type CoreRefundMethod = Extract<
  PaymentMethod,
  "cash" | "mtn_momo" | "airtel_money" | "credit"
>;

export function coreRefundMethodsFor(
  entry: Pick<CoreLedgerEntry, "customer_id">,
): CoreRefundMethod[] {
  return entry.customer_id
    ? ["cash", "mtn_momo", "airtel_money", "credit"]
    : ["cash", "mtn_momo", "airtel_money"];
}

/**
 * One tap, one part back.
 *
 * The money leaves through the rail the counter chose, and the old part enters
 * the Scrap / Rebuild bucket at zero cost — the shop did not buy it, and the
 * deposit it gave back is not its price. Both writes share one transaction with
 * the ledger row, so a refund can never exist without the part being booked in.
 */
export async function returnCore(args: {
  ctx: CoreCtx;
  entryId: string;
  qty: number;
  method: PaymentMethod;
  note?: string | null;
}): Promise<CoreReturnResult> {
  assertCanWrite("ledger");
  const { ctx } = args;
  if (!can(ctx.role, "sale.create")) {
    throw new CoreExchangeError("permission", "You cannot hand money back at this counter.");
  }
  const db = getDb();
  const entry = await db.core_ledger_entries.get(args.entryId);
  if (!entry || entry.deleted_at !== null) {
    throw new CoreExchangeError("missing", "That core is not on this device.");
  }
  if (entry.branch_id !== ctx.branch_id) {
    throw new CoreExchangeError("conflict", "That core belongs to another branch's counter.");
  }
  const qty = Math.round(args.qty);
  const problem = returnProblem(entry, qty, args.method);
  if (problem) throw new CoreExchangeError("invalid", problem);

  const at = nowIso();
  const refundUgx = refundFor(entry, qty);
  const nextStatus = statusAfterReturn(entry, qty);
  const returned = Math.round(entry.qty_returned) + qty;

  const next: CoreLedgerEntry = {
    ...entry,
    qty_returned: returned,
    refunded_ugx: Math.round(entry.refunded_ugx) + refundUgx,
    status: nextStatus,
    returned_at: at,
    received_by: ctx.staff.id,
    received_by_name: ctx.staff.full_name,
    refund_method: args.method,
    note: args.note?.trim() || entry.note,
    updated_at: at,
    version: entry.version + 1,
    sync_status: "pending",
  };

  const payment: Payment | null =
    refundUgx > 0
      ? {
          id: newId("pay"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          sale_id: entry.sale_id,
          customer_id: entry.customer_id,
          expense_id: null,
          direction: "out",
          method: args.method,
          amount: refundUgx,
          reference: args.method === "cash" ? "cash" : null,
          provider_tx_id: null,
          momo_sender_name: null,
          momo_sender_phone: null,
          received_by: ctx.staff.id,
          received_by_name: ctx.staff.full_name,
          paid_at: at,
          // Cash leaving the drawer is counted at cash-up; a MoMo payout is
          // matched against the message like any other rail.
          reconciled: args.method === "cash",
          momo_message_id: null,
          escrow_id: null,
          note: `Core refund · ${entry.core_part_name} · ${entry.receipt_no ?? "no receipt"}`,
          ...syncColumns(at),
        }
      : null;

  // A refund to the customer's tab is not cash out: it reduces what they owe.
  let credit: CreditEntry | null = null;
  if (args.method === "credit" && entry.customer_id && refundUgx > 0) {
    const prior = await db.customers_credit_ledger
      .where("customer_id")
      .equals(entry.customer_id)
      .toArray();
    const balance = prior
      .filter((row) => row.deleted_at === null)
      .reduce((sum, row) => sum + row.amount, 0);
    credit = {
      id: newId("cle"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      customer_id: entry.customer_id,
      customer_name: entry.customer_name ?? "Customer",
      entry_type: "adjustment",
      amount: -refundUgx,
      balance_after: Math.max(0, balance - refundUgx),
      sale_id: entry.sale_id,
      payment_id: payment?.id ?? null,
      due_date: null,
      note: `Core returned · ${entry.core_part_name}`,
      recorded_by: ctx.staff.id,
      recorded_by_name: ctx.staff.full_name,
      occurred_at: at,
      ...syncColumns(at),
    };
  }

  const scrap = await planScrapBucket({
    ctx,
    entry,
    qty,
    at,
  });

  const audit = {
    id: newId("aud"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: "update" as const,
    table_name: "core_ledger_entries",
    record_id: entry.id,
    entity_label: `Core returned · ${entry.core_part_name} · ${qty} of ${entry.qty_owed}`,
    before: { status: entry.status, qty_returned: entry.qty_returned, refunded_ugx: entry.refunded_ugx },
    after: {
      status: nextStatus,
      qty_returned: returned,
      refunded_ugx: next.refunded_ugx,
      refund_method: args.method,
      scrap_product_id: scrap?.product.id ?? null,
    },
    reason: args.note?.trim() || "Old part returned",
    device_id: null,
    session_id: null,
    approved_by: null,
    approved_by_name: null,
    ip: null,
    created_at: at,
    sync_status: "pending" as const,
  };

  await db.transaction(
    "rw",
    [
      db.core_ledger_entries, db.payments, db.customers_credit_ledger, db.products,
      db.product_units, db.stock_levels, db.stock_movements, db.audit_logs, db.outbox,
    ],
    async () => {
      // Conditional on the row still being outstanding: a double tap on a slow
      // phone must pay once, not twice.
      const fresh = await db.core_ledger_entries.get(entry.id);
      if (!fresh || fresh.status !== "AWAITING_CORE" || fresh.qty_returned !== entry.qty_returned) {
        throw new CoreExchangeError("conflict", "That core was already settled on another tap.");
      }
      await db.core_ledger_entries.put(next);
      if (payment) await db.payments.put(payment);
      if (credit) await db.customers_credit_ledger.put(credit);
      if (scrap) {
        await db.products.put(scrap.product);
        await db.product_units.put(scrap.unit);
        await db.stock_levels.put(scrap.level);
        await db.stock_movements.put(scrap.movement);
      }
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        outboxRow(ctx.business_id, "core_ledger_entries", next.id, next),
        ...(payment ? [outboxRow(ctx.business_id, "payments", payment.id, payment)] : []),
        ...(credit ? [outboxRow(ctx.business_id, "customers_credit_ledger", credit.id, credit)] : []),
        ...(scrap
          ? [
              outboxRow(ctx.business_id, "products", scrap.product.id, scrap.product),
              outboxRow(ctx.business_id, "product_units", scrap.unit.id, scrap.unit),
              outboxRow(ctx.business_id, "stock_levels", scrap.level.id, scrap.level),
              outboxRow(ctx.business_id, "stock_movements", scrap.movement.id, scrap.movement),
            ]
          : []),
        outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
      ]);
    },
  );

  return { entry: next, refundUgx, payment, credit, scrap };
}

/**
 * Where a returned core goes: the Scrap / Rebuild product for its part.
 *
 * One bucket per part, reused across returns — a shop with 30 alternators back
 * has one line the rebuilder can quote against, not 30 one-piece products.
 */
async function planScrapBucket(args: {
  ctx: CoreCtx;
  entry: CoreLedgerEntry;
  qty: number;
  at: string;
}): Promise<{ product: Product; unit: ProductSellingUnit; level: StockLevel; movement: StockMovement }> {
  const { ctx, entry, qty, at } = args;
  const db = getDb();
  const sku = scrapSku(entry.product_name, entry.product_id);
  const existing = await db.products
    .where("business_id")
    .equals(ctx.business_id)
    .filter((p) => p.sku.toLowerCase() === sku.toLowerCase() && p.deleted_at === null)
    .first();

  const product: Product = existing ?? {
    id: newId("prd"),
    business_id: ctx.business_id,
    sku,
    barcode: null,
    name: scrapPartName(entry.product_name),
    name_lg: null,
    category_id: null,
    supplier_id: null,
    unit: "pcs",
    base_unit: "pcs",
    // The shop gave the old part's value back as the deposit; the scrap itself
    // enters at zero cost so every shilling of resale value is margin, not luck.
    cost_price: 0,
    sell_price: 0,
    wholesale_price: null,
    tax_rate: 18,
    vat_class: "standard",
    track_stock: true,
    reorder_level: 0,
    expiry_tracked: false,
    emoji: "♻️",
    is_active: true,
    condition: "scrap",
    warranty_policy_id: null,
    ...syncColumns(at),
  };

  const unit: ProductSellingUnit = {
    id: newId("pu"),
    business_id: ctx.business_id,
    branch_id: null,
    product_id: product.id,
    unit_name: "Piece",
    unit_name_lg: null,
    base_unit_multiplier: 1,
    retail_price: 0,
    wholesale_price: null,
    wholesale_min_qty: null,
    barcode: null,
    is_default_sale_unit: true,
    sort_order: 1,
    is_active: true,
    ...syncColumns(at),
  };

  const levelId = `sl_${ctx.branch_id}_${product.id}`;
  const before = await db.stock_levels.get(levelId);
  const quantity = (before?.quantity ?? 0) + qty;
  const level: StockLevel = {
    id: levelId,
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: product.id,
    quantity,
    reorder_level: 0,
    avg_cost: before?.avg_cost ?? 0,
    avg_cost_per_base_unit: before?.avg_cost_per_base_unit ?? 0,
    updated_at: at,
    sync_status: "pending",
  };

  const movement: StockMovement = {
    id: newId("mv"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: product.id,
    movement_type: "return_in",
    quantity: qty,
    unit_cost: 0,
    batch_id: null,
    quantity_after: quantity,
    reference_type: "return",
    reference_id: entry.id,
    reason: `Core returned · ${entry.core_part_name}`,
    note: `From ${entry.receipt_no ?? "a sale"} · ${entry.customer_name ?? "walk-in"}`,
    created_by: ctx.staff.id,
    created_by_name: ctx.staff.full_name,
    occurred_at: at,
    device_id: null,
    ...syncColumns(at),
  };

  return { product, unit, level, movement };
}

/* ------------------------------------------------------------- forfeiture */

export type CoreForfeitResult = { entry: CoreLedgerEntry; incomeUgx: number };

/**
 * Keep the deposit, once the window has closed, with a manager's PIN.
 *
 * The money is already in the drawer; what changes is whose it is. The entry
 * records `forfeited_ugx` (recognised income) and the approver, and the Ledgers
 * income strip reads the same rows — so "income from cores" is one query, not a
 * reconciliation.
 */
export async function forfeitCore(args: {
  ctx: CoreCtx;
  entryId: string;
  approval: Approval | null;
  note?: string | null;
}): Promise<CoreForfeitResult> {
  assertCanWrite("ledger");
  const { ctx } = args;
  const db = getDb();
  const entry = await db.core_ledger_entries.get(args.entryId);
  if (!entry || entry.deleted_at !== null) {
    throw new CoreExchangeError("missing", "That core is not on this device.");
  }
  if (entry.branch_id !== ctx.branch_id) {
    throw new CoreExchangeError("conflict", "That core belongs to another branch's counter.");
  }
  const problem = forfeitProblem(entry, nowIso(), Boolean(args.approval?.approved_by));
  if (problem) throw new CoreExchangeError("invalid", problem);
  const approval = await assertManager(args.approval);

  const at = nowIso();
  const incomeUgx = forfeitable(entry);
  const next: CoreLedgerEntry = {
    ...entry,
    status: "FORFEITED",
    forfeited_ugx: incomeUgx,
    forfeited_at: at,
    approved_by: approval.approved_by,
    approved_by_name: approval.approved_by_name,
    note: args.note?.trim() || entry.note,
    updated_at: at,
    version: entry.version + 1,
    sync_status: "pending",
  };

  const audit = {
    id: newId("aud"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: "approval" as const,
    table_name: "core_ledger_entries",
    record_id: entry.id,
    entity_label: `Core kept · ${entry.core_part_name} · ${incomeUgx.toLocaleString()} UGX`,
    before: { status: entry.status, refunded_ugx: entry.refunded_ugx },
    after: {
      status: "FORFEITED",
      income_ugx: incomeUgx,
      approved_by: approval.approved_by_name,
      days_late: Math.abs(
        Math.ceil((new Date(entry.due_date).getTime() - new Date(at).getTime()) / 86_400_000),
      ),
    },
    reason: args.note?.trim() || "Return window closed — deposit kept",
    device_id: null,
    session_id: approval.session_id,
    approved_by: approval.approved_by,
    approved_by_name: approval.approved_by_name,
    ip: null,
    created_at: at,
    sync_status: "pending" as const,
  };

  await db.transaction(
    "rw",
    [db.core_ledger_entries, db.audit_logs, db.outbox],
    async () => {
      const fresh = await db.core_ledger_entries.get(entry.id);
      if (!fresh || fresh.status !== "AWAITING_CORE") {
        throw new CoreExchangeError("conflict", "That core was already settled on another tap.");
      }
      await db.core_ledger_entries.put(next);
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        outboxRow(ctx.business_id, "core_ledger_entries", next.id, next),
        outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
      ]);
    },
  );

  return { entry: next, incomeUgx };
}

/**
 * A voided bill never really sold the part, so it never held a core either.
 *
 * Called inside `voidSale`'s transaction: open entries are settled as `REFUNDED`
 * with nothing paid out — the bill's own refund put the money back, and the
 * drawer must not count it twice.
 */
export function releaseCoreEntriesForVoid(
  entries: readonly CoreLedgerEntry[],
  reason: string,
  at: string,
): CoreLedgerEntry[] {
  return entries
    .filter((entry) => entry.deleted_at === null && entry.status === "AWAITING_CORE")
    .map((entry) => ({
      ...entry,
      status: "REFUNDED" as const,
      refunded_ugx: 0,
      returned_at: null,
      note: `Sale voided · ${reason}`,
      updated_at: at,
      version: entry.version + 1,
      sync_status: "pending" as const,
    }));
}

/** The money the shop is holding on one bill — used by the receipt. */
export function coreTotalForLines(lines: readonly CoreSaleLine[]): number {
  return lines.reduce((sum, line) => sum + line.amount_ugx, 0);
}
