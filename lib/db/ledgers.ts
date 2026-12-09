"use client";

/**
 * Ledger write paths (Module 3).
 *
 * Three things can happen to money that arrives by mobile money:
 *   1. it settles a sale that was still owed,
 *   2. it pays down an ebanja debt,
 *   3. it is the owner's own money passing through the till line.
 *
 * Category 3 is the one that destroys small shops: a personal transfer booked
 * as business income makes the drawer look short at cash-up, and a customer's
 * repayment booked as income pays the shop twice. Every path below writes the
 * payment, the source row, the audit entry and the outbox together, and a
 * personal transfer writes *no* ledger row at all — only the audit trail.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import type { PaymentMethod, UserRole } from "@/lib/domain";
import type { ParsedMomo } from "@/lib/ledgers/parse-momo";
import type {
  AuditLog,
  CreditEntry,
  Customer,
  MomoMessage,
  Payment,
  Sale,
} from "@/types/domain";

export type LedgerCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class LedgerError extends Error {
  constructor(public code: "invalid" | "permission" | "stock" | "duplicate", message: string) {
    super(message);
    this.name = "LedgerError";
  }
}

const nowIso = () => new Date().toISOString();

const METHOD_BY_PROVIDER: Record<ParsedMomo["provider"], PaymentMethod> = {
  mtn: "mtn_momo",
  airtel: "airtel_money",
};

function audit(args: {
  ctx: LedgerCtx;
  action: AuditLog["action"];
  table: string;
  recordId: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    actor_id: args.ctx.staff.id,
    actor_name: args.ctx.staff.full_name,
    actor_role: args.ctx.role,
    action: args.action,
    table_name: args.table,
    record_id: args.recordId,
    entity_label: args.label,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: args.reason ?? null,
    device_id: null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

function outbox(business_id: string, entity: string, entity_id: string, payload: unknown) {
  return {
    id: newId("op"),
    business_id,
    entity,
    entity_id,
    op: "upsert" as const,
    payload,
    status: "pending" as const,
    attempts: 0,
    last_error: null,
    created_at: nowIso(),
    synced_at: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Parsing + saving a message without deciding what it is                      */
/* -------------------------------------------------------------------------- */

export type SaveMomoInput = {
  ctx: LedgerCtx;
  raw: string;
  parsed: ParsedMomo;
  /** "needs_review" when the parser was unsure or the merchant parked it. */
  status?: "parsed" | "needs_review";
};

export async function saveMomoMessage(input: SaveMomoInput): Promise<MomoMessage> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("ledger");
  const { ctx, parsed } = input;
  if (!can(ctx.role, "momo.reconcile")) {
    throw new LedgerError("permission", "Only an Owner or Manager can reconcile mobile money.");
  }
  if (!parsed.recognised) {
    throw new LedgerError("invalid", "That does not look like an MTN or Airtel confirmation message.");
  }

  const db = getDb();
  const at = nowIso();

  if (parsed.transaction_id) {
    const existing = await db.momo_parsed_messages
      .where("transaction_id")
      .equals(parsed.transaction_id)
      .first();
    if (existing) {
      throw new LedgerError(
        "duplicate",
        `That transaction (${parsed.transaction_id}) is already in the ledger.`,
      );
    }
  }

  const row: MomoMessage = {
    id: newId("momo"),
    business_id: ctx.business_id,
    provider: parsed.provider,
    source: "manual",
    raw_text: input.raw,
    amount: parsed.amount,
    fee: parsed.fee,
    balance_after: parsed.balance_after,
    transaction_id: parsed.transaction_id,
    sender_name: parsed.sender_name,
    sender_phone: parsed.sender_phone,
    direction: parsed.direction,
    confidence: parsed.confidence,
    status: input.status ?? (parsed.confidence >= 0.75 && parsed.amount !== null ? "parsed" : "needs_review"),
    matched_payment_id: null,
    message_at: parsed.occurred_at ?? at,
    parsed_at: at,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", db.momo_parsed_messages, db.outbox, async () => {
    await db.momo_parsed_messages.put(row);
    await db.outbox.add(outbox(ctx.business_id, "momo_parsed_messages", row.id, row));
  });

  return row;
}

/* -------------------------------------------------------------------------- */
/* Applying a match                                                            */
/* -------------------------------------------------------------------------- */

export type MatchSelection =
  | { kind: "sale"; id: string }
  | { kind: "kukopa"; id: string }
  | { kind: "personal"; id: string };

export type ApplyResult = {
  kind: MatchSelection["kind"];
  payment: Payment | null;
  /** Remaining balance of the thing that was paid (sale or customer). */
  remaining: number | null;
  label: string;
};

export async function applyMomoMatch(args: {
  ctx: LedgerCtx;
  message: MomoMessage;
  match: MatchSelection;
}): Promise<ApplyResult> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("ledger");
  const { ctx, message, match } = args;
  if (!can(ctx.role, "momo.reconcile")) {
    throw new LedgerError("permission", "Only an Owner or Manager can reconcile mobile money.");
  }
  if (message.amount === null || message.amount <= 0) {
    throw new LedgerError("invalid", "This message has no amount to reconcile.");
  }
  if (message.status === "matched") {
    throw new LedgerError("duplicate", "This message is already reconciled.");
  }
  // Postgres enforces this too (payments_momo_needs_tx): a mobile-money
  // payment without the rail's transaction id cannot be audited or refunded.
  if (match.kind !== "personal" && !message.transaction_id) {
    throw new LedgerError(
      "invalid",
      "This message has no transaction id — add it before reconciling, or save it for review.",
    );
  }

  if (match.kind === "personal") {
    const db = getDb();
    const at = nowIso();
    const updated: MomoMessage = {
      ...message,
      status: "ignored",
      updated_at: at,
      version: message.version + 1,
    };
    const entry = audit({
      ctx,
      action: "update",
      table: "momo_parsed_messages",
      recordId: message.id,
      label: `Personal transfer UGX ${message.amount.toLocaleString("en-UG")} excluded from the business`,
      after: { status: "ignored", reason: "personal_transfer" },
      reason: "Personal money — kept out of the shop ledger on purpose.",
    });
    await db.transaction("rw", db.momo_parsed_messages, db.audit_logs, db.outbox, async () => {
      await db.momo_parsed_messages.put(updated);
      await db.audit_logs.put(entry);
      await db.outbox.add(outbox(ctx.business_id, "momo_parsed_messages", updated.id, updated));
      await db.outbox.add(outbox(ctx.business_id, "audit_logs", entry.id, entry));
    });
    return { kind: "personal", payment: null, remaining: null, label: "Personal transfer" };
  }

  if (match.kind === "sale") {
    return applyToSale({ ctx, message, saleId: match.id });
  }
  return applyToKukopa({ ctx, message, customerId: match.id });
}

async function applyToSale(args: {
  ctx: LedgerCtx;
  message: MomoMessage;
  saleId: string;
}): Promise<ApplyResult> {
  const { ctx, message } = args;
  const db = getDb();
  const at = nowIso();
  const amount = message.amount!;

  const sale = await db.sales.get(args.saleId);
  if (!sale) throw new LedgerError("invalid", "That sale no longer exists.");
  if (sale.balance_due <= 0) throw new LedgerError("invalid", "That sale is already fully paid.");

  const remaining = Math.max(0, sale.balance_due - amount);
  const updatedSale: Sale = {
    ...sale,
    amount_paid: sale.amount_paid + amount,
    balance_due: remaining,
    payment_status: remaining === 0 ? "paid" : "partial",
    updated_at: at,
    version: sale.version + 1,
  };

  const payment: Payment = {
    id: newId("pay"),
    business_id: ctx.business_id,
    branch_id: sale.branch_id,
    sale_id: sale.id,
    customer_id: sale.customer_id,
    expense_id: null,
    direction: "in",
    method: METHOD_BY_PROVIDER[message.provider],
    amount,
    reference: message.transaction_id,
    provider_tx_id: message.transaction_id,
    momo_sender_name: message.sender_name,
    momo_sender_phone: message.sender_phone,
    received_by: ctx.staff.id,
    received_by_name: ctx.staff.full_name,
    paid_at: message.message_at,
    reconciled: true,
    momo_message_id: message.id,
    escrow_id: null,
    note: `MoMo confirmed — ${sale.receipt_no}`,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const updatedMessage: MomoMessage = {
    ...message,
    status: "matched",
    matched_payment_id: payment.id,
    updated_at: at,
    version: message.version + 1,
  };

  const entry = audit({
    ctx,
    action: "update",
    table: "sales",
    recordId: sale.id,
    label: `MoMo UGX ${amount.toLocaleString("en-UG")} settled sale ${sale.receipt_no}`,
    before: { balance_due: sale.balance_due, payment_status: sale.payment_status },
    after: { balance_due: remaining, payment_status: updatedSale.payment_status, payment_id: payment.id },
  });

  await db.transaction(
    "rw",
    [db.sales, db.payments, db.momo_parsed_messages, db.audit_logs, db.outbox],
    async () => {
      await db.sales.put(updatedSale);
      await db.payments.put(payment);
      await db.momo_parsed_messages.put(updatedMessage);
      await db.audit_logs.put(entry);
      await db.outbox.bulkAdd([
        outbox(ctx.business_id, "sales", updatedSale.id, updatedSale),
        outbox(ctx.business_id, "payments", payment.id, payment),
        outbox(ctx.business_id, "momo_parsed_messages", updatedMessage.id, updatedMessage),
        outbox(ctx.business_id, "audit_logs", entry.id, entry),
      ]);
    },
  );

  return { kind: "sale", payment, remaining, label: sale.receipt_no };
}

async function applyToKukopa(args: {
  ctx: LedgerCtx;
  message: MomoMessage;
  customerId: string;
}): Promise<ApplyResult> {
  const { ctx, message } = args;
  const db = getDb();
  const at = nowIso();
  const amount = message.amount!;

  const customer = await db.customers.get(args.customerId);
  if (!customer) throw new LedgerError("invalid", "That customer no longer exists.");

  const entries = await db.customers_credit_ledger
    .where("customer_id")
    .equals(customer.id)
    .toArray();
  const current = entries.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1)?.balance_after ?? 0;
  if (current <= 0) throw new LedgerError("invalid", `${customer.name} has no outstanding balance.`);

  const applied = Math.min(amount, current);
  const remaining = current - applied;
  const overpaid = amount - applied;

  const payment: Payment = {
    id: newId("pay"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    sale_id: null,
    customer_id: customer.id,
    expense_id: null,
    direction: "in",
    method: METHOD_BY_PROVIDER[message.provider],
    amount,
    reference: message.transaction_id,
    provider_tx_id: message.transaction_id,
    momo_sender_name: message.sender_name ?? customer.name,
    momo_sender_phone: message.sender_phone ?? customer.phone,
    received_by: ctx.staff.id,
    received_by_name: ctx.staff.full_name,
    paid_at: message.message_at,
    reconciled: true,
    momo_message_id: message.id,
    escrow_id: null,
    note: overpaid > 0 ? `Ebanja repayment (UGX ${overpaid.toLocaleString("en-UG")} over)` : "Ebanja repayment",
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const creditEntry: CreditEntry = {
    id: newId("cl"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    customer_id: customer.id,
    customer_name: customer.name,
    entry_type: "repayment",
    amount: -applied,
    balance_after: remaining,
    sale_id: null,
    payment_id: payment.id,
    due_date: null,
    note: overpaid > 0 ? `Overpaid UGX ${overpaid.toLocaleString("en-UG")} — kept as deposit` : "Paid by mobile money",
    recorded_by: ctx.staff.id,
    recorded_by_name: ctx.staff.full_name,
    occurred_at: message.message_at,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const updatedCustomer: Customer = {
    ...customer,
    last_activity_at: message.message_at,
    version: customer.version + 1,
    updated_at: at,
    sync_status: "pending",
  };

  const updatedMessage: MomoMessage = {
    ...message,
    status: "matched",
    matched_payment_id: payment.id,
    updated_at: at,
    version: message.version + 1,
  };

  const entry = audit({
    ctx,
    action: "update",
    table: "customers_credit_ledger",
    recordId: creditEntry.id,
    label: `${customer.name} repaid UGX ${applied.toLocaleString("en-UG")} by ${message.provider === "mtn" ? "MTN" : "Airtel"}`,
    before: { balance: current },
    after: { balance: remaining, payment_id: payment.id, provider_tx_id: message.transaction_id },
  });

  await db.transaction(
    "rw",
    [db.customers, db.customers_credit_ledger, db.payments, db.momo_parsed_messages, db.audit_logs, db.outbox],
    async () => {
      await db.customers.put(updatedCustomer);
      await db.customers_credit_ledger.put(creditEntry);
      await db.payments.put(payment);
      await db.momo_parsed_messages.put(updatedMessage);
      await db.audit_logs.put(entry);
      await db.outbox.bulkAdd([
        outbox(ctx.business_id, "customers", updatedCustomer.id, updatedCustomer),
        outbox(ctx.business_id, "customers_credit_ledger", creditEntry.id, creditEntry),
        outbox(ctx.business_id, "payments", payment.id, payment),
        outbox(ctx.business_id, "momo_parsed_messages", updatedMessage.id, updatedMessage),
        outbox(ctx.business_id, "audit_logs", entry.id, entry),
      ]);
    },
  );

  return { kind: "kukopa", payment, remaining, label: customer.name };
}

/** Mark a parsed message as personal without linking it to anything. */
export async function ignoreMomoMessage(args: {
  ctx: LedgerCtx;
  message: MomoMessage;
  reason?: string;
}): Promise<void> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("ledger");
  const { ctx, message } = args;
  const db = getDb();
  const at = nowIso();
  const updated: MomoMessage = {
    ...message,
    status: "ignored",
    updated_at: at,
    version: message.version + 1,
  };
  const entry = audit({
    ctx,
    action: "update",
    table: "momo_parsed_messages",
    recordId: message.id,
    label: "Mobile-money message ignored",
    after: { status: "ignored" },
    reason: args.reason?.trim() || "Not business money",
  });
  await db.transaction("rw", db.momo_parsed_messages, db.audit_logs, db.outbox, async () => {
    await db.momo_parsed_messages.put(updated);
    await db.audit_logs.put(entry);
    await db.outbox.add(outbox(ctx.business_id, "momo_parsed_messages", updated.id, updated));
    await db.outbox.add(outbox(ctx.business_id, "audit_logs", entry.id, entry));
  });
}

/* -------------------------------------------------------------------------- */
/* Reminders                                                                   */
/* -------------------------------------------------------------------------- */

export async function logReminderSent(args: {
  ctx: LedgerCtx;
  customer: Customer;
  channel: "whatsapp" | "sms";
  message: string;
  balance: number;
}): Promise<void> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("ledger");
  const db = getDb();
  const entry = audit({
    ctx: args.ctx,
    action: "update",
    table: "customers",
    recordId: args.customer.id,
    label: `Ebanja reminder sent to ${args.customer.name} on ${args.channel}`,
    after: { channel: args.channel, balance: args.balance, words: args.message.split(/\s+/).length },
    reason: args.message,
  });
  await db.transaction("rw", db.audit_logs, db.outbox, async () => {
    await db.audit_logs.put(entry);
    await db.outbox.add(outbox(args.ctx.business_id, "audit_logs", entry.id, entry));
  });
}
