/**
 * The Kampala plate: a sauce, and the food you eat it with.
 *
 * A restaurant here does not sell "Beef Stew". It sells beef stew **with
 * matooke, or posho, or rice, or chips** — and the kitchen wants the question
 * asked once, in the same words every time, so that the cook reading a ticket
 * and the guest reading their own phone are looking at the same six nouns.
 *
 * That list is a **library**, not a hidden constant in one form:
 *
 *   · `FOOD_ACCOMPANIMENTS` is the six foods a Kampala kitchen is asked for;
 *   · `accompanimentGroup` turns it into a normal `ChoiceGroup`, with the two
 *     rules the trade uses — some included at `+0`, an upgrade at `+extra`;
 *   · `attachAccompaniments` puts that group on a dish, replacing an older one
 *     by the same title instead of stacking a second, so attaching twice does
 *     not ask the guest the same question twice.
 *
 * The group then lives on the product, like any other choice group: the till,
 * the guest's phone and the receipt all read that one row. Disabling "Matooke"
 * on a dish is therefore a single write, not a second catalogue.
 */
import type { ChoiceGroup, ChoiceOption } from "@/types/domain";

/** The foods a plate is served with, in the order a board prints them. */
export const FOOD_ACCOMPANIMENTS = [
  "Matooke",
  "Posho",
  "Boiled Rice",
  "Pilao Rice",
  "Irish",
  "Chips",
] as const;

/** The default title on the published menu and on the kitchen's ticket. */
export const ACCOMPANIMENT_GROUP_TITLE = "Select food";

/**
 * A plate's worth of food choices.
 *
 * `included` is how many the guest picks at no extra charge (the plate's price
 * already carries them); `max` is the mixed-plate cap. `extras` prices the
 * upgrades — a portion of chips on the side, say — and every food not named
 * there is included, which is what makes the list usable before anybody has
 * thought about pricing.
 */
export function accompanimentOptions(extras: Record<string, number> = {}): ChoiceOption[] {
  return FOOD_ACCOMPANIMENTS.map((name, index) => ({
    id: `food-${index + 1}`,
    name,
    price_ugx: Math.max(0, Math.round(extras[name] ?? 0)),
    available: true,
  }));
}

export function accompanimentGroup(
  id: string,
  opts: { min?: number; max?: number; extras?: Record<string, number> } = {},
): ChoiceGroup {
  const options = accompanimentOptions(opts.extras ?? {});
  const max = Math.max(1, Math.min(Math.round(opts.max ?? options.length), options.length));
  const min = Math.max(0, Math.min(Math.round(opts.min ?? 1), max));
  return {
    id,
    title: ACCOMPANIMENT_GROUP_TITLE,
    min_select: min,
    max_select: max,
    options,
  };
}

/** Is this the food list, rather than a drink or a "no onions" group? */
export function isAccompanimentGroup(group: Pick<ChoiceGroup, "title">): boolean {
  return group.title.trim().toLowerCase() === ACCOMPANIMENT_GROUP_TITLE.toLowerCase();
}

/**
 * Put the food list on a dish, keeping every other group exactly as it was.
 *
 * Attaching twice is not two questions: the second attach replaces the first
 * (same title), and any availability the cook already turned off on that group
 * is kept, because "we have no matooke today" is not undone by re-opening the
 * form to add chips.
 */
export function attachAccompaniments(
  groups: ChoiceGroup[],
  id: string,
  opts: { min?: number; max?: number; extras?: Record<string, number> } = {},
): ChoiceGroup[] {
  const next = accompanimentGroup(id, opts);
  const previous = groups.find(isAccompanimentGroup);
  if (previous) {
    const offById = new Map(
      previous.options.filter((option) => option.available === false).map((option) => [option.id, option]),
    );
    next.min_select = previous.min_select;
    next.max_select = previous.max_select;
    next.options = next.options.map((option) => {
      const old = offById.get(option.id);
      // The price the owner typed survives re-attaching too: this is a shortcut
      // back to the standard list, not a reset of the shop's own pricing.
      const priced = previous.options.find((row) => row.id === option.id);
      return {
        ...option,
        price_ugx: priced ? priced.price_ugx : option.price_ugx,
        available: old ? false : option.available,
      };
    });
  }
  const without = groups.filter((group) => !isAccompanimentGroup(group));
  return [...without, next];
}
