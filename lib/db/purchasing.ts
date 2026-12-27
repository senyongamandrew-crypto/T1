"use client";

/**
 * The shop's payables: what arrived, what it cost, and what is still owed.
 *
 * A Ugandan wholesaler rarely takes money at the gate and rarely takes it all at
 * once. The delivery comes with a note, the invoice comes later (or on the same
 * paper), the transport is paid to a boda who is not the supplier, and the balance
 * moves down in parts — sometimes in cash, sometimes by MoMo, sometimes by a bank
 * slip a week late. Three rules hold this module together:
 *
 *   · **Goods and money are separate events.** A delivery is stock; a payment is
 *     cash out. Receiving on account must never show as an expense, and paying an
 *     old invoice must never show as new stock.
 *   · **Transport is part of cost.** The boda's 80,000 is allocated across the
 *     lines it carried (`allocateTransport`) so the batch cost — and therefore
 *     the margin on every later sale — is the truth.
 *   · **A debt is closed by arithmetic, not by a tap.** Status comes from
 *     `amount_paid` versus `total`; nothing here can mark an invoice paid without
 *     a payment row that explains the money.
 */
import { getDb } from "./index";
import { receiveStock, type InventoryCtx, type RestockLine } from "./inventory";
import { openShiftId } from "./shift";
import { recordInputTax } from "./tax";
import { assertCanWrite } from "@/lib/platform/state";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import { allocateTransport, dueDateFromTerms, type TransportBasis } from "@/lib/inventory/landed";
import type {
  AuditLog,
  Expense,
  OutboxOp,
  Payment,
  PurchaseOrder,
  PurchaseOrderStatus,
  SupplierInvoice,
  SupplierInvoiceStatus,
} from "@/types/domain";
import type { PaymentMethod } from "@/lib/domain";

const nowIso = () => new Date().toISOString();

export class PayablesError extends Error {
  constructor(
    public code: "invalid" | "permission" | "closed" | "overpay" | "order",
    message: string,
  ) {
    super(message);
    this.name = "PayablesError";
  }
}

/* ------------------------------------------------------------------ helpers */

function audit(args: {
  ctx: InventoryCtx;
  action: "insert" | "update";
  table: string;
  recordId: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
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
    reason: null,
    device_id: null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

function outbox(business_id: string, entity: string, entity_id: string, payload: unknown): OutboxOp {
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

function statusFor(total: number, paid: number): SupplierInvoiceStatus {
  if (paid <= 0) return "open";
  return paid >= total ? "paid" : "part_paid";
}

/* ---------------------------------------------------------------- receiving */

export type DeliveryLine = RestockLine;

export type ReceiveDeliveryInput = {
  ctx: InventoryCtx;
  supplierId?: string | null;
  lines: DeliveryLine[];
  /** What the lorry/boda charged, over and above the goods. */
  transportCost?: number;
  transportBasis?: TransportBasis;
  /** Per-line transport, when the owner typed it themselves. */
  manualTransport?: (number | null)[] | null;
  /**
   * True when the supplier's price already includes VAT (they gave a tax
   * invoice). Off by default: URA lets a shop reclaim input tax only where it
   * holds the document, and inventing 18% on a delivery from a smallholder
   * would overstate the claim.
   */
  vatCharged?: boolean;
  /** The supplier's invoice number, if the paper has one. */
  invoiceNo?: string | null;
  /** The delivery note number the goods actually arrived with. */
  deliveryNoteNo?: string | null;
  /** Purchase order this delivery answers. */
  poId?: string | null;
  /** Paid at the gate. False = on account. */
  paid?: boolean;
  method?: PaymentMethod;
  /** Bank slip / MoMo id for the payment that settled it. */
  paymentReference?: string | null;
  /** Supplier terms in days for the unpaid balance. Null = due on demand. */
  termsDays?: number | null;
  note?: string | null;
  batchNumber?: string | null;
};

export type ReceiveDeliveryResult = {
  receiptNo: string;
  invoiceId: string;
  subtotal: number;
  transportCost: number;
  total: number;
  /** What each line was charged for transport, in input order. */
  transportShares: number[];
  itemsReceived: number;
  movementCount: number;
};

/**
 * Receive a delivery, landed.
 *
 * The transport is spread first, then each line's share is folded into its
 * `lineTotal` before `receiveStock` prices the batch — so the shelf carries the
 * cost of getting the goods here, not just the cost of the goods.
 */
export async function receiveDelivery(input: ReceiveDeliveryInput): Promise<ReceiveDeliveryResult> {
  assertCanWrite("stock");
  const { ctx, lines } = input;
  if (!can(ctx.role, "stock.adjust")) {
    throw new PayablesError("permission", "Only an Owner or Manager can receive stock.");
  }
  if (lines.length === 0) throw new PayablesError("invalid", "Add at least one line to the delivery.");

  const transportCost = Math.max(0, Math.round(input.transportCost ?? 0));
  const basis: TransportBasis = input.transportBasis ?? "value";
  const goodsTotals = lines.map((line) => {
    // `lineTotal` is what the invoice says; otherwise packages × price.
    const explicit = line.lineTotal;
    return explicit != null && Number.isFinite(explicit)
      ? Math.max(0, Math.round(explicit))
      : Math.max(0, Math.round(line.quantity) * Math.max(0, Math.round(line.unitCost)));
  });
  const shares = allocateTransport(
    lines.map((line, index) => ({
      total: goodsTotals[index],
      quantity: Math.max(0, Math.round(line.quantity)),
      manual: input.manualTransport?.[index] ?? null,
    })),
    transportCost,
    basis,
  ).shares;

  const landedLines: DeliveryLine[] = lines.map((line, index) => ({
    ...line,
    // Hand `receiveStock` the landed figure per line. It divides by base units
    // itself, so the per-gram cost keeps its precision.
    lineTotal: goodsTotals[index] + shares[index],
  }));

  const subtotal = goodsTotals.reduce((sum, value) => sum + value, 0);
  const total = subtotal + transportCost;

  const stock = await receiveStock({
    ctx,
    supplierId: input.supplierId ?? null,
    lines: landedLines,
    invoiceRef: input.invoiceNo ?? input.deliveryNoteNo ?? null,
    batchNumber: input.batchNumber ?? input.deliveryNoteNo ?? null,
    note: input.note ?? null,
    paid: Boolean(input.paid),
    method: input.method,
  });

  const db = getDb();
  const at = nowIso();
  const supplier = input.supplierId ? await db.suppliers.get(input.supplierId) : undefined;
  const invoice: SupplierInvoice = {
    id: newId("sinv"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    supplier_id: input.supplierId ?? null,
    supplier_name: supplier?.name ?? stock.supplierName ?? "Unknown supplier",
    invoice_no: input.invoiceNo?.trim() || null,
    delivery_note_no: input.deliveryNoteNo?.trim() || null,
    po_id: input.poId ?? null,
    subtotal,
    transport_cost: transportCost,
    transport_basis: basis,
    total,
    // Paid at the gate means the whole invoice is settled by the expense that
    // `receiveStock` already wrote; on account starts at zero.
    amount_paid: input.paid ? total : 0,
    status: input.paid ? "paid" : "open",
    due_date: input.paid ? null : dueDateFromTerms(at, input.termsDays ?? null),
    received_at: at,
    received_by: ctx.staff.id,
    received_by_name: ctx.staff.full_name,
    note: input.note?.trim() || null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", [db.supplier_invoices, db.audit_logs, db.outbox], async () => {
    await db.supplier_invoices.put(invoice);
    await db.audit_logs.put(
      audit({
        ctx,
        action: "insert",
        table: "supplier_invoices",
        recordId: invoice.id,
        label: `Delivery ${stock.receiptNo} · ${invoice.supplier_name} · UGX ${total.toLocaleString("en-UG")}${
          transportCost > 0 ? ` (incl. transport ${transportCost.toLocaleString("en-UG")})` : ""
        }${input.paid ? " · paid" : " · on account"}`,
        after: {
          invoice_no: invoice.invoice_no,
          delivery_note_no: invoice.delivery_note_no,
          subtotal,
          transport_cost: transportCost,
          transport_basis: basis,
          total,
          due_date: invoice.due_date,
        },
      }),
    );
    await db.outbox.add(outbox(ctx.business_id, "supplier_invoices", invoice.id, invoice));
  });

  // Input tax is claimed against the delivery it belongs to, at the delivery's
  // own moment, so the month it lands in matches the month the goods arrived.
  if (input.vatCharged) {
    await recordInputTax({
      ctx,
      source_type: "purchase",
      source_id: invoice.id,
      amount: total,
      at,
      note: `Delivery ${stock.receiptNo} · ${invoice.supplier_name}`,
    });
  }

  return {
    receiptNo: stock.receiptNo,
    invoiceId: invoice.id,
    subtotal,
    transportCost,
    total,
    transportShares: shares,
    itemsReceived: stock.itemsReceived,
    movementCount: stock.movements.length,
  };
}

/* ------------------------------------------------------------------ paying */

export type SupplierPaymentInput = {
  ctx: InventoryCtx;
  invoice: SupplierInvoice;
  amount: number;
  method: PaymentMethod;
  reference?: string | null;
  note?: string | null;
};

export type SupplierPaymentResult = {
  invoice: SupplierInvoice;
  paymentId: string;
  expenseId: string;
  /** What is still owed after this payment. */
  balance: number;
};

/**
 * Pay some or all of an invoice.
 *
 * The money is written twice on purpose: an `expense` (the cash-flow ledger the
 * owner reads when asking "where did the money go?") and a `payment` row (the
 * rail, the reference, the reconciliation queue). Both are offline, both are
 * audited, and the invoice moves by the same amount — one event, three records.
 */
export async function recordSupplierPayment(input: SupplierPaymentInput): Promise<SupplierPaymentResult> {
  assertCanWrite("stock");
  const { ctx, invoice } = input;
  if (!can(ctx.role, "stock.adjust")) {
    throw new PayablesError("permission", "Only an Owner or Manager can pay a supplier.");
  }
  if (invoice.status === "paid" || invoice.status === "void") {
    throw new PayablesError("closed", `${invoice.supplier_name}: this invoice is already ${invoice.status}.`);
  }
  const amount = Math.round(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new PayablesError("invalid", "Enter the amount you are paying.");
  }
  const balance = invoice.total - invoice.amount_paid;
  if (amount > balance) {
    throw new PayablesError(
      "overpay",
      `That is more than the balance (UGX ${balance.toLocaleString("en-UG")}). Pay the balance or record the rest as a new delivery.`,
    );
  }

  const db = getDb();
  const at = nowIso();
  const reference = input.reference?.trim().toUpperCase() || null;
  const description = `Supplier payment${invoice.invoice_no ? ` ${invoice.invoice_no}` : ""} — ${invoice.supplier_name}`;
  // Paying a supplier is money out of a drawer like any other — and a kitchen
  // supplier invoice is COGS, so it must land in the shift that paid it.
  const shiftId = await openShiftId(ctx.business_id, ctx.branch_id);

  const expense: Expense = {
    id: newId("exp"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    category: "stock_purchase",
    description,
    amount,
    payment_method: input.method,
    paid_to: invoice.supplier_name,
    spent_by: ctx.staff.id,
    spent_by_name: ctx.staff.full_name,
    spent_at: at,
    receipt_ref: reference,
    is_recurring: false,
    shift_id: shiftId,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };
  const payment: Payment = {
    id: newId("pay"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    sale_id: null,
    customer_id: null,
    expense_id: expense.id,
    direction: "out",
    method: input.method,
    amount,
    reference: reference ?? input.note?.trim() ?? null,
    provider_tx_id: input.method === "cash" ? null : reference,
    momo_sender_name: null,
    momo_sender_phone: null,
    received_by: ctx.staff.id,
    received_by_name: ctx.staff.full_name,
    paid_at: at,
    reconciled: input.method === "cash",
    momo_message_id: null,
    escrow_id: null,
    note: description,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const amountPaid = invoice.amount_paid + amount;
  const updated: SupplierInvoice = {
    ...invoice,
    amount_paid: amountPaid,
    status: statusFor(invoice.total, amountPaid),
    updated_at: at,
    version: invoice.version + 1,
    sync_status: "pending",
  };

  await db.transaction(
    "rw",
    [db.supplier_invoices, db.expenses, db.payments, db.audit_logs, db.outbox],
    async () => {
      await db.supplier_invoices.put(updated);
      await db.expenses.put(expense);
      await db.payments.put(payment);
      await db.audit_logs.put(
        audit({
          ctx,
          action: "update",
          table: "supplier_invoices",
          recordId: invoice.id,
          label: `Paid ${invoice.supplier_name} UGX ${amount.toLocaleString("en-UG")} · balance UGX ${(
            invoice.total - amountPaid
          ).toLocaleString("en-UG")}`,
          before: { amount_paid: invoice.amount_paid, status: invoice.status },
          after: { amount_paid: amountPaid, status: updated.status, method: input.method, reference },
        }),
      );
      await db.outbox.add(outbox(ctx.business_id, "supplier_invoices", updated.id, updated));
      await db.outbox.add(outbox(ctx.business_id, "expenses", expense.id, expense));
      await db.outbox.add(outbox(ctx.business_id, "payments", payment.id, payment));
    },
  );

  return { invoice: updated, paymentId: payment.id, expenseId: expense.id, balance: invoice.total - amountPaid };
}

/* ------------------------------------------------------- deliveries in parts */

export type OrderDelivery = {
  /** Ordered line this delivery answers. Product id, because a PO line is one. */
  product_id: string;
  /** Packages that arrived in THIS delivery. */
  quantity: number;
  /** The supplier's lot number for these packages, when printed. */
  batchNumber?: string | null;
  expiryDate?: string | null;
  /** What this delivery actually cost per package (falls back to the order's). */
  unitCost?: number | null;
};

export type ReceiveAgainstOrderInput = {
  ctx: InventoryCtx;
  order: PurchaseOrder;
  deliveries: OrderDelivery[];
  transportCost?: number;
  transportBasis?: TransportBasis;
  invoiceNo?: string | null;
  deliveryNoteNo?: string | null;
  paid?: boolean;
  method?: PaymentMethod;
  paymentReference?: string | null;
  termsDays?: number | null;
  note?: string | null;
};

/**
 * Receive part (or all) of a purchase order.
 *
 * Suppliers here deliver what they have: 12 of 20 sacks today, the rest "next
 * week". The order therefore keeps a `quantity_received` per line, and its status
 * is a fact about those numbers:
 *
 *   · every line fully delivered → `received`
 *   · some delivered, more owed    → `partially_received`
 *   · nothing delivered            → status unchanged
 *
 * Over-delivery is accepted (a supplier who brings 22 sacks is not an error) but
 * recorded as it happened: the extra is stock, and the shopkeeper can see the
 * order closed with a surplus rather than a silent mismatch.
 */
export async function receiveAgainstOrder(input: ReceiveAgainstOrderInput): Promise<{
  result: ReceiveDeliveryResult;
  order: PurchaseOrder;
  delivered: number;
  outstanding: number;
}> {
  const { ctx, order } = input;
  if (order.status === "received" || order.status === "cancelled") {
    throw new PayablesError("order", `${order.po_no} is already ${order.status}.`);
  }
  if (input.deliveries.length === 0) {
    throw new PayablesError("invalid", "Record at least one line that arrived.");
  }

  const db = getDb();
  const products = new Map(
    (await db.products.bulkGet(order.items.map((item) => item.product_id)))
      .filter((p): p is NonNullable<typeof p> => Boolean(p))
      .map((p) => [p.id, p]),
  );
  const lines: RestockLine[] = [];
  for (const delivery of input.deliveries) {
    const item = order.items.find((row) => row.product_id === delivery.product_id);
    const product = products.get(delivery.product_id);
    if (!item) throw new PayablesError("order", `${delivery.product_id} is not on ${order.po_no}.`);
    if (!product) throw new PayablesError("order", `${item.name} is no longer in the catalogue.`);
    const quantity = Math.round(delivery.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;

    // The pack the order was placed in, so "12" means 12 sacks and not 12 pieces.
    const multiplier = Math.max(1, Math.round(item.base_unit_multiplier ?? 1));
    const packUnits = await db.product_units.where("product_id").equals(product.id).toArray();
    const unit =
      packUnits.find((row) => row.base_unit_multiplier === multiplier) ??
      packUnits.find((row) => row.is_default_sale_unit) ??
      null;

    lines.push({
      product,
      quantity,
      unit,
      unitCost: Math.max(0, Math.round(delivery.unitCost ?? item.unit_cost)),
      lineTotal: Math.max(0, Math.round(delivery.unitCost ?? item.unit_cost)) * quantity,
      batchNumber: delivery.batchNumber ?? null,
      expiryDate: delivery.expiryDate ?? null,
    });
  }

  if (lines.length === 0) throw new PayablesError("invalid", "Every line was zero — nothing arrived.");

  const result = await receiveDelivery({
    ctx,
    supplierId: order.supplier_id,
    lines,
    transportCost: input.transportCost ?? 0,
    transportBasis: input.transportBasis ?? "value",
    invoiceNo: input.invoiceNo ?? null,
    deliveryNoteNo: input.deliveryNoteNo ?? null,
    poId: order.id,
    paid: input.paid ?? false,
    method: input.method,
    paymentReference: input.paymentReference ?? null,
    termsDays: input.termsDays ?? null,
    note: input.note ?? `Delivery against ${order.po_no}`,
  });

  // Fold this delivery into the order's own arithmetic.
  const receivedMap = new Map<string, number>();
  for (const line of lines) {
    receivedMap.set(line.product.id, (receivedMap.get(line.product.id) ?? 0) + Math.round(line.quantity));
  }
  const items = order.items.map((item) => ({
    ...item,
    quantity_received: (item.quantity_received ?? 0) + (receivedMap.get(item.product_id) ?? 0),
  }));
  const fullyDelivered = items.every((item) => (item.quantity_received ?? 0) >= item.quantity);
  const anyDelivered = items.some((item) => (item.quantity_received ?? 0) > 0);
  const status: PurchaseOrderStatus = fullyDelivered
    ? "received"
    : anyDelivered
      ? "partially_received"
      : order.status;

  const at = nowIso();
  const updated: PurchaseOrder = {
    ...order,
    items,
    status,
    received_at: fullyDelivered ? at : order.received_at,
    updated_at: at,
  };

  await db.transaction("rw", [db.purchase_orders, db.audit_logs, db.outbox], async () => {
    await db.purchase_orders.put(updated);
    await db.audit_logs.put(
      audit({
        ctx,
        action: "update",
        table: "purchase_orders",
        recordId: order.id,
        label: `${order.po_no} · delivery ${result.receiptNo} · ${status.replace("_", " ")}`,
        before: { status: order.status },
        after: { status, items: items.map((item) => ({ product_id: item.product_id, received: item.quantity_received })) },
      }),
    );
    await db.outbox.add(outbox(ctx.business_id, "purchase_orders", updated.id, updated));
  });

  const deliveredPackages = items.reduce((sum, item) => sum + (item.quantity_received ?? 0), 0);
  const orderedPackages = items.reduce((sum, item) => sum + item.quantity, 0);

  return {
    result,
    order: updated,
    delivered: deliveredPackages,
    outstanding: Math.max(0, orderedPackages - deliveredPackages),
  };
}

/* --------------------------------------------------------------- read models */

/** Invoices still owed, soonest due first — the payable list a shop works from. */
export async function openInvoices(branchId: string): Promise<SupplierInvoice[]> {
  const db = getDb();
  const rows = await db.supplier_invoices.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => row.status === "open" || row.status === "part_paid")
    .sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999") || a.received_at.localeCompare(b.received_at));
}

/** Everything the shop owes, all branches — the number the owner asks for. */
export async function totalOwed(businessId: string): Promise<number> {
  const db = getDb();
  const rows = await db.supplier_invoices.where("business_id").equals(businessId).toArray();
  return rows.reduce((sum, row) => sum + Math.max(0, row.total - row.amount_paid), 0);
}

/** Receipt of one delivery, as the intake sheet reprints it. */
export function describeDelivery(result: ReceiveDeliveryResult): string {
  return `${result.receiptNo} · ${result.itemsReceived} received · UGX ${result.total.toLocaleString("en-UG")}${
    result.transportCost > 0 ? ` (transport ${result.transportCost.toLocaleString("en-UG")})` : ""
  }`;
}
