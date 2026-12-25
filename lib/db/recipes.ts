/**
 * Recipes — the bill of materials, its cost, and what a sale takes off the shelf.
 *
 * Three jobs, one record:
 *
 *   · **`Recipe`** belongs to one menu item and says how many portions one run
 *     makes (`yield_qty`, `yield_unit`) and what the plate was thought to cost.
 *   · **`RecipeIngredient`** says what goes in: a raw material, a quantity in the
 *     cook's own unit (kg, ml, pcs), how that converts to the raw material's base
 *     unit, and a waste allowance.
 *   · **the deduction** happens at the till, inside the sale's transaction, and
 *     it is deliberately **non-blocking**: a raw material at zero goes negative
 *     rather than stopping the sale. A kitchen that cannot sell the last plate of
 *     the day because the system's count of onions says zero has been made worse
 *     by its software. The negative is shown, loudly, as "Check Pantry" for the
 *     closing review — the count is wrong, not the dinner.
 *
 * A **Batch Prep Run** is the other direction: the cook makes a pot, so the raw
 * materials come off the shelf once and the finished portions go on it, and the
 * shelf then sells them one by one at their own price.
 */
import { getDb } from "@/lib/db";
import { featureOn } from "@/lib/db/features";
import { assertCanWrite } from "@/lib/platform/state";
import { can } from "@/lib/rbac";
import { newId } from "@/lib/utils";
import type { UserRole } from "@/lib/domain";
import type {
  Product,
  Recipe,
  RecipeIngredient,
  SaleItem,
  StockLevel,
  StockMovement,
} from "@/types/domain";
import type { Approval } from "@/lib/db/staff";
import {
  batchTakes,
  batchYield,
  plateCost,
  recipeProblem,
  RECIPE_LIMITS,
  saleTakes,
  type CostBook,
  type PlateCost,
} from "@/lib/recipes/cost";

const nowIso = () => new Date().toISOString();

export type RecipeCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class RecipeError extends Error {
  constructor(
    public code: "invalid" | "permission" | "missing" | "conflict" | "feature",
    message: string,
  ) {
    super(message);
    this.name = "RecipeError";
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

async function assertRecipesOn(businessId: string): Promise<void> {
  const business = await getDb().businesses.get(businessId);
  if (!featureOn(business, "recipe_bom")) {
    throw new RecipeError("feature", "Recipes are switched off for this shop — turn them on in Settings.");
  }
}

/* -------------------------------------------------------------- the records */

export async function listRecipes(branchId: string): Promise<Recipe[]> {
  const rows = await getDb().recipes.where("branch_id").equals(branchId).toArray();
  return rows
    .filter((row) => !row.deleted_at)
    .sort((a, b) => a.output_name.localeCompare(b.output_name));
}

export async function recipeForProduct(
  branchId: string,
  outputProductId: string,
): Promise<Recipe | null> {
  const rows = await listRecipes(branchId);
  return rows.find((row) => row.output_product_id === outputProductId && row.is_active) ?? null;
}

export async function ingredientsOf(recipeId: string): Promise<RecipeIngredient[]> {
  const rows = await getDb().recipe_ingredients.where("recipe_id").equals(recipeId).toArray();
  return rows.filter((row) => !row.deleted_at).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

/** Today's cost of every raw material, per base unit, for this branch. */
export async function costBook(branchId: string): Promise<CostBook> {
  const db = getDb();
  const [levels, products] = await Promise.all([
    db.stock_levels.where("branch_id").equals(branchId).toArray(),
    db.products.toArray(),
  ]);
  const cost = new Map<string, number>();
  for (const level of levels) {
    // The four-decimal cost is the honest one; the rounded column would turn a
    // gram of posho into free stock.
    cost.set(level.product_id, Number(level.avg_cost_per_base_unit ?? level.avg_cost ?? 0));
  }
  for (const product of products) {
    // Products bought in a pack carry `cost_price` for that pack; a product whose
    // base unit is the pack (pcs, kg) divides by one.
    if (cost.has(product.id)) continue;
    cost.set(product.id, Number(product.cost_price ?? 0));
  }
  return cost;
}

/** One recipe, its ingredients and what a plate costs at today's prices. */
export type RecipeView = {
  recipe: Recipe;
  ingredients: RecipeIngredient[];
  cost: PlateCost;
  sell_price: number;
};

export async function viewRecipe(recipeId: string): Promise<RecipeView | null> {
  const db = getDb();
  const recipe = await db.recipes.get(recipeId);
  if (!recipe || recipe.deleted_at) return null;
  const [ingredients, costs, product] = await Promise.all([
    ingredientsOf(recipe.id),
    costBook(recipe.branch_id),
    db.products.get(recipe.output_product_id),
  ]);
  return {
    recipe,
    ingredients,
    cost: plateCost(ingredients, recipe.yield_qty, costs),
    sell_price: Math.round(product?.sell_price ?? 0),
  };
}

export type RecipeDraft = {
  output_product_id: string;
  yield_qty: number;
  yield_unit: string;
  prep_cost_estimate_ugx: number;
  is_active: boolean;
  ingredients: {
    raw_product_id: string;
    qty_required: number;
    unit: string;
    unit_multiplier: number;
    waste_factor_pct: number;
  }[];
};

/** Save the recipe and its ingredients as one act: the header never drifts. */
export async function saveRecipe(args: {
  ctx: RecipeCtx;
  recipeId?: string | null;
  draft: RecipeDraft;
}): Promise<Recipe> {
  assertCanWrite("stock");
  await assertRecipesOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "product.edit")) {
    throw new RecipeError("permission", "Only an Owner or Manager can write a recipe.");
  }
  const problem = recipeProblem(args.draft);
  if (problem) throw new RecipeError("invalid", problem);

  const db = getDb();
  const output = await db.products.get(args.draft.output_product_id);
  if (!output || output.deleted_at || output.business_id !== ctx.business_id) {
    throw new RecipeError("missing", "That menu item is not in this shop's catalogue.");
  }

  const rawIds = args.draft.ingredients.map((ingredient) => ingredient.raw_product_id);
  const raws = await db.products.bulkGet(rawIds);
  for (const [index, raw] of raws.entries()) {
    if (!raw || raw.deleted_at || raw.business_id !== ctx.business_id) {
      throw new RecipeError("missing", "One of the raw materials is not in this shop's catalogue.");
    }
    void index;
  }

  const existing = args.recipeId ? await db.recipes.get(args.recipeId) : null;
  if (args.recipeId && (!existing || existing.branch_id !== ctx.branch_id)) {
    throw new RecipeError("missing", "That recipe is not on this branch.");
  }
  if (!existing) {
    const clash = await recipeForProduct(ctx.branch_id, output.id);
    if (clash) {
      throw new RecipeError("conflict", `${output.name} already has a recipe — edit that one instead.`);
    }
  }

  const at = nowIso();
  const recipe: Recipe = {
    id: existing?.id ?? newId("rec"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id,
    output_product_id: output.id,
    output_name: output.name,
    yield_qty: Math.round(args.draft.yield_qty),
    yield_unit: args.draft.yield_unit.trim(),
    prep_cost_estimate_ugx: Math.round(args.draft.prep_cost_estimate_ugx),
    is_active: args.draft.is_active,
    note: existing?.note ?? null,
    ...sync(at),
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
  };

  const rows: RecipeIngredient[] = args.draft.ingredients.map((ingredient) => {
    const raw = raws[rawIds.indexOf(ingredient.raw_product_id)]!;
    return {
      id: newId("rin"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      recipe_id: recipe.id,
      raw_product_id: raw.id,
      raw_product_name: raw.name,
      qty_required: Number(ingredient.qty_required),
      unit: ingredient.unit.trim(),
      unit_multiplier: Number(ingredient.unit_multiplier),
      waste_factor_pct: Number(ingredient.waste_factor_pct),
      ...sync(at),
    };
  });

  await db.transaction("rw", [db.recipes, db.recipe_ingredients, db.audit_logs, db.outbox], async () => {
    await db.recipes.put(recipe);
    // The old ingredients go by hard delete: they are the recipe's own body, not
    // a history, and a half-replaced ingredient list is a wrong cost.
    const old = await db.recipe_ingredients.where("recipe_id").equals(recipe.id).toArray();
    if (old.length) await db.recipe_ingredients.bulkDelete(old.map((row) => row.id));
    if (rows.length) await db.recipe_ingredients.bulkPut(rows);
    await db.outbox.put(outboxRow(ctx.business_id, "recipes", recipe.id, recipe));
    for (const row of rows) await db.outbox.put(outboxRow(ctx.business_id, "recipe_ingredients", row.id, row));
    await db.audit_logs.put({
      id: newId("aud"),
      business_id: ctx.business_id,
      branch_id: ctx.branch_id,
      actor_id: ctx.staff.id,
      actor_name: ctx.staff.full_name,
      actor_role: ctx.role,
      action: existing ? "update" : "insert",
      table_name: "recipes",
      record_id: recipe.id,
      entity_label: `Recipe · ${recipe.output_name}`,
      before: existing
        ? { ingredients: old.length, prep_cost_estimate_ugx: existing.prep_cost_estimate_ugx }
        : null,
      after: {
        ingredients: rows.length,
        yield_qty: recipe.yield_qty,
        yield_unit: recipe.yield_unit,
        is_active: recipe.is_active,
      },
      reason: null,
      device_id: null,
      session_id: null,
      approved_by: null,
      approved_by_name: null,
      ip: null,
      created_at: at,
      sync_status: "pending",
    });
  });

  return recipe;
}

/** Switch a recipe off without losing it — its ingredients stay for the record. */
export async function retireRecipe(args: { ctx: RecipeCtx; recipeId: string }): Promise<Recipe> {
  const view = await viewRecipe(args.recipeId);
  if (!view) throw new RecipeError("missing", "That recipe is gone.");
  return saveRecipe({
    ctx: args.ctx,
    recipeId: view.recipe.id,
    draft: {
      output_product_id: view.recipe.output_product_id,
      yield_qty: view.recipe.yield_qty,
      yield_unit: view.recipe.yield_unit,
      prep_cost_estimate_ugx: view.recipe.prep_cost_estimate_ugx,
      is_active: false,
      ingredients: view.ingredients.map((ingredient) => ({
        raw_product_id: ingredient.raw_product_id,
        qty_required: ingredient.qty_required,
        unit: ingredient.unit,
        unit_multiplier: ingredient.unit_multiplier,
        waste_factor_pct: ingredient.waste_factor_pct,
      })),
    },
  });
}

/* ------------------------------------------------------- the sale deduction */

export type DeductionLine = {
  product_id: string;
  product_name: string;
  quantity: number;
  quantity_after: number;
};

export type SaleDeduction = {
  lines: DeductionLine[];
  /** Raw materials the sale drove below zero — the "Check Pantry" list. */
  pantry: DeductionLine[];
};

/**
 * Take the recipe's raw materials off the shelf for a completed sale.
 *
 * Runs inside the caller's transaction, after the sold goods have moved, so a
 * failure here can still roll the sale back — but **nothing in it throws** for a
 * missing or negative shelf. It is called from `completeSale`, which is why it
 * takes the sale's own items rather than reading them back.
 */
export async function deductRecipesForSale(args: {
  ctx: RecipeCtx;
  items: readonly SaleItem[];
  receiptNo: string;
  at: string;
  saleId: string;
}): Promise<SaleDeduction> {
  const db = getDb();
  const business = await db.businesses.get(args.ctx.business_id);
  if (!featureOn(business, "recipe_bom")) return { lines: [], pantry: [] };

  const recipes = await listRecipes(args.ctx.branch_id);
  if (recipes.length === 0) return { lines: [], pantry: [] };
  const byProduct = new Map(recipes.filter((r) => r.is_active).map((r) => [r.output_product_id, r]));

  const needed = new Map<string, { qty: number; name: string }>();
  for (const item of args.items) {
    if (item.is_voided) continue;
    const recipe = byProduct.get(item.product_id);
    if (!recipe) continue;
    const ingredients = await ingredientsOf(recipe.id);
    for (const take of saleTakes(ingredients, recipe.yield_qty, item.quantity)) {
      const name =
        ingredients.find((ingredient) => ingredient.raw_product_id === take.product_id)?.raw_product_name ??
        "Raw material";
      const current = needed.get(take.product_id);
      needed.set(take.product_id, { qty: (current?.qty ?? 0) + take.quantity, name });
    }
  }
  if (needed.size === 0) return { lines: [], pantry: [] };

  const lines: DeductionLine[] = [];
  const pantry: DeductionLine[] = [];
  const movements: StockMovement[] = [];
  const levelWrites: StockLevel[] = [];

  for (const [productId, need] of needed) {
    const level = await db.stock_levels
      .where("[branch_id+product_id]")
      .equals([args.ctx.branch_id, productId])
      .first();
    const quantity = Number((level?.quantity ?? 0) - need.qty);
    const after = Math.round(quantity * 10_000) / 10_000;
    const line: DeductionLine = {
      product_id: productId,
      product_name: need.name,
      quantity: -need.qty,
      quantity_after: after,
    };
    lines.push(line);
    if (after < 0) pantry.push(line);

    if (level) {
      levelWrites.push({ ...level, quantity: after, updated_at: args.at });
    } else {
      levelWrites.push({
        id: newId("lvl"),
        business_id: args.ctx.business_id,
        branch_id: args.ctx.branch_id,
        product_id: productId,
        quantity: after,
        reorder_level: 0,
        avg_cost: 0,
        avg_cost_per_base_unit: 0,
        updated_at: args.at,
        sync_status: "pending",
      });
    }
    movements.push({
      id: newId("mov"),
      business_id: args.ctx.business_id,
      branch_id: args.ctx.branch_id,
      product_id: productId,
      // A recipe's raw materials leave as an adjustment, because the sale's own
      // line was the finished dish — the reason names the receipt that ate them.
      movement_type: "adjustment",
      quantity: -need.qty,
      unit_cost: Number(level?.avg_cost_per_base_unit ?? 0),
      quantity_after: after,
      batch_id: null,
      reference_type: "sale",
      reference_id: args.saleId,
      reason: "recipe_deduction",
      note: `Recipe deduction · receipt ${args.receiptNo}`,
      created_by: args.ctx.staff.id,
      created_by_name: args.ctx.staff.full_name,
      occurred_at: args.at,
      device_id: null,
      ...sync(args.at),
    });
  }

  for (const row of levelWrites) await db.stock_levels.put(row);
  await db.stock_movements.bulkPut(movements);
  for (const movement of movements) {
    await db.outbox.put(outboxRow(args.ctx.business_id, "stock_movements", movement.id, movement));
  }
  return { lines, pantry };
}

/* ------------------------------------------------------------- batch prep */

export type BatchPrepResult = {
  recipe: Recipe;
  units_added: number;
  raws_used: DeductionLine[];
  pantry: DeductionLine[];
};

/**
 * A pot of sauce, made once: raw materials out, sellable units in.
 *
 * The raw side may go negative (the count is a guess; the pot is not), and the
 * finished side goes on the shelf at the raw cost of what went in, so the plate's
 * margin afterwards is measured against what it actually cost to make.
 */
export async function runBatchPrep(args: {
  ctx: RecipeCtx;
  recipeId: string;
  runs?: number;
  approval?: Approval | null;
}): Promise<BatchPrepResult> {
  assertCanWrite("stock");
  await assertRecipesOn(args.ctx.business_id);
  const { ctx } = args;
  if (!can(ctx.role, "stock.adjust")) {
    throw new RecipeError("permission", "Only an Owner or Manager can run a batch prep.");
  }
  const view = await viewRecipe(args.recipeId);
  if (!view) throw new RecipeError("missing", "That recipe is gone.");
  if (!view.recipe.is_active) throw new RecipeError("conflict", "That recipe is switched off.");
  if (view.ingredients.length === 0) throw new RecipeError("invalid", "This recipe has no ingredients to deduct.");

  const runs = Math.max(1, Math.round(args.runs ?? 1));
  if (runs > RECIPE_LIMITS.maxYieldQty) throw new RecipeError("invalid", "That is more runs than one kitchen makes.");
  const units = batchYield(view.recipe, runs);
  const takes = batchTakes(view.ingredients, runs);

  const db = getDb();
  const output = await db.products.get(view.recipe.output_product_id);
  if (!output) throw new RecipeError("missing", "The finished item is no longer in the catalogue.");

  const at = nowIso();
  const rawsUsed: DeductionLine[] = [];
  const pantry: DeductionLine[] = [];
  let rawCostTotal = 0;

  await db.transaction(
    "rw",
    [db.stock_levels, db.stock_movements, db.recipes, db.audit_logs, db.outbox],
    async () => {
      for (const take of takes) {
        const level = await db.stock_levels
          .where("[branch_id+product_id]")
          .equals([ctx.branch_id, take.product_id])
          .first();
        const before = Number(level?.quantity ?? 0);
        const after = Math.round((before - take.quantity) * 10_000) / 10_000;
        const unitCost = Number(level?.avg_cost_per_base_unit ?? 0);
        rawCostTotal += take.quantity * unitCost;
        const ingredient = view.ingredients.find((row) => row.raw_product_id === take.product_id);
        const line: DeductionLine = {
          product_id: take.product_id,
          product_name: ingredient?.raw_product_name ?? "Raw material",
          quantity: -take.quantity,
          quantity_after: after,
        };
        rawsUsed.push(line);
        if (after < 0) pantry.push(line);

        const next: StockLevel = level
          ? { ...level, quantity: after, updated_at: at }
          : {
              id: newId("lvl"),
              business_id: ctx.business_id,
              branch_id: ctx.branch_id,
              product_id: take.product_id,
              quantity: after,
              reorder_level: 0,
              avg_cost: 0,
              avg_cost_per_base_unit: 0,
              updated_at: at,
              sync_status: "pending",
            };
        await db.stock_levels.put(next);
        const movement: StockMovement = {
          id: newId("mov"),
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          product_id: take.product_id,
          movement_type: "adjustment",
          quantity: -take.quantity,
          unit_cost: unitCost,
          quantity_after: after,
          batch_id: null,
          reference_type: "manual",
          reference_id: view.recipe.id,
          reason: "batch_prep_raw",
          note: `Batch prep · ${view.recipe.output_name} × ${runs}`,
          created_by: ctx.staff.id,
          created_by_name: ctx.staff.full_name,
          occurred_at: at,
          device_id: null,
          ...sync(at),
        };
        await db.stock_movements.put(movement);
        await db.outbox.put(outboxRow(ctx.business_id, "stock_movements", movement.id, movement));
      }

      // The finished units go on the shelf at what the raws cost, per unit.
      const outputLevel = await db.stock_levels
        .where("[branch_id+product_id]")
        .equals([ctx.branch_id, output.id])
        .first();
      const beforeOut = Number(outputLevel?.quantity ?? 0);
      const nextQty = beforeOut + units;
      const perUnitCost = units > 0 ? rawCostTotal / units : 0;
      const blended = weightedAverage({
        beforeQty: beforeOut,
        beforeCost: Number(outputLevel?.avg_cost_per_base_unit ?? 0),
        addedQty: units,
        addedCost: perUnitCost,
      });
      const nextOut: StockLevel = outputLevel
        ? {
            ...outputLevel,
            quantity: nextQty,
            avg_cost: Math.round(blended),
            avg_cost_per_base_unit: blended,
            updated_at: at,
          }
        : {
            id: newId("lvl"),
            business_id: ctx.business_id,
            branch_id: ctx.branch_id,
            product_id: output.id,
            quantity: nextQty,
            reorder_level: 0,
            avg_cost: Math.round(blended),
            avg_cost_per_base_unit: blended,
            updated_at: at,
            sync_status: "pending",
          };
      await db.stock_levels.put(nextOut);
      const movement: StockMovement = {
        id: newId("mov"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        product_id: output.id,
        movement_type: "adjustment",
        quantity: units,
        unit_cost: perUnitCost,
        quantity_after: nextQty,
        batch_id: null,
        reference_type: "manual",
        reference_id: view.recipe.id,
        reason: "batch_prep_output",
        note: `Batch prep made ${units} ${view.recipe.yield_unit}`,
        created_by: ctx.staff.id,
        created_by_name: ctx.staff.full_name,
        occurred_at: at,
        device_id: null,
        ...sync(at),
      };
      await db.stock_movements.put(movement);
      await db.outbox.put(outboxRow(ctx.business_id, "stock_movements", movement.id, movement));

      await db.audit_logs.put({
        id: newId("aud"),
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor_id: ctx.staff.id,
        actor_name: ctx.staff.full_name,
        actor_role: ctx.role,
        action: "insert",
        table_name: "recipes",
        record_id: view.recipe.id,
        entity_label: `Batch prep · ${view.recipe.output_name} × ${runs}`,
        before: { shelf: beforeOut },
        after: { units, runs, raw_cost_ugx: Math.round(rawCostTotal) },
        reason: args.approval ? "Batch prep (approved)" : "Batch prep",
        device_id: null,
        session_id: null,
        approved_by: args.approval?.approved_by ?? null,
        approved_by_name: args.approval?.approved_by_name ?? null,
        ip: null,
        created_at: at,
        sync_status: "pending",
      });
    },
  );

  return { recipe: view.recipe, units_added: units, raws_used: rawsUsed, pantry };
}

/** Blended cost of the shelf after adding `addedQty` at `addedCost` each. */
function weightedAverage(input: {
  beforeQty: number;
  beforeCost: number;
  addedQty: number;
  addedCost: number;
}): number {
  const totalQty = Math.max(0, input.beforeQty) + Math.max(0, input.addedQty);
  if (totalQty === 0) return 0;
  const totalValue =
    Math.max(0, input.beforeQty) * Math.max(0, input.beforeCost) +
    Math.max(0, input.addedQty) * Math.max(0, input.addedCost);
  return Math.round((totalValue / totalQty) * 10_000) / 10_000;
}

/** Raw materials at or below zero, worst first — the closing-review list. */
export async function pantryWatch(branchId: string): Promise<DeductionLine[]> {
  const db = getDb();
  const recipes = await listRecipes(branchId);
  if (recipes.length === 0) return [];
  const rawIds = new Set<string>();
  for (const recipe of recipes) {
    for (const ingredient of await ingredientsOf(recipe.id)) rawIds.add(ingredient.raw_product_id);
  }
  if (rawIds.size === 0) return [];
  const levels = await db.stock_levels.where("branch_id").equals(branchId).toArray();
  const products = await db.products.bulkGet([...rawIds]);
  const nameOf = new Map(products.filter(Boolean).map((p) => [p!.id, p!.name]));
  return levels
    .filter((level) => rawIds.has(level.product_id) && level.quantity <= 0)
    .map((level) => ({
      product_id: level.product_id,
      product_name: nameOf.get(level.product_id) ?? "Raw material",
      quantity: level.quantity,
      quantity_after: level.quantity,
    }))
    .sort((a, b) => a.quantity - b.quantity);
}

/** Exported for the recipe screen's live margin, without a second cost path. */
export { plateCost, type PlateCost, type CostBook };
export type { Product };
