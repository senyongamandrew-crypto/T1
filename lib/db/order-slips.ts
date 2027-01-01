/**
 * Order slips — the tab, the fire, and the pass.
 *
 * The flow this file implements, in the words a waiter would use:
 *
 *   1. open Table 4 (a **tab**),
 *   2. ring up a steak and two beers (the tab's **lines**),
 *   3. *fire* — the steak goes to the grill, the beers to the bar, as two
 *      **slips** the kitchens can see and print,
 *   4. an hour later the table adds a coffee and another beer and it is fired
 *      again — **only** the coffee and that beer, never the steak again,
 *   5. a plate is sent by mistake and the kitchen has already started it: the
 *      waiter voids it **with a reason and a manager's PIN**, and the grill gets a
 *      VOIDED slip to stick beside the original.
 *
 * The delta is kept by `sent_qty` on the line, written inside the same
 * transaction that creates the slips, so a double tap on a slow phone cannot fire
 * the same plate twice. Nothing is ever deleted: a voided line keeps its quantity
 * and gains a `void_qty`, and a voided slip stays on the board in red.
 */
import { getDb } from "@/lib/db";
import { featureOn } from "@/lib/db/features";
import { capabilitiesOfBusiness } from "@/lib/categories/capabilities";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { UserRole } from "@/lib/domain";
import type {
  OrderCourse,
  OrderSlip,
  OrderSlipItem,
  OrderSlipStatus,
  OrderStation,
  TableTab,
  TableTabLine,
} from "@/types/domain";
import type { Approval } from "@/lib/db/staff";
import {
  canAdvance,
  nextSlipStatus,
  orderNumber,
  PASS_LIMITS,
  pendingQty,
  sendPlan,
  stationNameProblem,
  tabCodeProblem,
  tabTotal,
  voidProblem,
  type SendLine,
} from "@/lib/orders/pass";

const nowIso = () => new Date().toISOString();

export type PassCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class PassError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "conflict" | "feature",
    message: string,
  ) {
    super(message);
    this.name = "PassError";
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

const auditRow = (args: {
  ctx: PassCtx;
  action: "insert" | "update" | "void" | "approval";
  table: string;
  recordId: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  approved?: Approval | null;
}) => ({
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
  session_id: null,
  approved_by: args.approved?.approved_by ?? null,
  approved_by_name: args.approved?.approved_by_name ?? null,
  ip: null,
  created_at: nowIso(),
  sync_status: "pending" as const,
});

/** The switch, asked once per write so a hidden screen cannot write anyway. */
async function assertPassOn(businessId: string): Promise<void> {
  const business = await getDb().businesses.get(businessId);
  // A kitchen's pass is its kitchen, not an add-on: a trade that serves guests
  // must be able to accept, cook and serve an order whatever the switch says.
  // Every other trade keeps the gate. The answer is the capability table's, so a
  // supermarket can never be let through by a stale category string.
  if (capabilitiesOfBusiness(business).hasLiveOrdersQueue) return;
  if (!featureOn(business, "order_slips")) {
    throw new PassError("feature", "Kitchen slips are switched off for this shop — turn them on in Settings.");
  }
}

/* ------------------------------------------------------------------ stations */

export async function listStations(branchId: string): Promise<OrderStation[]> {
  const rows = await getDb().order_stations.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

export async function activeStations(branchId: string): Promise<OrderStation[]> {
  return (await listStations(branchId)).filter((station) => station.is_active);
}

export async function saveStation(args: {
  ctx: PassCtx;
  stationId?: string | null;
  draft: { name: string; printer_target?: string | null; is_active?: boolean; sort_order?: number };
}): Promise<OrderStation> {
  assertCanWrite("settings");
  await assertPassOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "product.edit")) {
    throw new PassError("permission", "Only an Owner or Manager can set up the pass.");
  }
  const problem = stationNameProblem(args.draft.name);
  if (problem) throw new PassError("invalid", problem);

  const db = getDb();
  const siblings = await listStations(ctx.branch_id);
  const clash = siblings.find(
    (row) => row.id !== args.stationId && row.name.trim().toLowerCase() === args.draft.name.trim().toLowerCase(),
  );
  if (clash) throw new PassError("conflict", `This branch already has a station called ${clash.name}.`);

  const existing = args.stationId ? siblings.find((row) => row.id === args.stationId) ?? null : null;
  if (args.stationId && !existing) throw new PassError("missing", "That station is not on this branch.");

  const at = nowIso();
  const next: OrderStation = {
    id: existing?.id ?? newId("sta"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    name: args.draft.name.trim(),
    printer_target: args.draft.printer_target?.trim() || null,
    sort_order: args.draft.sort_order ?? existing?.sort_order ?? siblings.length,
    is_active: args.draft.is_active ?? existing?.is_active ?? true,
    ...sync(at),
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
  };

  await db.transaction("rw", [db.order_stations, db.audit_logs, db.outbox], async () => {
    await db.order_stations.put(next);
    await db.audit_logs.put(
      auditRow({
        ctx,
        action: existing ? "update" : "insert",
        table: "order_stations",
        recordId: next.id,
        label: `Order station · ${next.name}`,
        before: existing ? { name: existing.name, is_active: existing.is_active } : null,
        after: { name: next.name, printer_target: next.printer_target, is_active: next.is_active },
      }),
    );
    await db.outbox.put(outboxRow(ctx.business_id, "order_stations", next.id, next));
  });
  return next;
}

/** Retire a station. Slips keep the name they were printed with. */
export async function retireStation(args: { ctx: PassCtx; stationId: string }): Promise<OrderStation> {
  const station = await getDb().order_stations.get(args.stationId);
  if (!station || station.branch_id !== args.ctx.branch_id) {
    throw new PassError("missing", "That station is not on this branch.");
  }
  return saveStation({
    ctx: args.ctx,
    stationId: station.id,
    draft: { name: station.name, printer_target: station.printer_target, is_active: false },
  });
}

/* ---------------------------------------------------------------------- tabs */

export async function openTabs(branchId: string): Promise<TableTab[]> {
  const rows = await getDb().table_tabs.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at && row.status !== "CLOSED")
    .sort((a, b) => a.opened_at.localeCompare(b.opened_at));
}

export async function tabLines(tabId: string): Promise<TableTabLine[]> {
  const rows = await getDb().table_tab_lines.where("tab_id").equals(tabId).toArray();
  return rows.filter((row) => !row.deleted_at).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** Everything the tab screen needs for one table, in one read. */
export type TabView = {
  tab: TableTab;
  lines: TableTabLine[];
  total_ugx: number;
  unsent: number;
  open_slips: OrderSlip[];
};

export async function viewTab(tabId: string): Promise<TabView | null> {
  const db = getDb();
  const tab = await db.table_tabs.get(tabId);
  if (!tab || tab.deleted_at) return null;
  const lines = await tabLines(tabId);
  const slips = await db.order_slips.where("tab_id").equals(tabId).toArray();
  return {
    tab,
    lines,
    total_ugx: tabTotal(lines),
    unsent: lines.reduce((sum, line) => sum + pendingQty(line), 0),
    open_slips: slips
      .filter((slip) => slip.status !== "SERVED" && slip.status !== "VOIDED")
      .sort((a, b) => a.sent_at.localeCompare(b.sent_at)),
  };
}

export async function openTab(args: {
  ctx: PassCtx;
  code: string;
  seats?: number;
  note?: string | null;
}): Promise<TableTab> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "sale.create")) {
    throw new PassError("permission", "You cannot open a table.");
  }
  const problem = tabCodeProblem(args.code);
  if (problem) throw new PassError("invalid", problem);
  const seats = Math.round(args.seats ?? 2);
  if (!Number.isFinite(seats) || seats < 1 || seats > PASS_LIMITS.maxSeats) {
    throw new PassError("invalid", `Seats must be between 1 and ${PASS_LIMITS.maxSeats}.`);
  }

  const db = getDb();
  const taken = (await openTabs(ctx.branch_id)).find(
    (tab) => tab.code.trim().toLowerCase() === args.code.trim().toLowerCase(),
  );
  if (taken) throw new PassError("conflict", `${taken.code} is already open — add to that tab instead.`);

  const at = nowIso();
  const tab: TableTab = {
    id: newId("tab"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    code: args.code.trim(),
    seats,
    status: "OPEN",
    opened_by: ctx.staff.id,
    opened_by_name: ctx.staff.full_name,
    opened_at: at,
    closed_at: null,
    sale_id: null,
    note: args.note?.trim() || null,
    ...sync(at),
  };

  await db.transaction("rw", [db.table_tabs, db.audit_logs, db.outbox], async () => {
    await db.table_tabs.put(tab);
    await db.audit_logs.put(
      auditRow({
        ctx,
        action: "insert",
        table: "table_tabs",
        recordId: tab.id,
        label: `Tab opened · ${tab.code}`,
        after: { code: tab.code, seats: tab.seats },
      }),
    );
    await db.outbox.put(outboxRow(ctx.business_id, "table_tabs", tab.id, tab));
  });
  return tab;
}

/** Add something to the tab. Merges with an identical unfired line. */
export async function addTabLine(args: {
  ctx: PassCtx;
  tabId: string;
  productId: string;
  qty?: number;
  modifiers?: string[];
  course?: OrderCourse;
  stationId?: string | null;
  note?: string | null;
}): Promise<TableTabLine> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "sale.create")) throw new PassError("permission", "You cannot add to a table.");

  const db = getDb();
  const tab = await db.table_tabs.get(args.tabId);
  if (!tab || tab.deleted_at) throw new PassError("missing", "That table is not open.");
  if (tab.branch_id !== ctx.branch_id) throw new PassError("missing", "That table belongs to another branch.");
  if (tab.status === "CLOSED") throw new PassError("conflict", "That tab is closed.");

  const product = await db.products.get(args.productId);
  if (!product || product.deleted_at || product.business_id !== ctx.business_id) {
    throw new PassError("missing", "That product is not in this shop's catalogue.");
  }
  const qty = Math.round(args.qty ?? 1);
  if (!Number.isFinite(qty) || qty < 1 || qty > PASS_LIMITS.maxQty) {
    throw new PassError("invalid", `Quantity must be between 1 and ${PASS_LIMITS.maxQty}.`);
  }
  const modifiers = (args.modifiers ?? [])
    .map((mod) => mod.trim())
    .filter(Boolean)
    .slice(0, PASS_LIMITS.maxModifiers);
  if (modifiers.some((mod) => mod.length > PASS_LIMITS.maxModifierLength)) {
    throw new PassError("invalid", "A kitchen note is too long for the slip.");
  }

  const station = args.stationId === undefined
    ? await routeProduct(ctx.branch_id, product.id)
    : args.stationId;

  const at = nowIso();
  const existingLines = await tabLines(tab.id);
  const mergeable = existingLines.find(
    (line) =>
      line.product_id === product.id &&
      line.course === (args.course ?? "MAIN") &&
      line.station_id === station &&
      line.void_qty === 0 &&
      line.qty === line.sent_qty &&
      line.modifiers.join("|") === modifiers.join("|") &&
      (line.note ?? "") === (args.note ?? ""),
  );

  const row: TableTabLine = mergeable
    ? {
        ...mergeable,
        qty: mergeable.qty + qty,
        updated_at: at,
        version: mergeable.version + 1,
        sync_status: "pending",
      }
    : {
        id: newId("tln"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        tab_id: tab.id,
        product_id: product.id,
        product_name: product.name,
        unit_price: Math.round(product.sell_price),
        qty,
        modifiers,
        course: args.course ?? "MAIN",
        station_id: station,
        sent_qty: 0,
        void_qty: 0,
        note: args.note?.trim() || null,
        ...sync(at),
      };

  if (!mergeable && existingLines.length >= PASS_LIMITS.maxLines) {
    throw new PassError("invalid", "That tab has more lines than one table should have.");
  }

  await db.transaction("rw", [db.table_tab_lines, db.outbox], async () => {
    await db.table_tab_lines.put(row);
    await db.outbox.put(outboxRow(ctx.business_id, "table_tab_lines", row.id, row));
  });
  return row;
}

/**
 * Which station cooks this product here, without anybody choosing.
 *
 * The shop's own history is the answer: whatever station last fired this product
 * on this branch gets it again. A product never fired before goes to the first
 * active station — one pass, which is what most kitchens have.
 */
export async function routeProduct(branchId: string, productId: string): Promise<string | null> {
  const db = getDb();
  const lines = await db.table_tab_lines.where("branch_id").equals(branchId).toArray();
  const remembered = lines
    .filter((line) => line.product_id === productId && line.station_id && line.sent_qty > 0)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  if (remembered?.station_id) return remembered.station_id;
  const stations = await activeStations(branchId);
  return stations[0]?.id ?? null;
}

/** Remove a line that was never fired. A fired line must be voided instead. */
export async function removeTabLine(args: { ctx: PassCtx; lineId: string }): Promise<void> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const { ctx } = args;
  const db = getDb();
  const line = await db.table_tab_lines.get(args.lineId);
  if (!line || line.deleted_at) throw new PassError("missing", "That line is no longer on the tab.");
  if (line.branch_id !== ctx.branch_id) throw new PassError("missing", "That line belongs to another branch.");
  if (line.sent_qty > 0) {
    throw new PassError(
      "conflict",
      "The kitchen already has this item — void it with a reason, so the station is told.",
    );
  }
  const at = nowIso();
  await db.transaction("rw", [db.table_tab_lines, db.outbox], async () => {
    await db.table_tab_lines.put({ ...line, deleted_at: at, updated_at: at, version: line.version + 1, sync_status: "pending" });
    await db.outbox.put(outboxRow(ctx.business_id, "table_tab_lines", line.id, { ...line, deleted_at: at }));
  });
}

/* ------------------------------------------------------------------- firing */

export type FireResult = { slips: OrderSlip[]; fired_items: number };

/**
 * Fire the tab's unsent items.
 *
 * `stationId` narrows the fire to one station's items when the waiter taps from
 * that station's card; `null` fires everything outstanding. The plan is computed
 * from lines read **inside** the transaction.
 */
export async function fireTab(args: {
  ctx: PassCtx;
  tabId: string;
  stationId?: string | null;
  notes?: string | null;
}): Promise<FireResult> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "sale.create")) throw new PassError("permission", "You cannot fire a table.");

  const db = getDb();
  const tab = await db.table_tabs.get(args.tabId);
  if (!tab || tab.deleted_at) throw new PassError("missing", "That table is not open.");
  if (tab.branch_id !== ctx.branch_id) throw new PassError("missing", "That table belongs to another branch.");
  if (tab.status === "CLOSED") throw new PassError("conflict", "That tab is closed.");

  const stations = await listStations(ctx.branch_id);
  const byId = new Map(stations.map((station) => [station.id, station]));
  const fallback = (await activeStations(ctx.branch_id))[0]?.id ?? null;
  const slips: OrderSlip[] = [];
  let firedItems = 0;

  await db.transaction(
    "rw",
    [db.table_tab_lines, db.order_slips, db.order_slip_items, db.audit_logs, db.outbox, db.meta],
    async () => {
      const lines = (await db.table_tab_lines.where("tab_id").equals(tab.id).toArray())
        .filter((line) => !line.deleted_at)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      const sendLines: SendLine[] = lines.map((line) => ({
        id: line.id,
        product_id: line.product_id,
        product_name: line.product_name,
        qty: line.qty,
        sent_qty: line.sent_qty,
        void_qty: line.void_qty,
        modifiers: line.modifiers,
        course: line.course,
        station_id: line.station_id,
        note: line.note,
      }));
      const plan = sendPlan(sendLines, fallback).filter(
        (group) => !args.stationId || group.station_id === args.stationId,
      );
      if (plan.length === 0) {
        throw new PassError("invalid", "Nothing new to send — the kitchen already has everything on this table.");
      }

      const at = nowIso();
      let seq = await nextOrderSeq(tab.branch_id);

      for (const group of plan) {
        const station = byId.get(group.station_id);
        if (!station || !station.is_active) {
          throw new PassError("invalid", "That station is switched off — pick another before firing.");
        }
        const slip: OrderSlip = {
          id: newId("slp"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          tab_id: tab.id,
          order_number: orderNumber(seq++),
          station_id: station.id,
          station_name: station.name,
          status: "PENDING",
          sent_by: ctx.staff.id,
          sent_by_name: ctx.staff.full_name,
          sent_at: at,
          ready_at: null,
          served_at: null,
          tab_code: tab.code,
          notes: args.notes?.trim() || null,
          ...sync(at),
        };
        const items: OrderSlipItem[] = group.items.map((item) => ({
          id: newId("sit"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          slip_id: slip.id,
          tab_line_id: item.line.id,
          product_id: item.line.product_id,
          product_name: item.line.product_name,
          qty: item.qty,
          modifiers: item.line.modifiers,
          course: item.line.course,
          void_reason: null,
          ...sync(at),
        }));

        // The line remembers what has been fired, in the same write.
        for (const item of group.items) {
          const line = lines.find((row) => row.id === item.line.id);
          if (!line) continue;
          const nextQty = line.sent_qty + item.qty;
          await db.table_tab_lines.put({
            ...line,
            sent_qty: nextQty,
            updated_at: at,
            version: line.version + 1,
            sync_status: "pending",
          });
        }

        await db.order_slips.put(slip);
        await db.order_slip_items.bulkPut(items);
        await db.outbox.put(outboxRow(ctx.business_id, "order_slips", slip.id, slip));
        for (const item of items) await db.outbox.put(outboxRow(ctx.business_id, "order_slip_items", item.id, item));
        await db.audit_logs.put(
          auditRow({
            ctx,
            action: "insert",
            table: "order_slips",
            recordId: slip.id,
            label: `Slip ${slip.order_number} → ${slip.station_name} · ${slip.tab_code}`,
            after: { items: items.length, qty: items.reduce((sum, item) => sum + item.qty, 0) },
          }),
        );
        firedItems += items.length;
        slips.push(slip);
      }

      await db.meta.put({
        key: `${ctx.branch_id}:slip_seq`,
        value: String(seq),
        updated_at: at,
      } as never);
    },
  );

  return { slips, fired_items: firedItems };
}

/** Sequential per branch, so slip 0007 is the seventh slip this branch printed. */
export async function nextOrderSeq(branchId: string): Promise<number> {
  const db = getDb();
  const key = `${branchId}:slip_seq`;
  const row = await db.meta.get(key);
  const stored = Number(row?.value ?? 0);
  if (Number.isFinite(stored) && stored > 0) return stored;
  const slips = await db.order_slips.where("branch_id").equals(branchId).count();
  return slips + 1;
}

/**
 * Void fired quantity.
 *
 * Only what the station actually has can be voided — a line with three fired has
 * three at the grill — and it needs a reason plus a manager, because the kitchen
 * has spent the food. The station receives a VOIDED slip so the ticket in the
 * pass window is never quietly removed.
 */
export async function voidTabLine(args: {
  ctx: PassCtx;
  lineId: string;
  qty?: number;
  reason: string;
  approval?: Approval | null;
}): Promise<OrderSlip | null> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const { ctx } = args;
  const canVoidAlone = can(ctx.role, "sale.void") && can(ctx.role, "stock.adjust");
  const problem = voidProblem(args.reason, Boolean(args.approval), canVoidAlone);
  if (problem) throw new PassError("permission", problem);

  const db = getDb();
  const line = await db.table_tab_lines.get(args.lineId);
  if (!line || line.deleted_at) throw new PassError("missing", "That line is no longer on the tab.");
  if (line.branch_id !== ctx.branch_id) throw new PassError("missing", "That line belongs to another branch.");

  const firedOutstanding = Math.max(0, line.sent_qty - line.void_qty);
  const qty = Math.round(args.qty ?? firedOutstanding);
  if (qty < 1) throw new PassError("invalid", "Nothing on that line has been fired yet — remove it instead.");
  if (qty > firedOutstanding) {
    throw new PassError("invalid", `Only ${firedOutstanding} of that item are with the kitchen.`);
  }
  if (firedOutstanding === 0) throw new PassError("invalid", "That line has no fired quantity to void.");

  const tab = await db.table_tabs.get(line.tab_id);
  if (!tab) throw new PassError("missing", "That table is gone.");
  const station = line.station_id ? await db.order_stations.get(line.station_id) : null;
  const target = station ?? (await activeStations(ctx.branch_id))[0] ?? null;

  const at = nowIso();
  let voidSlip: OrderSlip | null = null;

  await db.transaction(
    "rw",
    [db.table_tab_lines, db.order_slips, db.order_slip_items, db.audit_logs, db.outbox, db.meta],
    async () => {
      const fresh = await db.table_tab_lines.get(args.lineId);
      if (!fresh) throw new PassError("missing", "That line is no longer on the tab.");
      const outstanding = Math.max(0, fresh.sent_qty - fresh.void_qty);
      if (qty > outstanding) throw new PassError("conflict", "Someone else voided that item first — refresh the table.");

      await db.table_tab_lines.put({
        ...fresh,
        void_qty: fresh.void_qty + qty,
        updated_at: at,
        version: fresh.version + 1,
        sync_status: "pending",
      });

      if (target) {
        const seq = await nextOrderSeq(ctx.branch_id);
        voidSlip = {
          id: newId("slp"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          tab_id: tab.id,
          order_number: orderNumber(seq),
          station_id: target.id,
          station_name: target.name,
          status: "VOIDED",
          sent_by: ctx.staff.id,
          sent_by_name: ctx.staff.full_name,
          sent_at: at,
          ready_at: null,
          served_at: null,
          tab_code: tab.code,
          notes: args.reason.trim(),
          ...sync(at),
        };
        const item: OrderSlipItem = {
          id: newId("sit"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          slip_id: voidSlip.id,
          tab_line_id: fresh.id,
          product_id: fresh.product_id,
          product_name: fresh.product_name,
          qty,
          modifiers: fresh.modifiers,
          course: fresh.course,
          void_reason: args.reason.trim(),
          ...sync(at),
        };
        await db.order_slips.put(voidSlip);
        await db.order_slip_items.put(item);
        await db.outbox.put(outboxRow(ctx.business_id, "order_slips", voidSlip.id, voidSlip));
        await db.outbox.put(outboxRow(ctx.business_id, "order_slip_items", item.id, item));
        await db.meta.put({ key: `${ctx.branch_id}:slip_seq`, value: String(seq + 1), updated_at: at } as never);
      }

      await db.audit_logs.put(
        auditRow({
          ctx,
          action: "void",
          table: "table_tab_lines",
          recordId: fresh.id,
          label: `Voided ${qty} × ${fresh.product_name} · ${tab.code}`,
          before: { void_qty: fresh.void_qty, sent_qty: fresh.sent_qty },
          after: { void_qty: fresh.void_qty + qty, sent_qty: fresh.sent_qty },
          reason: args.reason.trim(),
          approved: args.approval ?? null,
        }),
      );
      await db.outbox.put(outboxRow(ctx.business_id, "table_tab_lines", fresh.id, { ...fresh, void_qty: fresh.void_qty + qty }));
    },
  );

  return voidSlip;
}

/* -------------------------------------------------------------------- the pass */

export async function passSlips(branchId: string, stationId?: string | null): Promise<OrderSlip[]> {
  const db = getDb();
  const rows = stationId
    ? await db.order_slips.where("station_id").equals(stationId).toArray()
    : await db.order_slips.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at && row.status !== "SERVED")
    .sort((a, b) => a.sent_at.localeCompare(b.sent_at));
}

/** The board as a cook sees it: each live slip with its items, one read. */
export async function passBoard(
  branchId: string,
  stationId?: string | null,
): Promise<{ slip: OrderSlip; items: OrderSlipItem[] }[]> {
  const slips = (await passSlips(branchId, stationId ?? null)).filter(
    (slip) => slip.status === "PENDING" || slip.status === "PREPARING" || slip.status === "READY",
  );
  if (slips.length === 0) return [];
  const db = getDb();
  const items = await db.order_slip_items.where("branch_id").equals(branchId).toArray();
  return slips.map((slip) => ({
    slip,
    items: items.filter((item) => item.slip_id === slip.id && !item.deleted_at),
  }));
}

export async function slipItems(slipId: string): Promise<OrderSlipItem[]> {
  return getDb().order_slip_items.where("slip_id").equals(slipId).toArray();
}

/** Start → Ready → Served. A server may serve, only the station may prepare. */
export async function advanceSlip(args: {
  ctx: PassCtx;
  slipId: string;
  to?: OrderSlipStatus;
}): Promise<OrderSlip> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const db = getDb();
  const slip = await db.order_slips.get(args.slipId);
  if (!slip || slip.deleted_at) throw new PassError("missing", "That slip is no longer on the pass.");
  if (slip.branch_id !== args.ctx.branch_id) throw new PassError("missing", "That slip belongs to another branch.");
  if (slip.status === "VOIDED") throw new PassError("conflict", "A voided slip stays voided.");
  const target = args.to ?? nextSlipStatus(slip.status);
  if (!target) throw new PassError("conflict", "That slip has already been served.");
  if (!canAdvance(slip.status, target)) {
    throw new PassError("invalid", "A slip moves forward one step: start, ready, served.");
  }

  const at = nowIso();
  const next: OrderSlip = {
    ...slip,
    status: target,
    ready_at: target === "READY" ? at : slip.ready_at,
    served_at: target === "SERVED" ? at : slip.served_at,
    updated_at: at,
    version: slip.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", [db.order_slips, db.outbox], async () => {
    await db.order_slips.put(next);
    await db.outbox.put(outboxRow(args.ctx.business_id, "order_slips", next.id, next));
  });
  return next;
}

/**
 * Close a tab's table when the bill is settled. Slips stay exactly as they are —
 * a served slip is the record of what the kitchen did.
 */
export async function closeTab(args: { ctx: PassCtx; tabId: string; saleId?: string | null }): Promise<TableTab> {
  assertCanWrite("sale");
  await assertPassOn(args.ctx.business_id);
  const db = getDb();
  const tab = await db.table_tabs.get(args.tabId);
  if (!tab || tab.deleted_at) throw new PassError("missing", "That table is not open.");
  if (tab.branch_id !== args.ctx.branch_id) throw new PassError("missing", "That table belongs to another branch.");
  if (tab.status === "CLOSED") throw new PassError("conflict", "That tab is already closed.");

  const lines = await tabLines(tab.id);
  if (pendingQty({ qty: lines.reduce((s, l) => s + l.qty, 0), sent_qty: lines.reduce((s, l) => s + l.sent_qty, 0), void_qty: lines.reduce((s, l) => s + l.void_qty, 0) }) > 0) {
    throw new PassError("invalid", "There are items on this table the kitchen never saw — fire or remove them first.");
  }

  const at = nowIso();
  const next: TableTab = {
    ...tab,
    status: "CLOSED",
    closed_at: at,
    sale_id: args.saleId ?? tab.sale_id,
    updated_at: at,
    version: tab.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", [db.table_tabs, db.audit_logs, db.outbox], async () => {
    await db.table_tabs.put(next);
    await db.audit_logs.put(
      auditRow({
        ctx: args.ctx,
        action: "update",
        table: "table_tabs",
        recordId: next.id,
        label: `Tab closed · ${next.code}`,
        after: { total_ugx: tabTotal(lines), sale_id: next.sale_id },
      }),
    );
    await db.outbox.put(outboxRow(args.ctx.business_id, "table_tabs", next.id, next));
  });
  return next;
}
