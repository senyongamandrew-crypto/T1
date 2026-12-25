/**
 * Pump meters and the tank — the shift sign-off.
 *
 * An attendant's shift ends with three numbers: the closing meter, the cash in
 * the hand, and (once a day) the dipstick. This file turns them into a row the
 * owner can trust:
 *
 *   · the opening meter is the **previous closing meter**, never re-typed. A
 *     typed opening needs a manager's PIN because it changes yesterday's boundary;
 *   · `litres = closing − opening − testLitresReturned`;
 *   · `expected = litres × the litre price`, `variance = handed in − expected`;
 *   · the tank's `current_litres` comes down by exactly those litres, and the
 *     dipstick is compared to the result — the only independent witness there is.
 *
 * Nothing here blocks a sale or a shift: a variance is a fact to be recorded and
 * looked at, not an error to be thrown at the attendant who is owed their night.
 */
import { getDb } from "@/lib/db";
import { featureOn } from "@/lib/db/features";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { UserRole } from "@/lib/domain";
import type { FuelTank, PumpNozzle, PumpShiftReading } from "@/types/domain";
import type { Approval } from "@/lib/db/staff";
import {
  dipstickVariance,
  expectedCash,
  litresSold,
  meterProblem,
  PUMP_LIMITS,
  readingProblem,
  round3,
  shiftKey,
  tankProblem,
  varianceUgx,
} from "@/lib/pumps/meter";

const nowIso = () => new Date().toISOString();

export type PumpCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class PumpError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "conflict" | "feature",
    message: string,
  ) {
    super(message);
    this.name = "PumpError";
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

async function assertPumpsOn(businessId: string): Promise<void> {
  const business = await getDb().businesses.get(businessId);
  if (!featureOn(business, "pump_meters")) {
    throw new PumpError("feature", "Pump meters are switched off for this shop — turn them on in Settings.");
  }
}

/* -------------------------------------------------------------------- tanks */

export async function listTanks(branchId: string): Promise<FuelTank[]> {
  const rows = await getDb().fuel_tanks.where("branch_id").equals(branchId).toArray();
  return rows.filter((row) => !row.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveTank(args: {
  ctx: PumpCtx;
  tankId?: string | null;
  draft: {
    name: string;
    product_id: string;
    capacity_litres: number;
    current_litres: number;
    low_level_alert_litres: number;
    is_active?: boolean;
  };
}): Promise<FuelTank> {
  assertCanWrite("stock");
  await assertPumpsOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "stock.adjust")) throw new PumpError("permission", "Only an Owner or Manager can set up a tank.");

  const problem = tankProblem({
    capacityLitres: Number(args.draft.capacity_litres),
    currentLitres: Number(args.draft.current_litres),
    lowLevelAlertLitres: Number(args.draft.low_level_alert_litres),
    dipstickLastReading: null,
  });
  if (problem) throw new PumpError("invalid", problem);

  const db = getDb();
  const product = await db.products.get(args.draft.product_id);
  if (!product || product.deleted_at || product.business_id !== ctx.business_id) {
    throw new PumpError("missing", "That fuel is not in this shop's catalogue.");
  }

  const siblings = await listTanks(ctx.branch_id);
  const existing = args.tankId ? siblings.find((row) => row.id === args.tankId) ?? null : null;
  if (args.tankId && !existing) throw new PumpError("missing", "That tank is not on this branch.");

  const at = nowIso();
  const tank: FuelTank = {
    id: existing?.id ?? newId("tnk"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    name: args.draft.name.trim() || product.name,
    product_id: product.id,
    product_name: product.name,
    capacity_litres: round3(args.draft.capacity_litres),
    current_litres: round3(args.draft.current_litres),
    dipstick_last_reading: existing?.dipstick_last_reading ?? null,
    dipstick_at: existing?.dipstick_at ?? null,
    low_level_alert_litres: round3(args.draft.low_level_alert_litres),
    is_active: args.draft.is_active ?? existing?.is_active ?? true,
    ...sync(at),
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
  };

  await db.transaction("rw", [db.fuel_tanks, db.audit_logs, db.outbox], async () => {
    await db.fuel_tanks.put(tank);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "fuel_tanks",
      record_id: tank.id,
      entity_label: `Fuel tank · ${tank.name}`,
      before: existing ? { current_litres: existing.current_litres, capacity_litres: existing.capacity_litres } : null,
      after: { current_litres: tank.current_litres, capacity_litres: tank.capacity_litres },
      reason: null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "fuel_tanks", tank.id, tank));
  });
  return tank;
}

export type DipstickResult = {
  tank: FuelTank;
  /** Stick minus the tank's arithmetic: negative means fuel is missing. */
  variance_litres: number;
};

/**
 * Take the stick reading and put it beside the tank's own number.
 *
 * This does **not** overwrite `current_litres`: the meter's arithmetic stays the
 * tank's book value, and the stick is recorded as the second opinion. A shop that
 * writes the stick over the book loses the one comparison it has.
 */
export async function recordDipstick(args: {
  ctx: PumpCtx;
  tankId: string;
  readingLitres: number;
  note?: string | null;
}): Promise<DipstickResult> {
  assertCanWrite("stock");
  await assertPumpsOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "stock.adjust")) {
    throw new PumpError("permission", "Only an Owner or Manager can record a dipstick reading.");
  }
  const db = getDb();
  const tank = await db.fuel_tanks.get(args.tankId);
  if (!tank || tank.deleted_at || tank.branch_id !== ctx.branch_id) throw new PumpError("missing", "That tank is not on this branch.");
  const problem = tankProblem({
    capacityLitres: tank.capacity_litres,
    currentLitres: tank.current_litres,
    lowLevelAlertLitres: tank.low_level_alert_litres,
    dipstickLastReading: Number(args.readingLitres),
  });
  if (problem) throw new PumpError("invalid", problem);

  const at = nowIso();
  const variance = dipstickVariance(args.readingLitres, tank.current_litres);
  const next: FuelTank = {
    ...tank,
    dipstick_last_reading: round3(args.readingLitres),
    dipstick_at: at,
    updated_at: at,
    version: tank.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", [db.fuel_tanks, db.audit_logs, db.outbox], async () => {
    await db.fuel_tanks.put(next);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: "update",
      table_name: "fuel_tanks",
      record_id: tank.id,
      entity_label: `Dipstick · ${tank.name}`,
      before: { book_litres: tank.current_litres, stick: tank.dipstick_last_reading },
      after: { book_litres: tank.current_litres, stick: next.dipstick_last_reading, variance_litres: variance },
      reason: args.note?.trim() || null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "fuel_tanks", next.id, next));
  });
  return { tank: next, variance_litres: variance };
}

/* ------------------------------------------------------------------ nozzles */

export async function listNozzles(branchId: string): Promise<PumpNozzle[]> {
  const rows = await getDb().pump_nozzles.where("branch_id").equals(branchId).toArray();
  return rows.filter((row) => !row.deleted_at).sort((a, b) => a.nozzle_code.localeCompare(b.nozzle_code));
}

export async function saveNozzle(args: {
  ctx: PumpCtx;
  nozzleId?: string | null;
  draft: { tank_id: string; nozzle_code: string; last_closing_meter?: number; is_active?: boolean };
}): Promise<PumpNozzle> {
  assertCanWrite("stock");
  await assertPumpsOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "stock.adjust")) throw new PumpError("permission", "Only an Owner or Manager can set up a nozzle.");

  const code = args.draft.nozzle_code.trim();
  if (code.length < 1 || code.length > 12) throw new PumpError("invalid", "Give the nozzle the code written on the pump — “N1”.");
  const db = getDb();
  const tank = await db.fuel_tanks.get(args.draft.tank_id);
  if (!tank || tank.deleted_at || tank.branch_id !== ctx.branch_id) throw new PumpError("missing", "That tank is not on this branch.");

  const siblings = await listNozzles(ctx.branch_id);
  const clash = siblings.find((row) => row.id !== args.nozzleId && row.nozzle_code.toLowerCase() === code.toLowerCase());
  if (clash) throw new PumpError("conflict", `This branch already has a nozzle called ${clash.nozzle_code}.`);
  const existing = args.nozzleId ? siblings.find((row) => row.id === args.nozzleId) ?? null : null;
  if (args.nozzleId && !existing) throw new PumpError("missing", "That nozzle is not on this branch.");

  const meter = round3(args.draft.last_closing_meter ?? existing?.last_closing_meter ?? 0);
  if (meter < 0 || meter > PUMP_LIMITS.maxMeter) throw new PumpError("invalid", "That meter reading is not one a pump shows.");

  const at = nowIso();
  const nozzle: PumpNozzle = {
    id: existing?.id ?? newId("noz"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    tank_id: tank.id,
    nozzle_code: code,
    last_closing_meter: meter,
    is_active: args.draft.is_active ?? existing?.is_active ?? true,
    ...sync(at),
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
  };
  await db.transaction("rw", [db.pump_nozzles, db.audit_logs, db.outbox], async () => {
    await db.pump_nozzles.put(nozzle);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "pump_nozzles",
      record_id: nozzle.id,
      entity_label: `Pump nozzle · ${nozzle.nozzle_code}`,
      before: existing ? { meter: existing.last_closing_meter } : null,
      after: { meter: nozzle.last_closing_meter, tank: tank.name },
      reason: null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "pump_nozzles", nozzle.id, nozzle));
  });
  return nozzle;
}

/** The meter a shift opens on: the last signed-off closing reading. */
export async function openingMeterFor(nozzleId: string): Promise<number> {
  const nozzle = await getDb().pump_nozzles.get(nozzleId);
  return round3(nozzle?.last_closing_meter ?? 0);
}

/* ------------------------------------------------------------------ readings */

/** One nozzle's view for the shift screen: the number it must open on. */
export type NozzleView = {
  nozzle: PumpNozzle;
  tank: FuelTank | null;
  opening_meter: number;
  unit_price_ugx: number;
  last_reading: PumpShiftReading | null;
};

export async function nozzleViews(branchId: string): Promise<NozzleView[]> {
  const db = getDb();
  const [nozzles, tanks, readings] = await Promise.all([
    listNozzles(branchId),
    listTanks(branchId),
    db.pump_shift_readings.where("branch_id").equals(branchId).toArray(),
  ]);
  const products = await db.products.bulkGet(tanks.map((tank) => tank.product_id));
  const priceOf = new Map(products.filter(Boolean).map((p) => [p!.id, Math.round(p!.sell_price)]));
  return nozzles
    .filter((nozzle) => nozzle.is_active)
    .map((nozzle) => {
      const tank = tanks.find((row) => row.id === nozzle.tank_id) ?? null;
      const mine = readings
        .filter((row) => row.nozzle_id === nozzle.id && !row.deleted_at)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return {
        nozzle,
        tank,
        opening_meter: round3(nozzle.last_closing_meter),
        unit_price_ugx: tank ? priceOf.get(tank.product_id) ?? 0 : 0,
        last_reading: mine[0] ?? null,
      };
    });
}

export async function shiftReadings(branchId: string, limit = 60): Promise<PumpShiftReading[]> {
  const rows = await getDb().pump_shift_readings.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, limit);
}

/**
 * Sign off a shift's meter reading.
 *
 * The opening is filled from `last_closing_meter`; typing a different one needs a
 * manager's PIN. The tank loses exactly the litres sold, the nozzle's meter moves
 * to the closing reading, and the dipstick disagreement is recorded beside it.
 */
export async function savePumpReading(args: {
  ctx: PumpCtx;
  nozzleId: string;
  openingMeter?: number;
  closingMeter: number;
  testLitresReturned?: number;
  actualCashUgx: number;
  unitPriceUgx?: number;
  attendantId?: string;
  attendantName?: string;
  shiftId?: string;
  note?: string | null;
  approval?: Approval | null;
}): Promise<PumpShiftReading> {
  assertCanWrite("stock");
  await assertPumpsOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "sale.create")) throw new PumpError("permission", "You cannot sign off a pump reading.");

  const db = getDb();
  const nozzle = await db.pump_nozzles.get(args.nozzleId);
  if (!nozzle || nozzle.deleted_at || nozzle.branch_id !== ctx.branch_id) throw new PumpError("missing", "That nozzle is not on this branch.");
  if (!nozzle.is_active) throw new PumpError("conflict", `${nozzle.nozzle_code} is switched off.`);

  const tank = await db.fuel_tanks.get(nozzle.tank_id);
  if (!tank || tank.deleted_at) throw new PumpError("missing", "That nozzle's tank is gone.");
  const product = await db.products.get(tank.product_id);
  const unitPrice = Math.round(args.unitPriceUgx ?? product?.sell_price ?? 0);

  const previousClosing = round3(nozzle.last_closing_meter);
  const opening = round3(args.openingMeter ?? previousClosing);
  const testLitres = round3(args.testLitresReturned ?? 0);
  const closing = round3(args.closingMeter);

  const meterIssue = meterProblem({
    openingMeter: opening,
    previousClosingMeter: previousClosing,
    closingMeter: closing,
    hasApproval: Boolean(args.approval),
    allowedToOverride: can(ctx.role, "stock.adjust") && can(ctx.role, "shift.close"),
  });
  if (meterIssue) {
    throw new PumpError(Number(opening) !== Number(previousClosing) ? "permission" : "invalid", meterIssue);
  }

  const readingIssue = readingProblem({
    openingMeter: opening,
    closingMeter: closing,
    testLitresReturned: testLitres,
    unitPriceUgx: unitPrice,
    actualCashUgx: Number(args.actualCashUgx),
  });
  if (readingIssue) throw new PumpError("invalid", readingIssue);

  const litres = litresSold({ openingMeter: opening, closingMeter: closing, testLitresReturned: testLitres });
  const expected = expectedCash(litres, unitPrice);
  const variance = varianceUgx(args.actualCashUgx, expected);
  const tankAfter = round3(tank.current_litres - litres);
  if (tankAfter < 0) {
    // Not a refusal: a tank that the meters have emptied is a fact, and the
    // dipstick is how the shop finds out it is wrong.
    void PUMP_LIMITS.minTankLitres;
  }
  const varianceLitres =
    tank.dipstick_last_reading === null ? 0 : dipstickVariance(tank.dipstick_last_reading, tankAfter);

  const at = nowIso();
  const shiftId = args.shiftId?.trim() || shiftKey(at);

  // One sign-off per nozzle per shift: the same meter cannot be sold twice.
  const clash = (
    await db.pump_shift_readings.where("branch_id").equals(ctx.branch_id).toArray()
  ).find((row) => row.nozzle_id === nozzle.id && row.shift_id === shiftId && !row.deleted_at);
  if (clash) {
    throw new PumpError(
      "conflict",
      `${nozzle.nozzle_code} already has a sign-off for shift ${shiftId} — open the log and check it.`,
    );
  }

  const reading: PumpShiftReading = {
    id: newId("psr"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    nozzle_id: nozzle.id,
    nozzle_code: nozzle.nozzle_code,
    shift_id: shiftId,
    attendant_id: args.attendantId ?? ctx.staff.id,
    attendant_name: args.attendantName ?? ctx.staff.full_name,
    opening_meter: opening,
    closing_meter: closing,
    test_litres_returned: testLitres,
    litres_sold: litres,
    unit_price_ugx: unitPrice,
    expected_cash_ugx: expected,
    actual_cash_ugx: Math.round(args.actualCashUgx),
    variance_ugx: variance,
    variance_litres: varianceLitres,
    solved_by: args.approval?.approved_by ?? ctx.staff.id,
    solved_by_name: args.approval?.approved_by_name ?? ctx.staff.full_name,
    solved_at: at,
    note: args.note?.trim() || null,
    ...sync(at),
  };

  const nextTank: FuelTank = {
    ...tank,
    current_litres: Math.max(0, tankAfter),
    updated_at: at,
    version: tank.version + 1,
    sync_status: "pending",
  };
  const nextNozzle: PumpNozzle = {
    ...nozzle,
    last_closing_meter: closing,
    updated_at: at,
    version: nozzle.version + 1,
    sync_status: "pending",
  };

  await db.transaction(
    "rw",
    [db.pump_shift_readings, db.fuel_tanks, db.pump_nozzles, db.audit_logs, db.outbox],
    async () => {
      await db.pump_shift_readings.put(reading);
      await db.fuel_tanks.put(nextTank);
      await db.pump_nozzles.put(nextNozzle);
      await db.audit_logs.put({
        id: newId("aud"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor_id: ctx.staff.id,
        actor_name: ctx.staff.full_name,
        actor_role: ctx.role,
        action: "insert",
        table_name: "pump_shift_readings",
        record_id: reading.id,
        entity_label: `Pump shift · ${reading.nozzle_code} · ${litres.toFixed(2)} L`,
        before: { opening: opening, tank_litres: tank.current_litres },
        after: {
          closing,
          litres_sold: litres,
          expected_cash_ugx: expected,
          actual_cash_ugx: reading.actual_cash_ugx,
          variance_ugx: variance,
          variance_litres: varianceLitres,
        },
        reason: args.approval ? "Opening meter overridden with a manager's PIN" : null,
        device_id: null,
        session_id: null,
        approved_by: args.approval?.approved_by ?? null,
        approved_by_name: args.approval?.approved_by_name ?? null,
        ip: null,
        created_at: at,
        sync_status: "pending",
      });
      await db.outbox.put(outboxRow(ctx.business_id, "pump_shift_readings", reading.id, reading));
      await db.outbox.put(outboxRow(ctx.business_id, "fuel_tanks", nextTank.id, nextTank));
      await db.outbox.put(outboxRow(ctx.business_id, "pump_nozzles", nextNozzle.id, nextNozzle));
    },
  );

  return reading;
}
