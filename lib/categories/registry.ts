/**
 * The category registry.
 *
 * One table, read by the onboarding wizard, the settings screen, the nav, the
 * product form and the till. A category says three things and nothing else:
 *
 *   1. **what the shop does** — the label and blurb a shopkeeper recognises;
 *   2. **which modules it cannot run without** (`essentials`) — a workshop
 *      always has service tickets, an agent always has a float;
 *   3. **which modules it may add** (`addons`) — the pharmacist who also sells
 *      cosmetics turns on variants, the food vendor who bags rice turns on
 *      bulk-to-unit.
 *
 * The deep presets (`expiry`, `batches`, `variants`, `bulk_to_unit`) are derived
 * from the module list rather than written twice, so "does this shop track
 * expiry" has exactly one answer: `resolveModules()` includes `expiry`.
 *
 * Adding a category is a single edit here plus a `bizcat.<code>` string — the
 * wizard, the settings picker, the chips and the guard (`scripts/check-categories.ts`)
 * all read this table.
 */
import { BUSINESS_CATEGORIES, type BusinessCategory, type ProductUnit } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";
import { MODULES, MODULE_IDS, sanitiseModules, type ModuleId } from "./modules";
import { STARTERS } from "./starters";
import type { CategoryProfile, Presets } from "./types";

/**
 * Label and blurb keys, spelled out.
 *
 * Deliberately not `\`bizcat.${code}\``: the i18n guard reads *literals* out of
 * the source, so an interpolated key would look like a dead string in the pack
 * and get deleted by the next passer-by. A `Record<BusinessCategory, …>` also
 * makes "a new category forgot its label" a compile error rather than a blank
 * chip in the wizard.
 */
const LABEL_KEYS: Record<BusinessCategory, TranslationKey> = {
  retail: "bizcat.retail",
  pharmacy: "bizcat.pharmacy",
  hardware: "bizcat.hardware",
  boutique: "bizcat.boutique",
  wholesale: "bizcat.wholesale",
  agro_inputs: "bizcat.agro_inputs",
  food_beverage: "bizcat.food_beverage",
  salon: "bizcat.salon",
  workshop: "bizcat.workshop",
  momo_agent: "bizcat.momo_agent",
  hybrid: "bizcat.hybrid",
};

const BLURB_KEYS: Record<BusinessCategory, TranslationKey> = {
  retail: "bizcat.retail.blurb",
  pharmacy: "bizcat.pharmacy.blurb",
  hardware: "bizcat.hardware.blurb",
  boutique: "bizcat.boutique.blurb",
  wholesale: "bizcat.wholesale.blurb",
  agro_inputs: "bizcat.agro_inputs.blurb",
  food_beverage: "bizcat.food_beverage.blurb",
  salon: "bizcat.salon.blurb",
  workshop: "bizcat.workshop.blurb",
  momo_agent: "bizcat.momo_agent.blurb",
  hybrid: "bizcat.hybrid.blurb",
};

/** No category is a special case: every entry fills the same shape. */
function profile(args: {
  code: BusinessCategory;
  emoji: string;
  blurb: string;
  saleMode?: CategoryProfile["saleMode"];
  essentials: ModuleId[];
  addons: ModuleId[];
  units: ProductUnit[];
}): CategoryProfile {
  return {
    code: args.code,
    labelKey: LABEL_KEYS[args.code],
    emoji: args.emoji,
    blurbKey: BLURB_KEYS[args.code],
    saleMode: args.saleMode ?? "goods",
    essentials: args.essentials,
    addons: args.addons,
    units: args.units,
    starter: [...STARTERS[args.code]],
  };
}

export const CATEGORY_PROFILES: Record<BusinessCategory, CategoryProfile> = {
  retail: profile({
    code: "retail",
    emoji: "🏪",
    blurb: "A counter that sells goods by the piece.",
    essentials: [],
    addons: ["batches", "expiry", "variants", "bulk_to_unit", "contractor_credit"],
    units: ["pcs", "kg", "pack", "litre", "bag"],
  }),
  pharmacy: profile({
    code: "pharmacy",
    emoji: "💊",
    blurb: "Medicine: batches, expiry and dosage packs.",
    essentials: ["batches", "expiry"],
    addons: ["variants", "bulk_to_unit", "contractor_credit"],
    units: ["pack", "pcs", "box", "tablet"],
  }),
  hardware: profile({
    code: "hardware",
    emoji: "🔨",
    blurb: "Building materials sold by length, weight or bag — often on account.",
    essentials: ["bulk_to_unit"],
    addons: ["batches", "variants", "contractor_credit"],
    units: ["pcs", "kg", "bag", "litre", "roll"],
  }),
  boutique: profile({
    code: "boutique",
    emoji: "👗",
    blurb: "Clothes and bales: sizes, colours and grades.",
    essentials: ["variants"],
    addons: ["grading", "batches", "expiry"],
    units: ["pcs", "pack"],
  }),
  wholesale: profile({
    code: "wholesale",
    emoji: "📦",
    blurb: "Sacks, bales and cartons sold to other shops.",
    essentials: ["bulk_to_unit"],
    addons: ["batches", "expiry", "contractor_credit"],
    units: ["bag", "crate", "box", "pack", "kg"],
  }),
  agro_inputs: profile({
    code: "agro_inputs",
    emoji: "🌱",
    blurb: "Seed, fertiliser and sprays — dated, batched, sold by weight.",
    essentials: ["batches", "expiry", "bulk_to_unit"],
    addons: ["variants", "contractor_credit"],
    units: ["bag", "pack", "litre", "kg"],
  }),
  food_beverage: profile({
    code: "food_beverage",
    emoji: "🍲",
    blurb: "Kitchen and counter: plates, drinks and what got spoiled.",
    // A kitchen that links a dish to its ingredients gets the deduction without
    // having to find a switch first: it is the whole point of the split, and a
    // shop that never opens the recipe panel pays nothing for having it on.
    essentials: ["expiry", "prep_waste"],
    addons: ["batches", "variants", "bulk_to_unit"],
    // Hospitality units, not warehouse units: a plate and a glass, and kilos and
    // litres for what the kitchen buys.
    units: ["plate", "portion", "bowl", "glass", "bottle", "kg", "g", "litre", "ml", "pcs"],
  }),
  salon: profile({
    code: "salon",
    emoji: "💇🏾‍♀️",
    saleMode: "mixed",
    blurb: "Chairs and services, plus the products used on them.",
    essentials: ["service_tickets"],
    addons: ["batches", "expiry", "variants", "float_shifts", "prep_waste"],
    units: ["pcs", "pack", "ml", "litre"],
  }),
  workshop: profile({
    code: "workshop",
    emoji: "🛠️",
    saleMode: "mixed",
    blurb: "Repairs held for a customer: intake, stages, spare parts.",
    essentials: ["service_tickets"],
    addons: ["batches", "variants", "contractor_credit", "expiry"],
    units: ["pcs", "pack", "roll", "litre"],
  }),
  momo_agent: profile({
    code: "momo_agent",
    emoji: "📲",
    saleMode: "mixed",
    blurb: "Float, commissions and utility payments at a single counter.",
    essentials: ["float_shifts"],
    addons: ["service_tickets", "batches", "variants"],
    units: ["pcs", "pack"],
  }),
  hybrid: profile({
    code: "hybrid",
    emoji: "🧩",
    saleMode: "mixed",
    blurb: "Goods and services in one shop — you choose the modules.",
    essentials: [],
    addons: [...MODULE_IDS],
    units: ["pcs", "kg", "pack", "litre", "bag", "box"],
  }),
};

export const CATEGORY_LIST: CategoryProfile[] = BUSINESS_CATEGORIES.map((code) => CATEGORY_PROFILES[code]);

/** Unknown or missing categories fall back to retail, never to `undefined`. */
export function profileOf(category: BusinessCategory | string | null | undefined): CategoryProfile {
  return CATEGORY_PROFILES[(category ?? "retail") as BusinessCategory] ?? CATEGORY_PROFILES.retail;
}

/** Locale key for a category chip — one place so wizard and settings agree. */
export function categoryLabelKey(code: string): TranslationKey {
  return `bizcat.${code}` as TranslationKey;
}

/**
 * The modules this business actually runs.
 *
 * Essentials first (a category can never be left without the module it needs),
 * then whatever the owner switched on **that this category allows** — a toggle
 * left over from a previous category cannot smuggle a module into a shop that
 * has no use for it. Both halves are filtered against the registry, so a stale
 * or hand-edited `addons` array degrades to "fewer panels", never to a crash.
 */
export function resolveModules(
  category: BusinessCategory | string | null | undefined,
  settings?: { addons?: unknown; presets?: unknown } | null,
): ModuleId[] {
  const profile = profileOf(category);
  const allowed = new Set<ModuleId>([...profile.essentials, ...profile.addons]);
  const requested = sanitiseModules(settings?.addons).filter((id) => allowed.has(id));
  const chosen = new Set<ModuleId>([...profile.essentials, ...requested]);
  return MODULE_IDS.filter((id) => chosen.has(id));
}

/** Everything the owner may switch, with the ones already on marked. */
export function moduleChoices(
  category: BusinessCategory | string | null | undefined,
  settings?: { addons?: unknown } | null,
): { id: ModuleId; on: boolean; essential: boolean }[] {
  const profile = profileOf(category);
  const on = new Set(resolveModules(category, settings));
  return [...profile.essentials, ...profile.addons]
    .filter((id, i, all) => all.indexOf(id) === i)
    // Essentials first — they are what the shape *is* — then the rest in
    // registry order, so the list reads the same way in every category.
    .sort((a, b) => {
      const ae = profile.essentials.includes(a) ? 0 : 1;
      const be = profile.essentials.includes(b) ? 0 : 1;
      return ae - be || MODULE_IDS.indexOf(a) - MODULE_IDS.indexOf(b);
    })
    .map((id) => ({ id, on: on.has(id), essential: profile.essentials.includes(id) }));
}

export function hasModule(modules: readonly ModuleId[] | undefined, id: ModuleId): boolean {
  return Boolean(modules?.includes(id));
}

/** The legacy four switches, derived from the modules a shop runs. */
export function presetsFromModules(modules: readonly ModuleId[]): Presets {
  const on = new Set(modules);
  return {
    expiry: on.has(MODULES.expiry.id),
    batches: on.has(MODULES.batches.id),
    variants: on.has(MODULES.variants.id),
    bulk_to_unit: on.has(MODULES.bulk_to_unit.id),
  };
}

/**
 * Presets for a category, with the owner's onboarding answers merged in.
 *
 * `settings.presets` is the record of what the owner confirmed in the wizard, so
 * it wins where it exists — but it is only ever the four booleans, and the
 * module list is the truth for anything newer than that.
 */
export function presetsFor(
  category: BusinessCategory | string | null | undefined,
  settings?: { addons?: unknown; presets?: unknown } | Record<string, unknown> | null,
): Presets {
  const base = presetsFromModules(resolveModules(category, settings as { addons?: unknown } | null));
  const override = ((settings as Record<string, unknown> | null)?.presets ?? {}) as Partial<Presets>;
  return {
    expiry: override.expiry ?? base.expiry,
    batches: override.batches ?? base.batches,
    variants: override.variants ?? base.variants,
    bulk_to_unit: override.bulk_to_unit ?? base.bulk_to_unit,
  };
}
