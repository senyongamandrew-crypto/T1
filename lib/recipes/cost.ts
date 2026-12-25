/**
 * Recipes — what a plate actually costs, and what it takes off the shelf.
 *
 * A restaurant sells a plate but buys kilos. Between those two facts sits the
 * recipe: a yield (one pot is twenty portions) and a list of raw materials in the
 * units the cook writes in — 0.250 kg of beef, 150 ml of cream, 2 pcs of onion —
 * each with a waste allowance for trimming and spillage.
 *
 * Two numbers come out of that, and they are not the same question:
 *
 *   · **what the sale takes off the shelf** — `qty × (1 + waste) ÷ yield × sold`,
 *     in the raw product's base units, deducted at the till;
 *   · **what the plate costs today** — the same quantity priced at the raw
 *     material's current cost per base unit, so a supplier's price rise shows up
 *     as a thinner margin before the month's takings do.
 *
 * Everything is pure arithmetic. The sale path and the recipe screen call the same
 * functions, so the margin the owner reads is the margin the till ate into.
 */
import type { Recipe, RecipeIngredient } from "@/types/domain";

export const RECIPE_LIMITS = {
  /** A recipe above this yield is a factory line, not a kitchen. */
  maxYieldQty: 500,
  maxIngredients: 30,
  /** In the ingredient's own unit — 1 000 kg of beef in one recipe is a typo. */
  maxQtyRequired: 10_000,
  maxWastePct: 50,
  maxNameLength: 60,
  maxUnitLength: 12,
  /** Margin bands: under 30% is thin, under 10% is a warning, under 0 is a loss. */
  thinMarginPct: 30,
  criticalMarginPct: 10,
  /** A cost rise above this is worth a sentence on the recipe card. */
  driftWarnPct: 5,
} as const;

/** A raw material's cost per **base unit** (per gram, per ml, per piece). */
export type CostBook = ReadonlyMap<string, number>;

/** Base units one ingredient line holds, before waste. */
export function ingredientBaseQty(
  ingredient: Pick<RecipeIngredient, "qty_required" | "unit_multiplier">,
): number {
  const qty = Number(ingredient.qty_required);
  const multiplier = Number(ingredient.unit_multiplier);
  if (!Number.isFinite(qty) || !Number.isFinite(multiplier)) return 0;
  return Math.max(0, round4(qty * multiplier));
}

/** The same quantity with the trimming/spillage allowance added on top. */
export function withWaste(qtyBase: number, wasteFactorPct: number): number {
  const pct = Number(wasteFactorPct);
  const safe = Number.isFinite(pct) ? Math.min(RECIPE_LIMITS.maxWastePct, Math.max(0, pct)) : 0;
  return round4(Math.max(0, qtyBase) * (1 + safe / 100));
}

/**
 * Base units one **sold unit** takes: the whole recipe divided by its yield.
 *
 * This is the number the till deducts, and it is deliberately not rounded up:
 * a portion of sauce is 37.5 g even though the pot is 750 g.
 */
export function perUnitBaseQty(
  ingredient: Pick<RecipeIngredient, "qty_required" | "unit_multiplier" | "waste_factor_pct">,
  yieldQty: number,
): number {
  const yieldSafe = Math.max(1, Number(yieldQty) || 1);
  return round4(withWaste(ingredientBaseQty(ingredient), ingredient.waste_factor_pct) / yieldSafe);
}

export type RecipeTake = { product_id: string; quantity: number };

/** What selling `soldQty` of the dish takes off the shelf, grouped by raw product. */
export function saleTakes(
  ingredients: readonly RecipeIngredient[],
  yieldQty: number,
  soldQty: number,
): RecipeTake[] {
  const sold = Math.max(0, Math.round(soldQty));
  if (sold === 0) return [];
  const byProduct = new Map<string, number>();
  for (const ingredient of ingredients) {
    if (!ingredient.raw_product_id) continue;
    const take = round4(perUnitBaseQty(ingredient, yieldQty) * sold);
    if (take <= 0) continue;
    byProduct.set(ingredient.raw_product_id, round4((byProduct.get(ingredient.raw_product_id) ?? 0) + take));
  }
  return [...byProduct.entries()].map(([product_id, quantity]) => ({ product_id, quantity }));
}

/** What one **run** of the recipe takes — the Prep Batch action's plan. */
export function batchTakes(
  ingredients: readonly RecipeIngredient[],
  runs = 1,
): RecipeTake[] {
  const count = Math.max(1, Math.round(runs));
  const byProduct = new Map<string, number>();
  for (const ingredient of ingredients) {
    if (!ingredient.raw_product_id) continue;
    const take = round4(withWaste(ingredientBaseQty(ingredient), ingredient.waste_factor_pct) * count);
    if (take <= 0) continue;
    byProduct.set(ingredient.raw_product_id, round4((byProduct.get(ingredient.raw_product_id) ?? 0) + take));
  }
  return [...byProduct.entries()].map(([product_id, quantity]) => ({ product_id, quantity }));
}

export type PlateCostLine = {
  product_id: string;
  product_name: string;
  /** Base units one sold unit takes. */
  base_qty: number;
  /** Cost of that quantity at today's cost per base unit, in UGX. */
  cost_ugx: number;
};

export type PlateCost = {
  /** What one sold unit costs in raw materials, to the shilling. */
  cost_ugx: number;
  /** What one run of the recipe costs (a batch, not a plate). */
  batch_cost_ugx: number;
  lines: PlateCostLine[];
};

/**
 * The live cost of one plate, from today's cost per base unit.
 *
 * A raw material with no cost on file costs zero here rather than blocking the
 * screen — but the line is still listed, so the owner can see which price is
 * missing instead of a margin that is quietly too good.
 */
export function plateCost(
  ingredients: readonly RecipeIngredient[],
  yieldQty: number,
  costs: CostBook,
): PlateCost {
  const yieldSafe = Math.max(1, Number(yieldQty) || 1);
  const lines: PlateCostLine[] = ingredients.map((ingredient) => {
    const baseQty = perUnitBaseQty(ingredient, yieldSafe);
    const unitCost = Math.max(0, Number(costs.get(ingredient.raw_product_id) ?? 0));
    return {
      product_id: ingredient.raw_product_id,
      product_name: ingredient.raw_product_name,
      base_qty: baseQty,
      cost_ugx: Math.round(baseQty * unitCost),
    };
  });
  const cost = lines.reduce((sum, line) => sum + line.cost_ugx, 0);
  return { cost_ugx: cost, batch_cost_ugx: Math.round(cost * yieldSafe), lines };
}

/** One run's cost at today's prices — what Batch Prep spends on raw materials. */
export function batchCost(
  ingredients: readonly RecipeIngredient[],
  costs: CostBook,
): number {
  let total = 0;
  for (const ingredient of ingredients) {
    const qty = withWaste(ingredientBaseQty(ingredient), ingredient.waste_factor_pct);
    total += qty * Math.max(0, Number(costs.get(ingredient.raw_product_id) ?? 0));
  }
  return Math.round(total);
}

/** Margin on the menu price: (price − cost) ÷ price, in whole percent. */
export function marginPct(priceUgx: number, costUgx: number): number {
  const price = Math.max(0, Math.round(priceUgx));
  if (price === 0) return 0;
  return Math.round(((price - Math.max(0, costUgx)) / price) * 100);
}

export type MarginBand = "healthy" | "thin" | "critical" | "loss";

export function marginBand(pct: number): MarginBand {
  if (pct < 0) return "loss";
  if (pct < RECIPE_LIMITS.criticalMarginPct) return "critical";
  if (pct < RECIPE_LIMITS.thinMarginPct) return "thin";
  return "healthy";
}

/**
 * How far today's ingredient cost has drifted from what the recipe was written
 * against. Positive means the plate got more expensive — the direction that eats
 * a margin, and the one worth a red sentence on the card.
 */
export function costDriftPct(baselineUgx: number, currentUgx: number): number {
  const base = Math.max(0, Math.round(baselineUgx));
  if (base === 0) return 0;
  return Math.round(((currentUgx - base) / base) * 100);
}

/** Raw materials the sale has driven below zero — the closing-review list. */
export type PantryLine = {
  product_id: string;
  product_name: string;
  quantity: number;
};

export function pantryAlerts<T extends { product_id: string; product_name: string; quantity: number }>(
  levels: readonly T[],
): T[] {
  return levels.filter((level) => level.quantity < 0).sort((a, b) => a.quantity - b.quantity);
}

/** Whatever is wrong with a recipe draft, in a sentence the owner can act on. */
export function recipeProblem(draft: {
  output_product_id: string;
  yield_qty: number;
  yield_unit: string;
  ingredients: readonly {
    raw_product_id: string;
    qty_required: number;
    unit: string;
    unit_multiplier: number;
    waste_factor_pct: number;
  }[];
}): string | null {
  if (!draft.output_product_id) return "Choose the menu item this recipe makes.";
  const yieldQty = Number(draft.yield_qty);
  if (!Number.isFinite(yieldQty) || yieldQty <= 0) return "A recipe has to make at least one unit.";
  if (yieldQty > RECIPE_LIMITS.maxYieldQty) return "That yield is not a kitchen batch — check the zeros.";
  if (!draft.yield_unit.trim()) return "Say what the yield is counted in — plate, cup, loaf.";
  if (draft.ingredients.length === 0) return "Add at least one raw material — a recipe with no ingredients costs nothing and deducts nothing.";
  if (draft.ingredients.length > RECIPE_LIMITS.maxIngredients) return "That is more ingredients than a plate should need.";
  const seen = new Set<string>();
  for (const ingredient of draft.ingredients) {
    if (!ingredient.raw_product_id) return "Every ingredient needs a raw material.";
    if (ingredient.raw_product_id === draft.output_product_id) {
      return "A dish cannot be made of itself — pick a raw material, not the menu item.";
    }
    if (seen.has(ingredient.raw_product_id)) return "That raw material is already in the recipe — add to its quantity instead.";
    seen.add(ingredient.raw_product_id);
    const qty = Number(ingredient.qty_required);
    if (!Number.isFinite(qty) || qty <= 0) return "Every ingredient needs a quantity above zero.";
    if (qty > RECIPE_LIMITS.maxQtyRequired) return "That quantity is not a recipe — check the zeros.";
    if (!ingredient.unit.trim()) return "Give the ingredient's unit — kg, ml, pcs.";
    const multiplier = Number(ingredient.unit_multiplier);
    if (!Number.isFinite(multiplier) || multiplier <= 0) return "That unit does not convert to the raw material's base unit.";
    const waste = Number(ingredient.waste_factor_pct);
    if (!Number.isFinite(waste) || waste < 0) return "A waste allowance cannot be negative.";
    if (waste > RECIPE_LIMITS.maxWastePct) return "A waste allowance above 50% means the recipe, not the trimming, is wrong.";
  }
  return null;
}

/** How many sellable units a batch prep adds, for a given number of runs. */
export function batchYield(recipe: Pick<Recipe, "yield_qty">, runs = 1): number {
  return Math.max(0, Math.round(recipe.yield_qty)) * Math.max(1, Math.round(runs));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
