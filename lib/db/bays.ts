/**
 * Service bays — the board, the plate, and the split.
 *
 * A car wash is a queue of vehicles and a row of bays, and the two things it must
 * never get wrong are the price (which depends on the size of the vehicle, not on
 * who is shouting) and the split (which is somebody's wages). So:
 *
 *   · the price list is a **tariff per service product**, one price per vehicle
 *     size, and a vehicle is booked in by its size — the price is resolved, never
 *     argued;
 *   · a job's split is whole percent and must total **exactly 100** before the job
 *     can close — checked by `commissionProblem` in `lib/bays/pricing.ts`;
 *   · closing writes one `staff_commissions` row per person, with the shilling
 *     amount frozen, so next month's rules cannot rewrite this month's pay.
 *
 * The bay's colour is derived, never stored: green free, amber occupied, red
 * waiting to pay.
 */
import { getDb } from "@/lib/db";
import { featureOn } from "@/lib/db/features";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { UserRole } from "@/lib/domain";
import type {
  BayJob,
  BayTariff,
  BayType,
  ServiceBay,
  StaffCommission,
  VehicleType,
} from "@/types/domain";
import {
  BAY_LIMITS,
  bayStatusForJob,
  cleanPlate,
  closeProblem,
  jobTotal,
  payouts,
  plateProblem,
  priceFor,
} from "@/lib/bays/pricing";

const nowIso = () => new Date().toISOString();

export type BayCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class BayError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "conflict" | "feature",
    message: string,
  ) {
    super(message);
    this.name = "BayError";
  }
}

const sync = (at: string) => ({
  sync_status: "pending" as const,
  version: 1,
  created_at: at,
  updated_at: at,
  deleted_at: null,
  last_device_id: null,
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

async function assertBaysOn(businessId: string): Promise<void> {
  const business = await getDb().businesses.get(businessId);
  if (!featureOn(business, "service_bays")) {
    throw new BayError("feature", "Service bays are switched off for this shop — turn them on in Settings.");
  }
}

/* --------------------------------------------------------------------- bays */

export async function listBays(branchId: string): Promise<ServiceBay[]> {
  const rows = await getDb().service_bays.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

export async function saveBay(args: {
  ctx: BayCtx;
  bayId?: string | null;
  draft: { name: string; bay_type: BayType; is_active?: boolean; sort_order?: number };
}): Promise<ServiceBay> {
  assertCanWrite("settings");
  await assertBaysOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "product.edit")) throw new BayError("permission", "Only an Owner or Manager can set up bays.");

  const name = args.draft.name.trim();
  if (name.length < 2) throw new BayError("invalid", "Name the bay — “Bay 1”, “Wash A”, “Pit 2”.");
  if (name.length > BAY_LIMITS.maxBayName) throw new BayError("invalid", "That bay name is too long for the board.");

  const siblings = await listBays(ctx.branch_id);
  const clash = siblings.find(
    (row) => row.id !== args.bayId && row.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (clash) throw new BayError("conflict", `This branch already has a bay called ${clash.name}.`);

  const existing = args.bayId ? siblings.find((row) => row.id === args.bayId) ?? null : null;
  if (args.bayId && !existing) throw new BayError("missing", "That bay is not on this branch.");

  const at = nowIso();
  const bay: ServiceBay = {
    id: existing?.id ?? newId("bay"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    name,
    bay_type: args.draft.bay_type,
    status: existing?.status ?? "FREE",
    active_ticket_id: existing?.active_ticket_id ?? null,
    assigned_staff_ids: existing?.assigned_staff_ids ?? [],
    sort_order: args.draft.sort_order ?? existing?.sort_order ?? siblings.length,
    is_active: args.draft.is_active ?? existing?.is_active ?? true,
    ...sync(at),
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
  };

  await ctx_persistBay(ctx, bay, existing);
  return bay;
}

async function ctx_persistBay(ctx: BayCtx, bay: ServiceBay, existing: ServiceBay | null): Promise<void> {
  const db = getDb();
  await db.transaction("rw", [db.service_bays, db.audit_logs, db.outbox], async () => {
    await db.service_bays.put(bay);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "service_bays",
      record_id: bay.id,
      entity_label: `Service bay · ${bay.name}`,
      before: existing ? { name: existing.name, is_active: existing.is_active } : null,
      after: { name: bay.name, bay_type: bay.bay_type, is_active: bay.is_active },
      reason: null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: bay.updated_at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "service_bays", bay.id, bay));
  });
}

/** Retire a bay: its jobs stay, its card leaves the board. */
export async function retireBay(args: { ctx: BayCtx; bayId: string }): Promise<ServiceBay> {
  const bay = await getDb().service_bays.get(args.bayId);
  if (!bay || bay.branch_id !== args.ctx.branch_id) throw new BayError("missing", "That bay is not on this branch.");
  if (bay.status === "OCCUPIED") throw new BayError("conflict", "A vehicle is in that bay — close the job first.");
  return saveBay({
    ctx: args.ctx,
    bayId: bay.id,
    draft: { name: bay.name, bay_type: bay.bay_type, is_active: false },
  });
}

/* ------------------------------------------------------------------ tariffs */

export async function listTariffs(branchId: string): Promise<BayTariff[]> {
  const rows = await getDb().bay_tariffs.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => a.product_name.localeCompare(b.product_name));
}

/** The per-size price list for one service — the screen that ends the argument. */
export async function saveTariff(args: {
  ctx: BayCtx;
  tariffId?: string | null;
  draft: { product_id: string; prices: Record<VehicleType, number>; is_active?: boolean };
}): Promise<BayTariff> {
  assertCanWrite("settings");
  await assertBaysOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "product.price_edit")) throw new BayError("permission", "Only an Owner or Manager can set bay prices.");

  const db = getDb();
  const product = await db.products.get(args.draft.product_id);
  if (!product || product.deleted_at || product.business_id !== ctx.business_id) {
    throw new BayError("missing", "That service is not in this shop's catalogue.");
  }
  const prices = {
    BODA: Math.max(0, Math.round(Number(args.draft.prices.BODA ?? 0))),
    SEDAN: Math.max(0, Math.round(Number(args.draft.prices.SEDAN ?? 0))),
    SUV: Math.max(0, Math.round(Number(args.draft.prices.SUV ?? 0))),
    TRUCK: Math.max(0, Math.round(Number(args.draft.prices.TRUCK ?? 0))),
  } as Record<VehicleType, number>;
  if (Object.values(prices).every((price) => price === 0)) {
    throw new BayError("invalid", "Give at least one vehicle size a price.");
  }

  const siblings = await listTariffs(ctx.branch_id);
  const existing = args.tariffId
    ? siblings.find((row) => row.id === args.tariffId) ?? null
    : siblings.find((row) => row.product_id === product.id) ?? null;
  if (args.tariffId && !existing) throw new BayError("missing", "That price list is not on this branch.");

  const at = nowIso();
  const tariff: BayTariff = {
    id: existing?.id ?? newId("btr"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    product_id: product.id,
    product_name: product.name,
    prices,
    is_active: args.draft.is_active ?? true,
    ...sync(at),
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
  };

  await db.transaction("rw", [db.bay_tariffs, db.audit_logs, db.outbox], async () => {
    await db.bay_tariffs.put(tariff);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "bay_tariffs",
      record_id: tariff.id,
      entity_label: `Bay tariff · ${tariff.product_name}`,
      before: existing ? existing.prices : null,
      after: prices,
      reason: null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "bay_tariffs", tariff.id, tariff));
  });
  return tariff;
}

/* ------------------------------------------------------------------- the board */

export type BayCard = {
  bay: ServiceBay;
  job: BayJob | null;
};

export async function bayBoard(branchId: string): Promise<BayCard[]> {
  const db = getDb();
  const bays = (await listBays(branchId)).filter((bay) => bay.is_active);
  const jobs = await db.bay_jobs.where("branch_id").equals(branchId).toArray();
  const open = jobs
    .filter((job) => !job.deleted_at && job.status !== "PAID")
    .sort((a, b) => b.started_at.localeCompare(a.started_at));
  return bays.map((bay) => ({ bay, job: open.find((job) => job.bay_id === bay.id) ?? null }));
}

export async function listJobs(branchId: string, limit = 40): Promise<BayJob[]> {
  const rows = await getDb().bay_jobs.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))
    .slice(0, limit);
}

/**
 * Book a vehicle into a bay.
 *
 * The services are chosen by the gate and priced **by the vehicle's size** from
 * the tariff list, so the same wash costs what the list says for a boda and what
 * the list says for a truck.
 */
export async function openBayJob(args: {
  ctx: BayCtx;
  bayId: string;
  plate: string;
  vehicleType: VehicleType;
  serviceProductIds: string[];
  bayFeeUgx?: number;
  customerName?: string | null;
  note?: string | null;
}): Promise<BayJob> {
  assertCanWrite("sale");
  await assertBaysOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "sale.create")) throw new BayError("permission", "You cannot book a vehicle in.");

  const problem = plateProblem(args.plate);
  if (problem) throw new BayError("invalid", problem);
  const ids = [...new Set(args.serviceProductIds)].slice(0, BAY_LIMITS.maxServices);
  if (ids.length === 0) throw new BayError("invalid", "Choose at least one service for the vehicle.");

  const db = getDb();
  const bay = await db.service_bays.get(args.bayId);
  if (!bay || bay.deleted_at || bay.branch_id !== ctx.branch_id) throw new BayError("missing", "That bay is not on this branch.");
  if (!bay.is_active) throw new BayError("conflict", `${bay.name} is switched off.`);
  if (bay.status === "OCCUPIED") throw new BayError("conflict", `${bay.name} already has a vehicle in it.`);
  if (bay.status === "CLEANING") throw new BayError("conflict", `${bay.name} is being cleaned — free it first.`);

  const tariffs = await listTariffs(ctx.branch_id);
  const services = ids.map((productId) => {
    const tariff = tariffs.find((row) => row.product_id === productId && row.is_active);
    if (!tariff) throw new BayError("invalid", "That service has no size prices yet — set the tariff first.");
    return {
      product_id: tariff.product_id,
      product_name: tariff.product_name,
      price_ugx: priceFor(tariff, args.vehicleType),
    };
  });
  const bayFee = Math.max(0, Math.round(args.bayFeeUgx ?? 0));
  if (bayFee > BAY_LIMITS.maxBayFeeUgx) throw new BayError("invalid", "That bay fee is not a fee — check the zeros.");

  const at = nowIso();
  const job: BayJob = {
    id: newId("job"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    bay_id: bay.id,
    bay_name: bay.name,
    vehicle_plate: cleanPlate(args.plate),
    vehicle_type: args.vehicleType,
    services,
    started_at: at,
    completed_at: null,
    bay_fee_ugx: bayFee,
    commission_split: [],
    status: "OPEN",
    sale_id: null,
    customer_name: args.customerName?.trim() || null,
    note: args.note?.trim() || null,
    ...sync(at),
  };

  await db.transaction("rw", [db.bay_jobs, db.service_bays, db.audit_logs, db.outbox], async () => {
    await db.bay_jobs.put(job);
    await db.service_bays.put({
      ...bay,
      status: bayStatusForJob(job),
      updated_at: at,
      version: bay.version + 1,
      sync_status: "pending",
    });
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: "insert",
      table_name: "bay_jobs",
      record_id: job.id,
      entity_label: `Bay job · ${job.vehicle_plate} · ${bay.name}`,
      before: null,
      after: { vehicle_type: job.vehicle_type, total_ugx: jobTotal(services, bayFee) },
      reason: null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "bay_jobs", job.id, job));
  });
  return job;
}

/** Set who did the work and in what proportion. The sum is checked at close. */
export async function setJobSplit(args: {
  ctx: BayCtx;
  jobId: string;
  split: { staff_id: string; staff_name: string; pct: number }[];
}): Promise<BayJob> {
  assertCanWrite("sale");
  await assertBaysOn(args.ctx.business_id);
  const db = getDb();
  const job = await db.bay_jobs.get(args.jobId);
  if (!job || job.deleted_at || job.branch_id !== args.ctx.branch_id) throw new BayError("missing", "That job is not on this branch.");
  if (job.status === "PAID") throw new BayError("conflict", "That job is already paid.");
  const split = args.split.slice(0, BAY_LIMITS.maxSplitPeople).map((person) => ({
    staff_id: person.staff_id,
    staff_name: person.staff_name,
    pct: Math.round(Number(person.pct) || 0),
  }));
  const at = nowIso();
  const next: BayJob = { ...job, commission_split: split, updated_at: at, version: job.version + 1, sync_status: "pending" };
  await db.transaction("rw", [db.bay_jobs, db.outbox], async () => {
    await db.bay_jobs.put(next);
    await db.outbox.put(outboxRow(args.ctx.business_id, "bay_jobs", next.id, next));
  });
  return next;
}

/**
 * The work is done: close the job, freeze the split, write the pay.
 *
 * `commission_tracking` gets one row per person at exactly the shilling; the
 * remainder of a percentage that does not divide evenly goes to the last person
 * rather than evaporating.
 */
export async function closeBayJob(args: { ctx: BayCtx; jobId: string }): Promise<{ job: BayJob; commissions: StaffCommission[] }> {
  assertCanWrite("sale");
  await assertBaysOn(args.ctx.business_id);
  const { ctx } = args;
  const db = getDb();
  const job = await db.bay_jobs.get(args.jobId);
  if (!job || job.deleted_at || job.branch_id !== ctx.branch_id) throw new BayError("missing", "That job is not on this branch.");

  const problem = closeProblem({ status: job.status, services: job.services, split: job.commission_split });
  if (problem) throw new BayError("invalid", problem);
  if (!can(ctx.role, "sale.discount")) {
    throw new BayError("permission", "Only a Manager can close a bay job and fix the split.");
  }

  const total = jobTotal(job.services, job.bay_fee_ugx);
  const shares = payouts(job.commission_split, total);
  const at = nowIso();
  const commissions: StaffCommission[] = shares.map((share) => {
    const person = job.commission_split.find((row) => row.staff_id === share.staff_id);
    return {
      id: newId("com"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      staff_id: share.staff_id,
      staff_name: person?.staff_name ?? "Staff",
      source: "bay_job",
      source_id: job.id,
      job_label: `${job.vehicle_plate} · ${job.services.map((s) => s.product_name).join(", ")}`,
      base_ugx: total,
      pct: person?.pct ?? 0,
      amount_ugx: share.amount_ugx,
      status: "pending",
      paid_at: null,
      paid_by: null,
      paid_by_name: null,
      ...sync(at),
    };
  });

  const next: BayJob = {
    ...job,
    status: "READY_TO_PAY",
    completed_at: at,
    updated_at: at,
    version: job.version + 1,
    sync_status: "pending",
  };

  await db.transaction(
    "rw",
    [db.bay_jobs, db.service_bays, db.staff_commissions, db.audit_logs, db.outbox],
    async () => {
      await db.bay_jobs.put(next);
      if (commissions.length) await db.staff_commissions.bulkPut(commissions);
      for (const row of commissions) await db.outbox.put(outboxRow(ctx.business_id, "staff_commissions", row.id, row));
      const bay = await db.service_bays.get(job.bay_id);
      if (bay) {
        await db.service_bays.put({ ...bay, status: "OCCUPIED", updated_at: at, version: bay.version + 1, sync_status: "pending" });
      }
      await db.audit_logs.put({
        id: newId("aud"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor_id: ctx.staff.id,
        actor_name: ctx.staff.full_name,
        actor_role: ctx.role,
        action: "update",
        table_name: "bay_jobs",
        record_id: job.id,
        entity_label: `Bay job closed · ${job.vehicle_plate}`,
        before: { status: job.status },
        after: { status: next.status, total_ugx: total, shares: commissions.length },
        reason: "Job complete — waiting for payment",
        device_id: null,
        session_id: null,
        approved_by: null,
        approved_by_name: null,
        ip: null,
        created_at: at,
        sync_status: "pending",
      });
      await db.outbox.put(outboxRow(ctx.business_id, "bay_jobs", next.id, next));
    },
  );

  return { job: next, commissions };
}

/** The customer has paid: the bay is free again and the commissions stand. */
export async function payBayJob(args: { ctx: BayCtx; jobId: string; saleId?: string | null }): Promise<BayJob> {
  assertCanWrite("sale");
  await assertBaysOn(args.ctx.business_id);
  const db = getDb();
  const job = await db.bay_jobs.get(args.jobId);
  if (!job || job.deleted_at || job.branch_id !== args.ctx.branch_id) throw new BayError("missing", "That job is not on this branch.");
  if (job.status !== "READY_TO_PAY") throw new BayError("conflict", "Close the job before taking payment.");

  const at = nowIso();
  const next: BayJob = {
    ...job,
    status: "PAID",
    sale_id: args.saleId ?? job.sale_id,
    updated_at: at,
    version: job.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", [db.bay_jobs, db.service_bays, db.outbox], async () => {
    await db.bay_jobs.put(next);
    const bay = await db.service_bays.get(job.bay_id);
    if (bay) {
      await db.service_bays.put({
        ...bay,
        status: "FREE",
        updated_at: at,
        version: bay.version + 1,
        sync_status: "pending",
      });
    }
    await db.outbox.put(outboxRow(args.ctx.business_id, "bay_jobs", next.id, next));
  });
  return next;
}

/** Clean a bay between vehicles — the grey card on the board. */
export async function setBayCleaning(args: { ctx: BayCtx; bayId: string; cleaning: boolean }): Promise<ServiceBay> {
  assertCanWrite("sale");
  await assertBaysOn(args.ctx.business_id);
  const db = getDb();
  const bay = await db.service_bays.get(args.bayId);
  if (!bay || bay.deleted_at || bay.branch_id !== args.ctx.branch_id) throw new BayError("missing", "That bay is not on this branch.");
  if (bay.status === "OCCUPIED" && args.cleaning) throw new BayError("conflict", "A vehicle is in that bay.");
  const at = nowIso();
  const next: ServiceBay = {
    ...bay,
    status: args.cleaning ? "CLEANING" : "FREE",
    updated_at: at,
    version: bay.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", [db.service_bays, db.outbox], async () => {
    await db.service_bays.put(next);
    await db.outbox.put(outboxRow(args.ctx.business_id, "service_bays", next.id, next));
  });
  return next;
}

/* -------------------------------------------------------------- commissions */

export async function pendingCommissions(branchId: string): Promise<StaffCommission[]> {
  const rows = await getDb().staff_commissions.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** Mark a person's share paid. A manager's act, recorded with who did it. */
export async function payCommission(args: { ctx: BayCtx; commissionId: string }): Promise<StaffCommission> {
  assertCanWrite("shift");
  await assertBaysOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "shift.close")) throw new BayError("permission", "Only an Owner or Manager can pay a commission.");
  const db = getDb();
  const row = await db.staff_commissions.get(args.commissionId);
  if (!row || row.deleted_at || row.branch_id !== ctx.branch_id) throw new BayError("missing", "That commission is not on this branch.");
  if (row.status === "paid") throw new BayError("conflict", "That share is already paid.");

  const at = nowIso();
  const next: StaffCommission = {
    ...row,
    status: "paid",
    paid_at: at,
    paid_by: ctx.staff.id,
    paid_by_name: ctx.staff.full_name,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", [db.staff_commissions, db.audit_logs, db.outbox], async () => {
    await db.staff_commissions.put(next);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: "update",
      table_name: "staff_commissions",
      record_id: row.id,
      entity_label: `Commission paid · ${row.staff_name}`,
      before: { status: row.status },
      after: { status: "paid", amount_ugx: row.amount_ugx },
      reason: row.job_label,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "staff_commissions", next.id, next));
  });
  return next;
}
