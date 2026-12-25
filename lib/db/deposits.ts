/**
 * The refundable-empties ledger — reading what we hold and giving it back.
 *
 * Writing a deposit happens inside `completeSale` (one transaction, with the
 * sale it belongs to). This file is the other half: the counter asks *what are
 * we holding?*, and the day a crate comes back the shop marks the row refunded.
 *
 * Two rules, both visible in the code:
 *
 *   1. **Refunding never deletes.** The row stays, with `status: "refunded"`,
 *      who took it back and when — so "we owed 40 000 in empties last week" is
 *      still answerable.
 *   2. **Only a held row can be refunded.** A double tap on a slow phone must
 *      not pay a customer twice, so the second attempt is refused, not summed.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import type { AuditLog, CrateDeposit, OutboxOp, UserRoleRecord } from "@/types/domain";

const nowIso = () => new Date().toISOString();

export type DepositCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRoleRecord["role"];
};

export class DepositError extends Error {
  constructor(
    public code: "not_found" | "already_refunded" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "DepositError";
  }
}

/** Everything still held at this counter, oldest first — the queue to refund. */
export async function listHeldDeposits(branchId: string): Promise<CrateDeposit[]> {
  const rows = await getDb().crate_deposits
    .where("[branch_id+status]")
    .equals([branchId, "held"])
    .toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => a.held_at.localeCompare(b.held_at));
}

export type HeldSummary = {
  /** How many pieces (bottles, crates) are out with a deposit on them. */
  pieces: number;
  /** The money the shop is holding, and will hand back. */
  amount: number;
  count: number;
};

export function summariseHeld(rows: readonly CrateDeposit[]): HeldSummary {
  return rows.reduce<HeldSummary>(
    (sum, row) => ({
      pieces: sum.pieces + row.quantity,
      amount: sum.amount + row.amount_ugx,
      count: sum.count + 1,
    }),
    { pieces: 0, amount: 0, count: 0 },
  );
}

export type RefundResult = {
  deposit: CrateDeposit;
  /** What the customer got back — the row's own amount, never a guess. */
  amount: number;
};

/**
 * Mark one held deposit refunded. Money leaves the drawer, so it is audited and
 * queued for sync exactly like any other money movement.
 */
export async function refundDeposit(args: {
  ctx: DepositCtx;
  id: string;
  note?: string | null;
}): Promise<RefundResult> {
  const db = getDb();
  const { ctx } = args;
  const row = await db.crate_deposits.get(args.id);
  if (!row || row.deleted_at !== null) {
    throw new DepositError("not_found", "That deposit is not on this device.");
  }
  if (row.status === "refunded") {
    throw new DepositError("already_refunded", "That deposit was already refunded.");
  }

  const at = nowIso();
  const next: CrateDeposit = {
    ...row,
    status: "refunded",
    refunded_at: at,
    refunded_by: ctx.staff.full_name,
    note: args.note?.trim() || row.note,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending",
  };

  const audit: AuditLog = {
    id: newId("aud"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: "update",
    table_name: "crate_deposits",
    record_id: row.id,
    entity_label: `Deposit ${row.receipt_no} · ${row.product_name}`,
    before: { status: row.status },
    after: { status: "refunded", amount_ugx: row.amount_ugx },
    reason: args.note?.trim() || "Empty returned",
    device_id: null,
    ip: null,
    created_at: at,
    sync_status: "pending",
  };

  const op: OutboxOp = {
    id: newId("op"),
    business_id: ctx.business_id,
    entity: "crate_deposits",
    entity_id: row.id,
    op: "upsert",
    payload: next,
    status: "pending",
    attempts: 0,
    last_error: null,
    created_at: at,
    synced_at: null,
  };

  await db.transaction(
    "rw",
    [db.crate_deposits, db.audit_logs, db.outbox],
    async () => {
      // Conditional on the row still being held, read inside the transaction.
      const fresh = await db.crate_deposits.get(args.id);
      if (!fresh || fresh.status !== "held") {
        throw new DepositError("already_refunded", "That deposit was already refunded.");
      }
      await db.crate_deposits.put(next);
      await db.audit_logs.put(audit);
      await db.outbox.put(op);
    },
  );

  return { deposit: next, amount: next.amount_ugx };
}
