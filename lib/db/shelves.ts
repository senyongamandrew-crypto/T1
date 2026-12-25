"use client";

/**
 * Shelf / aisle locations — the write path.
 *
 * Four acts, and one rule that shapes all of them: **a location is a place, not
 * a quantity.** Putting four bottles on A3-M2 does not buy or sell anything, so
 * these writes never post a movement, an expense or a payment. What they do
 * write is the audit row that says a person placed the stock, because "who said
 * it was on the shelf?" is the question an owner asks after a count comes short.
 *
 *   · `saveShelfLocation` — create or rename a bin. The code is normalised
 *     (`"a3 m2"` → `A3-M2`) and may not be used twice at one branch.
 *   · `archiveShelfLocation` — retire a bin. Refused while it still holds
 *     products: archiving a shelf that the stock list still points at is how a
 *     badge ends up naming a place that no longer exists.
 *   · `assignProducts` — the bulk action: many products into one bin, one
 *     transaction, one audit row naming all of them.
 *   · `setShelfPlan` — "there are 4 on the shelf, refill at 6". The split is
 *     recomputed from the branch's stock level, so the total cannot change.
 *
 * Turning `shelf_locations` off hides the badge and the map. Every row, every
 * assignment and every count stays exactly where it was.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { binCodeFrom, isValidBinCode, normaliseBinCode, splitOf } from "@/lib/inventory/shelf";
import type { UserRole } from "@/lib/domain";
import type { AuditLog, OutboxOp, Product, ShelfLocation, StockLevel } from "@/types/domain";

export type ShelfCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class ShelfError extends Error {
  constructor(
    public code: "permission" | "invalid" | "duplicate_bin" | "missing" | "in_use",
    message: string,
  ) {
    super(message);
    this.name = "ShelfError";
  }
}

const nowIso = () => new Date().toISOString();

function outboxRow(business_id: string, entity: string, entity_id: string, payload: unknown): OutboxOp {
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

function auditRow(args: {
  ctx: ShelfCtx;
  action: AuditLog["action"];
  table: string;
  recordId: string;
  label: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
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
    before: args.before,
    after: args.after,
    reason: args.reason ?? null,
    device_id: null,
    session_id: null,
    approved_by: null,
    approved_by_name: null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

/** Placing stock is a stock floor act — a cashier may not rearrange the map. */
function assertMayEdit(ctx: ShelfCtx) {
  if (!can(ctx.role, "stock.adjust")) {
    throw new ShelfError("permission", "Only someone who may adjust stock can change the shelf map.");
  }
}

/* -------------------------------------------------------------------------- */
/* Bins                                                                        */
/* -------------------------------------------------------------------------- */

export type ShelfLocationDraft = {
  zone: string;
  aisle: string;
  rack_level?: string | null;
  /** Optional: when blank, the code is built from the aisle and level. */
  bin_code?: string | null;
  label?: string | null;
  is_active?: boolean;
};

export type SaveShelfLocationInput = {
  ctx: ShelfCtx;
  /** Null/omitted = create a new bin. */
  id?: string | null;
  draft: ShelfLocationDraft;
};

export async function saveShelfLocation(input: SaveShelfLocationInput): Promise<ShelfLocation> {
  assertCanWrite("stock");
  assertMayEdit(input.ctx);
  const db = getDb();
  const zone = input.draft.zone.trim();
  const aisle = input.draft.aisle.trim();
  if (!zone) throw new ShelfError("invalid", "Give the shelf a zone — the sign over the aisle.");
  if (!aisle) throw new ShelfError("invalid", "Give the shelf an aisle or a bay number.");

  const requested = (input.draft.bin_code ?? "").trim();
  const bin = requested ? normaliseBinCode(requested) : binCodeFrom(aisle, input.draft.rack_level);
  if (!bin || !isValidBinCode(bin)) {
    throw new ShelfError(
      "invalid",
      "A bin code is letters and numbers only, up to 12 characters — like A3-M2.",
    );
  }

  const existing = input.id ? await db.shelf_locations.get(input.id) : null;
  if (input.id && !existing) throw new ShelfError("missing", "That shelf is not on this device.");

  // The code is the shelf's identity. Two bins with one code means the badge
  // sends the shop to the wrong place.
  const siblings = await db.shelf_locations.where("branch_id").equals(input.ctx.branch_id).toArray();
  const clash = siblings.find(
    (row) => row.bin_code === bin && row.id !== existing?.id && row.deleted_at === null,
  );
  if (clash) {
    throw new ShelfError("duplicate_bin", `${bin} is already the code of another shelf at this branch.`);
  }

  const at = nowIso();
  const row: ShelfLocation = {
    id: existing?.id ?? newId("shf"),
    business_id: input.ctx.business_id,
    branch_id: input.ctx.branch_id,
    zone,
    aisle,
    rack_level: input.draft.rack_level?.trim() || null,
    bin_code: bin,
    label: input.draft.label?.trim() || null,
    is_active: input.draft.is_active ?? existing?.is_active ?? true,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const audit = auditRow({
    ctx: input.ctx,
    action: existing ? "update" : "insert",
    table: "shelf_locations",
    recordId: row.id,
    label: existing
      ? `Shelf ${row.bin_code} edited · ${row.zone}`
      : `Shelf ${row.bin_code} added · ${row.zone}`,
    before: existing ? { zone: existing.zone, bin_code: existing.bin_code, is_active: existing.is_active } : null,
    after: { zone: row.zone, aisle: row.aisle, rack_level: row.rack_level, bin_code: row.bin_code, is_active: row.is_active },
    reason: existing ? "Shelf map edited" : "Shelf map added",
  });

  await db.transaction("rw", [db.shelf_locations, db.audit_logs, db.outbox], async () => {
    await db.shelf_locations.put(row);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(input.ctx.business_id, "shelf_locations", row.id, row),
      outboxRow(input.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return row;
}

/**
 * Retire a bin without deleting it or the products that were placed in it.
 *
 * Refused while products still point at it: an archived shelf whose badge is
 * still drawn is worse than no badge, because the shop walks to a place the map
 * says it retired.
 */
export async function archiveShelfLocation(args: {
  ctx: ShelfCtx;
  id: string;
}): Promise<ShelfLocation> {
  assertCanWrite("stock");
  assertMayEdit(args.ctx);
  const db = getDb();
  const row = await db.shelf_locations.get(args.id);
  if (!row || row.deleted_at !== null) throw new ShelfError("missing", "That shelf is not on this device.");
  if (!row.is_active) return row;

  const placed = await db.products.where("business_id").equals(args.ctx.business_id).toArray();
  const held = placed.filter(
    (product) =>
      product.shelf_location_id === row.id && product.is_active && product.deleted_at === null,
  );
  if (held.length > 0) {
    throw new ShelfError(
      "in_use",
      `${row.bin_code} still holds ${held.length} product${held.length === 1 ? "" : "s"}. ` +
        "Move them to another shelf first.",
    );
  }

  const at = nowIso();
  const next: ShelfLocation = {
    ...row,
    is_active: false,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending",
  };
  const audit = auditRow({
    ctx: args.ctx,
    action: "update",
    table: "shelf_locations",
    recordId: row.id,
    label: `Shelf ${row.bin_code} archived · ${row.zone}`,
    before: { is_active: true },
    after: { is_active: false },
    reason: "Shelf taken out of use",
  });

  await db.transaction("rw", [db.shelf_locations, db.audit_logs, db.outbox], async () => {
    await db.shelf_locations.put(next);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(args.ctx.business_id, "shelf_locations", next.id, next),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return next;
}

/* -------------------------------------------------------------------------- */
/* Assignment (bulk)                                                           */
/* -------------------------------------------------------------------------- */

export type AssignResult = {
  location: ShelfLocation;
  assigned: number;
  /** Products that were already in this bin and were left alone. */
  unchanged: number;
};

/**
 * Put many products in one bin, in one act.
 *
 * A supermarket opens a bay with forty lines on it; assigning them one product
 * sheet at a time is how the map stays half-filled and the badge half-true. The
 * bulk write is a single transaction, a single audit row and one outbox row per
 * product, so a phone that dies mid-action either placed all of them or none.
 */
export async function assignProducts(args: {
  ctx: ShelfCtx;
  locationId: string;
  productIds: string[];
}): Promise<AssignResult> {
  assertCanWrite("stock");
  assertMayEdit(args.ctx);
  const db = getDb();
  const location = await db.shelf_locations.get(args.locationId);
  if (!location || location.deleted_at !== null) {
    throw new ShelfError("missing", "That shelf is not on this device.");
  }
  if (!location.is_active) {
    throw new ShelfError("missing", `${location.bin_code} is archived. Restore it before adding products.`);
  }

  const wanted = [...new Set(args.productIds.filter(Boolean))];
  if (wanted.length === 0) throw new ShelfError("invalid", "Tick at least one product.");

  const products = await db.products.bulkGet(wanted);
  const present = products.filter((product): product is Product => Boolean(product && !product.deleted_at));
  if (present.length === 0) throw new ShelfError("missing", "Those products are not on this device.");

  const at = nowIso();
  const changed: Product[] = [];
  let unchanged = 0;
  for (const product of present) {
    if (product.shelf_location_id === location.id) {
      unchanged += 1;
      continue;
    }
    // A product that is being moved between bins keeps its shelf counts: the
    // numbers describe how much is on the shop floor, not which bay it sits in.
    changed.push({
      ...product,
      shelf_location_id: location.id,
      updated_at: at,
      version: product.version + 1,
      sync_status: "pending",
    });
  }

  if (changed.length === 0) return { location, assigned: 0, unchanged };

  const audit = auditRow({
    ctx: args.ctx,
    action: "update",
    table: "products",
    recordId: location.id,
    label: `${changed.length} product${changed.length === 1 ? "" : "s"} placed in ${location.bin_code}`,
    before: null,
    after: {
      shelf_location_id: location.id,
      bin_code: location.bin_code,
      product_ids: changed.map((product) => product.id),
      count: changed.length,
    },
    reason: "Placed on the shelf map",
  });

  await db.transaction("rw", [db.products, db.audit_logs, db.outbox], async () => {
    await db.products.bulkPut(changed);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      ...changed.map((product) => outboxRow(args.ctx.business_id, "products", product.id, product)),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return { location, assigned: changed.length, unchanged };
}

/** Take products off the map. The row is updated, never deleted. */
export async function unassignProducts(args: { ctx: ShelfCtx; productIds: string[] }): Promise<{ removed: number }> {
  assertCanWrite("stock");
  assertMayEdit(args.ctx);
  const db = getDb();
  const wanted = [...new Set(args.productIds.filter(Boolean))];
  if (wanted.length === 0) return { removed: 0 };
  const products = await db.products.bulkGet(wanted);
  const at = nowIso();
  const changed: Product[] = [];
  for (const product of products) {
    if (!product || !product.shelf_location_id) continue;
    changed.push({
      ...product,
      shelf_location_id: null,
      qty_on_shelf: null,
      qty_in_store: null,
      shelf_min_qty: null,
      updated_at: at,
      version: product.version + 1,
      sync_status: "pending",
    });
  }
  if (changed.length === 0) return { removed: 0 };

  const audit = auditRow({
    ctx: args.ctx,
    action: "update",
    table: "products",
    recordId: changed[0].id,
    label: `${changed.length} product${changed.length === 1 ? "" : "s"} taken off the shelf map`,
    before: { count: changed.length },
    after: { shelf_location_id: null, product_ids: changed.map((product) => product.id) },
    reason: "Removed from the shelf map",
  });

  await db.transaction("rw", [db.products, db.audit_logs, db.outbox], async () => {
    await db.products.bulkPut(changed);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      ...changed.map((product) => outboxRow(args.ctx.business_id, "products", product.id, product)),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return { removed: changed.length };
}

/* -------------------------------------------------------------------------- */
/* The shelf count                                                             */
/* -------------------------------------------------------------------------- */

export type SetShelfPlanInput = {
  ctx: ShelfCtx;
  product: Product;
  /** Base units on the shop floor. Null clears the split (the shop stops tracking it). */
  onShelf: number | null;
  /** Base units that trigger the refill alert. */
  shelfMinQty: number | null;
};

export type SetShelfPlanResult = {
  product: Product;
  /** What the branch owns — read before and after, and identical by construction. */
  totalStock: number;
  /** The number the shelf holds now; null when the split was cleared. */
  onShelf: number | null;
  inStore: number | null;
};

/**
 * Record how the branch's stock is split between the shop floor and the store.
 *
 * This is the write the restock alert rests on, and the reason it can never
 * change what the shop owns: `stock_levels.quantity` is only **read**. The shelf
 * number is clamped to what exists, the store number is the remainder, and no
 * movement, expense or payment row is written — nothing was bought, sold, lost
 * or moved between branches. What did happen is that someone counted the shelf,
 * and the audit row says who.
 */
export async function setShelfPlan(input: SetShelfPlanInput): Promise<SetShelfPlanResult> {
  assertCanWrite("stock");
  assertMayEdit(input.ctx);
  const db = getDb();
  const level: StockLevel | undefined = await db.stock_levels
    .where("[branch_id+product_id]")
    .equals([input.ctx.branch_id, input.product.id])
    .first();
  const totalStock = Math.max(0, Math.round(level?.quantity ?? 0));

  let onShelf: number | null = null;
  let inStore: number | null = null;
  if (input.onShelf !== null) {
    if (!Number.isFinite(input.onShelf) || input.onShelf < 0) {
      throw new ShelfError("invalid", "A shelf count is zero or more units.");
    }
    if (Math.round(input.onShelf) > totalStock) {
      throw new ShelfError(
        "invalid",
        `${input.product.name}: the shelf cannot hold ${Math.round(input.onShelf)} — ` +
          `the branch has ${totalStock}.`,
      );
    }
    const split = splitOf(totalStock, input.onShelf);
    onShelf = split.onShelf;
    inStore = split.inStore;
  }

  const min =
    input.shelfMinQty === null
      ? null
      : Number.isFinite(input.shelfMinQty) && input.shelfMinQty >= 0
        ? Math.round(input.shelfMinQty)
        : null;
  if (input.shelfMinQty !== null && min === null) {
    throw new ShelfError("invalid", "A refill point is zero or more units.");
  }
  if (min !== null && onShelf === null) {
    throw new ShelfError("invalid", "Count the shelf before setting a refill point.");
  }

  // Re-read the row: the caller's copy may be older than the last placement, and
  // writing a stale product back would silently undo a shelf assignment.
  const current = await db.products.get(input.product.id);
  if (!current || current.deleted_at !== null) {
    throw new ShelfError("missing", "That product is not on this device.");
  }

  const at = nowIso();
  const next: Product = {
    ...current,
    qty_on_shelf: onShelf,
    qty_in_store: inStore,
    shelf_min_qty: min,
    updated_at: at,
    version: current.version + 1,
    sync_status: "pending",
  };

  const audit = auditRow({
    ctx: input.ctx,
    action: "update",
    table: "products",
    recordId: input.product.id,
    label:
      onShelf === null
        ? `Shelf count cleared · ${input.product.name}`
        : `Shelf counted · ${input.product.name} · ${onShelf} on the shelf, ${inStore} in the store`,
    before: {
      qty_on_shelf: current.qty_on_shelf ?? null,
      qty_in_store: current.qty_in_store ?? null,
      shelf_min_qty: current.shelf_min_qty ?? null,
      total_at_branch: totalStock,
    },
    after: { qty_on_shelf: onShelf, qty_in_store: inStore, shelf_min_qty: min, total_at_branch: totalStock },
    reason: "Shelf count",
  });

  await db.transaction("rw", [db.products, db.audit_logs, db.outbox], async () => {
    await db.products.put(next);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(input.ctx.business_id, "products", next.id, next),
      outboxRow(input.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return { product: next, totalStock, onShelf, inStore };
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                       */
/* -------------------------------------------------------------------------- */

export async function listShelfLocations(
  branchId: string,
  includeArchived = false,
): Promise<ShelfLocation[]> {
  const rows = await getDb().shelf_locations.where("branch_id").equals(branchId).toArray();
  return rows.filter((row) => row.deleted_at === null && (includeArchived || row.is_active));
}
