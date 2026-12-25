"use client";

/**
 * Tester / opened stock — the write path.
 *
 * A cosmetics counter, a salon and a pharmacy all face the same moment: a sealed
 * piece has to be opened for customers to try, and it stops being sellable. If
 * the app has no word for that, the piece is simply *gone* at the next stock
 * count, and the person at the counter carries the blame for stock they did not
 * steal.
 *
 * `openTester` is therefore one transaction that tells the whole story:
 *
 *   1. **one** sealed base unit leaves the shelf (never a pack),
 *   2. an `ACTIVE` `TesterRecord` is created, with who opened it and when,
 *   3. its cost — the shelf's own cost per base piece — is posted as an expense
 *      under Marketing / Tester Expense, so the money is accounted for rather
 *      than "missing",
 *   4. a stock movement, an audit row and outbox rows are written with it.
 *
 * Anti-theft controls, both enforced here rather than in the screen:
 *
 *   · an **Owner/Manager PIN** must have approved the conversion (`approval`),
 *     and the approval is re-checked against the roster — a faked object cannot
 *     name a cashier as the manager;
 *   · a product may have **one** ACTIVE tester; a second one needs an override
 *     sentence from the approver, stored on the row forever.
 *
 * Nothing here deletes: closing a tester records how it ended (`EMPTY` or
 * `DAMAGED`), who said so and when. Turning `tester_tracking` off hides the
 * screens and keeps every row.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { planShelfTake, reconstructedBatch } from "@/lib/inventory/stock";
import {
  costPerBaseUnit,
  defaultMultiplierOf,
  findOpenTester,
  paoExpiryAt,
  testerCostUgx,
} from "@/lib/inventory/tester";
import type { Approval } from "./staff";
import type { UserRole } from "@/lib/domain";
import type {
  AuditLog,
  Expense,
  OutboxOp,
  Product,
  StockBatch,
  StockLevel,
  StockMovement,
  TesterReason,
  TesterRecord,
  TesterStatus,
} from "@/types/domain";

export type TesterCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

/** A close is not an open: only the two ended states are settable. */
export type CloseStatus = Exclude<TesterStatus, "ACTIVE">;

export class TesterError extends Error {
  constructor(
    public code: "permission" | "stock" | "duplicate" | "invalid" | "not_found" | "closed",
    message: string,
  ) {
    super(message);
    this.name = "TesterError";
  }
}

const nowIso = () => new Date().toISOString();
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

function outboxRow(business_id: string, entity: string, entity_id: string, payload: unknown): OutboxOp {
  return {
    id: newId("op"),
    business_id,
    entity,
    entity_id,
    op: "upsert",
    payload,
    status: "pending",
    attempts: 0,
    last_error: null,
    created_at: nowIso(),
    synced_at: null,
  };
}

function movementRow(
  draft: Omit<StockMovement, "sync_status" | "version" | "created_at" | "updated_at" | "deleted_at" | "last_device_id">,
): StockMovement {
  const at = draft.occurred_at;
  return {
    ...draft,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };
}

function auditRow(args: {
  ctx: TesterCtx;
  action: AuditLog["action"];
  recordId: string;
  label: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  approval?: Approval | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    actor_id: args.ctx.staff.id,
    actor_name: args.ctx.staff.full_name,
    actor_role: args.ctx.role,
    action: args.action,
    table_name: "testers",
    record_id: args.recordId,
    entity_label: args.label,
    before: args.before,
    after: args.after,
    reason: args.reason,
    device_id: null,
    session_id: null,
    approved_by: args.approval?.approved_by ?? null,
    approved_by_name: args.approval?.approved_by_name ?? null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

/**
 * The approval must be real: an owner/manager PIN, for `stock.adjust`, and the
 * approver must still be on the roster in a role that may approve it.
 */
async function assertApproved(approval: Approval | null | undefined): Promise<Approval> {
  if (!approval || !approval.approved_by) {
    throw new TesterError(
      "permission",
      "Opening a tester needs an Owner or Manager PIN — it takes sellable stock off the shelf.",
    );
  }
  if (approval.permission !== "stock.adjust") {
    throw new TesterError("permission", "That approval was for a different action.");
  }
  const person = await getDb().users_roles.get(approval.approved_by);
  if (!person || !person.is_active) {
    throw new TesterError("permission", "The approving manager is not on this shop's team.");
  }
  if (person.role !== "owner" && person.role !== "manager") {
    throw new TesterError("permission", "Only an Owner or Manager can approve a tester.");
  }
  return approval;
}

export type OpenTesterInput = {
  ctx: TesterCtx;
  product: Product;
  /** Shade / scent / size; null when the product has one form. */
  variant?: string | null;
  /** A specific batch to open from. Omitted = FEFO, the stock that dies first. */
  batchId?: string | null;
  paoMonths?: number | null;
  reason: TesterReason;
  /** "Two shades are being compared on the counter" — required to override. */
  overrideReason?: string | null;
  approval: Approval;
  note?: string | null;
};

export type OpenTesterResult = {
  tester: TesterRecord;
  expense: Expense;
  /** What left the shelf, in base units (1 per tester). */
  units: number;
};

export async function openTester(input: OpenTesterInput): Promise<OpenTesterResult> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("stock");
  const { ctx, product } = input;
  const approval = await assertApproved(input.approval);
  const db = getDb();
  const at = nowIso();

  const variant = input.variant?.trim() || null;
  const paoMonths =
    input.paoMonths == null ? null : Math.max(0, Math.round(Number(input.paoMonths))) || null;

  // One open tester per product + variant. The override is a sentence, not a tap.
  const openRows = await db.testers
    .where("[branch_id+status]")
    .equals([ctx.branch_id, "ACTIVE"])
    .toArray();
  const clash = findOpenTester(openRows, { productId: product.id, variant });
  const overrideReason = input.overrideReason?.trim() ?? "";
  if (clash && overrideReason.length < 5) {
    throw new TesterError(
      "duplicate",
      `${product.name}${variant ? ` (${variant})` : ""} already has an open tester. ` +
        "Say why a second one is needed, and a manager must approve it.",
    );
  }

  const level = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, product.id])
    .first();
  const onHand = level?.quantity ?? 0;
  if (product.track_stock !== false && onHand < 1) {
    throw new TesterError(
      "stock",
      `${product.name}: nothing on the shelf to open. Receive stock first.`,
    );
  }

  const units = product.track_stock === false ? 0 : 1;
  const batchId = input.batchId ?? null;
  const batches = product.track_stock === false
    ? []
    : await db.stock_batches
        .where("[branch_id+product_id]")
        .equals([ctx.branch_id, product.id])
        .toArray();

  // One read of the pack ladder: it decides what "one base piece" costs when the
  // shelf has never been received (a catalogue imported this morning).
  const unitsForProduct = await db.product_units.where("product_id").equals(product.id).toArray();
  const defaultMultiplier = defaultMultiplierOf(unitsForProduct);
  const avgCostPerBase =
    level?.avg_cost_per_base_unit && level.avg_cost_per_base_unit > 0
      ? level.avg_cost_per_base_unit
      : costPerBaseUnit(product, defaultMultiplier);
  const cost = testerCostUgx({
    avgCostPerBaseUnit: avgCostPerBase,
    product,
    defaultMultiplier,
  });

  // FEFO: open from the stock that would expire first, which is the stock a
  // customer would otherwise be sold last. The opener may still name a batch.
  const plan =
    units > 0
      ? planShelfTake({
          quantityOnHand: onHand,
          batches: batches.map((b) => ({
            id: b.id,
            remaining_base_qty: b.remaining_base_qty,
            expiry_date: b.expiry_date,
            received_at: b.received_at,
          })),
          baseQty: units,
        })
      : null;
  const takenBatchIds = plan?.takes.map((t) => t.batch_id) ?? [];
  const chosenBatchId = batchId ?? takenBatchIds[0] ?? null;

  const nextBatches: StockBatch[] = [];
  if (plan) {
    const nextById = new Map(plan.batches.map((b) => [b.id, b.remaining_base_qty]));
    for (const batch of batches) {
      const next = nextById.get(batch.id);
      if (next !== undefined && next !== batch.remaining_base_qty) {
        nextBatches.push({ ...batch, remaining_base_qty: next });
      }
    }
    // The shelf held stock no batch explained — onboarded before batches were
    // written. Say so now, or the tester can never be valued against a batch.
    if (plan.unexplained > 0) {
      nextBatches.push(
        reconstructedBatch({
          id: newId("bat"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          product_id: product.id,
          supplier_id: product.supplier_id ?? null,
          shelfBefore: onHand,
          taken: units,
          costPerBaseUnit: avgCostPerBase,
          at,
          note: "Shelf count reconstructed when a tester was opened",
        }),
      );
    }
  }

  const tester: TesterRecord = {
    id: newId("tst"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: product.id,
    product_name: product.name,
    sku_variant: variant,
    batch_id: chosenBatchId,
    opened_at: at,
    pao_months: paoMonths,
    opened_by: ctx.staff.id,
    opened_by_name: ctx.staff.full_name,
    initial_qty_units: Math.max(1, units),
    status: "ACTIVE",
    cost_expensed_ugx: cost,
    reason: input.reason,
    closed_at: null,
    closed_by: null,
    closed_by_name: null,
    close_note: null,
    approved_by: approval.approved_by,
    approved_by_name: approval.approved_by_name,
    override_reason: clash ? overrideReason : null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  // The money: stock value becomes Marketing / Tester Expense. No payment row —
  // the cash left the drawer when the stock was bought, and a tester moves value
  // between two accounts, not out of the till.
  const expense: Expense = {
    id: newId("exp"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    category: "marketing",
    description: `Tester opened — ${product.name}${variant ? ` (${variant})` : ""}`,
    amount: cost,
    payment_method: "internal",
    paid_to: null,
    spent_by: ctx.staff.id,
    spent_by_name: ctx.staff.full_name,
    spent_at: at,
    receipt_ref: `tester:${tester.id}`,
    is_recurring: false,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const movement =
    units > 0
      ? movementRow({
          id: newId("mv"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          product_id: product.id,
          movement_type: "adjustment",
          quantity: -units,
          unit_cost: avgCostPerBase,
          batch_id: chosenBatchId,
          quantity_after: onHand - units,
          reference_type: "manual",
          reference_id: tester.id,
          reason: "Opened as tester",
          note: `Tester opened — ${product.name}${variant ? ` (${variant})` : ""} · ${input.reason}`,
          created_by: ctx.staff.id,
          created_by_name: ctx.staff.full_name,
          occurred_at: at,
          device_id: null,
        })
      : null;

  const nextLevel: StockLevel | null =
    units > 0
      ? {
          id: level?.id ?? `sl_${ctx.branch_id}_${product.id}`,
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          product_id: product.id,
          quantity: onHand - units,
          reorder_level: level?.reorder_level ?? product.reorder_level,
          avg_cost: level?.avg_cost ?? Math.round(avgCostPerBase),
          avg_cost_per_base_unit: round4(avgCostPerBase),
          updated_at: at,
          sync_status: "pending",
        }
      : null;

  const audit = auditRow({
    ctx,
    action: "stock_adjustment",
    recordId: tester.id,
    label: `Tester opened · ${product.name}${variant ? ` (${variant})` : ""} · ${input.reason} · UGX ${cost.toLocaleString("en-UG")}`,
    before: { sellable_units: onHand },
    after: {
      tester_id: tester.id,
      status: "ACTIVE",
      units_taken: units,
      cost_expensed_ugx: cost,
      pao_months: paoMonths,
      pao_expires_at: paoExpiryAt(at, paoMonths),
      variant,
      reason: input.reason,
      override_reason: tester.override_reason,
    },
    reason: input.note?.trim() || tester.override_reason || "Opening a tester",
    approval,
  });

  await db.transaction(
    "rw",
    [db.testers, db.expenses, db.stock_levels, db.stock_batches, db.stock_movements, db.audit_logs, db.outbox],
    async () => {
      await db.testers.put(tester);
      await db.expenses.put(expense);
      if (nextLevel) await db.stock_levels.put(nextLevel);
      if (nextBatches.length) await db.stock_batches.bulkPut(nextBatches);
      if (movement) await db.stock_movements.put(movement);
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        outboxRow(ctx.business_id, "testers", tester.id, tester),
        outboxRow(ctx.business_id, "expenses", expense.id, expense),
        ...(nextLevel ? [outboxRow(ctx.business_id, "stock_levels", nextLevel.id, nextLevel)] : []),
        ...(movement ? [outboxRow(ctx.business_id, "stock_movements", movement.id, movement)] : []),
        outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
      ]);
    },
  );

  return { tester, expense, units };
}

export type CloseTesterInput = {
  ctx: TesterCtx;
  id: string;
  status: CloseStatus;
  note?: string | null;
};

/**
 * Mark a tester finished (`EMPTY`) or spoiled (`DAMAGED`).
 *
 * No stock moves here — the piece left the shelf when it was opened. The row is
 * updated, never deleted, and the audit trail keeps both ends of its life.
 */
export async function closeTester(input: CloseTesterInput): Promise<TesterRecord> {
  assertCanWrite("stock");
  const db = getDb();
  const row = await db.testers.get(input.id);
  if (!row || row.deleted_at !== null) {
    throw new TesterError("not_found", "That tester is not on this device.");
  }
  if (row.status !== "ACTIVE") {
    throw new TesterError("closed", "That tester was already closed.");
  }
  if (input.status !== "EMPTY" && input.status !== "DAMAGED") {
    throw new TesterError("invalid", "A tester closes as EMPTY or DAMAGED.");
  }
  const at = nowIso();
  const note = input.note?.trim() || null;
  const next: TesterRecord = {
    ...row,
    status: input.status,
    closed_at: at,
    closed_by: input.ctx.staff.id,
    closed_by_name: input.ctx.staff.full_name,
    close_note: note,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending",
  };

  const audit = auditRow({
    ctx: input.ctx,
    action: "update",
    recordId: row.id,
    label: `Tester ${input.status === "EMPTY" ? "finished" : "spoiled"} · ${row.product_name}${row.sku_variant ? ` (${row.sku_variant})` : ""}`,
    before: { status: row.status },
    after: { status: next.status, closed_at: at, close_note: note },
    reason: note,
  });

  await db.transaction("rw", [db.testers, db.audit_logs, db.outbox], async () => {
    await db.testers.put(next);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(input.ctx.business_id, "testers", next.id, next),
      outboxRow(input.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return next;
}

/** Every tester at the branch, newest first — the board reads through this. */
export async function listTesters(
  branchId: string,
  status?: TesterStatus,
): Promise<TesterRecord[]> {
  const rows = await getDb().testers.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => row.deleted_at === null && (!status || row.status === status))
    .sort((a, b) => b.opened_at.localeCompare(a.opened_at));
}

export async function listActiveTesters(branchId: string): Promise<TesterRecord[]> {
  const rows = await getDb()
    .testers.where("[branch_id+status]")
    .equals([branchId, "ACTIVE"])
    .toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => a.opened_at.localeCompare(b.opened_at));
}

/** The expense rows that came from testers — for an audit or a P&L drill-down. */
export async function testerExpenses(businessId: string): Promise<Expense[]> {
  const rows = await getDb()
    .expenses.where("business_id")
    .equals(businessId)
    .toArray();
  return rows.filter(
    (row) => row.deleted_at === null && row.category === "marketing" && row.receipt_ref?.startsWith("tester:"),
  );
}

