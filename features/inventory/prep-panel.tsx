"use client";

/**
 * The recipe book and the batch prep — Operations → "Recipe book".
 *
 * Three things live here, in the order a kitchen uses them:
 *
 *   · **the book** — every dish, what a plate costs at today's prices and the
 *     margin that leaves, with the raw materials at or below zero underneath;
 *   · **Batch prep** — one pot is many portions: the raw materials come off the
 *     shelf once and the finished units go on it, priced at what they cost;
 *   · **Check Pantry** — the raw materials the till has driven negative, for the
 *     closing review. Nothing blocks a sale because of them; somebody just has to
 *     count the onions in the morning.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ChefHat, FlaskConical, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ugx } from "@/lib/format";
import {
  batchYield,
  marginBand,
  marginPct,
  plateCost,
  type PlateCost,
} from "@/lib/recipes/cost";
import {
  costBook,
  ingredientsOf,
  listRecipes,
  pantryWatch,
  RecipeError,
  runBatchPrep,
  type DeductionLine,
  type RecipeCtx,
} from "@/lib/db/recipes";
import type { Recipe } from "@/types/domain";

type BookRow = { recipe: Recipe; cost: PlateCost; sell_price: number };

export function PrepPanel() {
  const { business, branch, staff, role, can } = useSession();
  const [prepping, setPrepping] = React.useState<Recipe | null>(null);

  const ctx: RecipeCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const book = useLiveQuery(async (): Promise<BookRow[]> => {
    if (!branch?.id) return [];
    const [recipes, costs] = await Promise.all([listRecipes(branch.id), costBook(branch.id)]);
    const products = await getProducts(recipes.map((recipe) => recipe.output_product_id));
    return Promise.all(
      recipes.map(async (recipe) => {
        const ingredients = await ingredientsOf(recipe.id);
        return {
          recipe,
          cost: plateCost(ingredients, recipe.yield_qty, costs),
          sell_price: Math.round(products.get(recipe.output_product_id) ?? 0),
        };
      }),
    );
  }, [branch?.id]);

  const pantry = useLiveQuery(async (): Promise<DeductionLine[]> => {
    if (!branch?.id) return [];
    const rows = await pantryWatch(branch.id);
    return rows.map((row) => ({ ...row, quantity_after: row.quantity }));
  }, [branch?.id]);

  if (!branch) return null;

  return (
    <div className="space-y-3">
      <section className="hax-card space-y-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <ChefHat className="size-4" /> The recipe book
        </h3>
        {(book ?? []).length === 0 ? (
          <EmptyState
            icon={ChefHat}
            title="No recipes yet"
            description="Open a menu item in Stock and fill its Recipe / Ingredients panel: a yield, the raw materials and a waste allowance."
          />
        ) : (
          <div className="divide-y text-[11.5px]">
            {(book ?? []).map(({ recipe, cost, sell_price }) => {
              const margin = marginPct(sell_price, cost.cost_ugx);
              const band = marginBand(margin);
              return (
                <div key={recipe.id} className="flex flex-wrap items-center gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold">{recipe.output_name}</div>
                    <div className="text-[10.5px] text-muted-foreground">
                      makes {recipe.yield_qty} {recipe.yield_unit} · plate {ugx(cost.cost_ugx)} · run{" "}
                      {ugx(cost.batch_cost_ugx)}
                    </div>
                  </div>
                  <span className="tabular">{sell_price > 0 ? ugx(sell_price) : "—"}</span>
                  <Badge variant={band === "healthy" ? "success" : band === "thin" ? "warning" : "danger"}>
                    {sell_price > 0 ? `${margin}%` : "no price"}
                  </Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8"
                    disabled={!recipe.is_active || !can("stock.adjust")}
                    onClick={() => setPrepping(recipe)}
                  >
                    <FlaskConical className="size-3.5" /> Batch prep
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="hax-card space-y-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <TriangleAlert className="size-4 text-warning" /> Check pantry / reconcile
        </h3>
        <p className="text-[11px] text-muted-foreground">
          Raw materials at or below zero. The till never blocks on these — a sale that cannot happen because
          the system's onion count says zero is worse than a wrong count. Count them before closing.
        </p>
        {(pantry ?? []).length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-3 text-center text-[11.5px] text-muted-foreground">
            Every raw material is above zero.
          </p>
        ) : (
          <div className="divide-y text-[11.5px]">
            {(pantry ?? []).map((row) => (
              <div key={row.product_id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="font-semibold">{row.product_name}</span>
                <span className="tabular font-bold text-red-600">{row.quantity}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <BatchPrepDialog recipe={prepping} ctx={ctx} onClose={() => setPrepping(null)} />
    </div>
  );
}

function BatchPrepDialog({
  recipe,
  ctx,
  onClose,
}: {
  recipe: Recipe | null;
  ctx: RecipeCtx | null;
  onClose: () => void;
}) {
  const [runs, setRuns] = React.useState("1");
  const [busy, setBusy] = React.useState(false);
  const [cost, setCost] = React.useState(0);
  const [takes, setTakes] = React.useState<{ name: string; qty: number; unit: string }[]>([]);

  React.useEffect(() => {
    let cancelled = false;
    if (!recipe) {
      setRuns("1");
      return;
    }
    void (async () => {
      const ingredients = await ingredientsOf(recipe.id);
      const costs = await costBook(recipe.branch_id);
      if (cancelled) return;
      const count = Math.max(1, Number(runs || 1));
      setCost(plateCost(ingredients, recipe.yield_qty, costs).cost_ugx * recipe.yield_qty * count);
      setTakes(
        ingredients.map((ingredient) => ({
          name: ingredient.raw_product_name,
          qty:
            Math.round(
              ingredient.qty_required *
                ingredient.unit_multiplier *
                (1 + ingredient.waste_factor_pct / 100) *
                count *
                1000,
            ) / 1000,
          unit: ingredient.unit,
        })),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [recipe, runs]);

  const save = async () => {
    if (!ctx || !recipe) return;
    setBusy(true);
    try {
      const result = await runBatchPrep({ ctx, recipeId: recipe.id, runs: Number(runs || 1) });
      toast.success(`${result.units_added} ${recipe.yield_unit} on the shelf`, {
        description: result.pantry.length
          ? `Check pantry: ${result.pantry.map((row) => row.product_name).join(", ")}`
          : "Raw materials deducted.",
      });
      onClose();
    } catch (error) {
      toast.error(error instanceof RecipeError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(recipe)} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FlaskConical className="size-4" /> Batch prep {recipe ? `· ${recipe.output_name}` : ""}
          </DialogTitle>
          <DialogDescription>
            Raw materials come off the shelf once; the finished units go on it at what they cost, and sell one by one.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="runs">How many runs?</Label>
          <NumericInput
            id="runs"
            value={runs === "" ? null : Number(runs)}
            min={1}
            max={50}
            emptyFallback={1}
            onValueChange={(next) => setRuns(next == null ? "" : String(next))}
          />
          <div className="rounded-lg border p-2.5 text-[11.5px]">
            <div className="flex items-center justify-between font-semibold">
              <span>Makes</span>
              <span>
                {recipe ? batchYield(recipe, Number(runs || 1)) : 0} {recipe?.yield_unit}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-muted-foreground">
              <span>Raw materials</span>
              <span className="tabular">{ugx(cost)}</span>
            </div>
            <div className="mt-1.5 space-y-0.5 border-t pt-1.5 text-[11px] text-muted-foreground">
              {takes.map((take) => (
                <div key={take.name} className="flex justify-between">
                  <span>{take.name}</span>
                  <span className="tabular">
                    −{take.qty} {take.unit}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <FlaskConical className="size-4" />}
            Run prep
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The sell prices of the finished items, one read. */
async function getProducts(ids: string[]): Promise<Map<string, number>> {
  const { getDb } = await import("@/lib/db");
  const rows = await getDb().products.bulkGet(ids);
  return new Map(rows.filter(Boolean).map((row) => [row!.id, row!.sell_price]));
}
