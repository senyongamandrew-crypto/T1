/**
 * The kitchen split: what is on the menu, what is in the pantry.
 *
 * A bar-and-restaurant shop has two kinds of row in one catalogue, and they are
 * not interchangeable. A **menu item** is what the till sells: a plate of
 * grilled chicken, a bottle of Nile Special, a combo. An **ingredient** is what
 * the kitchen buys and cooks with: 5 kg of chicken, a sack of posho, a crate of
 * soda that gets sold one bottle at a time.
 *
 * Everything here is a pure read of the product row, so the stock screen, the
 * till, the dish form and the tests all answer "which side of the kitchen is
 * this?" the same way.
 */
import {
  MENU_UNITS,
  type ChoiceGroup,
  type ChoiceOption,
  type ItemRole,
  type Product,
  type ProductRole,
  type ProductUnit,
} from "@/types/domain";

/** The dish's own definition of what it is. Absent = a menu item. */
export function roleOf(product: Pick<Product, "role">): ProductRole {
  return product.role === "ingredient" ? "ingredient" : "menu";
}

/** The units a sealed drink is counted in — a crate, a bottle, a can. */
export const DRINK_UNITS: readonly ProductUnit[] = ["bottle", "can", "glass", "shot", "jug", "crate"];

/**
 * Everything `itemRoleOf` may read off the row. Only `role` is required, so a
 * caller holding a narrow slice (the till's sellability check) still classifies
 * the row the same way the stock screen does.
 */
type ItemRoleFacts = Pick<Product, "role"> &
  Partial<Pick<Product, "item_role" | "track_stock" | "unit" | "serving_prices">>;

/**
 * Which door this row belongs to.
 *
 * An explicit `item_role` is the answer — the item form writes it and nothing
 * second-guesses it. Absent (every row written before the three-way split) is
 * derived:
 *
 *   · `role: "ingredient"` ⇒ raw stock, the back door;
 *   · a stocked menu row sold in drink units, or one with bar prices, ⇒ a
 *     packaged drink, which both doors touch;
 *   · anything else the till can sell ⇒ a prepared dish, front door only.
 */
export function itemRoleOf(product: ItemRoleFacts): ItemRole {
  if (product.item_role) return product.item_role;
  if (product.role === "ingredient") return "RAW_INGREDIENT";
  const stocked = product.track_stock !== false;
  const soldByDrinkUnit =
    (product.unit ? DRINK_UNITS.includes(product.unit) : false) || (product.serving_prices?.length ?? 0) > 0;
  return stocked && soldByDrinkUnit ? "BAR_RETAIL_ITEM" : "MENU_ITEM";
}

/** The legacy two-way flag a role implies, so old readers keep agreeing. */
export function legacyRoleOf(role: ItemRole): ProductRole {
  return role === "RAW_INGREDIENT" ? "ingredient" : "menu";
}

/** A prepared dish, a sauce or a combo: front door, never received. */
export function isPreparedDish(product: ItemRoleFacts): boolean {
  return itemRoleOf(product) === "MENU_ITEM";
}

/** A sealed drink: sold at the till *and* restocked by the crate. */
export function isBarRetailItem(product: ItemRoleFacts): boolean {
  return itemRoleOf(product) === "BAR_RETAIL_ITEM";
}

/**
 * Raw kitchen stock. It has a buying price and a shelf count, and it must never
 * be sold, published, or offered to a guest — that is the hard visibility block.
 */
export function isRawIngredient(product: ItemRoleFacts): boolean {
  return itemRoleOf(product) === "RAW_INGREDIENT";
}

/** Anything a customer may see: the till, the QR menu, the board. */
export function isFrontDoorItem(product: ItemRoleFacts): boolean {
  return !isRawIngredient(product);
}

/** Something the till is allowed to sell — the same front-door rule. */
export function isMenuProduct(product: ItemRoleFacts): boolean {
  return isFrontDoorItem(product);
}

/** Raw stock. It has a buying price and a shelf count, never a till tile. */
export function isIngredientProduct(product: ItemRoleFacts): boolean {
  return isRawIngredient(product);
}

/**
 * Can this arrive as a delivery?
 *
 * A drink can (a crate of soda is a real delivery), and raw stock obviously can.
 * A prepared dish cannot: nothing about "24 × Dish" on a supplier invoice is
 * true, so the receiving screen never offers one.
 */
export function isReceivableItem(product: ItemRoleFacts): boolean {
  return itemRoleOf(product) !== "MENU_ITEM";
}

/**
 * Does receiving this ask for a package ladder?
 *
 * A crate of 24 bottles is one pack of 24 and a market purchase of 5 kg of beef
 * is simply 5 kg. Only raw stock skips the package/pieces editor — the rest of
 * the shop still counts cartons.
 */
export function receivesInPacks(product: ItemRoleFacts): boolean {
  return itemRoleOf(product) !== "RAW_INGREDIENT";
}

/**
 * Can this be rung up right now?
 *
 * Two separate noes: the kitchen said "sold out" (a menu decision, no stock
 * arithmetic involved), or the shelf is empty and the shop tracks it. A dish
 * with no recipe and `track_stock: false` is never blocked by stock — it is the
 * "we cook it when you order" case.
 */
export function isSellable(
  product: Pick<Product, "role" | "sold_out" | "track_stock">,
  stockOnShelf: number,
): { ok: boolean; reason: "sold_out" | "empty" | null } {
  if (!isMenuProduct(product)) return { ok: false, reason: "sold_out" };
  if (product.sold_out) return { ok: false, reason: "sold_out" };
  if (product.track_stock && stockOnShelf <= 0) return { ok: false, reason: "empty" };
  return { ok: true, reason: null };
}

/** The choices configured on a dish, cleaned of empty groups. */
export function choiceGroupsOf(product: Pick<Product, "choice_groups">): ChoiceGroup[] {
  return (product.choice_groups ?? []).filter((group) => group.options.length > 0);
}

/** Does tapping this dish have to ask a question before it can be sold? */
export function hasChoices(product: Pick<Product, "choice_groups">): boolean {
  return choiceGroupsOf(product).length > 0;
}

/** Is this option being served today? Absent means yes. */
export function optionAvailable(option: Pick<ChoiceOption, "available">): boolean {
  return option.available !== false;
}

/** The options a guest can actually tap — the ones the kitchen still has. */
export function availableOptions(group: ChoiceGroup): ChoiceOption[] {
  return group.options.filter(optionAvailable);
}

/**
 * What a group demands of the guest: nothing, one, or up to `max`.
 *
 * The cap counts only what is **available**: a group of six sides with three
 * finished is a group of three, and a "pick two" that still believed in six
 * would keep the Add button disabled after the guest had picked everything the
 * kitchen has.
 */
export function groupRule(group: ChoiceGroup): { min: number; max: number } {
  const open = availableOptions(group).length;
  const max = Math.max(1, Math.min(group.max_select || 1, Math.max(1, open)));
  // A group with nothing available cannot demand anything: min collapses to 0 so
  // a dish whose sides have all run out still sells (the till greys the group,
  // it does not refuse the plate).
  const min = open === 0 ? 0 : Math.max(0, Math.min(group.min_select ?? 0, max));
  return { min, max };
}

/** A selection keyed by group id: the option ids the guest tapped. */
export type ChoiceSelection = Record<string, string[]>;

export function emptySelection(groups: ChoiceGroup[]): ChoiceSelection {
  const selection: ChoiceSelection = {};
  for (const group of groups) selection[group.id] = [];
  return selection;
}

/** Add or remove one option, honouring the group's cap (tap the last one off). */
export function toggleChoice(
  groups: ChoiceGroup[],
  selection: ChoiceSelection,
  groupId: string,
  optionId: string,
): ChoiceSelection {
  const group = groups.find((g) => g.id === groupId);
  if (!group) return selection;
  // A finished side cannot be tapped on, whichever screen is asking.
  if (!group.options.some((option) => option.id === optionId && optionAvailable(option))) {
    return selection;
  }
  const { max } = groupRule(group);
  const current = selection[groupId] ?? [];
  const next = current.includes(optionId)
    ? current.filter((id) => id !== optionId)
    : [...current, optionId].slice(-max);
  return { ...selection, [groupId]: next };
}

/** The extra money the chosen options add to one dish, in whole shillings. */
export function choiceExtra(groups: ChoiceGroup[], selection: ChoiceSelection): number {
  let extra = 0;
  for (const group of groups) {
    const chosen = new Set(selection[group.id] ?? []);
    for (const option of group.options) {
      if (chosen.has(option.id) && optionAvailable(option)) extra += Math.round(option.price_ugx);
    }
  }
  return extra;
}

/** What the guest actually tapped, in words, for the cart and the kitchen. */
export function describeSelection(
  groups: ChoiceGroup[],
  selection: ChoiceSelection,
  formatMoney: (amount: number) => string,
): string[] {
  const lines: string[] = [];
  for (const group of groups) {
    const chosen = new Set(selection[group.id] ?? []);
    for (const option of group.options) {
      if (!chosen.has(option.id)) continue;
      lines.push(option.price_ugx > 0 ? `${option.name} (+${formatMoney(option.price_ugx)})` : option.name);
    }
  }
  return lines;
}

/**
 * Is the selection finished? A required group with nothing chosen is not an
 * order yet — the till keeps the "Add" button disabled rather than ringing up a
 * plate without the side the customer is paying for.
 */
export function selectionProblem(groups: ChoiceGroup[], selection: ChoiceSelection): string | null {
  for (const group of groups) {
    const { min } = groupRule(group);
    if ((selection[group.id] ?? []).length < min) return `choose${group.id}`;
  }
  return null;
}

/** A stable key part, so two different combinations are two cart lines. */
export function selectionKey(groups: ChoiceGroup[], selection: ChoiceSelection): string {
  return groups
    .map((group) => `${group.id}:${[...(selection[group.id] ?? [])].sort().join("+")}`)
    .filter((part) => !part.endsWith(":"))
    .join("|");
}

/* -------------------------------------------------------------------------- */
/* Units                                                                       */
/* -------------------------------------------------------------------------- */

/** Units offered on the dish form's selling-unit chips. */
export const DISH_UNITS: readonly ProductUnit[] = MENU_UNITS;

/**
 * What a cooked plate is counted in.
 *
 * The drink units are not offered here for the same reason they exist at all: a
 * kitchen that can pick "shot" for matooke will print "1 shot" on the receipt,
 * and the guest who ordered a plate is told nothing. `pcs` stays because a
 * chapati or a rolex genuinely leaves the counter as one piece.
 */
export const PREPARED_UNITS: readonly ProductUnit[] = ["plate", "portion", "dish", "bowl", "platter", "pcs"];

/**
 * What a sealed drink is counted in: the bottle, the can, the glass poured at
 * the bar. A crate stays because a bar restocks by the crate and a wholesaler
 * sells one.
 */
export const PACKAGED_UNITS: readonly ProductUnit[] = ["bottle", "can", "glass", "shot", "jug", "crate", "pcs"];

/** Units offered for a raw material — the ones a cook writes in. */
export const INGREDIENT_UNITS: readonly ProductUnit[] = [
  "kg",
  "g",
  "litre",
  "ml",
  "pcs",
  "crate",
  "sack",
  "bunch",
  "tray",
  "bag",
];

/**
 * The unit a row defaults to when it is created on each side of the kitchen.
 * A dish starts on a plate because that is what a kitchen counts; a raw material
 * starts in kilos because that is what the market weighs.
 */
export function defaultUnitFor(role: ProductRole): ProductUnit {
  return role === "ingredient" ? "kg" : "plate";
}

/* -------------------------------------------------------------------------- */
/* Validation used by the form (before anything is written)                    */
/* -------------------------------------------------------------------------- */

export const CHOICE_LIMITS = {
  groups: 6,
  options: 12,
  titleLength: 40,
  optionNameLength: 32,
  extraMax: 10_000_000,
} as const;

/** Empty groups are dropped, titles trimmed, ids kept. */
export function cleanChoiceGroups(groups: ChoiceGroup[]): ChoiceGroup[] {
  return groups
    .map((group) => ({
      ...group,
      title: group.title.trim(),
      options: group.options
        .filter((option) => option.name.trim().length > 0)
        .map((option) => ({ ...option, name: option.name.trim() })),
    }))
    .filter((group) => group.title.length > 0 && group.options.length > 0)
    .slice(0, CHOICE_LIMITS.groups);
}

/**
 * Why a set of groups cannot be saved, or `null` when it can.
 *
 * Deliberately plain strings, not translations: the caller owns the words. What
 * matters here is the rule — a group needs a name, at least one option, a cap
 * that is not zero, and a minimum that the maximum allows.
 */
export function choiceGroupsProblem(groups: ChoiceGroup[]): string | null {
  if (groups.length > CHOICE_LIMITS.groups) return "too many groups";
  for (const group of groups) {
    if (group.title.trim().length === 0) return "a choice group needs a title";
    if (group.title.trim().length > CHOICE_LIMITS.titleLength) return "the group title is too long";
    if (group.options.length === 0) return "a choice group needs at least one option";
    if (group.options.length > CHOICE_LIMITS.options) return "too many options";
    if (!Number.isInteger(group.max_select) || group.max_select < 1) return "the maximum must be at least one";
    if (!Number.isInteger(group.min_select) || group.min_select < 0) return "the minimum cannot be negative";
    if (group.min_select > group.max_select) return "the minimum is above the maximum";
    for (const option of group.options) {
      if (option.name.trim().length === 0) return "an option needs a name";
      if (option.name.trim().length > CHOICE_LIMITS.optionNameLength) return "an option name is too long";
      if (!Number.isFinite(option.price_ugx) || option.price_ugx < 0) return "an extra cannot be negative";
      if (option.price_ugx > CHOICE_LIMITS.extraMax) return "that extra is a typo";
    }
  }
  return null;
}

/** A blank group the form can add and the user can fill in. */
export function newChoiceGroup(id: string, title = ""): ChoiceGroup {
  return { id, title, min_select: 0, max_select: 1, options: [] };
}

export function newChoiceOption(id: string): ChoiceOption {
  return { id, name: "", price_ugx: 0 };
}

/**
 * Flip one option on or off without touching the group.
 *
 * The dish form and the stock screen both call this, so "Matooke is finished"
 * is one write to `product.choice_groups` — the same row the till reads and the
 * publisher copies. Nothing is deleted; the option stays on the menu, greyed.
 */
export function setOptionAvailability(
  groups: ChoiceGroup[],
  groupId: string,
  optionId: string,
  available: boolean,
): ChoiceGroup[] {
  return groups.map((group) =>
    group.id !== groupId
      ? group
      : {
          ...group,
          options: group.options.map((option) =>
            option.id === optionId ? { ...option, available } : option,
          ),
        },
  );
}

/** True when every option in every group can be served right now. */
export function allOptionsAvailable(groups: ChoiceGroup[]): boolean {
  return groups.every((group) => group.options.every(optionAvailable));
}
