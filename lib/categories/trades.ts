/**
 * The twenty-one trades, and the coarse shape each one runs on.
 *
 * Hax has two category vocabularies and they answer different questions:
 *
 *   · **the trade** — what the owner says they do ("a pharmacy", "a restaurant",
 *     "a car wash"). There are twenty-one, they live in
 *     `lib/features/registry.ts` (`CATEGORY_PRESETS`), and they are what every
 *     picker in the app must show.
 *   · **the module shape** — the eleven-value `Business.category` column that the
 *     older panels, benches, chips and reports were built against. A restaurant
 *     trades on the food-and-beverage shape; a supermarket on general retail.
 *
 * Everything that asks a human to choose a category reads `TRADE_LIST` here.
 * Nothing in `features/` or `components/` may hold its own list: this file and
 * the registry are the only two places a trade is defined, and this file is a
 * window onto the registry rather than a copy of it — `TRADE_LIST` *is*
 * `CATEGORY_PRESETS`, by reference.
 *
 * `SHAPE_BEHIND` is the one mapping between the two vocabularies. It is written
 * out in full (no arithmetic, no "nearest match" guessing) so a reader can check
 * any row at a glance, and `scripts/check-features.ts` fails if a trade is
 * missing from it, if it names a shape that does not exist, or if the eleven
 * original trades stop mapping to themselves.
 */
import { BUSINESS_CATEGORIES, type BusinessCategory } from "@/types/domain";
import { CATEGORY_PRESETS, findPreset, type CategoryPreset } from "@/lib/features/registry";
import { profileOf } from "./registry";
import type { CategoryProfile } from "./types";

/** The twenty-one trades, in the order every picker shows them. */
export const TRADE_LIST: readonly CategoryPreset[] = CATEGORY_PRESETS;

/** The trade ids, in the same order. */
export const TRADE_IDS: readonly string[] = TRADE_LIST.map((trade) => trade.id);

/**
 * The module shape behind each trade.
 *
 * The eleven original trades *are* their own shape — a pharmacy is the pharmacy
 * shape, not something adjacent to it. The ten newer trades borrow the closest
 * counter that already exists, because that is what their panels, fields and
 * starter catalogue were written for.
 */
export const SHAPE_BEHIND: Readonly<Record<string, BusinessCategory>> = {
  /* the eleven the module system was built for */
  retail: "retail",
  pharmacy: "pharmacy",
  hardware: "hardware",
  boutique: "boutique",
  wholesale: "wholesale",
  agro_inputs: "agro_inputs",
  food_beverage: "food_beverage",
  salon: "salon",
  workshop: "workshop",
  momo_agent: "momo_agent",
  hybrid: "hybrid",
  /* the ten trades the feature registry adds */
  supermarket: "retail",
  restaurant: "food_beverage",
  butchery_bakery: "food_beverage",
  electronics: "retail",
  auto_parts: "hardware",
  stationery_printing: "workshop",
  cosmetics: "retail",
  liquor: "retail",
  laundry_tailoring: "workshop",
  carwash_garage: "workshop",
};

/** Is this string one of the twenty-one trades? */
export function isTradeId(value: string | null | undefined): boolean {
  return Boolean(value) && Boolean(findPreset(value));
}

/**
 * The module shape a trade runs on.
 *
 * Falls back to the trade itself when it is one of the eleven (so a legacy
 * `Business.category` that was never a trade id still lands somewhere sane), then
 * to the hybrid shape — the same rule as `profileOf()` and `presetOf()`: an id
 * from an old backup must never leave the app without a shape.
 */
export function shapeBehind(tradeId: string | null | undefined): BusinessCategory {
  const id = (tradeId ?? "").trim();
  const mapped = SHAPE_BEHIND[id];
  if (mapped) return mapped;
  return (BUSINESS_CATEGORIES as readonly string[]).includes(id)
    ? (id as BusinessCategory)
    : "hybrid";
}

/**
 * The trade that owns a module shape, for the one direction the UI still needs:
 * a shop created before the registry (or edited in an older build) stored only
 * the shape, and the settings screen has to name a trade for it.
 *
 * The shape's own trade wins, so `pharmacy` reads back as "Pharmacy / health"
 * rather than as the tenth supermarket-shaped trade.
 */
export function tradeForShape(shape: BusinessCategory | string | null | undefined): string {
  const code = (shape ?? "").trim();
  const sameId = TRADE_IDS.includes(code);
  if (sameId) return code;
  const borrowed = TRADE_LIST.find((trade) => SHAPE_BEHIND[trade.id] === code);
  return borrowed?.id ?? "hybrid";
}

/** The module profile (emoji, labels, modules, starter rows) behind a trade. */
export function profileForTrade(tradeId: string | null | undefined): CategoryProfile {
  return profileOf(shapeBehind(tradeId));
}

/** The trade's name, falling back to the id — never blank. */
export function tradeName(tradeId: string | null | undefined): string {
  return findPreset(tradeId)?.name ?? (tradeId ?? "").trim() ?? "";
}
