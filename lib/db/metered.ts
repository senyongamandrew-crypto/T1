/**
 * Metered services — the price list and the clock.
 *
 * Two records, two jobs:
 *
 *   · **`MeteredService`** is a price list: what a page or a minute costs, the
 *     quantity breaks, the floor, the rounding step and the stock a job eats.
 *   · **`TimedSession`** is one person at one machine. Its elapsed time is never
 *     stored — see `lib/metered/session.ts` — so this file only records the
 *     three facts that make the clock derivable (start, pause, accumulated
 *     pauses) plus the price snapshot the customer was quoted.
 *
 * The feature switch is read here, not in the UI: switched off, no new session
 * can start and no calculator can add work, while every stored price list and
 * every past session stays exactly where it is.
 */
import { getDb } from "@/lib/db";
import { featureOn } from "@/lib/db/features";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { UserRole } from "@/lib/domain";
import type {
  AuditLog,
  MeteredBillingMode,
  MeteredConsumable,
  MeteredService,
  MeteredTier,
  TimedSession,
} from "@/types/domain";
import {
  cleanStationName,
  sessionCharge,
  startProblem,
  SESSION_LIMITS,
} from "@/lib/metered/session";
import { serviceProblem } from "@/lib/metered/pricing";

const nowIso = () => new Date().toISOString();

export type MeteredCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class MeteredError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "conflict" | "stock" | "feature",
    message: string,
  ) {
    super(message);
    this.name = "MeteredError";
  }
}

const syncColumns = (at: string) => ({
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

/** The switch, asked once per write so a hidden screen cannot write anyway. */
async function assertMeteredOn(businessId: string): Promise<void> {
  const business = await getDb().businesses.get(businessId);
  if (!featureOn(business, "metered_services")) {
    throw new MeteredError(
      "feature",
      "Metered services are switched off for this shop — turn them on in Settings.",
    );
  }
}

/* ----------------------------------------------------------------- price list */

export async function listMeteredServices(branchId: string): Promise<MeteredService[]> {
  const rows = await getDb().metered_services.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name));
}

export async function activeMeteredServices(branchId: string): Promise<MeteredService[]> {
  return (await listMeteredServices(branchId)).filter((row) => row.is_active);
}

export async function meteredServiceForBranch(
  branchId: string,
  serviceId: string,
): Promise<MeteredService | null> {
  const row = await getDb().metered_services.get(serviceId);
  return row && row.deleted_at === null && row.branch_id === branchId ? row : null;
}

export type MeteredServiceDraft = {
  name: string;
  product_id: string;
  billing_mode: MeteredBillingMode;
  base_rate_ugx: number;
  min_charge_ugx: number;
  rounding_step: number;
  tiers: MeteredTier[];
  colour_uplift_pct: number;
  a3_uplift_pct: number;
  rate_per_minute_ugx: number;
  consumable_links: MeteredConsumable[];
  is_active: boolean;
};

/** The next rung of the ladder, offered by the manager sheet as a starting point. */
export function defaultTiers(baseRateUgx: number): MeteredTier[] {
  const base = Math.max(1, Math.round(baseRateUgx));
  return [
    { min_qty: 20, unit_rate_ugx: Math.max(1, Math.round((base * 85) / 100)) },
    { min_qty: 100, unit_rate_ugx: Math.max(1, Math.round((base * 70) / 100)) },
  ];
}

export async function saveMeteredService(args: {
  ctx: MeteredCtx;
  serviceId?: string | null;
  draft: MeteredServiceDraft;
}): Promise<MeteredService> {
  assertCanWrite("settings");
  await assertMeteredOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "stock.adjust")) {
    throw new MeteredError("permission", "Only an Owner or Manager can set a price list.");
  }
  const problem = serviceProblem(args.draft);
  if (problem) throw new MeteredError("invalid", problem);

  const db = getDb();
  const product = await db.products.get(args.draft.product_id);
  if (!product || product.deleted_at !== null || product.business_id !== ctx.business_id) {
    throw new MeteredError("missing", "That product is not in this shop's catalogue.");
  }
  if (product.track_stock) {
    // A metered line is work, not a box: if the product deducts stock the till
    // would sell "one photocopy" off a shelf that does not exist.
    throw new MeteredError(
      "invalid",
      `${product.name} tracks stock — a metered service must sell as a service (stock off).`,
    );
  }

  const existing = args.serviceId
    ? await meteredServiceForBranch(ctx.branch_id, args.serviceId)
    : null;
  if (args.serviceId && !existing) {
    throw new MeteredError("missing", "That price list is not on this branch.");
  }

  const at = nowIso();
  const next: MeteredService = {
    id: existing?.id ?? newId("mtr"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    name: args.draft.name.trim(),
    product_id: product.id,
    billing_mode: args.draft.billing_mode,
    base_rate_ugx: Math.round(args.draft.base_rate_ugx),
    min_charge_ugx: Math.round(args.draft.min_charge_ugx),
    rounding_step: Math.round(args.draft.rounding_step),
    tiers: [...args.draft.tiers]
      .map((tier) => ({ min_qty: Math.round(tier.min_qty), unit_rate_ugx: Math.round(tier.unit_rate_ugx) }))
      .sort((a, b) => a.min_qty - b.min_qty),
    colour_uplift_pct: Math.round(args.draft.colour_uplift_pct),
    a3_uplift_pct: Math.round(args.draft.a3_uplift_pct),
    rate_per_minute_ugx: Math.round(args.draft.rate_per_minute_ugx),
    consumable_links: [...args.draft.consumable_links].map((link) => ({
      product_id: link.product_id,
      qty_per_unit: Number(link.qty_per_unit),
    })),
    is_active: args.draft.is_active,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", [db.metered_services, db.audit_logs, db.outbox], async () => {
    await db.metered_services.put(next);
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "metered_services",
      record_id: next.id,
      entity_label: `Metered service · ${next.name}`,
      before: existing
        ? { name: existing.name, is_active: existing.is_active, billing_mode: existing.billing_mode }
        : null,
      after: {
        name: next.name,
        billing_mode: next.billing_mode,
        base_rate_ugx: next.base_rate_ugx,
        rate_per_minute_ugx: next.rate_per_minute_ugx,
        tiers: next.tiers.length,
        is_active: next.is_active,
      },
      reason: next.is_active ? "Price list saved" : "Price list switched off",
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "metered_services", next.id, next));
  });

  return next;
}

/** Retire a price list. Sessions and past bills keep the price they were quoted. */
export async function retireMeteredService(args: {
  ctx: MeteredCtx;
  serviceId: string;
}): Promise<MeteredService> {
  const service = await meteredServiceForBranch(args.ctx.branch_id, args.serviceId);
  if (!service) throw new MeteredError("missing", "That price list is not on this branch.");
  return saveMeteredService({
    ctx: args.ctx,
    serviceId: service.id,
    draft: {
      name: service.name,
      product_id: service.product_id,
      billing_mode: service.billing_mode,
      base_rate_ugx: service.base_rate_ugx,
      min_charge_ugx: service.min_charge_ugx,
      rounding_step: service.rounding_step,
      tiers: service.tiers,
      colour_uplift_pct: service.colour_uplift_pct,
      a3_uplift_pct: service.a3_uplift_pct,
      rate_per_minute_ugx: service.rate_per_minute_ugx,
      consumable_links: service.consumable_links,
      is_active: false,
    },
  });
}

/* --------------------------------------------------------------- sessions */

function assertSessionActor(ctx: MeteredCtx, service?: MeteredService | null) {
  if (!can(ctx.role, "sale.create")) {
    throw new MeteredError("permission", "You cannot run a station at this counter.");
  }
  if (service && service.billing_mode !== "PER_MINUTE") {
    throw new MeteredError("invalid", `${service.name} is priced per page, not per minute.`);
  }
}

export async function liveSessions(branchId: string): Promise<TimedSession[]> {
  const rows = await getDb()
    .timed_sessions.where("[branch_id+status]")
    .anyOf([
      [branchId, "RUNNING"],
      [branchId, "PAUSED"],
    ])
    .toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => a.started_at.localeCompare(b.started_at));
}

export async function stoppedSessions(branchId: string): Promise<TimedSession[]> {
  const rows = await getDb()
    .timed_sessions.where("[branch_id+status]")
    .equals([branchId, "STOPPED_UNPAID"])
    .toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => (b.stopped_at ?? "").localeCompare(a.stopped_at ?? ""));
}

export async function sessionsForSale(saleId: string): Promise<TimedSession[]> {
  const rows = await getDb().timed_sessions.where("sale_id").equals(saleId).toArray();
  return rows.filter((row) => row.deleted_at === null);
}

/** Start the clock. One live session per station, enforced against the board. */
export async function startTimedSession(args: {
  ctx: MeteredCtx;
  serviceId: string;
  stationName: string;
  customerName?: string | null;
  now?: string;
}): Promise<TimedSession> {
  assertCanWrite("sale");
  await assertMeteredOn(args.ctx.business_id);
  const { ctx } = args;
  const service = await meteredServiceForBranch(ctx.branch_id, args.serviceId);
  if (!service || !service.is_active) {
    throw new MeteredError("missing", "That per-minute service is not on this branch.");
  }
  assertSessionActor(ctx, service);
  const station = cleanStationName(args.stationName);
  const live = await liveSessions(ctx.branch_id);
  const problem = startProblem({
    stationName: station,
    ratePerMinuteUgx: service.rate_per_minute_ugx,
    liveStations: live.map((row) => row.station_name),
  });
  if (problem) throw new MeteredError("conflict", problem);

  const at = args.now ?? nowIso();
  const session: TimedSession = {
    id: newId("ses"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    service_id: service.id,
    service_name: service.name,
    station_name: station,
    customer_name: args.customerName?.trim() || null,
    started_at: at,
    paused_at: null,
    total_paused_sec: 0,
    rate_per_minute_ugx: service.rate_per_minute_ugx,
    min_charge_ugx: service.min_charge_ugx,
    rounding_step: service.rounding_step,
    status: "RUNNING",
    total_ugx: 0,
    stopped_at: null,
    sale_id: null,
    started_by: ctx.staff.id,
    started_by_name: ctx.staff.full_name,
    note: null,
    ...syncColumns(at),
  };

  const db = getDb();
  await db.transaction("rw", [db.timed_sessions, db.outbox], async () => {
    await db.timed_sessions.put(session);
    await db.outbox.put(outboxRow(ctx.business_id, "timed_sessions", session.id, session));
  });
  return session;
}

async function loadLive(ctx: MeteredCtx, sessionId: string): Promise<TimedSession> {
  const row = await getDb().timed_sessions.get(sessionId);
  if (!row || row.deleted_at !== null) throw new MeteredError("missing", "That session is not on this device.");
  if (row.branch_id !== ctx.branch_id) throw new MeteredError("conflict", "That session belongs to another branch.");
  return row;
}

async function writeSession(
  ctx: MeteredCtx,
  next: TimedSession,
  audit?: AuditLog,
): Promise<TimedSession> {
  const db = getDb();
  await db.transaction("rw", [db.timed_sessions, db.audit_logs, db.outbox], async () => {
    const fresh = await db.timed_sessions.get(next.id);
    if (!fresh || fresh.version !== next.version - 1) {
      throw new MeteredError("conflict", "That session changed on another screen — refresh the board.");
    }
    await db.timed_sessions.put(next);
    if (audit) await db.audit_logs.put(audit);
    await db.outbox.put(outboxRow(ctx.business_id, "timed_sessions", next.id, next));
  });
  return next;
}

/** Pause: the clock keeps its facts, and the seconds stop at `paused_at`. */
export async function pauseTimedSession(args: {
  ctx: MeteredCtx;
  sessionId: string;
  now?: string;
}): Promise<TimedSession> {
  assertCanWrite("sale");
  const { ctx } = args;
  const session = await loadLive(ctx, args.sessionId);
  if (session.status !== "RUNNING") {
    throw new MeteredError("invalid", "Only a running session can be paused.");
  }
  const at = args.now ?? nowIso();
  return writeSession(ctx, {
    ...session,
    status: "PAUSED",
    paused_at: at,
    updated_at: at,
    version: session.version + 1,
    sync_status: "pending",
  });
}

/** Resume: the pause becomes a number, not a state. */
export async function resumeTimedSession(args: {
  ctx: MeteredCtx;
  sessionId: string;
  now?: string;
}): Promise<TimedSession> {
  assertCanWrite("sale");
  const { ctx } = args;
  const session = await loadLive(ctx, args.sessionId);
  if (session.status !== "PAUSED" || !session.paused_at) {
    throw new MeteredError("invalid", "Only a paused session can be resumed.");
  }
  const at = args.now ?? nowIso();
  const pausedSec = Math.max(
    0,
    Math.floor((new Date(at).getTime() - new Date(session.paused_at).getTime()) / 1000),
  );
  if (pausedSec > SESSION_LIMITS.maxPauseHours * 3600) {
    throw new MeteredError("invalid", "That pause is a day old — stop the session instead of resuming it.");
  }
  return writeSession(ctx, {
    ...session,
    status: "RUNNING",
    paused_at: null,
    total_paused_sec: session.total_paused_sec + pausedSec,
    updated_at: at,
    version: session.version + 1,
    sync_status: "pending",
  });
}

/**
 * Stop the clock and freeze the price.
 *
 * `total_ugx` is computed once, here, from the timestamps — and from then on it
 * is what the row says, not what a later render recomputes. The session is
 * `STOPPED_UNPAID` until a bill pays for it.
 */
export async function stopTimedSession(args: {
  ctx: MeteredCtx;
  sessionId: string;
  now?: string;
}): Promise<TimedSession> {
  assertCanWrite("sale");
  const { ctx } = args;
  const session = await loadLive(ctx, args.sessionId);
  if (session.status !== "RUNNING" && session.status !== "PAUSED") {
    throw new MeteredError("invalid", "That session is already stopped.");
  }
  const at = args.now ?? nowIso();
  const pausedSec =
    session.status === "PAUSED" && session.paused_at
      ? Math.max(0, Math.floor((new Date(at).getTime() - new Date(session.paused_at).getTime()) / 1000))
      : 0;
  const stamped = {
    ...session,
    status: "STOPPED_UNPAID" as const,
    paused_at: null,
    total_paused_sec: session.total_paused_sec + pausedSec,
    stopped_at: at,
  };
  const charge = sessionCharge(stamped, at);
  const audit: AuditLog = {
    id: newId("aud"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    actor_id: ctx.staff.id,
    actor_name: ctx.staff.full_name,
    actor_role: ctx.role,
    action: "update",
    table_name: "timed_sessions",
    record_id: session.id,
    entity_label: `Station ${session.station_name} stopped · ${charge.minutes} min · ${charge.chargeUgx} UGX`,
    before: { status: session.status },
    after: {
      status: "STOPPED_UNPAID",
      minutes: charge.minutes,
      seconds: charge.seconds,
      total_ugx: charge.chargeUgx,
    },
    reason: null,
    device_id: null,
    session_id: null,
    approved_by: null,
    approved_by_name: null,
    ip: null,
    created_at: at,
    sync_status: "pending",
  };
  return writeSession(
    ctx,
    {
      ...stamped,
      total_ugx: charge.chargeUgx,
      updated_at: at,
      version: session.version + 1,
      sync_status: "pending",
    },
    audit,
  );
}

/**
 * Close a stopped session with nothing owed (the customer walked, the machine
 * jammed). `PAID` here means "settled" — by a bill or by this written-off note —
 * and the note says which, so a report never counts a write-off as takings.
 */
export async function abandonTimedSession(args: {
  ctx: MeteredCtx;
  sessionId: string;
  note: string;
}): Promise<TimedSession> {
  assertCanWrite("sale");
  const { ctx } = args;
  if (!can(ctx.role, "sale.void")) {
    throw new MeteredError("permission", "Only a cashier allowed to void can write off a session.");
  }
  const session = await loadLive(ctx, args.sessionId);
  if (session.status !== "STOPPED_UNPAID") {
    throw new MeteredError("invalid", "Stop the session before writing it off.");
  }
  const note = args.note.trim();
  if (note.length < 5) throw new MeteredError("invalid", "Say why the session is being written off.");
  const at = nowIso();
  return writeSession(ctx, {
    ...session,
    status: "PAID",
    total_ugx: 0,
    note: `Written off · ${note}`,
    updated_at: at,
    version: session.version + 1,
    sync_status: "pending",
  });
}
