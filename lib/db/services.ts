"use client";

/**
 * Service tickets — the bench.
 *
 * A salon, a workshop and a photo studio all share one object: a job that is
 * started today, finished later, and paid for somewhere in between. That is a
 * ticket, and it is the reason these categories needed a module rather than a
 * preset flag.
 *
 * Rules this file keeps:
 *   · **Offline first.** A ticket is written to IndexedDB, audited and queued in
 *     one transaction, exactly like a sale. A workshop with no signal still hands
 *     out tickets and takes deposits.
 *   · **Stages, not deletion.** A cancelled job is `cancelled`, never removed:
 *     the customer may come back with the receipt, and the shop's history has to
 *     agree with the customer's story.
 *   · **Forward only.** Stages advance; they do not silently go backwards, and a
 *     collected ticket cannot be reopened by a stray tap. Reopening is a
 *     deliberate act with an audit row, not a side effect.
 *   · **No money movement.** The deposit is *recorded*, not taken: the till is
 *     the only place money moves, so a deposit here must be paired with a sale or
 *     a payment row by the caller.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { isValidUgandanPhone } from "./pos";
import {
  CLOSED_TICKET_STAGES,
  TICKET_STAGES,
  type AuditLog,
  type OutboxOp,
  type ServiceTicket,
  type TicketStage,
  type UserRoleRecord,
} from "@/types/domain";
import type { UserRole } from "@/lib/domain";

type Staff = { id: string; full_name: string };
export type TicketCtx = { business_id: string; branch_id: string; staff: Staff; role: UserRole };

export class ServiceError extends Error {
  constructor(
    public code: "invalid" | "stage" | "phone" | "locked",
    message: string,
  ) {
    super(message);
    this.name = "ServiceError";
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

function auditRow(args: {
  ctx: TicketCtx;
  ticket: ServiceTicket;
  action: AuditLog["action"];
  label: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    actor_id: args.ctx.staff.id,
    actor_name: args.ctx.staff.full_name,
    actor_role: args.ctx.role,
    action: args.action,
    table_name: "service_tickets",
    record_id: args.ticket.id,
    entity_label: args.label,
    before: args.before,
    after: args.after,
    reason: null,
    device_id: null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

/** T-0001 per branch, from the same sequence table receipts use. */
async function nextTicketNo(branchId: string): Promise<string> {
  const db = getDb();
  const key = `seq:ticket:${branchId}`;
  return db.transaction("rw", [db.meta], async () => {
    const row = await db.meta.get(key);
    const next = (typeof row?.value === "number" ? row.value : 0) + 1;
    await db.meta.put({ key, value: next } as never);
    return `T-${String(next).padStart(4, "0")}`;
  });
}

export type TicketDraft = {
  customer_name: string;
  customer_phone?: string | null;
  service_name: string;
  description?: string | null;
  item_description?: string | null;
  assigned_to?: string | null;
  estimated_total: number;
  deposit_paid?: number;
  due_at?: string | null;
};

/**
 * Open a ticket. The two things that can be wrong are a missing name and a
 * missing service — everything else has a sane default, because the customer is
 * standing at the counter and a form is not the point of the visit.
 */
export async function createTicket(args: { ctx: TicketCtx; draft: TicketDraft }): Promise<ServiceTicket> {
  assertCanWrite("sale");
  const name = args.draft.customer_name.trim();
  const service = args.draft.service_name.trim();
  if (name.length < 2) throw new ServiceError("invalid", "ticket.error.name");
  if (service.length < 2) throw new ServiceError("invalid", "ticket.error.service");
  if (!Number.isFinite(args.draft.estimated_total) || args.draft.estimated_total < 0) {
    throw new ServiceError("invalid", "ticket.error.amount");
  }
  const phone = args.draft.customer_phone?.trim() ?? "";
  if (phone && !isValidUgandanPhone(phone)) throw new ServiceError("phone", "ticket.error.phone");
  // A deposit larger than the estimate is not a big deposit, it is a typo — and
  // Postgres would refuse the row on sync, hours later, with no one to explain it
  // to. Caught here, at the counter, where the customer is still standing.
  const estimate = Math.round(args.draft.estimated_total);
  const deposit = Math.max(0, Math.round(args.draft.deposit_paid ?? 0));
  if (deposit > estimate) throw new ServiceError("invalid", "ticket.error.deposit");

  const db = getDb();
  const at = nowIso();
  const ticket: ServiceTicket = {
    id: newId("tkt"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    ticket_no: await nextTicketNo(args.ctx.branch_id),
    customer_name: name,
    customer_phone: phone || null,
    service_name: service,
    description: args.draft.description?.trim() || null,
    item_description: args.draft.item_description?.trim() || null,
    assigned_to: args.draft.assigned_to?.trim() || null,
    stage: "queued",
    estimated_total: estimate,
    deposit_paid: deposit,
    due_at: args.draft.due_at?.trim() || null,
    opened_at: at,
    closed_at: null,
    opened_by: args.ctx.staff.id,
    opened_by_name: args.ctx.staff.full_name,
    note: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", [db.service_tickets, db.audit_logs, db.outbox], async () => {
    await db.service_tickets.add(ticket);
    await db.audit_logs.add(
      auditRow({
        ctx: args.ctx,
        ticket,
        action: "insert",
        label: `Ticket ${ticket.ticket_no} · ${service} for ${name}`,
        before: null,
        after: { service_name: service, estimated_total: ticket.estimated_total, stage: ticket.stage },
      }),
    );
    await db.outbox.add(outboxRow({ business_id: ticket.business_id, entity: "service_tickets", entity_id: ticket.id, payload: ticket }));
  });

  return ticket;
}

/**
 * Move a ticket along its stages.
 *
 * Forward only, and only to a stage that means something: going from `queued`
 * straight to `collected` is allowed (a walk-in with a ready part), going
 * *backwards* out of `collected` is not — that is a refund question, and refunds
 * belong to the till where the money is recorded.
 */
export async function advanceTicket(args: {
  ctx: TicketCtx;
  ticket: ServiceTicket;
  stage: TicketStage;
  actor: UserRoleRecord;
}): Promise<ServiceTicket> {
  assertCanWrite("sale");
  const { ticket, stage } = args;
  if (!TICKET_STAGES.includes(stage)) throw new ServiceError("stage", "ticket.error.stage");
  if (ticket.stage === stage) return ticket;
  if (CLOSED_TICKET_STAGES.includes(ticket.stage)) {
    throw new ServiceError("stage", "ticket.error.closed");
  }
  if (stage === "queued" && ticket.stage !== "queued") {
    throw new ServiceError("stage", "ticket.error.backwards");
  }

  const db = getDb();
  const at = nowIso();
  const next: ServiceTicket = {
    ...ticket,
    stage,
    closed_at: CLOSED_TICKET_STAGES.includes(stage) ? at : null,
    updated_at: at,
    sync_status: "pending",
    version: ticket.version + 1,
  };

  await db.transaction("rw", [db.service_tickets, db.audit_logs, db.outbox], async () => {
    await db.service_tickets.put(next);
    await db.audit_logs.add(
      auditRow({
        ctx: args.ctx,
        ticket: next,
        action: "update",
        label: `Ticket ${next.ticket_no} · ${ticket.stage} → ${stage}`,
        before: { stage: ticket.stage },
        after: { stage },
      }),
    );
    await db.outbox.add(outboxRow({ business_id: next.business_id, entity: "service_tickets", entity_id: next.id, payload: next }));
  });

  return next;
}

/** The bench: everything still with the shop, oldest promise first. */
export async function openTickets(branchId: string): Promise<ServiceTicket[]> {
  const rows = await getDb()
    .service_tickets.where("branch_id")
    .equals(branchId)
    .toArray();
  return rows
    .filter((t) => !t.deleted_at && !CLOSED_TICKET_STAGES.includes(t.stage))
    .sort((a, b) => a.opened_at.localeCompare(b.opened_at));
}

/** Recently finished jobs — the drawer the shop checks when a customer returns. */
export async function closedTickets(branchId: string, limit = 20): Promise<ServiceTicket[]> {
  const rows = await getDb()
    .service_tickets.where("branch_id")
    .equals(branchId)
    .toArray();
  return rows
    .filter((t) => !t.deleted_at && CLOSED_TICKET_STAGES.includes(t.stage))
    .sort((a, b) => (b.closed_at ?? b.opened_at).localeCompare(a.closed_at ?? a.opened_at))
    .slice(0, limit);
}
