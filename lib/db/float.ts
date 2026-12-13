"use client";

/**
 * Float shifts — an agent's working day, counted.
 *
 * A mobile-money agent is not a shop with stock; the thing they hold is money.
 * The question at hand-over is one line long:
 *
 *     counted  −  (opening float + commissions − cash pushed out)  =  variance
 *
 * `lib/float.ts` does that arithmetic (pure, tested); this file stores the shift
 * and refuses the two things that make the number a lie: two open shifts on one
 * branch, and closing a shift that was never opened. A short shift is recorded
 * with its variance and an audit row — never rounded away, because the person
 * closing it is usually the person who would benefit from the rounding.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { floatMath } from "@/lib/float";
import type { AuditLog, FloatShift, OutboxOp } from "@/types/domain";
import type { UserRole } from "@/lib/domain";

type Staff = { id: string; full_name: string };
export type FloatCtx = { business_id: string; branch_id: string; staff: Staff; role: UserRole };

export class FloatError extends Error {
  constructor(
    public code: "open" | "closed" | "amount" | "missing",
    message: string,
  ) {
    super(message);
    this.name = "FloatError";
  }
}

const nowIso = () => new Date().toISOString();

function outboxRow(op: { business_id: string; entity: string; entity_id: string; payload: unknown }): OutboxOp {
  return {
    id: newId("op"),
    business_id: op.business_id,
    entity: op.entity,
    entity_id: op.entity_id,
    op: "upsert",
    payload: op.payload,
    status: "pending",
    attempts: 0,
    last_error: null,
    created_at: nowIso(),
    synced_at: null,
  };
}

function auditRow(ctx: FloatCtx, shift: FloatShift, label: string, after: Record<string, unknown>): AuditLog {
  return {
    id: newId("aud"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: "insert",
    table_name: "float_shifts",
    record_id: shift.id,
    entity_label: label,
    before: null,
    after,
    reason: null,
    device_id: null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

export async function openShift(branchId: string): Promise<FloatShift | undefined> {
  return getDb()
    .float_shifts.where("branch_id")
    .equals(branchId)
    .filter((s) => s.status === "open" && !s.deleted_at)
    .first();
}

/** Start the day with a counted float. One open shift per branch, no more. */
export async function openFloatShift(args: { ctx: FloatCtx; opening_float: number }): Promise<FloatShift> {
  assertCanWrite("shift");
  if (!Number.isFinite(args.opening_float) || args.opening_float < 0) {
    throw new FloatError("amount", "float.error.amount");
  }
  const existing = await openShift(args.ctx.branch_id);
  if (existing) throw new FloatError("open", "float.error.open");

  const db = getDb();
  const at = nowIso();
  const shift: FloatShift = {
    id: newId("flt"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    status: "open",
    opening_float: Math.round(args.opening_float),
    commissions: 0,
    withdrawals: 0,
    closing_count: null,
    variance: null,
    opened_by: args.ctx.staff.id,
    opened_by_name: args.ctx.staff.full_name,
    opened_at: at,
    closed_by: null,
    closed_by_name: null,
    closed_at: null,
    note: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", [db.float_shifts, db.audit_logs, db.outbox], async () => {
    await db.float_shifts.add(shift);
    await db.audit_logs.add(auditRow(args.ctx, shift, `Float opened · UGX ${shift.opening_float.toLocaleString("en-UG")}`, { opening_float: shift.opening_float }));
    await db.outbox.add(outboxRow({ business_id: shift.business_id, entity: "float_shifts", entity_id: shift.id, payload: shift }));
  });

  return shift;
}

/** Running totals during the shift: commissions earned, cash pushed out. */
export async function updateFloatShift(args: {
  ctx: FloatCtx;
  shift: FloatShift;
  commissions?: number;
  withdrawals?: number;
}): Promise<FloatShift> {
  assertCanWrite("shift");
  if (args.shift.status !== "open") throw new FloatError("closed", "float.error.closed");
  const commissions = args.commissions ?? args.shift.commissions;
  const withdrawals = args.withdrawals ?? args.shift.withdrawals;
  if (!Number.isFinite(commissions) || commissions < 0) throw new FloatError("amount", "float.error.amount");
  if (!Number.isFinite(withdrawals) || withdrawals < 0) throw new FloatError("amount", "float.error.amount");

  const db = getDb();
  const at = nowIso();
  const next: FloatShift = {
    ...args.shift,
    commissions: Math.round(commissions),
    withdrawals: Math.round(withdrawals),
    updated_at: at,
    sync_status: "pending",
    version: args.shift.version + 1,
  };

  await db.transaction("rw", [db.float_shifts, db.outbox], async () => {
    await db.float_shifts.put(next);
    await db.outbox.add(outboxRow({ business_id: next.business_id, entity: "float_shifts", entity_id: next.id, payload: next }));
  });
  return next;
}

/** Cash-up: the counted drawer decides the variance, not the other way round. */
export async function closeFloatShift(args: {
  ctx: FloatCtx;
  shift: FloatShift;
  counted: number;
  note?: string | null;
}): Promise<FloatShift> {
  assertCanWrite("shift");
  if (args.shift.status !== "open") throw new FloatError("closed", "float.error.closed");
  if (!Number.isFinite(args.counted) || args.counted < 0) throw new FloatError("amount", "float.error.amount");

  const db = getDb();
  const at = nowIso();
  const maths = floatMath({
    opening_float: args.shift.opening_float,
    commissions: args.shift.commissions,
    withdrawals: args.shift.withdrawals,
    counted: Math.round(args.counted),
  });
  const next: FloatShift = {
    ...args.shift,
    status: "closed",
    closing_count: Math.round(args.counted),
    variance: maths.variance,
    closed_by: args.ctx.staff.id,
    closed_by_name: args.ctx.staff.full_name,
    closed_at: at,
    note: args.note?.trim() || args.shift.note,
    updated_at: at,
    sync_status: "pending",
    version: args.shift.version + 1,
  };

  await db.transaction("rw", [db.float_shifts, db.audit_logs, db.outbox], async () => {
    await db.float_shifts.put(next);
    await db.audit_logs.add(
      auditRow(
        args.ctx,
        next,
        `Float closed · counted UGX ${next.closing_count!.toLocaleString("en-UG")} · variance UGX ${next.variance!.toLocaleString("en-UG")}`,
        { closing_count: next.closing_count, variance: next.variance, expected: maths.expected },
      ),
    );
    await db.outbox.add(outboxRow({ business_id: next.business_id, entity: "float_shifts", entity_id: next.id, payload: next }));
  });

  return next;
}

/** The last few closed shifts, newest first — the hand-over drawer. */
export async function recentFloatShifts(branchId: string, limit = 10): Promise<FloatShift[]> {
  const rows = await getDb().float_shifts.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((s) => s.status === "closed" && !s.deleted_at)
    .sort((a, b) => (b.closed_at ?? b.opened_at).localeCompare(a.closed_at ?? a.opened_at))
    .slice(0, limit);
}
