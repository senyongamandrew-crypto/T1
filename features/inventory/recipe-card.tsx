"use client";

/**
 * "Recipe / Ingredients" — the panel inside a menu item's form.
 *
 * A plate is sold at one price and bought at many. This panel writes the dish as
 * raw materials in the units the cook uses (0.250 kg, 150 ml, 2 pcs), with a waste
 * allowance per line, and shows the two numbers the owner actually wants: what the
 * plate costs at **today's** supplier prices, and the gross margin that leaves.
 *
 * Nothing here is a separate costing engine — `plateCost` is the same function the
 * till's deduction runs through, so the margin on this card is the margin the sale
 * ate into.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ChefHat, Loader2, Plus, Save, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFeature } from "@/lib/hooks/use-features";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Product, ProductUnit, RecipeIngredient } from "@/types/domain";
import {
  costDriftPct,
  ingredientBaseQty,
  marginBand,
  marginPct,
  plateCost,
  RECIPE_LIMITS,
  recipeProblem,
  withWaste,
} from "@/lib/recipes/cost";
import { costBook, ingredientsOf, RecipeError, saveRecipe, viewRecipe, type RecipeCtx } from "@/lib/db/recipes";

type Row = {
  raw_product_id: string;
  qty: string;
  unit: string;
  waste: string;
};

/** The units a raw material is written in, and what one is worth in base units. */
export function unitsFor(base: ProductUnit): { unit: string; multiplier: number }[] {
  if (base === "g") {
    return [
      { unit: "g", multiplier: 1 },
      { unit: "kg", multiplier: 1000 },
    ];
  }
  if (base === "ml") {
    return [
      { unit: "ml", multiplier: 1 },
      { unit: "L", multiplier: 1000 },
    ];
  }
  if (base === "tablet") {
    return [
      { unit: "tablet", multiplier: 1 },
      { unit: "card", multiplier: 10 },
    ];
  }
  return [
    { unit: base, multiplier: 1 },
    { unit: "dozen", multiplier: 12 },
  ];
}

export function RecipeCard({ productId }: { productId: string }) {
  const { t } = useI18n();
  const recipeOn = useFeature("recipe_bom");
  const { business, branch, staff, role, can } = useSession();
  const [rows, setRows] = React.useState<Row[]>([]);
  const [yieldQty, setYieldQty] = React.useState("1");
  const [yieldUnit, setYieldUnit] = React.useState("plate");
  const [active, setActive] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);

  const ctx: RecipeCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const products = useLiveQuery(async (): Promise<Product[]> => {
    if (!business?.id) return [];
    const all = await getDb().products.where("business_id").equals(business.id).toArray();
    return all.filter((row) => row.is_active && !row.deleted_at && row.id !== productId).sort((a, b) => a.name.localeCompare(b.name));
  }, [business?.id, productId]);

  const existing = useLiveQuery(async () => {
    if (!branch?.id) return null;
    const view = await viewRecipe(await recipeIdFor(branch.id, productId));
    return view;
  }, [branch?.id, productId]);

  const costs = useLiveQuery(async () => (branch?.id ? costBook(branch.id) : new Map<string, number>()), [branch?.id]);

  React.useEffect(() => {
    if (loaded) return;
    const recipe = existing?.recipe;
    if (!recipe) {
      if (existing === null && rows.length === 0 && !loaded) setLoaded(true);
      return;
    }
    setRows(
      existing.ingredients.map((ingredient) => ({
        raw_product_id: ingredient.raw_product_id,
        qty: String(ingredient.qty_required),
        unit: ingredient.unit,
        waste: String(ingredient.waste_factor_pct),
      })),
    );
    setYieldQty(String(recipe.yield_qty));
    setYieldUnit(recipe.yield_unit);
    setActive(recipe.is_active);
    setLoaded(true);
  }, [existing, loaded, rows.length]);

  const ingredientDrafts = rows.map((row) => {
    const raw = (products ?? []).find((product) => product.id === row.raw_product_id);
    const units = unitsFor(raw?.base_unit ?? "pcs");
    const match = units.find((unit) => unit.unit === row.unit) ?? units[0];
    return {
      raw_product_id: row.raw_product_id,
      raw_product_name: raw?.name ?? "Raw material",
      qty_required: Number(row.qty || 0),
      unit: match.unit,
      unit_multiplier: match.multiplier,
      waste_factor_pct: Number(row.waste || 0),
    };
  });

  const recipeIngredients: RecipeIngredient[] = ingredientDrafts.map((draft, index) => ({
    id: `draft-${index}`,
    business_id: business?.id ?? "",
    branch_id: branch?.id ?? "",
    recipe_id: "draft",
    raw_product_id: draft.raw_product_id,
    raw_product_name: draft.raw_product_name,
    qty_required: draft.qty_required,
    unit: draft.unit,
    unit_multiplier: draft.unit_multiplier,
    waste_factor_pct: draft.waste_factor_pct,
    sync_status: "pending",
    version: 0,
    created_at: "",
    updated_at: "",
    deleted_at: null,
    last_device_id: null,
  }));

  const cost = plateCost(recipeIngredients, Number(yieldQty || 1), costs ?? new Map());
  const sellPrice = existing?.sell_price ?? 0;
  const margin = marginPct(sellPrice, cost.cost_ugx);
  const band = marginBand(margin);
  const drift = existing ? costDriftPct(existing.recipe.prep_cost_estimate_ugx, cost.batch_cost_ugx) : 0;

  const problem = recipeProblem({
    output_product_id: productId,
    yield_qty: Number(yieldQty || 0),
    yield_unit: yieldUnit,
    ingredients: ingredientDrafts,
  });

  const save = async () => {
    if (!ctx) return;
    setBusy(true);
    try {
      await saveRecipe({
        ctx,
        recipeId: existing?.recipe.id ?? null,
        draft: {
          output_product_id: productId,
          yield_qty: Number(yieldQty || 1),
          yield_unit: yieldUnit,
          prep_cost_estimate_ugx: cost.batch_cost_ugx,
          is_active: active,
          ingredients: ingredientDrafts,
        },
      });
      toast.success(t("recipe.saved"));
    } catch (error) {
      toast.error(error instanceof RecipeError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  if (!recipeOn) return null;

  return (
    <div className="rounded-lg border bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-[12px] font-semibold">
          <ChefHat className="size-3.5" /> Recipe / Ingredients
        </h4>
        <Badge variant={band === "healthy" ? "success" : band === "thin" ? "warning" : "danger"}>
          {sellPrice > 0 ? `${margin}% margin` : "no price yet"}
        </Badge>
      </div>

      <div className="mt-1.5 grid grid-cols-2 gap-2">
        <div>
          <Label className="text-[10px] uppercase">One run makes</Label>
          <div className="flex gap-1">
            <NumericInput
              value={yieldQty === "" ? null : Number(yieldQty)}
              min={1}
              max={RECIPE_LIMITS.maxYieldQty}
              emptyFallback={1}
              onValueChange={(next) => setYieldQty(next == null ? "" : String(next))}
              className="h-8 w-[70px] px-1.5 text-[12px]"
              aria-label="Yield quantity"
            />
            <Input
              value={yieldUnit}
              onChange={(event) => setYieldUnit(event.target.value)}
              className="h-8 flex-1"
              placeholder="plate"
              aria-label="Yield unit"
            />
          </div>
        </div>
        <div>
          <Label className="text-[10px] uppercase">Cost per unit</Label>
          <div className="tabular flex h-8 items-center text-[13px] font-bold">{ugx(cost.cost_ugx)}</div>
        </div>
      </div>

      <div className="mt-2 space-y-1.5">
        {rows.map((row, index) => {
          const raw = (products ?? []).find((product) => product.id === row.raw_product_id);
          const units = unitsFor(raw?.base_unit ?? "pcs");
          return (
            <div key={index} className="grid grid-cols-[minmax(0,2fr)_66px_74px_58px_auto] items-center gap-1">
              <select
                value={row.raw_product_id}
                onChange={(event) =>
                  setRows((current) => current.map((item, i) => (i === index ? { ...item, raw_product_id: event.target.value } : item)))
                }
                className="h-8 rounded-md border bg-background px-1.5 text-[11.5px]"
                aria-label="Raw material"
              >
                <option value="">Raw material…</option>
                {(products ?? []).map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
              <NumericInput
                value={row.qty === "" ? null : Number(row.qty)}
                decimals={3}
                min={0}
                onValueChange={(next) =>
                  setRows((current) => current.map((item, i) => (i === index ? { ...item, qty: next == null ? "" : String(next) } : item)))
                }
                className="h-8 px-1.5 text-[12px]"
                aria-label="Quantity"
              />
              <select
                value={row.unit}
                onChange={(event) =>
                  setRows((current) => current.map((item, i) => (i === index ? { ...item, unit: event.target.value } : item)))
                }
                className="h-8 rounded-md border bg-background px-1 text-[11.5px]"
                aria-label="Unit"
              >
                {units.map((unit) => (
                  <option key={unit.unit} value={unit.unit}>
                    {unit.unit}
                  </option>
                ))}
              </select>
              <NumericInput
                value={row.waste === "" ? null : Number(row.waste)}
                min={0}
                max={RECIPE_LIMITS.maxWastePct}
                emptyFallback={0}
                onValueChange={(next) =>
                  setRows((current) => current.map((item, i) => (i === index ? { ...item, waste: next == null ? "" : String(next) } : item)))
                }
                className="h-8 px-1.5 text-[12px]"
                aria-label="Waste percent"
                placeholder="%"
              />
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-8 p-0"
                aria-label="Remove ingredient"
                onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          );
        })}
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-[11px]"
          onClick={() =>
            setRows((current) => [
              ...current,
              { raw_product_id: "", qty: "1", unit: unitsFor("pcs")[0].unit, waste: "0" },
            ])
          }
        >
          <Plus className="size-3" /> Add ingredient
        </Button>
        <span className="tabular text-[11px] text-muted-foreground">
          one run: {ugx(cost.batch_cost_ugx)}
          {existing && drift !== 0 ? (
            <span className={cn("ml-1 font-semibold", drift > RECIPE_LIMITS.driftWarnPct ? "text-red-600" : "text-muted-foreground")}>
              ({drift > 0 ? "+" : ""}
              {drift}% vs when written)
            </span>
          ) : null}
        </span>
      </div>

      {problem && rows.length > 0 ? (
        <p className="mt-1 flex items-start gap-1 text-[10.5px] text-warning">
          <TriangleAlert className="mt-0.5 size-3 shrink-0" /> {problem}
        </p>
      ) : null}

      <div className="mt-1.5 flex items-center gap-2">
        <label className="flex items-center gap-1.5 text-[11px]">
          <input type="checkbox" checked={active} onChange={(event) => setActive(event.target.checked)} className="size-4" />
          Deduct on sale
        </label>
        <Button
          size="sm"
          className="ml-auto h-7 text-[11px]"
          disabled={busy || !can("product.edit") || Boolean(problem) || rows.length === 0}
          onClick={save}
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <Save className="size-3" />}
          Save recipe
        </Button>
      </div>
    </div>
  );
}

/** The recipe id for a menu item, or "" when it has none (so `viewRecipe` is null). */
async function recipeIdFor(branchId: string, productId: string): Promise<string> {
  const rows = await getDb().recipes.where("branch_id").equals(branchId).toArray();
  return rows.find((row) => row.output_product_id === productId && !row.deleted_at)?.id ?? "";
}

/** Exported for the prep panel's live cost line. */
export { ingredientBaseQty, withWaste, ingredientsOf };
