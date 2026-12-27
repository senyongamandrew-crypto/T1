"use client";

/**
 * Writing a dish.
 *
 * The stock form in `catalog.ts` is a warehouse form: a ladder of pack sizes,
 * a buying cost per rung, a reorder level, barcodes. A cook adding "Posho &
 * Beans" to the menu should answer four questions, not fourteen — which is why
 * this module wraps `saveProduct` instead of asking the owner to fill it in.
 *
 * What it adds on top:
 *
 *   · a **SKU** the counter never sees, derived from the name and made unique;
 *   · one rung, priced at the selling unit (Plate, Glass, Bottle) × 1;
 *   · `track_stock: false` for a prepared dish, so an empty shelf can never
 *     block a plate whose recipe already took the chicken off the shelf;
 *   · `sold_out`, which is how a kitchen says "we have run out" in one tap
 *     without inventing stock it does not count.
 */
import { newId } from "@/lib/utils";
import { getDb } from "./index";
import { saveProduct, type SaveProductResult } from "./catalog";
import { republishIfAuto } from "./marketing";
import type { InventoryCtx } from "./inventory";
import { cleanChoiceGroups, isIngredientProduct, type roleOf } from "@/lib/menu/kitchen";
import type { ChoiceGroup, ProductRole, ProductUnit } from "@/types/domain";

export type DishKind = "prepared" | "direct";

export type DishDraft = {
  name: string;
  category_id: string | null;
  /** Menu: the selling unit (Plate, Glass…). Ingredient: the kitchen unit (kg…). */
  unit: ProductUnit;
  /** Menu items: what one unit sells for. */
  price: number;
  /** Ingredients: what one unit costs to buy. Becomes the opening stock cost. */
  buying_price?: number;
  /** How many units the shop already holds. */
  opening_qty?: number;
  role: ProductRole;
  kind: DishKind;
  availability: boolean;
  choice_groups: ChoiceGroup[];
  /** Used only when there is no recipe — the owner's own estimate. */
  food_cost_ugx?: number | null;
  emoji?: string | null;
  reorder_level?: number;
  /** Shown on the guest's phone. Undefined keeps what the row already says. */
  show_on_qr_menu?: boolean;
  /** Retail-only fields. A prepared dish has no sticker and no supplier. */
  barcode?: string | null;
  supplier_id?: string | null;
  /** Only typed when the owner disagrees with the generated one. */
  sku?: string | null;
};

/** "Posho & Beans" → "DSH-POSHO-BEANS". Readable in a report, never typed. */
export function skuFromName(name: string, prefix: "DSH" | "RAW"): string {
  const slug = name
    .toUpperCase()
    .normalize("NFKD")
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 18);
  return `${prefix}-${slug || "ITEM"}`;
}

/** The first free variant of a slug: DSH-ROLEX, DSH-ROLEX-2, DSH-ROLEX-3… */
export function uniqueSku(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((sku) => sku.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}-${newId("x").slice(-4)}`;
}

/**
 * Create or edit a dish (or a raw material) in one call.
 *
 * Editing keeps the product's identity, its sales history and its recipe: the
 * recipe is linked by `output_product_id`, so changing a price here must not
 * make the kitchen's bill of materials point at nothing.
 */
export async function saveDish(args: {
  ctx: InventoryCtx;
  productId?: string | null;
  draft: DishDraft;
}): Promise<SaveProductResult> {
  const { ctx, draft } = args;
  const db = getDb();
  const name = draft.name.trim();

  const existing = args.productId ? await db.products.get(args.productId) : undefined;
  const existingSkus = (await db.products.where("business_id").equals(ctx.business_id).toArray())
    .filter((row) => row.id !== existing?.id)
    .map((row) => row.sku);
  const typedSku = draft.sku?.trim() ?? "";
  const sku =
    existing?.sku ??
    (typedSku.length >= 2
      ? uniqueSku(typedSku.toUpperCase(), existingSkus)
      : uniqueSku(skuFromName(name, draft.role === "ingredient" ? "RAW" : "DSH"), existingSkus));

  const prepared = draft.role === "menu" && draft.kind === "prepared";
  // A prepared dish does not hold its own stock: the recipe took the ingredients
  // off the shelf at the moment of sale, and asking the kitchen to count plates
  // as well would be two truths about one dinner.
  const trackStock = !prepared;
  const openingQty = Math.max(0, Math.round(draft.opening_qty ?? 0));

  const result = await saveProduct({
    ctx,
    productId: existing?.id ?? null,
    draft: {
      name,
      // An existing SKU is never rewritten: receipts and supplier sheets quote it.
      sku,
      category_id: draft.category_id,
      supplier_id: draft.supplier_id ?? existing?.supplier_id ?? null,
      // A sealed drink carries the sticker the crate carries. A plate does not,
      // and writing a barcode onto one would put a scanner at the pass.
      barcode: draft.role === "menu" && draft.kind === "direct" ? draft.barcode?.trim() || null : null,
      unit: draft.unit,
      base_unit: draft.unit,
      track_stock: trackStock,
      reorder_level: Math.max(0, Math.round(draft.reorder_level ?? 0)),
      expiry_tracked: false,
      tax_rate: existing?.tax_rate ?? 0,
      vat_class: existing?.vat_class ?? "standard",
      role: draft.role,
      // The three-way split, written once, here: a cooked plate is front-door
      // only, a sealed drink is both doors, raw stock is back-of-house only.
      item_role:
        draft.role === "ingredient" ? "RAW_INGREDIENT" : draft.kind === "prepared" ? "MENU_ITEM" : "BAR_RETAIL_ITEM",
      sold_out: !draft.availability,
      show_on_qr_menu: draft.show_on_qr_menu,
      choice_groups: draft.role === "menu" ? cleanChoiceGroups(draft.choice_groups) : [],
      food_cost_ugx: draft.role === "menu" ? draft.food_cost_ugx ?? null : null,
      emoji: draft.emoji ?? existing?.emoji ?? null,
      serving_prices: existing?.serving_prices ?? [],
      deposit_ugx: existing?.deposit_ugx ?? 0,
      condition: existing?.condition ?? "new",
      warranty_policy_id: existing?.warranty_policy_id ?? null,
    },
    units: [
      {
        id: existing ? undefined : undefined,
        unit_name: unitNameOf(draft.unit),
        base_unit_multiplier: 1,
        retail_price: draft.role === "menu" ? Math.max(0, Math.round(draft.price)) : 0,
        wholesale_price: null,
        wholesale_min_qty: null,
        // Only a packaged item carries a sticker; a plate has nothing to scan.
        barcode: draft.role === "menu" && draft.kind === "direct" ? draft.barcode?.trim() || null : null,
        is_default_sale_unit: true,
      },
    ],
    opening:
      trackStock && openingQty > 0
        ? {
            quantity: openingQty,
            multiplier: 1,
            totalCost: Math.max(0, Math.round((draft.buying_price ?? 0) * openingQty)),
          }
        : null,
  });

  // The guest's phone reads a snapshot, and a new dish (or a price, or a side
  // that just finished) is exactly the change that must not wait for a human to
  // press "publish". Silent, forgiving, and only when the module is on.
  await republishIfAuto(ctx).catch(() => undefined);
  return result;
}

/**
 * "we have run out" / "we have it again" — one field, one write.
 *
 * Separate from `saveDish` because it is pressed in a hurry, from the stock list
 * or the till, and must not require reading the rest of the form first.
 */
export async function setDishAvailability(args: {
  ctx: InventoryCtx;
  productId: string;
  available: boolean;
}): Promise<void> {
  const db = getDb();
  const product = await db.products.get(args.productId);
  if (!product || product.business_id !== args.ctx.business_id) return;
  await db.products.put({
    ...product,
    sold_out: !args.available,
    updated_at: new Date().toISOString(),
    version: product.version + 1,
    sync_status: "pending",
  });
  await republishIfAuto(args.ctx).catch(() => undefined);
}

/** The label on the rung is the unit the customer hears. */
export function unitNameOf(unit: ProductUnit): string {
  const label = UNIT_TITLE[unit] ?? unit;
  return label;
}

const UNIT_TITLE: Partial<Record<ProductUnit, string>> = {
  plate: "Plate",
  portion: "Portion",
  dish: "Dish",
  bowl: "Bowl",
  platter: "Platter",
  glass: "Glass",
  shot: "Shot",
  bottle: "Bottle",
  jug: "Jug",
  can: "Can",
  pcs: "Piece",
  kg: "Kg",
  g: "g",
  litre: "Litre",
  ml: "ml",
  crate: "Crate",
  sack: "Sack",
  bunch: "Bunch",
  tray: "Tray",
  bag: "Bag",
};

export { isIngredientProduct };
export type { roleOf };
