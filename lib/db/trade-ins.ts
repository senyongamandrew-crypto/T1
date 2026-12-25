/**
 * Trade-ins — the write path.
 *
 * A trade-in is three things written in one act:
 *
 *   1. **A ticket** the customer can be shown: what the device is, what was wrong
 *      with it, what it is worth, and who approved that number.
 *   2. **A stock row** — the device enters inventory at its appraised value, so
 *      the margin on reselling it is arithmetic rather than a hopeful memory.
 *   3. **A credit** — the appraised value is a tender on the next sale, not a
 *      discount: the customer hands over an asset and the shop owes its value.
 *
 * Accepting is an Owner/Manager act (a PIN), because it is the moment the shop
 * buys a used phone from a walk-in: the price and the device must both be
 * signed for.
 */
import { getDb } from "@/lib/db";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { Approval } from "@/lib/db/staff";
import type { UserRole } from "@/lib/domain";
import type {
  Product,
  ProductSellingUnit,
  StockLevel,
  StockMovement,
  TradeInFault,
  TradeInGrade,
  TradeInTicket,
} from "@/types/domain";
import { normaliseSerial } from "@/lib/warranty/policy";
import {
  TRADE_IN_LIMITS,
  acceptanceProblem,
  appraise,
  creditForBill,
  defaultChecklist,
  intakeName,
  intakeSku,
  nextTicketNo,
  type Appraisal,
} from "@/lib/trade-in/valuation";

const nowIso = () => new Date().toISOString();

export type TradeInCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class TradeInError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "duplicate" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "TradeInError";
  }
}

export type TradeInDraft = {
  device_model: string;
  imei: string;
  storage?: string | null;
  battery_health_pct?: number | null;
  cosmetic_grade: TradeInGrade;
  /** Only the ticked faults; the sheet's unticked lines are not stored. */
  faults: TradeInFault[];
  base_value_ugx: number;
  customer_name: string;
  customer_phone: string;
  customer_id?: string | null;
  note?: string | null;
};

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

const auditRow = (args: {
  ctx: TradeInCtx;
  action: "insert" | "update" | "approval" | "stock_adjustment";
  recordId: string;
  label: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string;
  approval?: Approval | null;
}) => ({
  id: newId("aud"),
  business_id: args.ctx.business_id,
  branch_id: args.ctx.branch_id,
  actor_id: args.ctx.staff.id,
  actor_name: args.ctx.staff.full_name,
  actor_role: args.ctx.role,
  action: args.action,
  table_name: "trade_ins",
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
  sync_status: "pending" as const,
});

/** The appraisal a draft produces, with the same numbers the ticket will store. */
export function appraiseDraft(draft: TradeInDraft): Appraisal {
  return appraise({
    baseValueUgx: draft.base_value_ugx,
    grade: draft.cosmetic_grade,
    batteryHealthPct: draft.battery_health_pct ?? null,
    faults: draft.faults,
  });
}

/** Validate a draft before anything is written; throws the sentence the counter shows. */
export function validateDraft(draft: TradeInDraft): Appraisal {
  const appraisal = appraiseDraft(draft);
  const problem = acceptanceProblem({
    deviceModel: draft.device_model,
    imei: draft.imei,
    baseValueUgx: draft.base_value_ugx,
    appraisedValueUgx: appraisal.appraisedValueUgx,
    customerName: draft.customer_name,
    customerPhone: draft.customer_phone,
  });
  if (problem) throw new TradeInError("invalid", problem);
  if (draft.faults.length > TRADE_IN_LIMITS.maxFaults) {
    throw new TradeInError("invalid", "That is more faults than a phone has.");
  }
  return appraisal;
}

/** One device, one open ticket: the same IMEI cannot be quoted twice. */
async function assertImeiFree(businessId: string, imei: string, exceptId?: string): Promise<void> {
  const rows = await getDb().trade_ins.where("[business_id+imei]").equals([businessId, imei]).toArray();
  const open = rows.find(
    (row) => row.deleted_at === null && row.id !== exceptId && row.status !== "REJECTED",
  );
  if (open) {
    throw new TradeInError(
      "duplicate",
      `That device is already on ticket ${open.ticket_no} (${open.status.toLowerCase()}).`,
    );
  }
}

/**
 * Save a quote.
 *
 * Nothing moves yet — no stock, no money — because a customer is allowed to walk
 * out and think about it. The ticket exists so the price the next cashier quotes
 * is the price this one quoted.
 */
export async function saveQuote(args: { ctx: TradeInCtx; draft: TradeInDraft }): Promise<TradeInTicket> {
  assertCanWrite("sale");
  const { ctx, draft } = args;
  if (!can(ctx.role, "sale.create")) {
    throw new TradeInError("permission", "You cannot quote a trade-in from this till.");
  }
  const appraisal = validateDraft(draft);
  const db = getDb();
  const imei = normaliseSerial(draft.imei);
  await assertImeiFree(ctx.business_id, imei);

  const branchRows = await db.trade_ins.where("branch_id").equals(ctx.branch_id).toArray();
  const at = nowIso();
  const ticket: TradeInTicket = {
    id: newId("tin"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    ticket_no: nextTicketNo(branchRows),
    customer_id: draft.customer_id ?? null,
    customer_name: draft.customer_name.trim(),
    customer_phone: (draft.customer_phone ?? "").replace(/[^\d]/g, ""),
    device_model: draft.device_model.trim(),
    imei,
    storage: draft.storage?.trim() || null,
    battery_health_pct:
      draft.battery_health_pct === null || draft.battery_health_pct === undefined
        ? null
        : Math.max(0, Math.min(100, Math.round(draft.battery_health_pct))),
    cosmetic_grade: draft.cosmetic_grade,
    fault_checklist: draft.faults.map((fault) => ({
      defect: fault.defect,
      deduction_ugx: Math.max(0, Math.round(fault.deduction_ugx)),
    })),
    base_value_ugx: appraisal.baseValueUgx,
    appraised_value_ugx: appraisal.appraisedValueUgx,
    approved_by: null,
    approved_by_name: null,
    linked_sale_id: null,
    intake_product_id: null,
    status: "QUOTED",
    note: draft.note?.trim() || null,
    resolved_at: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const audit = auditRow({
    ctx,
    action: "insert",
    recordId: ticket.id,
    label: `Trade-in quoted · ${ticket.ticket_no} · ${ticket.device_model} · ${ticket.appraised_value_ugx} UGX`,
    before: null,
    after: {
      grade: ticket.cosmetic_grade,
      appraised: ticket.appraised_value_ugx,
      base: ticket.base_value_ugx,
    },
    reason: "Trade-in quote",
  });

  await db.transaction("rw", [db.trade_ins, db.audit_logs, db.outbox], async () => {
    await db.trade_ins.put(ticket);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(ctx.business_id, "trade_ins", ticket.id, ticket),
      outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });
  return ticket;
}

async function assertManager(approval: Approval | null | undefined): Promise<Approval> {
  if (!approval || !approval.approved_by) {
    throw new TradeInError("permission", "Accepting a device needs an Owner or Manager PIN.");
  }
  const person = await getDb().users_roles.get(approval.approved_by);
  if (!person || !person.is_active) {
    throw new TradeInError("permission", "The approving manager is not on this shop's team.");
  }
  if (person.role !== "owner" && person.role !== "manager") {
    throw new TradeInError("permission", "Only an Owner or Manager can accept a trade-in.");
  }
  return approval;
}

/** The inventory row a device becomes, plus the level and the movement that put it there. */
export function buildIntake(args: {
  ctx: TradeInCtx;
  ticket: TradeInTicket;
  at: string;
}): {
  product: Product;
  unit: ProductSellingUnit;
  level: StockLevel;
  movement: StockMovement;
} {
  const { ctx, ticket, at } = args;
  const appraisal = appraise({
    baseValueUgx: ticket.base_value_ugx,
    grade: ticket.cosmetic_grade,
    batteryHealthPct: ticket.battery_health_pct,
    faults: ticket.fault_checklist,
  });
  const gradeKey = ticket.cosmetic_grade.toLowerCase();
  const productId = newId("prd");
  const cost = ticket.appraised_value_ugx;
  // A used phone is priced to leave a real margin over what it cost the shop.
  const sell = Math.max(cost, appraisal.suggestedResaleUgx);

  const product: Product = {
    id: productId,
    business_id: ctx.business_id,
    sku: intakeSku(ticket.ticket_no, ticket.imei),
    barcode: null,
    name: intakeName({
      grade: ticket.cosmetic_grade,
      deviceModel: ticket.device_model,
      storage: ticket.storage,
    }),
    name_lg: null,
    category_id: null,
    supplier_id: null,
    unit: "pcs",
    base_unit: "pcs",
    cost_price: cost,
    sell_price: sell,
    wholesale_price: null,
    tax_rate: 18,
    vat_class: "standard",
    track_stock: true,
    reorder_level: 0,
    expiry_tracked: false,
    emoji: "📱",
    is_active: true,
    condition: gradeKey === "a" ? "used_a" : gradeKey === "b" ? "used_b" : "used_c",
    warranty_policy_id: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const unit: ProductSellingUnit = {
    id: newId("pu"),
    business_id: ctx.business_id,
    branch_id: null,
    product_id: productId,
    unit_name: "Piece",
    unit_name_lg: null,
    base_unit_multiplier: 1,
    retail_price: sell,
    wholesale_price: null,
    wholesale_min_qty: null,
    barcode: null,
    is_default_sale_unit: true,
    sort_order: 1,
    is_active: true,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const level: StockLevel = {
    id: `sl_${ctx.branch_id}_${productId}`,
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: productId,
    quantity: 1,
    reorder_level: 0,
    avg_cost: cost,
    avg_cost_per_base_unit: cost,
    updated_at: at,
    sync_status: "pending",
  };

  const movement: StockMovement = {
    id: newId("mv"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: productId,
    movement_type: "return_in",
    quantity: 1,
    unit_cost: cost,
    batch_id: null,
    quantity_after: 1,
    reference_type: "return",
    reference_id: ticket.id,
    reason: `Trade-in ${ticket.ticket_no} · IMEI ${ticket.imei}`,
    note: `Grade ${ticket.cosmetic_grade} · cost = appraised value`,
    created_by: ctx.staff.id,
    created_by_name: ctx.staff.full_name,
    occurred_at: at,
    device_id: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  return { product, unit, level, movement };
}

/**
 * Accept the device.
 *
 * This is the moment the shop takes the phone: the ticket is signed, the device
 * becomes stock at its appraised cost, and the credit is available to spend on
 * the next sale. One transaction, because a ticket with no stock row is a phone
 * in a drawer that nobody can sell and nobody can count.
 */
export async function acceptTradeIn(args: {
  ctx: TradeInCtx;
  ticket: TradeInTicket | { ticket_no: string };
  approval: Approval;
}): Promise<{ ticket: TradeInTicket; product: Product }> {
  assertCanWrite("stock");
  const { ctx } = args;
  // The cashier may run the flow; the *manager's PIN* is the permission that
  // matters here. Requiring stock.adjust of the requester would lock the till
  // out of the one action the trade-in feature exists for.
  if (!can(ctx.role, "sale.create") && !can(ctx.role, "stock.adjust")) {
    throw new TradeInError("permission", "You cannot take a device into stock.");
  }
  const db = getDb();
  const ticket =
    typeof (args.ticket as TradeInTicket).id === "string"
      ? ((await db.trade_ins.get((args.ticket as TradeInTicket).id)) ?? null)
      : await db.trade_ins.where("ticket_no").equals(args.ticket.ticket_no).first();
  if (!ticket || ticket.deleted_at !== null) throw new TradeInError("missing", "That trade-in ticket is gone.");
  if (ticket.status !== "QUOTED") {
    throw new TradeInError("conflict", `${ticket.ticket_no} is already ${ticket.status.toLowerCase()}.`);
  }
  const approval = await assertManager(args.approval);
  const at = nowIso();
  const intake = buildIntake({ ctx, ticket, at });

  const accepted: TradeInTicket = {
    ...ticket,
    status: "ACCEPTED",
    approved_by: approval.approved_by,
    approved_by_name: approval.approved_by_name,
    intake_product_id: intake.product.id,
    resolved_at: at,
    updated_at: at,
    version: ticket.version + 1,
    sync_status: "pending",
  };

  const audit = auditRow({
    ctx,
    action: "approval",
    recordId: ticket.id,
    label: `Trade-in accepted · ${ticket.ticket_no} · ${ticket.device_model} · ${ticket.appraised_value_ugx} UGX`,
    before: { status: ticket.status },
    after: {
      status: "ACCEPTED",
      intake_product_id: intake.product.id,
      appraised: ticket.appraised_value_ugx,
    },
    reason: `Grade ${ticket.cosmetic_grade} appraisal accepted`,
    approval,
  });

  await db.transaction(
    "rw",
    [db.trade_ins, db.products, db.product_units, db.stock_levels, db.stock_movements, db.audit_logs, db.outbox],
    async () => {
      await db.trade_ins.put(accepted);
      await db.products.put(intake.product);
      await db.product_units.put(intake.unit);
      await db.stock_levels.put(intake.level);
      await db.stock_movements.put(intake.movement);
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        outboxRow(ctx.business_id, "trade_ins", accepted.id, accepted),
        outboxRow(ctx.business_id, "products", intake.product.id, intake.product),
        outboxRow(ctx.business_id, "product_units", intake.unit.id, intake.unit),
        outboxRow(ctx.business_id, "stock_levels", intake.level.id, intake.level),
        outboxRow(ctx.business_id, "stock_movements", intake.movement.id, intake.movement),
        outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
      ]);
    },
  );

  return { ticket: accepted, product: intake.product };
}

/** Refuse a device, with a sentence the customer can be told. */
export async function rejectTradeIn(args: {
  ctx: TradeInCtx;
  ticket: TradeInTicket;
  reason: string;
}): Promise<TradeInTicket> {
  assertCanWrite("sale");
  if (!can(args.ctx.role, "sale.create")) {
    throw new TradeInError("permission", "You cannot reject a trade-in from this till.");
  }
  if (args.ticket.status !== "QUOTED") {
    throw new TradeInError("conflict", `${args.ticket.ticket_no} is already ${args.ticket.status.toLowerCase()}.`);
  }
  const reason = args.reason.trim();
  if (reason.length < 5) throw new TradeInError("invalid", "Write why the device was refused.");
  const at = nowIso();
  const rejected: TradeInTicket = {
    ...args.ticket,
    status: "REJECTED",
    note: reason,
    resolved_at: at,
    updated_at: at,
    version: args.ticket.version + 1,
    sync_status: "pending",
  };
  const audit = auditRow({
    ctx: args.ctx,
    action: "update",
    recordId: rejected.id,
    label: `Trade-in rejected · ${rejected.ticket_no} · ${reason}`,
    before: { status: args.ticket.status },
    after: { status: "REJECTED" },
    reason,
  });
  const db = getDb();
  await db.transaction("rw", [db.trade_ins, db.audit_logs, db.outbox], async () => {
    await db.trade_ins.put(rejected);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(args.ctx.business_id, "trade_ins", rejected.id, rejected),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });
  return rejected;
}

/* -------------------------------------------------------------------------- */
/* At the till                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The ticket a tender is paying with.
 *
 * Read by `completeSale` before any money is written: the ticket must exist, be
 * ACCEPTED, be untouched by another bill, and be worth exactly the amount the
 * cashier typed. A trade-in credit is not a discount to be rounded — it is the
 * price of a phone the shop already took.
 */
export async function tradeInForTender(args: {
  businessId: string;
  branchId: string;
  ticketNo: string;
  amountUgx: number;
}): Promise<TradeInTicket> {
  const ticketNo = args.ticketNo.trim().toUpperCase();
  if (!ticketNo) throw new TradeInError("invalid", "A trade-in credit needs its ticket number.");
  const ticket = await getDb().trade_ins.where("ticket_no").equals(ticketNo).first();
  if (!ticket || ticket.deleted_at !== null || ticket.business_id !== args.businessId) {
    throw new TradeInError("missing", `Ticket ${ticketNo} is not on this shop's books.`);
  }
  if (ticket.branch_id !== args.branchId) {
    throw new TradeInError("conflict", `${ticketNo} was taken in at another branch.`);
  }
  if (ticket.status === "RESTOCKED" || ticket.linked_sale_id) {
    throw new TradeInError("conflict", `${ticketNo} has already paid for a sale.`);
  }
  if (ticket.status !== "ACCEPTED") {
    throw new TradeInError("conflict", `${ticketNo} is ${ticket.status.toLowerCase()} — it cannot pay for anything.`);
  }
  if (Math.round(args.amountUgx) !== ticket.appraised_value_ugx) {
    throw new TradeInError(
      "invalid",
      `${ticketNo} is worth ${ticket.appraised_value_ugx} UGX on its ticket, not ${Math.round(args.amountUgx)}.`,
    );
  }
  return ticket;
}

/** The patch a completed sale applies: the credit is spent, the device resold. */
export function restockPatch(ticket: TradeInTicket, saleId: string, at: string): TradeInTicket {
  return {
    ...ticket,
    status: "RESTOCKED",
    linked_sale_id: saleId,
    updated_at: at,
    version: ticket.version + 1,
    sync_status: "pending",
  };
}

/** The patch a void applies: the credit goes back on the ticket, unspent. */
export function releasePatch(ticket: TradeInTicket, at: string): TradeInTicket {
  return {
    ...ticket,
    status: "ACCEPTED",
    linked_sale_id: null,
    updated_at: at,
    version: ticket.version + 1,
    sync_status: "pending",
  };
}

/** What a bill can take, for the checkout preview. */
export function previewCredit(ticket: TradeInTicket | null, billTotalUgx: number) {
  if (!ticket) return null;
  return { ...creditForBill(ticket.appraised_value_ugx, billTotalUgx), ticket };
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                       */
/* -------------------------------------------------------------------------- */

export async function recentTradeIns(branchId: string, limit = 40): Promise<TradeInTicket[]> {
  const rows = await getDb().trade_ins.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit);
}

/** Tickets that carry an unspent credit — the list the till offers. */
export async function openTradeIns(branchId: string): Promise<TradeInTicket[]> {
  const rows = await getDb().trade_ins.where("[branch_id+status]").equals([branchId, "ACCEPTED"]).toArray();
  return rows
    .filter((row) => row.deleted_at === null && !row.linked_sale_id)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function tradeInByImei(businessId: string, imei: string): Promise<TradeInTicket | null> {
  const serial = normaliseSerial(imei);
  if (serial.length < 6) return null;
  const rows = await getDb().trade_ins.where("[business_id+imei]").equals([businessId, serial]).toArray();
  return (
    rows
      .filter((row) => row.deleted_at === null)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
  );
}

/** The blank inspection sheet a cashier starts from. */
export function blankChecklist(baseValueUgx: number): TradeInFault[] {
  return defaultChecklist(baseValueUgx);
}
