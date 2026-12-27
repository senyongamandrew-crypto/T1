"use client";

/**
 * "How is it served?" — the one-tap side picker.
 *
 * A dish with no choices never opens this: tapping the tile puts it in the cart,
 * because that is the whole point of a bar till. A dish *with* choices opens
 * this sheet instead, the waiter taps the side (and the upgrade, if there is
 * one), the total updates under their thumb, and one button adds the exact
 * combination — at the exact price — to the order.
 *
 * Nothing here is remembered: the next guest may want the other side, and a
 * dialog that defaults to the last answer is how a customer is charged for
 * chips they did not order.
 */

import * as React from "react";
import { Check, Plus, UtensilsCrossed } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  choiceExtra,
  choiceGroupsOf,
  describeSelection,
  emptySelection,
  groupRule,
  selectionProblem,
  toggleChoice,
  type ChoiceSelection,
} from "@/lib/menu/kitchen";
import type { Product } from "@/types/domain";

/** What the till needs back: the words to print and the price to charge. */
export type ChoicePick = {
  modifiers: string[];
  choices: string;
  /** The dish plus its extras, for one unit. */
  unitPrice: number;
};

export function ChoiceDialog({
  product,
  open,
  onOpenChange,
  onConfirm,
}: {
  product: Product | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (pick: ChoicePick) => void;
}) {
  const { t } = useI18n();
  const groups = React.useMemo(() => (product ? choiceGroupsOf(product) : []), [product]);
  const [selection, setSelection] = React.useState<ChoiceSelection>({});

  // A fresh dish, a fresh answer: never carry the last guest's side over.
  React.useEffect(() => {
    if (open) setSelection(emptySelection(groups));
  }, [open, groups]);

  if (!product) return null;

  const extra = choiceExtra(groups, selection);
  const base = Math.round(product.sell_price);
  const total = base + extra;
  const missing = selectionProblem(groups, selection);

  function confirm() {
    if (!product || missing) return;
    onConfirm({
      modifiers: describeSelection(groups, selection, (amount) => ugx(amount)),
      choices: groups.map((group) => `${group.id}:${(selection[group.id] ?? []).slice().sort().join("+")}`).join("|"),
      unitPrice: total,
    });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <UtensilsCrossed className="size-4" aria-hidden />
            {product.name}
          </DialogTitle>
          <DialogDescription>{t("pos.choicesBlurb", { price: ugx(base) })}</DialogDescription>
        </DialogHeader>

        <div className="mt-3 space-y-3">
          {groups.map((group) => {
            const { max } = groupRule(group);
            const chosen = selection[group.id] ?? [];
            return (
              <section key={group.id} aria-label={group.title}>
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[12px] font-bold">{group.title}</h3>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {max > 1 ? t("pos.chooseUpTo", { count: max }) : t("pos.chooseOne")}
                  </span>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {group.options.map((option) => {
                    const active = chosen.includes(option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => setSelection((prev) => toggleChoice(groups, prev, group.id, option.id))}
                        aria-pressed={active}
                        className={cn(
                          "flex min-h-[52px] items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left transition-colors",
                          active
                            ? "border-foreground bg-foreground text-background"
                            : "bg-card hover:border-foreground/30",
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-[12px] font-semibold leading-tight">
                            {option.name}
                          </span>
                          <span
                            className={cn(
                              "text-[10px] tabular",
                              active ? "text-background/80" : "text-muted-foreground",
                            )}
                          >
                            {option.price_ugx > 0 ? `+${ugx(option.price_ugx)}` : t("pos.noExtra")}
                          </span>
                        </span>
                        {active ? <Check className="size-4 shrink-0" /> : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <div className="sticky bottom-0 -mx-5 mt-4 border-t bg-card px-4 py-3">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("dish.guestPays")}
            </span>
            <span className="font-display text-[16px] font-bold tabular">{ugx(total)}</span>
          </div>
          <Button onClick={confirm} disabled={Boolean(missing)} className="w-full gap-1.5">
            <Plus className="size-4" />
            {missing ? t("pos.choicesPick") : t("pos.addToCart")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
