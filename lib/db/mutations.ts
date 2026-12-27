"use client";

/**
 * Every write the app performs, in one place.
 *
 * Each mutation is a single Dexie transaction that writes the business row,
 * the append-only audit row and the outbox operation together. If the phone
 * dies mid-write, either all three exist or none do — which is the only way an
 * offline ledger stays trustworthy.
 */
import { getDb } from "./index";
import { openShiftId } from "./shift";
import { enqueue } from "./sync";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { verdictOf, VARIANCE_THRESHOLD } from "@/lib/shifts";
import type { PaymentMethod, UserRole } from "@/lib/domain";
import type {
  AuditLog,
  CreditEntry,
  Customer,
  Expense,
  OutboxOp,
  Payment,
  Shift,
} from "@/types/domain";

type Staff = { id: string; full_name: string };
/**
 * The actor context every write carries.
 *
 * `session_id` and `device_id` are optional so that existing callers keep
 * working, but the app always passes them: a shift closed at 17:40 must name the
 * session it was closed in, not only the person.
 */
type Ctx = {
  business_id: string;
  branch_id: string;
  staff: Staff;
  role: UserRole;
  device_id?: string | null;
  session_id?: string | null;
};

const nowIso = () => new Date().toISOString();

function outboxRow(op: {
  business_id: string;
  entity: string;
  entity_id: string;
  payload: unknown;
}): OutboxOp {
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

function auditRow(args: {
  ctx: Ctx;
  action: AuditLog["action"];
  table_name: string;
  record_id: string;
  entity_label: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
}): AuditLog {
  const { ctx } = args;
  return {
    id: newId("aud"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: args.action,
    table_name: args.table_name,
    record_id: args.record_id,
    entity_label: args.entity_label,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: args.reason ?? null,
    device_id: ctx.device_id ?? null,
    session_id: ctx.session_id ?? null,
    approved_by: null,
    approved_by_name: null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

/* -------------------------------------------------------------------------- */
/* Expenses                                                                    */
/* -------------------------------------------------------------------------- */

export async function recordExpense(args: Ctx & {
  category: Expense["category"];
  description: string;
  amount: number;
  paid_to?: string | null;
  method?: PaymentMethod;
}): Promise<{ id: string }> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("ledger");
  const db = getDb();
  const id = newId("exp");
  const at = nowIso();
  const method = args.method ?? "cash";

  const expense: Expense = {
    id,
    business_id: args.business_id,
    branch_id: args.branch_id,
    category: args.category,
    description: args.description.trim(),
    amount: Math.round(args.amount),
    payment_method: method,
    paid_to: args.paid_to?.trim() || null,
    spent_by: args.staff.id,
    spent_by_name: args.staff.full_name,
    spent_at: at,
    receipt_ref: null,
    is_recurring: false,
    // The drawer this money left, so the cash-up can list it beside the sales.
    shift_id: await openShiftId(args.business_id, args.branch_id),
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const payment: Payment = {
    id: newId("pay"),
    business_id: args.business_id,
    branch_id: args.branch_id,
    sale_id: null,
    customer_id: null,
    expense_id: id,
    direction: "out",
    method,
    amount: expense.amount,
    reference: null,
    provider_tx_id: null,
    momo_sender_name: null,
    momo_sender_phone: null,
    received_by: args.staff.id,
    received_by_name: args.staff.full_name,
    paid_at: at,
    reconciled: true,
    momo_message_id: null,
    escrow_id: null,
    note: expense.description,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const audit = auditRow({
    ctx: args,
    action: "insert",
    table_name: "expenses",
    record_id: id,
    entity_label: expense.description,
    after: { amount: expense.amount, category: expense.category, method },
  });

  await db.transaction("rw", db.expenses, db.payments, db.audit_logs, db.outbox, async () => {
    await db.expenses.put(expense);
    await db.payments.put(payment);
    await db.audit_logs.put(audit);
    await db.outbox.add(outboxRow({ business_id: args.business_id, entity: "expenses", entity_id: id, payload: expense }));
    await db.outbox.add(outboxRow({ business_id: args.business_id, entity: "payments", entity_id: payment.id, payload: payment }));
  });

  return { id };
}

/* -------------------------------------------------------------------------- */
/* Ebanja repayment                                                            */
/* -------------------------------------------------------------------------- */

export async function recordCreditPayment(args: Ctx & {
  customer: Customer;
  amount: number;
  method: PaymentMethod;
  note?: string;
}): Promise<{ balance_after: number; overpaid: number }> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("ledger");
  const db = getDb();
  const at = nowIso();
  const amount = Math.round(args.amount);

  const entries = await db.customers_credit_ledger
    .where("customer_id")
    .equals(args.customer.id)
    .toArray();
  const latest = entries.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1);
  const current = latest?.balance_after ?? 0;
  const applied = Math.min(amount, current);
  const balanceAfter = current - applied;

  const entry: CreditEntry = {
    id: newId("cl"),
    business_id: args.business_id,
    branch_id: args.branch_id,
    customer_id: args.customer.id,
    customer_name: args.customer.name,
    entry_type: "repayment",
    amount: -applied,
    balance_after: balanceAfter,
    sale_id: null,
    payment_id: null,
    due_date: null,
    note: args.note?.trim() || (amount > applied ? `Overpayment UGX ${amount - applied} kept as deposit` : null),
    recorded_by: args.staff.id,
    recorded_by_name: args.staff.full_name,
    occurred_at: at,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const payment: Payment = {
    id: newId("pay"),
    business_id: args.business_id,
    branch_id: args.branch_id,
    sale_id: null,
    customer_id: args.customer.id,
    expense_id: null,
    direction: "in",
    method: args.method,
    amount,
    reference: args.method === "cash" ? "cash" : null,
    provider_tx_id: null,
    momo_sender_name: args.method === "cash" ? null : args.customer.name,
    momo_sender_phone: args.method === "cash" ? null : args.customer.phone,
    received_by: args.staff.id,
    received_by_name: args.staff.full_name,
    paid_at: at,
    reconciled: args.method === "cash",
    momo_message_id: null,
    escrow_id: null,
    note: "Ebanja repayment",
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };
  entry.payment_id = payment.id;

  const audit = auditRow({
    ctx: args,
    action: "insert",
    table_name: "customers_credit_ledger",
    record_id: entry.id,
    entity_label: `${args.customer.name} repaid UGX ${applied.toLocaleString()}`,
    before: { balance: current },
    after: { balance: balanceAfter, method: args.method },
  });

  await db.transaction(
    "rw",
    db.customers_credit_ledger,
    db.payments,
    db.customers,
    db.audit_logs,
    db.outbox,
    async () => {
      await db.customers_credit_ledger.put(entry);
      await db.payments.put(payment);
      await db.customers.update(args.customer.id, { last_activity_at: at });
      await db.audit_logs.put(audit);
      await db.outbox.add(
        outboxRow({ business_id: args.business_id, entity: "customers_credit_ledger", entity_id: entry.id, payload: entry }),
      );
      await db.outbox.add(outboxRow({ business_id: args.business_id, entity: "payments", entity_id: payment.id, payload: payment }));
    },
  );

  return { balance_after: balanceAfter, overpaid: Math.max(0, amount - applied) };
}

/* -------------------------------------------------------------------------- */
/* Shifts                                                                      */
/* -------------------------------------------------------------------------- */

export async function openShift(args: Ctx & { opening_float: number }): Promise<{ id: string }> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("shift");
  const db = getDb();
  const id = newId("shift");
  const at = nowIso();

  const shift: Shift = {
    id,
    business_id: args.business_id,
    branch_id: args.branch_id,
    opened_by: args.staff.id,
    opened_by_name: args.staff.full_name,
    opened_at: at,
    closed_by: null,
    closed_by_name: null,
    closed_at: null,
    opening_float: Math.round(args.opening_float),
    expected_cash: Math.round(args.opening_float),
    expected_mtn: 0,
    expected_airtel: 0,
    counted_cash: null,
    counted_mtn: null,
    counted_airtel: null,
    cash_variance: 0,
    momo_variance: 0,
    variance_reason: null,
    status: "open",
    closed_by_role: null,
    session_id: args.session_id ?? null,
    opened_session_id: args.session_id ?? null,
    closed_session_id: null,
    note: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const audit = auditRow({
    ctx: args,
    action: "insert",
    table_name: "shifts",
    record_id: id,
    entity_label: `Shift opened with float UGX ${shift.opening_float.toLocaleString()}`,
    after: { opening_float: shift.opening_float, session_id: shift.session_id },
  });

  await db.transaction("rw", db.shifts, db.audit_logs, db.outbox, async () => {
    await db.shifts.put(shift);
    await db.audit_logs.put(audit);
    await db.outbox.add(outboxRow({ business_id: args.business_id, entity: "shifts", entity_id: id, payload: shift }));
  });

  return { id };
}

export async function closeShift(args: Ctx & {
  shift: Shift;
  expected_cash: number;
  expected_mtn: number;
  expected_airtel: number;
  counted_cash: number;
  counted_mtn?: number | null;
  counted_airtel?: number | null;
  reason?: string | null;
}): Promise<{
  variance: number;
  status: "closed" | "flagged";
  requiresReview: boolean;
}> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("shift");
  const db = getDb();
  const at = nowIso();
  const verdict = verdictOf(args.counted_cash, args.expected_cash);
  const momoVariance =
    (args.counted_mtn ?? args.expected_mtn) - args.expected_mtn +
    ((args.counted_airtel ?? args.expected_airtel) - args.expected_airtel);
  const flagged = Math.abs(verdict.amount) >= VARIANCE_THRESHOLD || Math.abs(momoVariance) >= VARIANCE_THRESHOLD;

  const updated: Shift = {
    ...args.shift,
    closed_by: args.staff.id,
    closed_by_name: args.staff.full_name,
    closed_by_role: args.role,
    closed_at: at,
    expected_cash: args.expected_cash,
    expected_mtn: args.expected_mtn,
    expected_airtel: args.expected_airtel,
    counted_cash: args.counted_cash,
    counted_mtn: args.counted_mtn ?? null,
    counted_airtel: args.counted_airtel ?? null,
    cash_variance: verdict.amount,
    momo_variance: momoVariance,
    variance_reason: args.reason?.trim() || null,
    status: flagged ? "flagged" : "closed",
    session_id: args.session_id ?? args.shift.session_id ?? null,
    closed_session_id: args.session_id ?? null,
    updated_at: at,
    version: args.shift.version + 1,
  };

  const audit = auditRow({
    ctx: args,
    action: flagged ? "cash_variance" : "shift_close",
    table_name: "shifts",
    record_id: args.shift.id,
    entity_label: flagged
      ? `Cash-up ${verdict.direction} by UGX ${Math.abs(verdict.amount).toLocaleString()}`
      : "Cash-up balanced",
    before: { expected_cash: args.expected_cash, opened_at: args.shift.opened_at },
    after: {
      counted_cash: args.counted_cash,
      variance: verdict.amount,
      momo_variance: momoVariance,
      status: updated.status,
      session_id: updated.closed_session_id,
    },
    reason: args.reason?.trim() || (flagged ? "No reason given at close" : null),
  });

  await db.transaction("rw", db.shifts, db.audit_logs, db.outbox, async () => {
    await db.shifts.put(updated);
    await db.audit_logs.put(audit);
    await db.outbox.add(
      outboxRow({ business_id: args.business_id, entity: "shifts", entity_id: updated.id, payload: updated }),
    );
  });

  return {
    variance: verdict.amount,
    status: flagged ? "flagged" : "closed",
    requiresReview: flagged && args.role === "cashier",
  };
}

export { enqueue };
