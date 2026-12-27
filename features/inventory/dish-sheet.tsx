"use client";

/**
 * "Add a dish" — the short form a kitchen can finish before the customer at the
 * counter loses patience.
 *
 * Four answers are enough to sell something: what it is called, which part of
 * the menu it belongs to, what unit it is served in, and what it costs the
 * guest. A fifth switch says whether the kitchen has it today.
 *
 * Everything else is a **collapsed section below the fold**, closed by default:
 *
 *   · **Sides / choices** — for the plate that comes "with matooke, rice or
 *     chips", each option carrying its own extra.
 *   · **Ingredients / recipe** — the bill of materials, which is what makes the
 *     till take chicken and oil off the shelf when a plate sells. The panel is
 *     the same `RecipeCard` the product form uses, so there is one place that
 *     prices a plate and one place that deducts it.
 *
 * A cook who wants none of that never sees it, and a dish with no recipe still
 * sells: the kitchen marks it sold out in one tap when it runs out.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ChefHat, ListChecks, Plus, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn, newId } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { RecipeCard } from "./recipe-card";
import { getDb } from "@/lib/db";
import { setDishAvailability, saveDish, unitNameOf, type DishKind } from "@/lib/db/menu";
import {
  CHOICE_LIMITS,
  DISH_UNITS,
  INGREDIENT_UNITS,
  choiceGroupsOf,
  choiceGroupsProblem,
  newChoiceGroup,
  newChoiceOption,
  roleOf,
} from "@/lib/menu/kitchen";
import type { ChoiceGroup, Product, ProductRole, ProductUnit } from "@/types/domain";
import type { InventoryData } from "./use-inventory-data";

type Mode = ProductRole;

export function DishSheet({
  open,
  onOpenChange,
  data,
  productId = null,
  initialRole = "menu",
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  productId?: string | null;
  initialRole?: Mode;
  onSaved?: (productId: string) => void;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role, requirePermission } = useSession();

  const [mode, setMode] = React.useState<Mode>(initialRole);
  const [kind, setKind] = React.useState<DishKind>("prepared");
  const [name, setName] = React.useState("");
  const [categoryId, setCategoryId] = React.useState<string>("");
  const [unit, setUnit] = React.useState<ProductUnit>("plate");
  const [price, setPrice] = React.useState("");
  const [foodCost, setFoodCost] = React.useState("");
  const [available, setAvailable] = React.useState(true);
  const [buyingPrice, setBuyingPrice] = React.useState("");
  const [openingQty, setOpeningQty] = React.useState("");
  const [reorder, setReorder] = React.useState("");
  const [groups, setGroups] = React.useState<ChoiceGroup[]>([]);
  /** The saved product, so the recipe panel has something to hang off. */
  const [savedId, setSavedId] = React.useState<string | null>(productId);
  const [openSection, setOpenSection] = React.useState<"none" | "choices" | "recipe">("none");
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(false);

  const existing = useLiveQuery(
    async (): Promise<Product | null> => (productId ? (await getDb().products.get(productId)) ?? null : null),
    [productId],
  );

  React.useEffect(() => {
    if (!open) return;
    setSavedId(productId);
    setOpenSection("none");
    if (!productId) {
      setMode(initialRole);
      setKind("prepared");
      setName("");
      setCategoryId(data.categories[0]?.id ?? "");
      setUnit(initialRole === "ingredient" ? "kg" : "plate");
      setPrice("");
      setFoodCost("");
      setAvailable(true);
      setBuyingPrice("");
      setOpeningQty("");
      setReorder("10");
      setGroups([]);
      return;
    }
    setLoading(true);
    void (async () => {
      const product = await getDb().products.get(productId);
      if (product) {
        setMode(roleOf(product));
        setName(product.name);
        setCategoryId(product.category_id ?? "");
        setUnit(product.base_unit);
        setPrice(String(Math.round(product.sell_price)));
        setFoodCost(product.cost_price > 0 ? String(Math.round(product.cost_price)) : "");
        setAvailable(!product.sold_out);
        setReorder(String(product.reorder_level ?? 0));
        setGroups(choiceGroupsOf(product));
        setKind(product.track_stock ? "direct" : "prepared");
      }
      setLoading(false);
    })();
  }, [open, productId, initialRole, data.categories]);

  const canWrite = requirePermission("stock.adjust");
  const priceValue = Number(price.replace(/[^\d]/g, "")) || 0;
  const costValue = Number(foodCost.replace(/[^\d]/g, "")) || 0;
  const margin = priceValue > 0 && costValue > 0 ? Math.round(((priceValue - costValue) / priceValue) * 100) : null;
  const units = mode === "ingredient" ? INGREDIENT_UNITS : DISH_UNITS;
  const groupsProblem = choiceGroupsProblem(groups);

  async function save(keepOpen: boolean) {
    if (!business || !branch || !staff || !canWrite) return;
    if (name.trim().length < 2) return;
    if (mode === "menu" && priceValue <= 0) return;
    if (mode === "menu" && groupsProblem) {
      toast.error(groupsProblem);
      return;
    }
    setBusy(true);
    try {
      const result = await saveDish({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        productId: savedId,
        draft: {
          name,
          category_id: categoryId || null,
          unit,
          price: priceValue,
          buying_price: Number(buyingPrice.replace(/[^\d]/g, "")) || 0,
          opening_qty: Number(openingQty.replace(/[^\d]/g, "")) || 0,
          role: mode,
          kind,
          availability: available,
          choice_groups: groups,
          food_cost_ugx: costValue || null,
          reorder_level: Number(reorder.replace(/[^\d]/g, "")) || 0,
        },
      });
      setSavedId(result.productId);
      toast.success(mode === "ingredient" ? t("dish.savedIngredient") : t("dish.saved"), {
        description: available
          ? t("dish.savedHint", { unit: unitNameOf(unit) })
          : t("dish.savedSoldOut"),
      });
      onSaved?.(result.productId);
      if (!keepOpen) onOpenChange(false);
    } catch (err) {
      toast.error(t("err.save"), { description: err instanceof Error ? err.message : undefined });
    } finally {
      setBusy(false);
    }
  }

  const ready = name.trim().length >= 2 && (mode === "ingredient" || priceValue > 0) && !busy && !loading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ChefHat className="size-4" aria-hidden />
            {savedId
              ? mode === "ingredient"
                ? t("dish.editIngredient")
                : t("dish.edit")
              : mode === "ingredient"
                ? t("dish.newIngredient")
                : t("dish.new")}
          </DialogTitle>
          <DialogDescription>
            {mode === "ingredient" ? t("dish.blurbIngredient") : t("dish.blurb")}
          </DialogDescription>
        </DialogHeader>

        {/* 1 · what kind of row this is -------------------------------------- */}
        {!savedId ? (
          <div className="mt-3 grid grid-cols-2 gap-1.5" role="group" aria-label={t("dish.roleLabel")}>
            <Choice
              active={mode === "menu"}
              onClick={() => {
                setMode("menu");
                setUnit("plate");
              }}
              title={t("dish.roleMenu")}
              hint={t("dish.roleMenuHint")}
            />
            <Choice
              active={mode === "ingredient"}
              onClick={() => {
                setMode("ingredient");
                setUnit("kg");
              }}
              title={t("dish.roleIngredient")}
              hint={t("dish.roleIngredientHint")}
            />
          </div>
        ) : null}

        <div className="mt-3 space-y-3">
          <Field label={t("dish.name")}>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              placeholder={mode === "ingredient" ? t("dish.namePlaceholderIngredient") : t("dish.namePlaceholder")}
              className="h-11"
            />
          </Field>

          {mode === "menu" && !savedId ? (
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label={t("dish.typeLabel")}>
              <Choice
                active={kind === "prepared"}
                onClick={() => setKind("prepared")}
                title={t("dish.typePrepared")}
                hint={t("dish.typePreparedHint")}
                compact
              />
              <Choice
                active={kind === "direct"}
                onClick={() => setKind("direct")}
                title={t("dish.typeDirect")}
                hint={t("dish.typeDirectHint")}
                compact
              />
            </div>
          ) : null}

          {data.categories.length > 0 ? (
            <Field label={t("dish.category")}>
              <div className="-mx-0.5 flex gap-1.5 overflow-x-auto px-0.5 pb-0.5 no-scrollbar">
                {data.categories.map((category) => (
                  <button
                    key={category.id}
                    type="button"
                    onClick={() => setCategoryId(category.id)}
                    aria-pressed={categoryId === category.id}
                    className={cn(
                      "inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
                      categoryId === category.id
                        ? "border-foreground bg-foreground text-background"
                        : "bg-card text-muted-foreground hover:border-foreground/25",
                    )}
                  >
                    <span aria-hidden>{category.emoji}</span>
                    {category.name}
                  </button>
                ))}
              </div>
            </Field>
          ) : null}

          <Field label={mode === "ingredient" ? t("dish.buyUnit") : t("dish.sellUnit")}>
            <div className="flex flex-wrap gap-1.5">
              {units.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setUnit(option)}
                  aria-pressed={unit === option}
                  className={cn(
                    "h-8 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
                    unit === option
                      ? "border-foreground bg-foreground text-background"
                      : "bg-card text-muted-foreground hover:border-foreground/25",
                  )}
                >
                  {unitNameOf(option)}
                </button>
              ))}
            </div>
          </Field>

          {mode === "menu" ? (
            <>
              <Field label={t("dish.price")}>
                <NumericInput
                  value={price === "" ? null : Number(price)}
                  onValueChange={(next) => setPrice(next == null ? "" : String(next))}
                  min={0}
                  placeholder="0"
                  className="h-11 text-[15px] tabular"
                />
              </Field>
              <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold">
                    {available ? t("dish.available") : t("dish.soldOut")}
                  </div>
                  <div className="text-[10.5px] leading-snug text-muted-foreground">
                    {available ? t("dish.availableHint") : t("dish.soldOutHint")}
                  </div>
                </div>
                <Switch
                  checked={available}
                  onCheckedChange={setAvailable}
                  aria-label={t("dish.available")}
                />
              </div>
            </>
          ) : (
            <>
              <Field label={t("dish.buyingPrice")}>
                <NumericInput
                  value={buyingPrice === "" ? null : Number(buyingPrice)}
                  onValueChange={(next) => setBuyingPrice(next == null ? "" : String(next))}
                  min={0}
                  placeholder="0"
                  className="h-10 tabular"
                />
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label={t("dish.openingQty")}>
                  <NumericInput
                    value={openingQty === "" ? null : Number(openingQty)}
                    onValueChange={(next) => setOpeningQty(next == null ? "" : String(next))}
                    min={0}
                    placeholder="0"
                    className="h-10 tabular"
                  />
                </Field>
                <Field label={t("dish.reorder")}>
                  <NumericInput
                    value={reorder === "" ? null : Number(reorder)}
                    onValueChange={(next) => setReorder(next == null ? "" : String(next))}
                    min={0}
                    placeholder="0"
                    className="h-10 tabular"
                  />
                </Field>
              </div>
            </>
          )}
        </div>

        {/* 2 · optional: sides and choices ----------------------------------- */}
        {mode === "menu" ? (
          <Disclosure
            open={openSection === "choices"}
            onToggle={() => setOpenSection(openSection === "choices" ? "none" : "choices")}
            icon={ListChecks}
            title={t("dish.choices")}
            hint={t("dish.choicesHint")}
            badge={groups.length > 0 ? String(groups.length) : null}
          >
            <ChoiceEditor groups={groups} onChange={setGroups} />
          </Disclosure>
        ) : null}

        {/* 3 · optional: ingredients and recipe ------------------------------ */}
        {mode === "menu" ? (
          <Disclosure
            open={openSection === "recipe"}
            onToggle={() => setOpenSection(openSection === "recipe" ? "none" : "recipe")}
            icon={ChefHat}
            title={t("dish.recipe")}
            hint={t("dish.recipeHint")}
          >
            <Field label={t("dish.foodCost")} hint={t("dish.foodCostHint")}>
              <NumericInput
                value={foodCost === "" ? null : Number(foodCost)}
                onValueChange={(next) => setFoodCost(next == null ? "" : String(next))}
                min={0}
                placeholder="0"
                className="h-10 tabular"
              />
            </Field>
            {savedId ? (
              <div className="mt-3 border-t pt-3">
                <RecipeCard productId={savedId} />
              </div>
            ) : (
              <div className="mt-3 rounded-lg border border-dashed px-3 py-3 text-[11.5px] leading-snug text-muted-foreground">
                {t("dish.recipeSaveFirst")}
              </div>
            )}
          </Disclosure>
        ) : null}

        {/* footer ------------------------------------------------------------ */}
        <div className="sticky bottom-0 -mx-5 mt-4 flex items-center gap-2 border-t bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            {mode === "menu" ? (
              <>
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("dish.guestPays")}
                </p>
                <p className="truncate text-[12px] font-semibold tabular">
                  {ugx(priceValue)}
                  {margin !== null ? (
                    <span className="ml-1.5 font-normal text-muted-foreground">
                      · {t("dish.marginPct", { pct: margin })}
                    </span>
                  ) : null}
                </p>
              </>
            ) : (
              <p className="truncate text-[11.5px] text-muted-foreground">{t("dish.ingredientFooter")}</p>
            )}
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="hidden sm:inline-flex">
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void save(false)} disabled={!ready} className="gap-1.5">
            <Plus className="size-4" />
            {t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Pieces                                                                      */
/* -------------------------------------------------------------------------- */

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      {children}
      {hint ? <span className="mt-1 block text-[10px] leading-snug text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

function Choice({
  active,
  onClick,
  title,
  hint,
  compact,
}: {
  active: boolean;
  onClick: () => void;
  title: string;
  hint: string;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-lg border text-left transition-colors",
        compact ? "px-2.5 py-1.5" : "px-3 py-2",
        active ? "border-foreground bg-foreground text-background" : "bg-card hover:border-foreground/25",
      )}
    >
      <span className={cn("block font-semibold leading-tight", compact ? "text-[11.5px]" : "text-[12.5px]")}>
        {title}
      </span>
      <span
        className={cn(
          "mt-0.5 block text-[10px] leading-snug",
          active ? "text-background/80" : "text-muted-foreground",
        )}
      >
        {hint}
      </span>
    </button>
  );
}

function Disclosure({
  open,
  onToggle,
  icon: Icon,
  title,
  hint,
  badge,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  icon: typeof ChefHat;
  title: string;
  hint: string;
  badge?: string | null;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("mt-3 overflow-hidden rounded-lg border", open ? "bg-card" : "bg-muted/30")}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-[12.5px] font-semibold leading-tight">
            <span className="truncate">{title}</span>
            {badge ? (
              <span className="rounded bg-muted px-1 text-[9.5px] font-bold tabular">{badge}</span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate text-[10px] leading-snug text-muted-foreground">{hint}</span>
        </span>
        <span className="text-[16px] font-bold leading-none text-muted-foreground">{open ? "−" : "+"}</span>
      </button>
      {open ? <div className="border-t px-3 py-3">{children}</div> : null}
    </section>
  );
}

function ChoiceEditor({
  groups,
  onChange,
}: {
  groups: ChoiceGroup[];
  onChange: (next: ChoiceGroup[]) => void;
}) {
  const { t } = useI18n();

  const patch = (id: string, changes: Partial<ChoiceGroup>) =>
    onChange(groups.map((group) => (group.id === id ? { ...group, ...changes } : group)));

  return (
    <div className="space-y-3">
      {groups.map((group) => (
        <div key={group.id} className="rounded-lg border bg-background p-2.5">
          <div className="flex items-center gap-1.5">
            <Input
              value={group.title}
              onChange={(e) => patch(group.id, { title: e.target.value })}
              maxLength={CHOICE_LIMITS.titleLength}
              placeholder={t("dish.groupTitlePlaceholder")}
              className="h-9"
              aria-label={t("dish.groupTitle")}
            />
            <button
              type="button"
              onClick={() => onChange(groups.filter((row) => row.id !== group.id))}
              aria-label={t("dish.removeGroup")}
              className="flex size-9 shrink-0 items-center justify-center rounded-lg border text-muted-foreground hover:border-destructive/40 hover:text-destructive"
            >
              <Trash2 className="size-4" />
            </button>
          </div>

          <div className="mt-1.5 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            <label className="flex items-center gap-1">
              {t("dish.min")}
              <NumericInput
                value={group.min_select}
                onValueChange={(next) => patch(group.id, { min_select: next ?? 0 })}
                min={0}
                max={group.max_select}
                className="h-7 w-14 text-center tabular"
              />
            </label>
            <label className="flex items-center gap-1">
              {t("dish.max")}
              <NumericInput
                value={group.max_select}
                onValueChange={(next) => patch(group.id, { max_select: Math.max(1, next ?? 1) })}
                min={1}
                max={CHOICE_LIMITS.options}
                className="h-7 w-14 text-center tabular"
              />
            </label>
          </div>

          <ul className="mt-2 space-y-1.5">
            {group.options.map((option) => (
              <li key={option.id} className="flex items-center gap-1.5">
                <Input
                  value={option.name}
                  onChange={(e) =>
                    patch(group.id, {
                      options: group.options.map((row) =>
                        row.id === option.id ? { ...row, name: e.target.value } : row,
                      ),
                    })
                  }
                  maxLength={CHOICE_LIMITS.optionNameLength}
                  placeholder={t("dish.optionPlaceholder")}
                  className="h-8 flex-1"
                  aria-label={t("dish.optionName")}
                />
                <NumericInput
                  value={option.price_ugx === 0 ? null : option.price_ugx}
                  onValueChange={(next) =>
                    patch(group.id, {
                      options: group.options.map((row) =>
                        row.id === option.id ? { ...row, price_ugx: Math.max(0, next ?? 0) } : row,
                      ),
                    })
                  }
                  min={0}
                  placeholder="0"
                  className="h-8 w-24 tabular"
                />
                <button
                  type="button"
                  onClick={() =>
                    patch(group.id, { options: group.options.filter((row) => row.id !== option.id) })
                  }
                  aria-label={t("dish.removeOption")}
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>

          <button
            type="button"
            disabled={group.options.length >= CHOICE_LIMITS.options}
            onClick={() => patch(group.id, { options: [...group.options, newChoiceOption(newId("opt"))] })}
            className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-brand disabled:opacity-50"
          >
            <Plus className="size-3" />
            {t("dish.addOption")}
          </button>
        </div>
      ))}

      {groups.length === 0 ? (
        <p className="text-[11px] leading-snug text-muted-foreground">{t("dish.choicesEmpty")}</p>
      ) : null}

      {groups.length >= CHOICE_LIMITS.groups ? (
        <p className="flex items-center gap-1 text-[10.5px] text-warning">
          <TriangleAlert className="size-3" />
          {t("dish.groupsFull")}
        </p>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => onChange([...groups, newChoiceGroup(newId("grp"))])}
          className="gap-1.5"
        >
          <Plus className="size-3.5" />
          {t("dish.addGroup")}
        </Button>
      )}
    </div>
  );
}

/** Availability is also one tap from a saved dish, without the whole form. */
export function useAvailabilityToggle() {
  const { business, branch, staff, role } = useSession();
  return React.useCallback(
    async (product: Product) => {
      if (!business || !branch || !staff) return;
      await setDishAvailability({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        productId: product.id,
        available: Boolean(product.sold_out),
      });
    },
    [business, branch, staff, role],
  );
}
