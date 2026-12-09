"use client";

/**
 * Growth write paths (Module 4).
 *
 * Only three things on this screen change the database, and each one is a
 * decision that a lender or URA could later ask about:
 *
 *  - switching the shop between VAT-registered and presumptive (a legal
 *    status, so Owner only, and it goes in the audit trail),
 *  - pushing a receipt back through the EFRIS device queue,
 *  - confirming a delivery by entering the 6-digit PIN from the paper note.
 *
 * The score and the tax estimate are read-only: they are computed from sales
 * that already exist, so there is nothing to save and nothing to fake.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import type { UserRole } from "@/lib/domain";
import type { AuditLog, Business, EfrisRecord, PurchaseOrder } from "@/types/domain";

export type GrowthCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class GrowthError extends Error {
  constructor(public code: "invalid" | "permission" | "expired" | "not_found", message: string) {
    super(message);
    this.name = "GrowthError";
  }
}

const nowIso = () => new Date().toISOString();

function audit(args: {
  ctx: GrowthCtx;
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
/* VAT status                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * VAT registration is not a preference. Moving a shop onto the register makes
 * every receipt a VAT invoice and adds a monthly return; moving it off, below
 * the threshold, means URA can ask for the turnover that justified it. So the
 * change is Owner-only and recorded with both states.
 */
export async function setVatRegistration(args: {
  ctx: GrowthCtx;
  registered: boolean;
  reason?: string;
}): Promise<Business> {
  if (!can(args.ctx.role, "settings.manage")) {
    throw new GrowthError("permission", "Only the Owner can change the VAT status of the business.");
  }
  const db = getDb();
  const business = await db.businesses.get(args.ctx.business_id);
  if (!business) throw new GrowthError("not_found", "Business not found.");

  const before = business.settings?.vat_registered !== false;
  if (before === args.registered) return business;

  const at = nowIso();
  const updated: Business = {
    ...business,
    settings: { ...business.settings, vat_registered: args.registered, vat_rate: 18 },
    updated_at: at,
  };
  const row = audit({
    ctx: args.ctx,
    action: "vat_registration",
    table: "businesses",
    recordId: business.id,
    label: args.registered ? "VAT registration switched ON" : "VAT registration switched OFF",
    before: { vat_registered: before },
    after: { vat_registered: args.registered },
    reason: args.reason ?? null,
  });

  await db.transaction("rw", db.businesses, db.audit_logs, db.outbox, async () => {
    await db.businesses.put(updated);
    await db.audit_logs.put(row);
    await db.outbox.add(outbox(args.ctx.business_id, "businesses", updated.id, updated));
  });

  return updated;
}

/* -------------------------------------------------------------------------- */
/* EFRIS                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Pushing a receipt to the EFRIS device. The real integration queues the
 * invoice and URA answers later; here the status moves to "submitted" and the
 * retry counter climbs, so the queue shows an honest history rather than a
 * fake green tick.
 */
export async function submitToEfris(args: {
  ctx: GrowthCtx;
  record: EfrisRecord;
}): Promise<EfrisRecord> {
  if (!can(args.ctx.role, "efris.submit")) {
    throw new GrowthError("permission", "EFRIS submissions need a Manager or Owner.");
  }
  const db = getDb();
  const at = nowIso();
  const updated: EfrisRecord = {
    ...args.record,
    status: "submitted",
    submitted_at: at,
    rejection_reason: null,
    retry_count: args.record.retry_count + 1,
    sync_status: "pending",
  };
  const row = audit({
    ctx: args.ctx,
    action: "efris_submitted",
    table: "efris_tax_records",
    recordId: args.record.id,
    label: `${args.record.invoice_no ?? args.record.id} queued to EFRIS`,
    before: { status: args.record.status },
    after: { status: "submitted", retry_count: updated.retry_count },
    reason: args.record.rejection_reason,
  });

  await db.transaction("rw", db.efris_tax_records, db.audit_logs, db.outbox, async () => {
    await db.efris_tax_records.put(updated);
    await db.audit_logs.put(row);
    await db.outbox.add(outbox(args.ctx.business_id, "efris_tax_records", updated.id, updated));
  });

  return updated;
}

/* -------------------------------------------------------------------------- */
/* Delivery PIN                                                                */
/* -------------------------------------------------------------------------- */

/**
 * A boda rider or supplier confirms a delivery by typing the PIN printed on
 * the delivery note. The PIN is the authorisation, so any signed-in staff
 * handset can enter it; the audit row records which phone and which order.
 * Three wrong tries close the session (handled in the USSD reducer) and the
 * attempt is logged, because guessing PINs is exactly what a thief would try.
 */
export async function confirmDeliveryPin(args: {
  ctx: GrowthCtx;
  order: PurchaseOrder;
  pin: string;
  expected_pin: string;
  channel: "ussd" | "whatsapp";
}): Promise<PurchaseOrder> {
  const db = getDb();
  const at = nowIso();
  const ok = args.pin.trim() === args.expected_pin;

  if (!ok) {
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "permission_denied",
        table: "purchase_orders",
        recordId: args.order.id,
        label: `Wrong delivery PIN for ${args.order.po_no} via ${args.channel}`,
        after: { channel: args.channel },
        reason: "Delivery PIN did not match the delivery note",
      }),
    );
    throw new GrowthError("invalid", "That PIN does not match the delivery note.");
  }

  const updated: PurchaseOrder = {
    ...args.order,
    status: "received",
    received_at: at,
    updated_at: at,
  };
  const row = audit({
    ctx: args.ctx,
    action: "update",
    table: "purchase_orders",
    recordId: args.order.id,
    label: `${args.order.po_no} received via ${args.channel.toUpperCase()} delivery PIN`,
    before: { status: args.order.status },
    after: { status: "received", channel: args.channel },
    reason: "Delivery note PIN entered on a feature phone",
  });

  await db.transaction("rw", db.purchase_orders, db.audit_logs, db.outbox, async () => {
    await db.purchase_orders.put(updated);
    await db.audit_logs.put(row);
    await db.outbox.add(outbox(args.ctx.business_id, "purchase_orders", updated.id, updated));
  });

  return updated;
}
