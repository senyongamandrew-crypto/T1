"use client";

/**
 * Catalogue write paths — products, their package ladders, and suppliers.
 *
 * These are the writes behind the Product & Packaging Builder. They exist as a
 * separate module from `inventory.ts` because they change the *shape* of the
 * catalogue rather than the level of a shelf, and they carry rules of their own:
 *
 *  - A product has one base unit and a ladder of packages with whole-number
 *    multipliers. No duplicates per pack size, no fractional stock.
 *  - Exactly one rung is the till's default. Two defaults means the till picks
 *    one at random and the margin column lies.
 *  - Wholesale only exists with a threshold, and a wholesale price above the
 *    retail one is a typo the shop would lose money on every single day.
 *  - A barcode belongs to one pack of one product across the whole business.
 *  - Removing a rung never deletes it: sales history points at it. It is
 *    deactivated, so yesterday's receipt still says "Half Kg (500g)".
 *  - Opening stock is a batch like any other, with its cost per base unit
 *    derived from what the owner actually paid, so day one already has a
 *    truthful stock value.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import { COST_SCALE } from "@/lib/inventory/units";
import { packLabelForSave, packName, piecesProblem, retailForPack, safePieces } from "@/lib/inventory/packs";
import { barcodeKey } from "@/lib/inventory/barcode";
import { normaliseServingPrices } from "@/lib/pos/serving";
import { normaliseDepositUgx } from "@/lib/pos/deposits";
import type {
  ChoiceGroup,
  ItemRole,
  Product,
  ProductCondition,
  ProductRole,
  ProductSellingUnit,
  ProductUnit,
  ServingPrice,
  StockBatch,
  StockLevel,
  StockMovement,
  Supplier,
} from "@/types/domain";
import { cleanChoiceGroups } from "@/lib/menu/kitchen";
import { republishIfAuto } from "./marketing";
import type { InventoryCtx } from "./inventory";

export type CatalogErrorCode =
  | "invalid"
  | "duplicate"
  | "barcode"
  | "price"
  | "permission";

export class CatalogError extends Error {
  constructor(
    public code: CatalogErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CatalogError";
  }
}

const nowIso = () => new Date().toISOString();
const round4 = (n: number) => Math.round(n * COST_SCALE) / COST_SCALE;

function auditRow(args: {
  ctx: InventoryCtx;
  action: "insert" | "update";
  table: string;
  recordId: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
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
    reason: null,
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
/* Suppliers                                                                   */
/* -------------------------------------------------------------------------- */

export type NewSupplierInput = {
  ctx: InventoryCtx;
  name: string;
  phone: string;
  contact_name?: string | null;
  terms?: string | null;
  district?: string | null;
};

/**
 * A supplier added at the moment a lorry is being unloaded. The phone number is
 * required: a supplier without one cannot be called when the next order is due,
 * and the purchase-order book is built on that number.
 */
export async function createSupplier(input: NewSupplierInput): Promise<Supplier> {
  const name = input.name.trim();
  const phone = input.phone.trim();
  if (name.length < 2) throw new CatalogError("invalid", "Give the supplier a name.");
  if (phone.replace(/\D/g, "").length < 9) {
    throw new CatalogError("invalid", "A supplier needs a phone number for the next order.");
  }

  const db = getDb();
  const existing = await db.suppliers
    .where("business_id")
    .equals(input.ctx.business_id)
    .filter((s) => s.name.toLowerCase() === name.toLowerCase())
    .first();
  if (existing) throw new CatalogError("duplicate", `${existing.name} is already in the book.`);

  const at = nowIso();
  const supplier: Supplier = {
    id: newId("sup"),
    business_id: input.ctx.business_id,
    name,
    contact_name: input.contact_name?.trim() || null,
    phone,
    district: input.district?.trim() || null,
    terms: input.terms?.trim() || null,
    lead_days: 2,
    is_active: true,
    notes: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", [db.suppliers, db.audit_logs, db.outbox], async () => {
    await db.suppliers.add(supplier);
    await db.audit_logs.add(
      auditRow({
        ctx: input.ctx,
        action: "insert",
        table: "suppliers",
        recordId: supplier.id,
        label: `New supplier ${name}`,
        after: { name, phone, terms: supplier.terms },
      }),
    );
    await db.outbox.add(outbox(input.ctx.business_id, "suppliers", supplier.id, supplier));
  });

  return supplier;
}

/* -------------------------------------------------------------------------- */
/* The package ladder                                                          */
/* -------------------------------------------------------------------------- */

export type UnitDraft = {
  /** Present when the rung already exists — its id is then kept. */
  id?: string;
  unit_name: string;
  base_unit_multiplier: number;
  retail_price: number;
  wholesale_price: number | null;
  wholesale_min_qty: number | null;
  barcode: string | null;
  is_default_sale_unit: boolean;
};

export function validateLadder(
  units: UnitDraft[],
  /**
   * Raw stock has no selling price: a kilo of chicken is bought, not sold at the
   * till. Every other row must name what one unit sells for.
   */
  opts: { allowZeroPrice?: boolean } = {},
): void {
  if (units.length === 0) {
    throw new CatalogError("invalid", "Add at least one package size.");
  }
  const multipliers = new Set<number>();
  for (const unit of units) {
    const name = unit.unit_name.trim();
    if (name.length < 2) throw new CatalogError("invalid", "Every package size needs a name.");
    if (!Number.isInteger(unit.base_unit_multiplier) || unit.base_unit_multiplier < 1) {
      throw new CatalogError(
        "invalid",
        `${name}: the multiplier must be a whole number of base units.`,
      );
    }
    if (multipliers.has(unit.base_unit_multiplier)) {
      throw new CatalogError(
        "invalid",
        `Two packages cannot both be ${unit.base_unit_multiplier} base units — the till could not tell them apart.`,
      );
    }
    multipliers.add(unit.base_unit_multiplier);
    const priceFloor = opts.allowZeroPrice ? 0 : 1;
    if (!Number.isFinite(unit.retail_price) || unit.retail_price < priceFloor) {
      throw new CatalogError("price", `${name}: put a selling price above zero.`);
    }
    if (!Number.isInteger(unit.retail_price)) {
      throw new CatalogError("price", `${name}: prices are whole shillings.`);
    }
    const min = unit.wholesale_min_qty ?? 0;
    if (unit.wholesale_price != null) {
      if (!Number.isInteger(unit.wholesale_price) || unit.wholesale_price <= 0) {
        throw new CatalogError("price", `${name}: a wholesale price must be whole shillings.`);
      }
      if (unit.wholesale_price >= unit.retail_price) {
        throw new CatalogError(
          "price",
          `${name}: the wholesale price must be below the retail price, otherwise nobody saves anything.`,
        );
      }
      if (!Number.isInteger(min) || min < 1) {
        throw new CatalogError(
          "price",
          `${name}: say how many packages trigger the wholesale price.`,
        );
      }
    }
  }
  const defaults = units.filter((u) => u.is_default_sale_unit).length;
  if (defaults !== 1) {
    throw new CatalogError(
      "invalid",
      "Pick exactly one package as the one the till starts on.",
    );
  }
}

/** Every barcode on the ladder, checked against the rest of the business. */
async function assertBarcodesFree(
  businessId: string,
  productId: string | null,
  units: UnitDraft[],
): Promise<void> {
  const db = getDb();
  // Compared through the same normalisation the scanner uses, so " 00123 " and
  // "00123" are one sticker — and a leading zero is never dropped by a number.
  const wanted = units
    .map((u) => barcodeKey(u.barcode))
    .filter((key) => key.length > 0);
  if (wanted.length === 0) return;
  if (new Set(wanted).size !== wanted.length) {
    throw new CatalogError("barcode", "Two package sizes cannot share one barcode.");
  }
  const clash = await db.product_units
    .where("business_id")
    .equals(businessId)
    .filter((u) => u.product_id !== productId && wanted.includes(barcodeKey(u.barcode)))
    .first();
  if (clash) {
    throw new CatalogError("barcode", `That barcode already belongs to another product.`);
  }
  // A product may also carry a barcode of its own (older imports put it there).
  const productClash = await db.products
    .where("business_id")
    .equals(businessId)
    .filter((p) => p.id !== productId && wanted.includes(barcodeKey(p.barcode)))
    .first();
  if (productClash) {
    throw new CatalogError("barcode", `That barcode already belongs to another product.`);
  }
}

function unitRow(args: {
  ctx: InventoryCtx;
  productId: string;
  unit: UnitDraft;
  index: number;
  at: string;
}): ProductSellingUnit {
  const { ctx, productId, unit, index, at } = args;
  return {
    id: unit.id ?? newId("pu"),
    business_id: ctx.business_id,
    branch_id: null,
    product_id: productId,
    unit_name: unit.unit_name.trim(),
    unit_name_lg: null,
    base_unit_multiplier: unit.base_unit_multiplier,
    retail_price: Math.round(unit.retail_price),
    wholesale_price: unit.wholesale_price != null ? Math.round(unit.wholesale_price) : null,
    wholesale_min_qty: unit.wholesale_price != null ? Math.round(unit.wholesale_min_qty ?? 1) : null,
    barcode: unit.barcode?.trim() || null,
    is_default_sale_unit: unit.is_default_sale_unit,
    sort_order: index,
    is_active: true,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };
}

/* -------------------------------------------------------------------------- */
/* One pack, saved on the product it was bought for                            */
/* -------------------------------------------------------------------------- */

export type SavePackInput = {
  ctx: InventoryCtx;
  productId: string;
  /** "Carton", "Box", "Bale"… — the count is written into the name by `packName`. */
  label: string;
  /** Whole pieces in one pack. */
  pieces: number;
};

/**
 * Put a pack on one product's ladder, from the intake line that needed it.
 *
 * This is the "Carton (24 pcs)" a shop discovers while unloading: the product
 * already sold 100-piece cartons, this delivery came in 24s, and the till has to
 * be able to sell the 24s tomorrow. The row is written to `product_units` for
 * **that product only** — no other product's ladder moves — so the next restock
 * of the same item finds the pack already there.
 *
 * Rules:
 *   · idempotent by piece count — asking twice returns the row that exists, and
 *     nothing is written the second time;
 *   · the price per piece is copied from the ladder the shop already sells on
 *     (or from the pack's own cost when the ladder is silent), so adding a
 *     buying pack never invents a new margin;
 *   · a deactivated row of the same size is revived rather than duplicated —
 *     sales history still points at it;
 *   · audited and queued like any other catalogue change.
 */
export async function saveProductPack(input: SavePackInput): Promise<ProductSellingUnit> {
  if (!can(input.ctx.role, "stock.adjust")) {
    throw new CatalogError("permission", "Only an Owner or Manager can add a pack size.");
  }

  const problem = piecesProblem(input.pieces);
  if (problem) {
    throw new CatalogError(
      "invalid",
      problem === "empty"
        ? "Say how many pieces are in one pack."
        : problem === "huge"
          ? "A pack of more than a million pieces is a typo."
          : "Pieces per pack must be a whole number of 1 or more.",
    );
  }

  const pieces = safePieces(input.pieces);
  const label = input.label.trim();
  if (cleanLabel(label).length < 2) {
    throw new CatalogError("invalid", "Give the pack a name — Carton, Box, Crate, Bale…");
  }

  const db = getDb();
  const existing = await db.product_units
    .where("product_id")
    .equals(input.productId)
    .filter((u) => u.base_unit_multiplier === pieces)
    .first();
  if (existing && existing.is_active) return existing;

  const ladder = await db.product_units
    .where("product_id")
    .equals(input.productId)
    .filter((u) => u.is_active)
    .toArray();

  // What one piece costs today, used only when the ladder carries no price at
  // all (a product added without a selling price).
  const level = await db.stock_levels.where("product_id").equals(input.productId).first();
  const fallbackPerPiece = Math.ceil(((level?.avg_cost_per_base_unit ?? 0) || 0) * 1.25);
  const retailPrice = retailForPack(ladder, pieces, fallbackPerPiece);
  if (retailPrice <= 0) {
    throw new CatalogError(
      "price",
      "This product has no selling price yet — open it and set one before adding a pack.",
    );
  }

  const at = nowIso();
  const sortOrder = ladder.reduce((max, u) => Math.max(max, u.sort_order + 1), 0);
  const row: ProductSellingUnit = {
    ...unitRow({
      ctx: input.ctx,
      productId: input.productId,
      index: sortOrder,
      at,
      unit: {
        id: existing?.id,
        unit_name: packName(label, pieces),
        base_unit_multiplier: pieces,
        retail_price: retailPrice,
        wholesale_price: null,
        wholesale_min_qty: null,
        barcode: null,
        // Never steal the till's default: this pack was bought, not chosen as
        // the one the counter starts on.
        is_default_sale_unit: false,
      },
    }),
    // Reviving keeps the row's identity and its sync version history.
    ...(existing ? { version: existing.version, created_at: existing.created_at } : {}),
  };

  await db.transaction("rw", [db.product_units, db.audit_logs, db.outbox], async () => {
    await db.product_units.put(row);
    await db.audit_logs.add(
      auditRow({
        ctx: input.ctx,
        action: existing ? "update" : "insert",
        table: "product_units",
        recordId: row.id,
        label: `Pack · ${row.unit_name} · ${pieces} pcs`,
        before: existing ? { unit_name: existing.unit_name, is_active: existing.is_active } : null,
        after: { unit_name: row.unit_name, base_unit_multiplier: pieces, retail_price: retailPrice },
      }),
    );
    await db.outbox.add(outbox(input.ctx.business_id, "product_units", row.id, row));
  });

  return row;
}

/**
 * Trim, drop a trailing count ("Carton (24)" -> "Carton") and pick one noun out
 * of "Crate / Carton", so the saved row reads the way a receipt should.
 */
function cleanLabel(label: string): string {
  return packLabelForSave(label.replace(/\(\s*\d+\s*(?:pcs|pieces)?\s*\)/gi, "").trim());
}

/* -------------------------------------------------------------------------- */
/* Product save                                                                */
/* -------------------------------------------------------------------------- */

export type ProductDraft = {
  name: string;
  name_lg?: string | null;
  sku: string;
  barcode?: string | null;
  emoji?: string | null;
  category_id: string | null;
  supplier_id: string | null;
  /** The package the shop buys in ("kg", "crate"…). */
  unit: ProductUnit;
  /**
   * Goods are on a shelf, work is not. A salon's "Knotless braids" is a product
   * with `track_stock: false`: it prices a job, it never moves stock, and the
   * till lets it through even at zero on hand (see `lib/db/pos.ts`). Defaults to
   * true, so every existing caller keeps selling goods.
   */
  track_stock?: boolean;
  base_unit: ProductUnit;
  reorder_level: number;
  expiry_tracked: boolean;
  tax_rate: number;
  vat_class: Product["vat_class"];
  /**
   * Warm / chilled / bar prices for a drink. Priced per base piece, so the
   * ladder above stays the only thing that decides pack sizes.
   */
  serving_prices?: ServingPrice[];
  /**
   * Refundable empty deposit, UGX per base piece. Zero means nothing comes back;
   * the form only offers the field while `crate_deposits` is on.
   */
  deposit_ugx?: number;
  /**
   * New, or the used grade a trade-in produced. Defaults to "new"; the product
   * sheet only offers the field while `trade_ins` is on, and the trade-in intake
   * writes the grade itself.
   */
  condition?: ProductCondition | null;
  /**
   * The warranty a sale of this product attaches to its IMEI. Null = no promise,
   * and the till then asks for no serial.
   */
  warranty_policy_id?: string | null;
  /**
   * Menu item or raw material. Absent = menu, so every caller written before the
   * kitchen split is unchanged: what a shop could sell before, it can still sell.
   */
  role?: ProductRole;
  /**
   * Which door the row belongs to. Written by the item form (front door dish,
   * bar drink, back door raw stock); left absent, `itemRoleOf` derives it from
   * `role` and the selling unit, so no caller has to state it twice.
   */
  item_role?: ItemRole;
  /**
   * Shown on the public QR menu. Undefined keeps whatever the row already says
   * (and a brand-new row starts visible), so saving a price never quietly takes
   * a dish off the guest's phone — or puts one there.
   */
  show_on_qr_menu?: boolean;
  /** The kitchen's one-tap answer to "we have run out". */
  sold_out?: boolean;
  /**
   * The choices a guest makes on this dish (sides, upgrades). Cleaned here, so a
   * half-filled group can never reach the till and ask a question with no answers.
   */
  choice_groups?: ChoiceGroup[];
  /**
   * What the plate costs when the owner does not want to build a recipe: a single
   * number, held on `cost_price`, so the margin report still has something true
   * to say. Ignored when a recipe exists — the recipe is the better cost.
   */
  food_cost_ugx?: number | null;
};

export type OpeningStockDraft = {
  quantity: number;
  /** Multiplier of the package the opening stock was counted in. */
  multiplier: number;
  /** What the owner paid for it, in total (UGX). */
  totalCost: number;
  expiryDate?: string | null;
  batchNumber?: string | null;
  supplier_id?: string | null;
};

export type SaveProductInput = {
  ctx: InventoryCtx;
  /** Null creates a new product; an id edits the one on the shelf. */
  productId: string | null;
  draft: ProductDraft;
  units: UnitDraft[];
  /** Only used when creating: stock the shop already has on day one. */
  opening?: OpeningStockDraft | null;
};

export type SaveProductResult = {
  productId: string;
  units: ProductSellingUnit[];
  openingBatchId: string | null;
};

/**
 * Create or edit a product together with its whole ladder, in one transaction.
 *
 * The product row keeps a denormalised `cost_price`/`sell_price` pair (the till,
 * the receipts and the reports all read them), and both are derived from the
 * default rung so they can never contradict the ladder.
 */
export async function saveProduct(input: SaveProductInput): Promise<SaveProductResult> {
  const { ctx, draft, units } = input;
  if (!can(ctx.role, "stock.adjust")) {
    throw new CatalogError("permission", "Only an Owner or Manager can change products.");
  }
  const name = draft.name.trim();
  if (name.length < 2) throw new CatalogError("invalid", "Give the product a name.");
  const sku = draft.sku.trim();
  if (sku.length < 2) throw new CatalogError("invalid", "A product needs a SKU.");
  if (!Number.isInteger(draft.reorder_level) || draft.reorder_level < 0) {
    throw new CatalogError("invalid", "The reorder level must be a whole number.");
  }
  validateLadder(units, { allowZeroPrice: draft.role === "ingredient" });
  await assertBarcodesFree(ctx.business_id, input.productId, units);
  const db = getDb();
  const skuClash = await db.products
    .where("business_id")
    .equals(ctx.business_id)
    .filter((p) => p.sku.toLowerCase() === sku.toLowerCase() && p.id !== input.productId)
    .first();
  if (skuClash) throw new CatalogError("duplicate", `${skuClash.sku} is already used by ${skuClash.name}.`);
  const at = nowIso();
  const def = units.find((u) => u.is_default_sale_unit)!;
  const existing = input.productId ? await db.products.get(input.productId) : undefined;
  const productId = existing?.id ?? newId("prd");

  // Denormalised prices mirror the default rung, never a hand-typed figure.
  const sellPrice = Math.round(def.retail_price);
  const costPerBaseUnit = existing
    ? await db.stock_levels
        .where("[branch_id+product_id]")
        .equals([ctx.branch_id, productId])
        .first()
        .then((level) => level?.avg_cost_per_base_unit ?? 0)
    : 0;
  // A service cannot have opening stock: there is nothing on a shelf to count, and
  // a batch with no expiry and no supplier would only confuse FEFO later.
  const opening = draft.track_stock === false ? null : input.opening ?? null;
  const openingBase = opening ? Math.round(opening.quantity) * Math.round(opening.multiplier) : 0;
  const openingCostPerBaseUnit =
    opening && openingBase > 0 ? round4(Math.round(opening.totalCost) / openingBase) : 0;
  const derivedCost =
    openingCostPerBaseUnit > 0 ? openingCostPerBaseUnit : costPerBaseUnit;
  // A dish's manual food cost is a deliberate number the owner typed, so it wins
  // over an empty shelf: there is no stock level behind a plate to derive from.
  const manualFoodCost = Math.max(0, Math.round(draft.food_cost_ugx ?? 0));
  const costPrice =
    manualFoodCost > 0
      ? manualFoodCost
      : derivedCost > 0
        ? Math.round(derivedCost * def.base_unit_multiplier)
        : (existing?.cost_price ?? 0);

  // The serving price list: cleaned (known conditions, whole shillings, no
  // duplicates) and refused if an active condition loses money. The shelf cost
  // per base piece is the comparison — the same number the form shows.
  const servingPrices = normaliseServingPrices(
    draft.serving_prices ?? existing?.serving_prices ?? [],
  );
  if (derivedCost > 0) {
    const under = servingPrices.find((row) => row.is_active && row.price_ugx < derivedCost);
    if (under) {
      throw new CatalogError(
        "invalid",
        `${under.condition} is priced below cost (UGX ${Math.round(derivedCost)} per piece).`,
      );
    }
  }

  const product: Product = {
    id: productId,
    business_id: ctx.business_id,
    sku,
    barcode: draft.barcode?.trim() || null,
    name,
    name_lg: draft.name_lg?.trim() || null,
    category_id: draft.category_id,
    supplier_id: draft.supplier_id,
    unit: draft.unit,
    base_unit: draft.base_unit,
    cost_price: costPrice,
    sell_price: sellPrice,
    wholesale_price: def.wholesale_price != null ? Math.round(def.wholesale_price) : null,
    tax_rate: draft.tax_rate,
    vat_class: draft.vat_class,
    track_stock: draft.track_stock ?? true,
    // A service has no shelf, so a reorder level on it would only ever produce a
    // false low-stock warning.
    reorder_level: draft.track_stock === false ? 0 : draft.reorder_level,
    expiry_tracked: draft.expiry_tracked,
    serving_prices: servingPrices,
    deposit_ugx: normaliseDepositUgx(draft.deposit_ugx ?? existing?.deposit_ugx ?? 0),
    condition: draft.condition ?? existing?.condition ?? "new",
    warranty_policy_id: draft.warranty_policy_id ?? existing?.warranty_policy_id ?? null,
    role: draft.role ?? existing?.role ?? "menu",
    item_role: draft.item_role ?? existing?.item_role,
    sold_out: draft.sold_out ?? existing?.sold_out ?? false,
    // Publishing is a decision the owner made, not a side effect of an edit.
    // Absent = keep the row's answer; a new row is visible, because a shop that
    // has just switched the QR menu on should see its real menu.
    show_on_qr_menu: draft.show_on_qr_menu ?? existing?.show_on_qr_menu ?? true,
    menu_description: existing?.menu_description ?? null,
    menu_photo_url: existing?.menu_photo_url ?? null,
    choice_groups: cleanChoiceGroups(draft.choice_groups ?? existing?.choice_groups ?? []),
    emoji: draft.emoji?.trim() || null,
    is_active: true,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const rows = units.map((unit, index) =>
    unitRow({ ctx, productId, unit, index, at }),
  );
  // Rungs that left the ladder are closed, not deleted: months of receipts
  // still point at them, and a receipt must keep saying what was sold.
  const oldRows = await db.product_units.where("product_id").equals(productId).toArray();
  const retired = oldRows.filter((row) => !rows.some((r) => r.id === row.id) && row.is_active);

  let openingBatch: StockBatch | null = null;
  let openingMovement: StockMovement | null = null;
  let openingLevel: StockLevel | null = null;

  if (opening && openingBase > 0) {
    const level = await db.stock_levels
      .where("[branch_id+product_id]")
      .equals([ctx.branch_id, productId])
      .first();
    const qtyAfter = (level?.quantity ?? 0) + openingBase;
    openingBatch = {
      id: newId("bat"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      product_id: productId,
      supplier_id: opening.supplier_id ?? draft.supplier_id ?? null,
      batch_number: opening.batchNumber?.trim() || `OPEN-${at.slice(2, 10).replace(/-/g, "")}`,
      expiry_date: opening.expiryDate?.slice(0, 10) || null,
      buying_cost_per_base_unit: round4(openingCostPerBaseUnit),
      initial_base_qty: openingBase,
      remaining_base_qty: openingBase,
      received_at: at.slice(0, 10),
      note: "Opening stock",
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: null,
    };
    openingMovement = {
      id: newId("mv"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      product_id: productId,
      movement_type: "purchase_in",
      quantity: openingBase,
      unit_cost: round4(openingCostPerBaseUnit),
      batch_id: openingBatch.id,
      quantity_after: qtyAfter,
      reference_type: "manual",
      reference_id: opening.batchNumber?.trim() || null,
      reason: null,
      note: "Opening stock",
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
    openingLevel = {
      id: level?.id ?? `sl_${ctx.branch_id}_${productId}`,
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      product_id: productId,
      quantity: qtyAfter,
      reorder_level: level?.reorder_level ?? draft.reorder_level,
      avg_cost: Math.round(openingCostPerBaseUnit),
      avg_cost_per_base_unit: round4(openingCostPerBaseUnit),
      updated_at: at,
      sync_status: "pending",
    };
  }

  await db.transaction(
    "rw",
    [
      db.products,
      db.product_units,
      db.stock_batches,
      db.stock_movements,
      db.stock_levels,
      db.audit_logs,
      db.outbox,
    ],
    async () => {
      await db.products.put(product);
      for (const row of rows) await db.product_units.put(row);
      for (const row of retired) {
        await db.product_units.put({ ...row, is_active: false, updated_at: at, sync_status: "pending" });
      }
      if (openingBatch) await db.stock_batches.add(openingBatch);
      if (openingMovement) await db.stock_movements.add(openingMovement);
      if (openingLevel) await db.stock_levels.put(openingLevel);
      await db.audit_logs.add(
        auditRow({
          ctx,
          action: existing ? "update" : "insert",
          table: "products",
          recordId: productId,
          label: `${existing ? "Edited" : "Added"} ${name} · ${units.length} package size${units.length === 1 ? "" : "s"}${openingBase > 0 ? ` · opening ${openingBase} ${draft.base_unit}` : ""}`,
          before: existing ? { name: existing.name, sell_price: existing.sell_price } : null,
          after: {
            name,
            base_unit: draft.base_unit,
            units: rows.map((r) => `${r.unit_name}×${r.base_unit_multiplier}@${r.retail_price}`),
            opening_base_qty: openingBase,
          },
        }),
      );
      await db.outbox.add(outbox(ctx.business_id, "products", productId, product));
      for (const row of rows) await db.outbox.add(outbox(ctx.business_id, "product_units", row.id, row));
      if (openingBatch) {
        await db.outbox.add(outbox(ctx.business_id, "stock_batches", openingBatch.id, openingBatch));
        await db.outbox.add(
          outbox(ctx.business_id, "stock_movements", openingMovement!.id, openingMovement),
        );
      }
    },
  );

  // A price, a name or a "Show on QR menu" tick that changed here must reach the
  // customer's phone, or the menu is a lie the next scan discovers. Silent and
  // forgiving on purpose: a shop without the marketing module never notices.
  void republishIfAuto(ctx);

  return { productId, units: rows, openingBatchId: openingBatch?.id ?? null };
}

/** What the builder needs to open on an existing product. */
export async function loadProductDraft(productId: string): Promise<{
  product: Product;
  units: ProductSellingUnit[];
} | null> {
  const db = getDb();
  const product = await db.products.get(productId);
  if (!product) return null;
  const units = await db.product_units.where("product_id").equals(productId).toArray();
  return {
    product,
    units: units.filter((u) => u.is_active).sort((a, b) => a.sort_order - b.sort_order),
  };
}

/** Suggested SKU for a new product: "POSHO-MAIZE-FLOUR-2KG" style, short. */
export function suggestSku(name: string, existing: Set<string>): string {
  const base = name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 18)
    .replace(/-$/, "") || "ITEM";
  if (!existing.has(base)) return base;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base}-${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString().slice(-4)}`;
}
