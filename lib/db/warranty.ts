/**
 * Warranty registration — the write path.
 *
 * Two rules keep this honest:
 *
 *   · **A record is issued by the sale, not typed afterwards.** `buildWarrantyRecord`
 *     is called inside `completeSale`'s transaction, per serial, so a phone
 *     cannot leave the shop with no promise attached while the receipt says it
 *     has one.
 *   · **A swap writes stock, never just a status.** Replacing a unit takes one
 *     off the shelf (`adjustment`, reason names both IMEIs), parks the defective
 *     unit as its own inventory row in the RMA bin (`return_in`), and carries the
 *     remaining days onto the new serial. A "replaced" badge with no stock
 *     behind it is how a shop loses four phones a month.
 */
import { getDb } from "@/lib/db";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { UserRole } from "@/lib/domain";
import type { Approval } from "@/lib/db/staff";
import type {
  ClaimEntry,
  Customer,
  Product,
  Sale,
  SaleItem,
  ShelfLocation,
  StockLevel,
  StockMovement,
  WarrantyPolicy,
  WarrantyRecord,
  WarrantyResolution,
} from "@/types/domain";
import {
  DEFAULT_WARRANTY_TERMS,
  SUGGESTED_POLICIES,
  WARRANTY_LIMITS,
  claimEntry,
  claimOnlyRecord,
  claimProblem,
  cleanPolicyDraft,
  endDateFor,
  isValidSerial,
  normaliseSerial,
  statusOf,
  swapPlan,
  type ClaimDraft,
} from "@/lib/warranty/policy";

export type WarrantyCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

const nowIso = () => new Date().toISOString();

export class WarrantyError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "duplicate" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "WarrantyError";
  }
}

export type PolicyDraft = {
  name: string;
  duration_days: number;
  coverage_terms: string;
  is_active: boolean;
};

const auditRow = (args: {
  ctx: WarrantyCtx;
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
  table_name: "warranty_records",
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

/* -------------------------------------------------------------------------- */
/* Policies                                                                    */
/* -------------------------------------------------------------------------- */

export async function listPolicies(branchId: string): Promise<WarrantyPolicy[]> {
  const rows = await getDb().warranty_policies.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => a.duration_days - b.duration_days || a.name.localeCompare(b.name));
}

/** The policy a product carries, when it is still live. */
export async function policyFor(productId: string): Promise<WarrantyPolicy | null> {
  const db = getDb();
  const product = await db.products.get(productId);
  const policyId = product?.warranty_policy_id ?? null;
  if (!policyId) return null;
  const policy = await db.warranty_policies.get(policyId);
  return policy && policy.deleted_at === null ? policy : null;
}

export async function savePolicy(args: {
  ctx: WarrantyCtx;
  id?: string | null;
  draft: PolicyDraft;
}): Promise<WarrantyPolicy> {
  assertCanWrite("settings");
  if (!can(args.ctx.role, "settings.manage")) {
    throw new WarrantyError("permission", "Only the owner can change warranty policies.");
  }
  let clean: PolicyDraft;
  try {
    clean = cleanPolicyDraft(args.draft);
  } catch (error) {
    throw new WarrantyError("invalid", (error as Error).message);
  }
  const db = getDb();
  const existing = args.id ? await db.warranty_policies.get(args.id) : undefined;
  if (args.id && !existing) throw new WarrantyError("missing", "That policy no longer exists.");

  const at = nowIso();
  const row: WarrantyPolicy = {
    id: existing?.id ?? newId("wpol"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    name: clean.name,
    duration_days: clean.duration_days,
    coverage_terms: clean.coverage_terms,
    is_active: clean.is_active,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const audit = auditRow({
    ctx: args.ctx,
    action: existing ? "update" : "insert",
    recordId: row.id,
    label: existing ? `Warranty policy changed · ${row.name}` : `Warranty policy added · ${row.name}`,
    before: existing
      ? { name: existing.name, duration_days: existing.duration_days, is_active: existing.is_active }
      : null,
    after: { name: row.name, duration_days: row.duration_days, is_active: row.is_active },
    reason: "Warranty policy",
  });

  await db.transaction("rw", [db.warranty_policies, db.audit_logs, db.outbox], async () => {
    await db.warranty_policies.put(row);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(args.ctx.business_id, "warranty_policies", row.id, row),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });
  return row;
}

/**
 * The three policies an electronics counter needs, in one tap.
 *
 * Kept separate from onboarding so an existing shop that turns the feature on
 * later is not left with an empty select and a form to fill in from memory.
 */
export async function addSuggestedPolicies(ctx: WarrantyCtx): Promise<WarrantyPolicy[]> {
  assertCanWrite("settings");
  if (!can(ctx.role, "settings.manage")) {
    throw new WarrantyError("permission", "Only the owner can change warranty policies.");
  }
  const existing = await listPolicies(ctx.branch_id);
  const missing = SUGGESTED_POLICIES.filter(
    (suggested) => !existing.some((row) => row.name.toLowerCase() === suggested.name.toLowerCase()),
  );
  const created: WarrantyPolicy[] = [];
  for (const suggested of missing) {
    created.push(
      await savePolicy({
        ctx,
        draft: {
          name: suggested.name,
          duration_days: suggested.duration_days,
          coverage_terms: suggested.coverage_terms || DEFAULT_WARRANTY_TERMS,
          is_active: true,
        },
      }),
    );
  }
  return created;
}

/* -------------------------------------------------------------------------- */
/* Issuing                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The record a sale issues for one serial.
 *
 * Pure builder — the till calls it inside its own transaction so the promise and
 * the money are written in one act. The policy is passed in rather than read
 * here, so a single sale with ten phones reads the policy table once.
 */
export function buildWarrantyRecord(args: {
  ctx: WarrantyCtx;
  policy: WarrantyPolicy;
  sale: Pick<Sale, "id" | "receipt_no" | "sale_at" | "customer_id" | "customer_name">;
  product: Pick<Product, "id" | "name">;
  serial: string;
  customer: Pick<Customer, "id" | "name" | "phone"> | null;
  at: string;
}): WarrantyRecord {
  const serial = normaliseSerial(args.serial);
  if (!isValidSerial(serial)) {
    throw new WarrantyError("invalid", `"${args.serial}" is not a serial number.`);
  }
  return {
    id: newId("wre"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    serial_imei: serial,
    product_id: args.product.id,
    product_name: args.product.name,
    sale_id: args.sale.id,
    receipt_no: args.sale.receipt_no,
    customer_id: args.customer?.id ?? args.sale.customer_id ?? null,
    customer_name: args.customer?.name ?? args.sale.customer_name ?? null,
    customer_phone: args.customer?.phone ?? null,
    policy_id: args.policy.id,
    policy_name: args.policy.name,
    start_date: args.sale.sale_at,
    end_date: endDateFor(args.sale.sale_at, args.policy.duration_days),
    status: "ACTIVE",
    claim_history: [],
    replaced_by_imei: null,
    replacement_of_imei: null,
    defective_product_id: null,
    voided_at: null,
    sync_status: "pending",
    version: 1,
    created_at: args.at,
    updated_at: args.at,
    deleted_at: null,
    last_device_id: null,
  };
}

/**
 * The records one sale must write, and the reason it cannot.
 *
 * Called by the till after pricing: for every line whose product carries a
 * policy, exactly one serial per package sold, no serial twice in the same bill,
 * and never a serial another warranty already holds.
 */
export async function warrantyPlanForSale(args: {
  ctx: WarrantyCtx;
  lines: {
    product: Pick<Product, "id" | "name" | "warranty_policy_id">;
    quantity: number;
    serials: string[];
  }[];
  sale: Pick<Sale, "id" | "receipt_no" | "sale_at" | "customer_id" | "customer_name">;
  customer: Pick<Customer, "id" | "name" | "phone"> | null;
  at: string;
}): Promise<{ records: WarrantyRecord[]; policies: Map<string, WarrantyPolicy> }> {
  const db = getDb();
  const records: WarrantyRecord[] = [];
  const policies = new Map<string, WarrantyPolicy>();
  const seen = new Set<string>();

  for (const line of args.lines) {
    const policyId = line.product.warranty_policy_id ?? null;
    if (!policyId) {
      if (line.serials.length > 0) {
        throw new WarrantyError("invalid", `${line.product.name} carries no warranty policy to register.`);
      }
      continue;
    }
    let policy = policies.get(policyId);
    if (!policy) {
      const row = await db.warranty_policies.get(policyId);
      if (!row || row.deleted_at !== null) {
        throw new WarrantyError(
          "missing",
          `${line.product.name} points at a warranty policy that no longer exists.`,
        );
      }
      if (!row.is_active) {
        throw new WarrantyError(
          "invalid",
          `${line.product.name} uses “${row.name}”, which is switched off. Pick a live policy.`,
        );
      }
      policy = row;
      policies.set(policyId, row);
    }
    const serials = line.serials.map(normaliseSerial).filter(Boolean);
    if (serials.length !== Math.max(1, Math.round(line.quantity))) {
      throw new WarrantyError(
        "invalid",
        `${line.product.name} has a ${policy.duration_days}-day warranty — enter one serial per unit sold.`,
      );
    }
    for (const serial of serials) {
      if (!isValidSerial(serial)) {
        throw new WarrantyError("invalid", `"${serial}" is not a serial number.`);
      }
      if (seen.has(serial)) throw new WarrantyError("duplicate", `${serial} is on this bill twice.`);
      seen.add(serial);
      const live = await db.warranty_records
        .where("[business_id+serial_imei]")
        .equals([args.ctx.business_id, serial])
        .first();
      if (live && live.deleted_at === null && live.status !== "VOIDED") {
        throw new WarrantyError(
          "duplicate",
          `${serial} already has a ${live.policy_name} under ${live.receipt_no}.`,
        );
      }
      records.push(
        buildWarrantyRecord({
          ctx: args.ctx,
          policy,
          sale: args.sale,
          product: line.product,
          serial,
          customer: args.customer,
          at: args.at,
        }),
      );
    }
  }
  return { records, policies };
}

/* -------------------------------------------------------------------------- */
/* Lookup                                                                      */
/* -------------------------------------------------------------------------- */

export type WarrantyLookup = {
  record: WarrantyRecord;
  /** Today's status, derived rather than trusted from the row. */
  status: WarrantyRecord["status"];
  daysLeft: number;
};

/** Serial → record. The one lookup the counter actually makes. */
export async function warrantyBySerial(args: {
  businessId: string;
  serial: string;
  now?: string;
}): Promise<WarrantyLookup | null> {
  const db = getDb();
  const serial = normaliseSerial(args.serial);
  if (serial.length < 6) return null;
  const rows = await db.warranty_records
    .where("[business_id+serial_imei]")
    .equals([args.businessId, serial])
    .toArray();
  const record = rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!record) return null;
  const now = args.now ?? nowIso();
  const status = statusOf(record, now);
  const left = Math.max(
    0,
    Math.ceil((new Date(record.end_date).getTime() - new Date(now).getTime()) / 86_400_000),
  );
  return { record: { ...record, status }, status, daysLeft: status === "ACTIVE" ? left : 0 };
}

/** Every warranty this branch issued, newest first — the Operations list. */
export async function recentWarranties(branchId: string, limit = 50): Promise<WarrantyLookup[]> {
  const rows = await getDb().warranty_records.where("branch_id").equals(branchId).toArray();
  const now = nowIso();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => b.start_date.localeCompare(a.start_date))
    .slice(0, limit)
    .map((record) => {
      const status = statusOf(record, now);
      const left = Math.max(
        0,
        Math.ceil((new Date(record.end_date).getTime() - new Date(now).getTime()) / 86_400_000),
      );
      return { record: { ...record, status }, status, daysLeft: status === "ACTIVE" ? left : 0 };
    });
}

/* -------------------------------------------------------------------------- */
/* Claims                                                                      */
/* -------------------------------------------------------------------------- */

export type ClaimInput = {
  ctx: WarrantyCtx;
  record: WarrantyRecord;
  draft: ClaimDraft;
  approval?: Approval | null;
  now?: string;
};

export type ClaimResult = {
  record: WarrantyRecord;
  /** The new record, when the unit was replaced. */
  replacement: WarrantyRecord | null;
  /** The defective unit that went into the RMA bin, when the unit was replaced. */
  defectiveProduct: Product | null;
};

async function assertManager(approval: Approval | null | undefined): Promise<Approval> {
  if (!approval || !approval.approved_by) {
    throw new WarrantyError("permission", "A replacement needs an Owner or Manager PIN.");
  }
  const person = await getDb().users_roles.get(approval.approved_by);
  if (!person || !person.is_active) {
    throw new WarrantyError("permission", "The approving manager is not on this shop's team.");
  }
  if (person.role !== "owner" && person.role !== "manager") {
    throw new WarrantyError("permission", "Only an Owner or Manager can approve a replacement.");
  }
  return approval;
}

/**
 * Log a claim against one serial.
 *
 * REPAIRED and REJECTED only append to `claim_history`. REPLACED is a stock
 * movement, a new promise and a defective unit in one transaction — the manager
 * prepping the replacement walks to the shelf, so the shelf must go down.
 */
export async function logClaim(input: ClaimInput): Promise<ClaimResult> {
  assertCanWrite("stock");
  const { ctx, record } = input;
  if (!can(ctx.role, "sale.create")) {
    throw new WarrantyError("permission", "You cannot log a warranty claim from this till.");
  }
  const now = input.now ?? nowIso();
  const problem = claimProblem(input.draft, record, now);
  if (problem) throw new WarrantyError("invalid", problem);

  const approval = input.draft.resolution === "REPLACED" ? await assertManager(input.approval) : null;
  const entry: ClaimEntry = claimEntry({
    id: newId("wcl"),
    date: now,
    draft: input.draft,
    staffId: ctx.staff.id,
    staffName: ctx.staff.full_name,
    approvedByName: approval?.approved_by_name ?? null,
  });

  if (input.draft.resolution !== "REPLACED") {
    const updated = claimOnlyRecord(record, entry, now);
    const audit = auditRow({
      ctx,
      action: "update",
      recordId: record.id,
      label: `Warranty ${entry.resolution} · ${record.serial_imei} · ${entry.issue_reported}`,
      before: { status: record.status, claims: record.claim_history.length },
      after: { status: updated.status, claims: updated.claim_history.length },
      reason: entry.issue_reported,
    });
    await getDb().transaction("rw", [getDb().warranty_records, getDb().audit_logs, getDb().outbox], async () => {
      await getDb().warranty_records.put(updated);
      await getDb().audit_logs.put(audit);
      await getDb().outbox.bulkAdd([
        outboxRow(ctx.business_id, "warranty_records", updated.id, updated),
        outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
      ]);
    });
    return { record: updated, replacement: null, defectiveProduct: null };
  }

  // ---- the swap
  const db = getDb();
  const level = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([ctx.branch_id, record.product_id])
    .first();
  const quantityAfter = (level?.quantity ?? 0) - 1;
  if (quantityAfter < 0) {
    throw new WarrantyError(
      "conflict",
      `${record.product_name} is out of stock — receive the replacement before swapping.`,
    );
  }

  const plan = swapPlan({
    record,
    replacementImei: entry.replacement_imei!,
    entry,
    newRecordId: newId("wre"),
    nowIso: now,
  });

  // The phone handed over came from the shelf; the one coming back is stock.
  const outMovement: StockMovement = {
    id: newId("mv"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: record.product_id,
    movement_type: "adjustment",
    quantity: -1,
    unit_cost: level?.avg_cost_per_base_unit ?? 0,
    batch_id: null,
    quantity_after: quantityAfter,
    reference_type: "manual",
    reference_id: plan.newRecord.id,
    reason: `Warranty replacement ${record.serial_imei} → ${entry.replacement_imei}`,
    note: `Claim ${entry.id}`,
    created_by: ctx.staff.id,
    created_by_name: ctx.staff.full_name,
    occurred_at: now,
    device_id: null,
    sync_status: "pending",
    version: 1,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    last_device_id: null,
  };

  // The defective unit is a real row: an inactive-to-the-till item parked in the
  // RMA bin, at zero cost (the shop paid nothing for it now), so the shelf and
  // the money both stay true.
  const rmaBin = await db.shelf_locations
    .where("[business_id+bin_code]")
    .equals([ctx.business_id, "RMA"])
    .first();
  const defective: Product = {
    id: newId("prd"),
    business_id: ctx.business_id,
    sku: `RMA-${record.serial_imei.slice(-6)}`,
    barcode: null,
    name: `RMA · ${record.product_name} · ${record.serial_imei}`.slice(0, 80),
    name_lg: null,
    category_id: null,
    supplier_id: null,
    unit: "pcs",
    base_unit: "pcs",
    cost_price: 0,
    sell_price: 0,
    wholesale_price: null,
    tax_rate: 0,
    vat_class: "standard",
    track_stock: true,
    reorder_level: 0,
    expiry_tracked: false,
    emoji: "🔧",
    is_active: false,
    condition: "defective",
    shelf_location_id: rmaBin && rmaBin.deleted_at === null ? rmaBin.id : null,
    sync_status: "pending",
    version: 1,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    last_device_id: null,
  };
  const defectiveUnit = {
    id: newId("pu"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: defective.id,
    barcode: null,
    unit_name: "Piece",
    unit_name_lg: null,
    base_unit_multiplier: 1,
    retail_price: 0,
    wholesale_price: null,
    wholesale_min_qty: null,
    is_default_sale_unit: true,
    sort_order: 1,
    is_active: false,
    sync_status: "pending" as const,
    version: 1,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    last_device_id: null,
  };
  const defectiveLevel: StockLevel = {
    id: `sl_${ctx.branch_id}_${defective.id}`,
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: defective.id,
    quantity: 1,
    reorder_level: 0,
    avg_cost: 0,
    avg_cost_per_base_unit: 0,
    updated_at: now,
    sync_status: "pending",
  };
  const inMovement: StockMovement = {
    ...outMovement,
    id: newId("mv"),
    product_id: defective.id,
    movement_type: "return_in",
    quantity: 1,
    unit_cost: 0,
    quantity_after: 1,
    reference_type: "return",
    reason: `Defective unit ${record.serial_imei} from warranty claim`,
    note: `Warranty claim · parked in RMA`,
  };

  const newRecord: WarrantyRecord = { ...plan.newRecord, defective_product_id: defective.id };
  const oldRecord: WarrantyRecord = { ...plan.oldRecord, defective_product_id: defective.id };

  const audit = auditRow({
    ctx,
    action: "stock_adjustment",
    recordId: record.id,
    label: `Warranty replaced · ${record.serial_imei} → ${newRecord.serial_imei}`,
    before: { serial: record.serial_imei, status: record.status },
    after: { serial: newRecord.serial_imei, end_date: newRecord.end_date, defective: defective.id },
    reason: entry.issue_reported,
    approval,
  });

  await db.transaction(
    "rw",
    [
      db.warranty_records,
      db.products,
      db.product_units,
      db.stock_levels,
      db.stock_movements,
      db.audit_logs,
      db.outbox,
    ],
    async () => {
      await db.warranty_records.bulkPut([oldRecord, newRecord]);
      await db.products.put(defective);
      await db.product_units.put(defectiveUnit);
      await db.stock_levels.put(defectiveLevel);
      if (level) {
        await db.stock_levels.update(level.id, { quantity: quantityAfter, updated_at: now });
      }
      await db.stock_movements.bulkPut([outMovement, inMovement]);
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        outboxRow(ctx.business_id, "warranty_records", oldRecord.id, oldRecord),
        outboxRow(ctx.business_id, "warranty_records", newRecord.id, newRecord),
        outboxRow(ctx.business_id, "products", defective.id, defective),
        outboxRow(ctx.business_id, "product_units", defectiveUnit.id, defectiveUnit),
        outboxRow(ctx.business_id, "stock_levels", defectiveLevel.id, defectiveLevel),
        outboxRow(ctx.business_id, "stock_movements", outMovement.id, outMovement),
        outboxRow(ctx.business_id, "stock_movements", inMovement.id, inMovement),
        outboxRow(ctx.business_id, "audit_logs", audit.id, audit),
      ]);
    },
  );

  return {
    record: oldRecord,
    replacement: newRecord,
    defectiveProduct: defective,
  };
}

/**
 * A voided sale takes its promises with it.
 *
 * Called from `voidSale` inside its transaction: every record the sale issued is
 * `VOIDED`, so a returned phone cannot come back in March claiming a warranty
 * that was cancelled in January.
 */
export function voidWarrantyRecords(records: WarrantyRecord[], at: string): WarrantyRecord[] {
  return records.map((record) => ({
    ...record,
    status: "VOIDED",
    voided_at: at,
    updated_at: at,
    version: record.version + 1,
    sync_status: "pending",
  }));
}

/** Counts the Operations tab shows. */
export async function warrantyStats(branchId: string): Promise<{
  active: number;
  expiring: number;
  expired: number;
  claimed: number;
  policies: number;
}> {
  const db = getDb();
  const [records, policies] = await Promise.all([
    db.warranty_records.where("branch_id").equals(branchId).toArray(),
    listPolicies(branchId),
  ]);
  const now = nowIso();
  const live = records.filter((row) => row.deleted_at === null);
  const soon = new Date(new Date(now).getTime() + 30 * 86_400_000).toISOString();
  return {
    active: live.filter((row) => statusOf(row, now) === "ACTIVE").length,
    expiring: live.filter(
      (row) => statusOf(row, now) === "ACTIVE" && row.end_date <= soon,
    ).length,
    expired: live.filter((row) => statusOf(row, now) === "EXPIRED").length,
    claimed: live.filter((row) => row.status === "CLAIMED").length,
    policies: policies.filter((row) => row.is_active).length,
  };
}

/** The staff id a claim is stamped with, resolved the same way a sale does. */
export function claimStaff(ctx: WarrantyCtx): { id: string; name: string } {
  return { id: ctx.staff.id, name: ctx.staff.full_name };
}

/** The resolution labels, kept beside the union so a new one cannot be forgotten. */
export const RESOLUTION_TONE: Record<WarrantyResolution, "success" | "brand" | "muted"> = {
  REPAIRED: "success",
  REPLACED: "brand",
  REJECTED: "muted",
};

export const WARRANTY_TERMS_HINT = `Up to ${WARRANTY_LIMITS.maxClaims} claims per warranty.`;
