"use client";

/**
 * Inventory write paths (Module 2).
 *
 * Three writes and one rule: a stock number may only change together with the
 * movement that explains it. Every function below writes the stock level, the
 * append-only movement, the audit row and the outbox rows in one Dexie
 * transaction, so a phone that dies mid-write cannot leave the shelf count
 * disagreeing with its history.
 *
 * Money rules:
 *  - Receiving stock moves the *weighted average* cost, never the shelf price.
 *  - Damaged or expired stock is written off at the current average cost; the
 *    loss is real money and must carry a human reason.
 *  - Paying a supplier on delivery records an expense + a payment row, exactly
 *    like any other cash leaving the drawer.
 */
import { getDb } from "./index";
import { openShiftId } from "./shift";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { nextPoNo } from "@/lib/inventory/purchase-order";
import {
  COST_SCALE,
  calculateWeightedCost,
  toBaseUnits,
  UnitError,
} from "@/lib/inventory/units";
import { planShelfTake, reconstructedBatch } from "@/lib/inventory/stock";
import type { PaymentMethod, UserRole } from "@/lib/domain";
import type {
  Expense,
  Payment,
  Product,
  ProductSellingUnit,
  PurchaseOrder,
  PurchaseOrderChannel,
  PurchaseOrderItem,
  StockBatch,
  StockLevel,
  StockMovement,
  Supplier,
} from "@/types/domain";

export type InventoryCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class InventoryError extends Error {
  constructor(public code: "invalid" | "stock" | "reason" | "permission", message: string) {
    super(message);
    this.name = "InventoryError";
  }
}

const nowIso = () => new Date().toISOString();
/** Money to four decimals — costs per base unit, never float fuzz. */
const round4 = (n: number) => Math.round(n * COST_SCALE) / COST_SCALE;

type MovementDraft = Omit<StockMovement, "sync_status" | "version" | "created_at" | "updated_at" | "deleted_at" | "last_device_id">;

function movementRow(draft: MovementDraft): StockMovement {
  const at = draft.occurred_at;
  return {
    ...draft,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };
}

function auditRow(args: {
  ctx: InventoryCtx;
  action: "stock_adjustment" | "insert" | "update";
  table: string;
  recordId: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
}) {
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
    sync_status: "pending" as const,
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
/* Restock                                                                     */
/* -------------------------------------------------------------------------- */

export type RestockLine = {
  product: Product;
  /** How many packages arrived: 3 sacks, 12 cartons, 40 pieces. */
  quantity: number;
  /** The package that was delivered. Defaults to the product's own pack. */
  unit?: ProductSellingUnit | null;
  /** What the supplier charged for this delivery, per PACKAGE. */
  unitCost: number;
  /**
   * What the whole line cost on the invoice (UGX). Preferred over `unitCost`
   * whenever the owner typed the money they actually paid: dividing a line's
   * true cost by its package count and multiplying back would lose shillings,
   * and a batch cost that does not add up to the invoice is a phantom profit.
   */
  lineTotal?: number | null;
  /** New batch date, ISO YYYY-MM-DD. Replaces the shelf's current batch date. */
  expiryDate?: string | null;
  /** The supplier's lot number for THIS line, when it differs per product. */
  batchNumber?: string | null;
  /**
   * A new shelf price for the pack received, in UGX — set when the scan sheet
   * says "the supplier raised his price, so I raised mine".
   *
   * It is written **inside the same transaction** as the stock movement, because
   * a price that lands without its stock (or stock without the price the shop
   * was shown) is a receipt the owner cannot reproduce. The product's own
   * `sell_price` follows when this pack is the one the till opens on.
   */
  retailPrice?: number | null;
};

export type ReceiveStockInput = {
  ctx: InventoryCtx;
  supplierId?: string | null;
  lines: RestockLine[];
  /** Supplier batch/lot printed on the delivery note (pharmacy, beverages). */
  batchNumber?: string | null;
  invoiceRef?: string | null;
  note?: string | null;
  /** Pay the supplier now (cash / MoMo) instead of running a tab. */
  paid?: boolean;
  method?: PaymentMethod;
};

export type ReceiveStockResult = {
  receiptNo: string;
  totalCost: number;
  itemsReceived: number;
  supplierName: string | null;
  expenseId: string | null;
  movements: StockMovement[];
};

export async function receiveStock(input: ReceiveStockInput): Promise<ReceiveStockResult> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("stock");
  const { ctx, lines } = input;
  if (!can(ctx.role, "stock.adjust")) {
    throw new InventoryError("permission", "Only an Owner or Manager can receive stock.");
  }
  if (lines.length === 0) throw new InventoryError("invalid", "Add at least one product to the delivery.");

  for (const line of lines) {
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
      throw new InventoryError("invalid", `${line.product.name}: quantity must be more than zero.`);
    }
    if (!Number.isFinite(line.unitCost) || line.unitCost < 0) {
      throw new InventoryError("invalid", `${line.product.name}: buying price cannot be negative.`);
    }
    if (line.lineTotal != null && (!Number.isFinite(line.lineTotal) || line.lineTotal < 0)) {
      throw new InventoryError("invalid", `${line.product.name}: the line cost cannot be negative.`);
    }
    // A pharmacy or a milk crate is worthless without a date: the batch is what
    // FEFO picks from and what "expiring soon" counts, so an expiry-tracked
    // product cannot enter the shelf anonymously.
    if (line.product.expiry_tracked && !line.expiryDate) {
      throw new InventoryError(
        "invalid",
        `${line.product.name}: this category tracks expiry — enter the date on the package.`,
      );
    }
  }

  const db = getDb();
  const at = nowIso();
  const supplier = input.supplierId ? await db.suppliers.get(input.supplierId) : undefined;
  const unitsByProduct = new Map<string, ProductSellingUnit[]>();
  const unitsFor = async (product: Product) => {
    if (!unitsByProduct.has(product.id)) {
      unitsByProduct.set(
        product.id,
        await db.product_units.where("product_id").equals(product.id).toArray(),
      );
    }
    return unitsByProduct.get(product.id) ?? [];
  };
  /** The pack the delivery arrived in: the one asked for, else the product's own. */
  const packFor = async (line: RestockLine): Promise<{ unit: ProductSellingUnit | null; multiplier: number }> => {
    if (line.unit) return { unit: line.unit, multiplier: line.unit.base_unit_multiplier };
    const units = await unitsFor(line.product);
    const fallback = units.find((u) => u.is_default_sale_unit) ?? units[0] ?? null;
    return { unit: fallback, multiplier: fallback?.base_unit_multiplier ?? 1 };
  };
  // Batches are numbered from the delivery note when there is one; otherwise
  // they fall back to the GRN, which is only known once the rows are built.
  const receiptPlaceholder = `B-${at.slice(2, 10).replace(/-/g, "")}`;

  // Build everything first: the transaction below must contain no awaiting on
  // user input and no early exits.
  const movements: StockMovement[] = [];
  const levels: StockLevel[] = [];
  const batches: StockBatch[] = [];
  /** Pack price changes that ride with this delivery. */
  const pricedUnits: ProductSellingUnit[] = [];
  const pricedProducts: Product[] = [];
  /**
   * Levels written by *earlier lines of this same delivery*. Two lines of one
   * product (a crate of bottles and a loose dozen, say) must add up; reading the
   * shelf again for the second line would start from the pre-delivery count and
   * silently swallow the first.
   */
  const pendingLevels = new Map<string, StockLevel>();
  let totalCost = 0;
  let itemsReceived = 0;

  for (const line of lines) {
    const level =
      pendingLevels.get(line.product.id) ??
      (await db.stock_levels
        .where("[branch_id+product_id]")
        .equals([ctx.branch_id, line.product.id])
        .first());
    const current = level?.quantity ?? 0;
    const currentCostMicros =
      level?.avg_cost_per_base_unit != null
        ? Math.round(level.avg_cost_per_base_unit * COST_SCALE)
        : Math.round((line.product.cost_price ?? 0) * COST_SCALE);
    const { multiplier, unit } = await packFor(line);
    // Packages in, base units out — the only conversion in the intake path.
    let qty: number;
    try {
      qty = toBaseUnits(Math.round(line.quantity), multiplier);
    } catch (err) {
      if (err instanceof UnitError) throw new InventoryError("invalid", `${line.product.name}: ${err.message}`);
      throw err;
    }
    const unitCost = Math.round(line.unitCost);
    const lineMoney =
      line.lineTotal != null
        ? Math.round(line.lineTotal)
        : Math.round(line.quantity) * unitCost;
    // The batch's cost per base unit comes from the money actually paid, so a
    // carton of 100 for UGX 25 000 is 250 micros per piece — not 250.5.
    const receivedCostMicros =
      qty > 0 ? Math.round((lineMoney * COST_SCALE) / qty) : 0;
    const weighted = calculateWeightedCost({
      onHandBase: current,
      averageCostMicros: currentCostMicros,
      receivedBase: qty,
      receivedCostMicros,
    });
    const avgCost = Math.round(weighted.avgCostMicros / COST_SCALE);

    totalCost += lineMoney;
    itemsReceived += qty;

    const after = current + qty;
    movements.push(
      movementRow({
        id: newId("mv"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        product_id: line.product.id,
        movement_type: "purchase_in",
        quantity: qty,
        unit_cost: round4(weighted.avgCostMicros / COST_SCALE),
        batch_id: null,
        quantity_after: after,
        reference_type: "purchase",
        reference_id: input.invoiceRef?.trim() || null,
        reason: null,
        note: supplier
          ? `Restock from ${supplier.name}${input.invoiceRef ? ` · ${input.invoiceRef}` : ""}`
          : "Restock",
        created_by: ctx.staff.id,
        created_by_name: ctx.staff.full_name,
        occurred_at: at,
        device_id: null,
      }),
    );

    const nextLevel: StockLevel = {
      id: level?.id ?? `sl_${ctx.branch_id}_${line.product.id}`,
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      product_id: line.product.id,
      quantity: after,
      reorder_level: level?.reorder_level ?? line.product.reorder_level,
      avg_cost: avgCost,
      avg_cost_per_base_unit: round4(weighted.avgCostMicros / COST_SCALE),
      updated_at: at,
      sync_status: "pending",
    };
    levels.push(nextLevel);
    pendingLevels.set(line.product.id, nextLevel);

    // A delivery is its own batch: its own cost, its own expiry date. This is
    // what lets the shop write off the oldest milk without touching the crate
    // that arrived this morning.
    batches.push({
      id: newId("bat"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      product_id: line.product.id,
      supplier_id: input.supplierId ?? line.product.supplier_id ?? null,
      batch_number:
        line.batchNumber?.trim() ||
        input.batchNumber?.trim() ||
        input.invoiceRef?.trim() ||
        receiptPlaceholder,
      expiry_date: line.expiryDate ?? null,
      // What one base unit cost on this delivery: a 50 kg sack at 180 000 is
      // 3.6000 per gram, and that is the number profit is computed from.
      buying_cost_per_base_unit: round4(receivedCostMicros / COST_SCALE),
      initial_base_qty: qty,
      remaining_base_qty: qty,
      received_at: at.slice(0, 10),
      note: unit ? `Received as ${Math.round(line.quantity)} × ${unit.unit_name}` : null,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    });

    // The price the shop typed on the scan sheet is part of the same write.
    if (line.retailPrice != null && unit && Number.isFinite(line.retailPrice)) {
      const retailPrice = Math.max(0, Math.round(line.retailPrice));
      if (retailPrice !== unit.retail_price) {
        const priced: ProductSellingUnit = {
          ...unit,
          retail_price: retailPrice,
          sync_status: "pending",
          version: (unit.version ?? 1) + 1,
          updated_at: at,
        };
        pricedUnits.push(priced);
        if (unit.is_default_sale_unit) {
          pricedProducts.push({
            ...line.product,
            sell_price: retailPrice,
            sync_status: "pending",
            version: (line.product.version ?? 1) + 1,
            updated_at: at,
          });
        }
      }
    }
  }

  const receiptNo = `GRN-${at.slice(2, 10).replace(/-/g, "")}-${String(
    (await db.stock_movements.count()) % 1000,
  ).padStart(3, "0")}`;

  // Back-fill the GRN number now that it exists.
  for (const mv of movements) {
    mv.note = `${mv.note} · ${receiptNo}`;
  }
  for (const batch of batches) {
    if (batch.batch_number === receiptPlaceholder) batch.batch_number = receiptNo;
  }

  const totalQtyBefore = levels.reduce((sum, lvl) => {
    const mv = movements.find((m) => m.product_id === lvl.product_id)!;
    return sum + (lvl.quantity - mv.quantity);
  }, 0);

  const audit = auditRow({
    ctx,
    action: "stock_adjustment",
    table: "stock_movements",
    recordId: movements[0].id,
    label: `Restock ${receiptNo}${supplier ? ` from ${supplier.name}` : ""} · ${lines.length} product${lines.length === 1 ? "" : "s"} · UGX ${totalCost.toLocaleString("en-UG")}`,
    before: { units_on_hand: totalQtyBefore },
    after: {
      units_on_hand: totalQtyBefore + itemsReceived,
      units_received: itemsReceived,
      value: totalCost,
      supplier: supplier?.name ?? null,
      invoice_ref: input.invoiceRef ?? null,
      avg_costs: levels.map((lvl) => ({ product_id: lvl.product_id, avg_cost: lvl.avg_cost })),
    },
    reason: input.note?.trim() || null,
  });

  let expense: Expense | null = null;
  let payment: Payment | null = null;

  if (input.paid && totalCost > 0) {
    const method = input.method ?? "cash";
    // The delivery and the drawer it was paid from belong to the same shift.
    const shiftId = await openShiftId(ctx.business_id, ctx.branch_id);
    expense = {
      id: newId("exp"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      category: "stock_purchase",
      description: `Stock purchase ${receiptNo}${supplier ? ` — ${supplier.name}` : ""}`,
      amount: totalCost,
      payment_method: method,
      paid_to: supplier?.name ?? null,
      spent_by: ctx.staff.id,
      spent_by_name: ctx.staff.full_name,
      spent_at: at,
      receipt_ref: input.invoiceRef ?? null,
      is_recurring: false,
      shift_id: shiftId,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    };
    payment = {
      id: newId("pay"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      sale_id: null,
      customer_id: null,
      expense_id: expense.id,
      direction: "out",
      method,
      amount: totalCost,
      reference: input.invoiceRef ?? null,
      provider_tx_id: null,
      momo_sender_name: null,
      momo_sender_phone: null,
      received_by: ctx.staff.id,
      received_by_name: ctx.staff.full_name,
      paid_at: at,
      reconciled: method === "cash",
      momo_message_id: null,
      escrow_id: null,
      note: expense.description,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    };
  }

  await db.transaction(
    "rw",
    [
      db.stock_levels,
      db.stock_batches,
      db.stock_movements,
      db.audit_logs,
      db.outbox,
      db.expenses,
      db.payments,
      db.product_units,
      db.products,
    ],
    async () => {
      await db.stock_levels.bulkPut(levels);
      await db.stock_batches.bulkPut(batches);
      await db.stock_movements.bulkPut(movements);
      if (pricedUnits.length > 0) await db.product_units.bulkPut(pricedUnits);
      if (pricedProducts.length > 0) await db.products.bulkPut(pricedProducts);
      await db.audit_logs.put(audit);
      await db.outbox.bulkAdd([
        ...movements.map((m) => outbox(ctx.business_id, "stock_movements", m.id, m)),
        ...levels.map((l) => outbox(ctx.business_id, "stock_levels", l.id, l)),
        ...batches.map((b) => outbox(ctx.business_id, "stock_batches", b.id, b)),
        ...pricedUnits.map((u) => outbox(ctx.business_id, "product_units", u.id, u)),
        ...pricedProducts.map((p) => outbox(ctx.business_id, "products", p.id, p)),
      ]);
      if (expense) {
        await db.expenses.put(expense);
        await db.outbox.add(outbox(ctx.business_id, "expenses", expense.id, expense));
      }
      if (payment) {
        await db.payments.put(payment);
        await db.outbox.add(outbox(ctx.business_id, "payments", payment.id, payment));
      }
    },
  );

  return {
    receiptNo,
    totalCost,
    itemsReceived,
    supplierName: supplier?.name ?? null,
    expenseId: expense?.id ?? null,
    movements,
  };
}

/* -------------------------------------------------------------------------- */
/* Wastage                                                                     */
/* -------------------------------------------------------------------------- */

export type WastageLine = {
  product: Product;
  /** Packages written off (2 sacks, 3 pieces). Converted to base units here. */
  quantity: number;
  unit?: ProductSellingUnit | null;
};
export type WastageKind = "damaged" | "expired" | "lost";

export type WastageInput = {
  ctx: InventoryCtx;
  lines: WastageLine[];
  /** Why the stock is gone. Required — this is the audit trail, not a note field. */
  reason: string;
  kind: WastageKind;
};

export type WastageResult = {
  writtenOffValue: number;
  units: number;
  movements: StockMovement[];
  auditId: string;
};

const WASTAGE_MOVEMENT: Record<WastageKind, StockMovement["movement_type"]> = {
  damaged: "damage",
  expired: "expiry_writeoff",
  lost: "adjustment",
};

/** "1 × Sack 50kg + 3 × Half Kg (500g)" — the first two lines, then a count. */
function describeWastageLines(
  lines: { quantity: number; unit: string | null; base_qty: number }[],
): string {
  const shown = lines.slice(0, 2).map((l) => `${l.quantity} × ${l.unit ?? `${l.base_qty} units`}`);
  const rest = lines.length - shown.length;
  return rest > 0 ? `${shown.join(" + ")} + ${rest} more` : shown.join(" + ");
}

export async function recordWastage(input: WastageInput): Promise<WastageResult> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("stock");
  const { ctx } = input;
  if (!can(ctx.role, "stock.adjust")) {
    throw new InventoryError("permission", "Only an Owner or Manager can write off stock.");
  }
  const reason = input.reason?.trim() ?? "";
  if (reason.length < 5) {
    throw new InventoryError("reason", "A reason is required — say what happened, not just \"lost\".");
  }
  if (input.lines.length === 0) {
    throw new InventoryError("invalid", "Select at least one product to write off.");
  }

  const db = getDb();
  const at = nowIso();
  const movements: StockMovement[] = [];
  const levels: StockLevel[] = [];
  const batchWrites: StockBatch[] = [];
  let value = 0;
  let units = 0;
  /** Each line as the owner counted it: "1 × Sack 50kg", not "50 000 g". */
  const lineDetails: { product_id: string; product_name: string; quantity: number; unit: string | null; base_qty: number }[] = [];

  for (const line of input.lines) {
    const packs = Math.round(line.quantity);
    if (!Number.isFinite(packs) || packs <= 0) {
      throw new InventoryError("invalid", `${line.product.name}: quantity must be more than zero.`);
    }
    const unitsForProduct = await db.product_units
      .where("product_id")
      .equals(line.product.id)
      .toArray();
    const pack =
      line.unit ??
      unitsForProduct.find((u) => u.is_default_sale_unit) ??
      unitsForProduct[0] ??
      null;
    const qty = toBaseUnits(packs, pack?.base_unit_multiplier ?? 1);
    const level = await db.stock_levels
      .where("[branch_id+product_id]")
      .equals([ctx.branch_id, line.product.id])
      .first();
    const current = level?.quantity ?? 0;
    if (qty > current) {
      throw new InventoryError(
        "stock",
        `${line.product.name}: only ${current} on the shelf, cannot write off ${qty}.`,
      );
    }
    const avgCostPerBase = level?.avg_cost_per_base_unit ?? line.product.cost_price;
    value += Math.round(qty * avgCostPerBase);
    units += qty;
    lineDetails.push({
      product_id: line.product.id,
      product_name: line.product.name,
      quantity: packs,
      unit: pack?.unit_name ?? null,
      base_qty: qty,
    });

    // FEFO: the stock that dies first is the stock that leaves first. The
    // planner is the same function the till uses, so a write-off and a sale
    // can never disagree about which sack they emptied.
    const batches = await db.stock_batches
      .where("[branch_id+product_id]")
      .equals([ctx.branch_id, line.product.id])
      .toArray();
    const plan = planShelfTake({
      quantityOnHand: current,
      batches: batches.map((b) => ({
        id: b.id,
        remaining_base_qty: b.remaining_base_qty,
        expiry_date: b.expiry_date,
        received_at: b.received_at,
      })),
      baseQty: qty,
    });
    const nextById = new Map(plan.batches.map((b) => [b.id, b.remaining_base_qty]));
    for (const batch of batches) {
      const next = nextById.get(batch.id);
      // Empty batches stay behind with zero remaining: the row is the record
      // of what was written off and when, and the server trigger does the same.
      if (next !== undefined && next !== batch.remaining_base_qty) {
        batchWrites.push({ ...batch, remaining_base_qty: next });
      }
    }
    // Stock the shelf had but no batch explained — onboarded before opening
    // batches were written. Write it down now, or the loss can never be valued
    // against a batch and the drift compounds with every write-off.
    if (plan.unexplained > 0) {
      batchWrites.push(
        reconstructedBatch({
          id: newId("bat"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          product_id: line.product.id,
          supplier_id: line.product.supplier_id ?? null,
          shelfBefore: current,
          taken: qty,
          costPerBaseUnit: avgCostPerBase,
          at,
          note: "Shelf count reconstructed at write-off",
        }),
      );
    }

    movements.push(
      movementRow({
        id: newId("mv"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        product_id: line.product.id,
        movement_type: WASTAGE_MOVEMENT[input.kind],
        quantity: -qty,
        unit_cost: avgCostPerBase,
        batch_id: plan.takes[0]?.batch_id ?? null,
        quantity_after: current - qty,
        reference_type: "manual",
        reference_id: null,
        reason,
        note:
          input.kind === "expired"
            ? "Expired stock written off"
            : input.kind === "damaged"
              ? "Damaged stock written off"
              : "Stock missing",
        created_by: ctx.staff.id,
        created_by_name: ctx.staff.full_name,
        occurred_at: at,
        device_id: null,
      }),
    );

    levels.push({
      id: level?.id ?? `sl_${ctx.branch_id}_${line.product.id}`,
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      product_id: line.product.id,
      quantity: current - qty,
      reorder_level: level?.reorder_level ?? line.product.reorder_level,
      avg_cost: Math.round(avgCostPerBase),
      avg_cost_per_base_unit: round4(avgCostPerBase),
      updated_at: at,
      sync_status: "pending",
    });
  }

  const audit = auditRow({
    ctx,
    action: "stock_adjustment",
    table: "stock_movements",
    recordId: movements[0].id,
    label: `${input.kind === "expired" ? "Expired" : input.kind === "damaged" ? "Damaged" : "Missing"} stock written off · ${describeWastageLines(lineDetails)} · UGX ${value.toLocaleString("en-UG")}`,
    before: { units },
    after: {
      units_written_off: units,
      value,
      kind: input.kind,
      products: movements.map((m) => ({ product_id: m.product_id, quantity: m.quantity })),
      // The pack the owner counted, kept so the audit trail can be read back in
      // the shop's own words months later.
      lines: lineDetails,
    },
    reason,
  });

  await db.transaction(
    "rw",
    [db.stock_levels, db.stock_batches, db.stock_movements, db.audit_logs, db.outbox],
    async () => {
    await db.stock_levels.bulkPut(levels);
    if (batchWrites.length) await db.stock_batches.bulkPut(batchWrites);
    await db.stock_movements.bulkPut(movements);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      ...movements.map((m) => outbox(ctx.business_id, "stock_movements", m.id, m)),
      ...levels.map((l) => outbox(ctx.business_id, "stock_levels", l.id, l)),
      outbox(ctx.business_id, "audit_logs", audit.id, audit),
    ]);
    },
  );

  return { writtenOffValue: value, units, movements, auditId: audit.id };
}

/* -------------------------------------------------------------------------- */
/* Purchase orders                                                             */
/* -------------------------------------------------------------------------- */

export type CreatePurchaseOrderInput = {
  ctx: InventoryCtx;
  supplier: Supplier;
  items: PurchaseOrderItem[];
  channel: PurchaseOrderChannel;
  message: string;
  note?: string | null;
  /** The number already printed on the message the supplier receives. */
  poNo?: string;
};

export function canOrderSupplies(role: UserRole): boolean {
  return can(role, "supplier.order");
}

/** Persists the order in the PO book. Status is `sent` only for real channels. */
export async function createPurchaseOrder(input: CreatePurchaseOrderInput): Promise<PurchaseOrder> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("stock");
  const { ctx } = input;
  if (!canOrderSupplies(ctx.role)) {
    throw new InventoryError("permission", "Only the Owner can send supplier orders.");
  }
  if (input.items.length === 0) {
    throw new InventoryError("invalid", "Pick at least one low-stock item to order.");
  }
  for (const item of input.items) {
    if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
      throw new InventoryError("invalid", `${item.name}: order quantity must be more than zero.`);
    }
  }

  const db = getDb();
  const at = nowIso();
  const existing = await db.purchase_orders.where("business_id").equals(ctx.business_id).toArray();
  const total = input.items.reduce((sum, i) => sum + i.quantity * i.unit_cost, 0);
  const sent = input.channel !== "manual";

  const order: PurchaseOrder = {
    id: newId("po"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    supplier_id: input.supplier.id,
    supplier_name: input.supplier.name,
    po_no: input.poNo ?? nextPoNo(existing),
    status: sent ? "sent" : "draft",
    channel: input.channel,
    items: input.items,
    item_count: input.items.length,
    total,
    message: input.message,
    note: input.note?.trim() || null,
    created_by: ctx.staff.id,
    created_by_name: ctx.staff.full_name,
    sent_at: sent ? at : null,
    received_at: null,
    created_at: at,
    updated_at: at,
  };

  const audit = auditRow({
    ctx,
    action: "insert",
    table: "purchase_orders",
    recordId: order.id,
    label: `${order.po_no} ${sent ? `sent via ${input.channel}` : "saved as draft"} · ${input.supplier.name} · UGX ${total.toLocaleString("en-UG")}`,
    after: {
      supplier_id: input.supplier.id,
      items: input.items.length,
      total,
      channel: input.channel,
      status: order.status,
    },
  });

  await db.transaction("rw", db.purchase_orders, db.audit_logs, db.outbox, async () => {
    await db.purchase_orders.put(order);
    await db.audit_logs.put(audit);
    await db.outbox.add(outbox(ctx.business_id, "purchase_orders", order.id, order));
  });

  return order;
}

/** Called after the USSD session or the WhatsApp share actually completes. */
export async function markOrderSent(args: {
  ctx: InventoryCtx;
  order: PurchaseOrder;
  channel: PurchaseOrderChannel;
}): Promise<PurchaseOrder> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("stock");
  const db = getDb();
  const at = nowIso();
  const updated: PurchaseOrder = {
    ...args.order,
    status: "sent",
    channel: args.channel,
    sent_at: args.order.sent_at ?? at,
    updated_at: at,
  };

  const audit = auditRow({
    ctx: args.ctx,
    action: "update",
    table: "purchase_orders",
    recordId: updated.id,
    label: `${updated.po_no} sent to ${updated.supplier_name} via ${args.channel}`,
    before: { status: args.order.status },
    after: { status: "sent", channel: args.channel },
  });

  await db.transaction("rw", db.purchase_orders, db.audit_logs, db.outbox, async () => {
    await db.purchase_orders.put(updated);
    await db.audit_logs.put(audit);
    await db.outbox.add(outbox(args.ctx.business_id, "purchase_orders", updated.id, updated));
  });

  return updated;
}

/** The delivery actually arrived — closes the loop back to the stock-in modal. */
export async function markOrderReceived(args: {
  ctx: InventoryCtx;
  order: PurchaseOrder;
}): Promise<PurchaseOrder> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("stock");
  const db = getDb();
  const at = nowIso();
  const updated: PurchaseOrder = {
    ...args.order,
    status: "received",
    received_at: at,
    updated_at: at,
  };

  const audit = auditRow({
    ctx: args.ctx,
    action: "update",
    table: "purchase_orders",
    recordId: updated.id,
    label: `${updated.po_no} received from ${updated.supplier_name}`,
    before: { status: args.order.status },
    after: { status: "received" },
  });

  await db.transaction("rw", db.purchase_orders, db.audit_logs, db.outbox, async () => {
    await db.purchase_orders.put(updated);
    await db.audit_logs.put(audit);
    await db.outbox.add(outbox(args.ctx.business_id, "purchase_orders", updated.id, updated));
  });

  return updated;
}
