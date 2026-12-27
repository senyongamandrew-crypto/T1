/**
 * The feature registry, and the business categories built out of it.
 *
 * Two layers, one file, one source of truth:
 *
 *   · **`FEATURES`** — the twenty-seven shapes of work Hax can switch on. A feature
 *     is not a screen: it is a fact about the trade ("this shop weighs what it
 *     sells", "this shop holds a customer's phone for a week"). The till, the
 *     stock sheet and the settings list all need to name it the same way, so the
 *     definition lives here and nowhere else.
 *   · **`CATEGORY_PRESETS`** — for each trade Hax is sold into, the features that
 *     trade *needs* (`recommendedFeatures`, on when the shop is created) and the
 *     ones it may *want* (`optionalFeatures`, offered and left off). A preset is
 *     a starting point, never a cage — an owner can always switch more on.
 *
 * The counts are part of the contract: exactly 19 features and exactly 21
 * categories. `scripts/check-features.ts` fails if either drifts, if a feature
 * appears in both lists of one preset, if a preset repeats a key, or if a
 * feature is never recommended by any trade (which would mean it ships dead).
 *
 * This sits beside `lib/categories/modules.ts`, not on top of it: the nine
 * modules are what the current screens already render, and these twenty-seven are the
 * wider catalogue the settings and onboarding surfaces will be built from. Where
 * the two overlap — expiry, batches, units, service tickets, float shifts,
 * grading, credit, waste — they describe the same behaviour under the name the
 * trade uses for it.
 */

/* ------------------------------------------------------------------ types */

/** The twenty-seven features. Every switch in the product is one of these. */
export type FeatureKey =
  | "barcode_scanning"
  | "multi_pack_units"
  | "expiry_tracking"
  | "weight_selling"
  | "imei_serial_tracking"
  | "service_tickets"
  | "table_tabs"
  | "crate_deposits"
  | "float_shift_tracking"
  | "lot_grading_cogs"
  | "customer_credit_tabs"
  | "prep_waste_logs"
  | "vehicle_compatibility"
  | "commission_tracking"
  | "fast_pin_switch"
  | "serving_price_tiers"
  | "tester_tracking"
  | "shelf_locations"
  | "loyalty_points"
  | "warranty_records"
  | "trade_ins"
  | "core_exchange_ledger"
  | "metered_services"
  | "order_slips"
  | "recipe_bom"
  | "service_bays"
  | "pump_meters";

/**
 * Where a feature belongs when the product asks "what else can this shop do".
 * Five groups, because a settings list of sixteen flat rows is a wall.
 */
export type FeatureGroup = "pos" | "inventory" | "payments" | "operations" | "tracking";

/** One feature: what it is called, what it does, where it is filed. */
export type FeatureDefinition = {
  key: FeatureKey;
  label: string;
  description: string;
  group: FeatureGroup;
};

/**
 * One trade's starting configuration.
 *
 * `recommendedFeatures` is what the shop is created with; `optionalFeatures` is
 * what the owner is offered. The two lists are disjoint by construction and the
 * checker enforces it — a feature that is both on and offered is a switch that
 * cannot be read.
 */
export type CategoryPreset = {
  id: string;
  name: string;
  recommendedFeatures: FeatureKey[];
  optionalFeatures: FeatureKey[];
};

/* --------------------------------------------------------------- features */

/**
 * Insertion order is display order, grouped by `FeatureGroup`, so a future
 * picker can render `FEATURE_LIST` straight down the page without sorting.
 *
 * `Record<FeatureKey, FeatureDefinition>` is the guard: a key missing from this
 * table, or a key in this table that is not in the union, is a compile error.
 */
export const FEATURES: Record<FeatureKey, FeatureDefinition> = {
  /* pos — what the person at the counter does */
  barcode_scanning: {
    key: "barcode_scanning",
    label: "Barcode scanning",
    description: "Scan a barcode at the till or on a stock count instead of typing the item's name.",
    group: "pos",
  },
  weight_selling: {
    key: "weight_selling",
    label: "Weigh to sell",
    description: "Sell by the kilo, litre or metre, with the price worked out from the scale reading.",
    group: "pos",
  },
  table_tabs: {
    key: "table_tabs",
    label: "Table tabs",
    description: "Open a tab per table or room and keep adding to it until the party asks for the bill.",
    group: "pos",
  },
  serving_price_tiers: {
    key: "serving_price_tiers",
    label: "Cold & bar pricing",
    description:
      "Sell the same bottle warm to carry, cold from the chiller or opened at the bar, at three prices off one shelf count.",
    group: "pos",
  },

  /* inventory — what the shop keeps on the shelf */
  multi_pack_units: {
    key: "multi_pack_units",
    label: "Packs & units",
    description: "Sell in packs, boxes or crates while stock is still counted in single units.",
    group: "inventory",
  },
  lot_grading_cogs: {
    key: "lot_grading_cogs",
    label: "Lot grading",
    description: "Cost a bale or lot grade by grade, so each grade carries its own true cost price.",
    group: "inventory",
  },
  vehicle_compatibility: {
    key: "vehicle_compatibility",
    label: "Vehicle compatibility",
    description: "Match a part to the make, model and year it fits before it leaves the shelf.",
    group: "inventory",
  },
  tester_tracking: {
    key: "tester_tracking",
    label: "Tester & opened stock",
    description:
      "Open one sealed piece as a counter tester, expense its cost and track when it stops being fit to use.",
    group: "inventory",
  },
  shelf_locations: {
    key: "shelf_locations",
    label: "Shelf & aisle locations",
    description:
      "Give every product a bin code like A3-M2, badge it on the stock list and till, and refill a shelf when it runs down.",
    group: "inventory",
  },

  /* loyalty — the customer who comes back */
  loyalty_points: {
    key: "loyalty_points",
    label: "Loyalty points",
    description:
      "Earn points on a phone number at the till, redeem them as a discount, and keep every change in an append-only ledger.",
    group: "payments",
  },

  /* payments — money moving, including the money owed */
  crate_deposits: {
    key: "crate_deposits",
    label: "Crate & bottle deposits",
    description: "Charge a refundable deposit on crates, bottles and cylinders, and refund it on return.",
    group: "payments",
  },
  float_shift_tracking: {
    key: "float_shift_tracking",
    label: "Float & shift cash-up",
    description: "Track the float a till starts with, hands over, and the cash it is counted out at.",
    group: "payments",
  },
  customer_credit_tabs: {
    key: "customer_credit_tabs",
    label: "Customer credit tabs",
    description: "Keep a running tab for known customers and suppliers, with repayments posted against it.",
    group: "payments",
  },
  commission_tracking: {
    key: "commission_tracking",
    label: "Commission tracking",
    description: "Work out what each staff member or agent earns on the sales and float they handled.",
    group: "payments",
  },

  /* operations — the work around the sale */
  service_tickets: {
    key: "service_tickets",
    label: "Service tickets",
    description: "Hold a repair or job as a ticket with stages, parts used and the customer's contact.",
    group: "operations",
  },
  prep_waste_logs: {
    key: "prep_waste_logs",
    label: "Prep & waste logs",
    description: "Log what was prepared, what spoiled and what staff ate, so kitchen loss is visible.",
    group: "operations",
  },
  trade_ins: {
    key: "trade_ins",
    label: "Trade-in valuation",
    description:
      "Appraise a customer's old phone by grade and faults, take it into stock at that price and let the credit pay for the next bill.",
    group: "operations",
  },
  fast_pin_switch: {
    key: "fast_pin_switch",
    label: "Fast PIN switch",
    description: "Hand the till to the next person with a four-digit PIN instead of a full sign-out.",
    group: "operations",
  },

  /* tracking — the detail that must follow the item */
  expiry_tracking: {
    key: "expiry_tracking",
    label: "Expiry tracking",
    description: "Record batch dates so stock near its date is flagged before it is sold or thrown away.",
    group: "tracking",
  },
  imei_serial_tracking: {
    key: "imei_serial_tracking",
    label: "IMEI & serial tracking",
    description: "Keep one record per handset or device, from the IMEI taken at intake to the buyer.",
    group: "tracking",
  },
  core_exchange_ledger: {
    key: "core_exchange_ledger",
    label: "Core exchange ledger",
    description:
      "Hold a refundable deposit for an old part, track who owes what and when, refund it on return and scrap the part that comes back.",
    group: "operations",
  },
  metered_services: {
    key: "metered_services",
    label: "Per-page & per-minute pricing",
    description:
      "Price a print job by page with quantity breaks, paper and colour, deduct the paper it eats, and run timed sessions at PCs and consoles.",
    group: "pos",
  },
  order_slips: {
    key: "order_slips",
    label: "Kitchen & bar order slips",
    description:
      "Fire a table's new items to the kitchen, grill or bar without re-sending what is already cooking, and run the pass from a live screen.",
    group: "operations",
  },
  recipe_bom: {
    key: "recipe_bom",
    label: "Recipe ingredient deduction",
    description:
      "Write a dish as raw materials, deduct them as plates sell, track the live cost of each plate and run a batch prep that fills the shelf.",
    group: "inventory",
  },
  service_bays: {
    key: "service_bays",
    label: "Service bays & vehicle sizes",
    description:
      "A live board of wash and workshop bays with per-vehicle pricing, a bay fee and the staff commission split that must add to 100%.",
    group: "operations",
  },
  pump_meters: {
    key: "pump_meters",
    label: "Pump litres & tank dipstick",
    description:
      "Sign off each attendant's meter reading, reconcile the litres sold against the cash handed in, and compare the tank with the dipstick.",
    group: "operations",
  },
  warranty_records: {
    key: "warranty_records",
    label: "Warranty registration",
    description:
      "Register a warranty against the IMEI, look it up by serial or phone, log a repair or swap, and carry the days onto the new phone.",
    group: "tracking",
  },
};

/** Every key in registry order. Derived, so it cannot drift from `FEATURES`. */
export const FEATURE_KEYS: readonly FeatureKey[] = Object.keys(FEATURES) as FeatureKey[];

/** The definitions in registry order — what a picker iterates. */
export const FEATURE_LIST: readonly FeatureDefinition[] = FEATURE_KEYS.map((key) => FEATURES[key]);

/** Group order and the heading each group carries. */
export const FEATURE_GROUPS: readonly FeatureGroup[] = ["pos", "inventory", "payments", "operations", "tracking"];

export const FEATURE_GROUP_LABELS: Record<FeatureGroup, string> = {
  pos: "Till & selling",
  inventory: "Stock & catalogue",
  payments: "Money & credit",
  operations: "Work & staff",
  tracking: "Traceability",
};

/** The features filed under one group, in registry order. */
export function featuresInGroup(group: FeatureGroup): FeatureDefinition[] {
  return FEATURE_LIST.filter((feature) => feature.group === group);
}

/**
 * Is this string a feature this build knows?
 *
 * Used on the way in — a settings blob from an older build, a hand-edited
 * backup, a sync payload from a newer one — so an unknown key can never reach a
 * screen that would have to guess what it means.
 */
export function isFeatureKey(value: unknown): value is FeatureKey {
  return typeof value === "string" && (FEATURE_KEYS as readonly string[]).includes(value);
}

/** Keep only the known keys, in registry order, without duplicates. */
export function sanitiseFeatures(value: unknown): FeatureKey[] {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter(isFeatureKey));
  return FEATURE_KEYS.filter((key) => wanted.has(key));
}

/* ------------------------------------------------------ category presets */

/**
 * The 21 trades, in the order the category picker shows them: the eleven that
 * exist today first, then the ten this registry adds.
 *
 * Reading a preset: a supermarket is created with a barcode gun, pack/unit
 * selling and expiry tracking on, and is *offered* weighing, crate deposits,
 * credit tabs and a fast PIN switch. A cosmetics counter is the reverse on
 * expiry — it lives on dates — and is offered weighing because perfume is
 * decanted by the millilitre.
 *
 * Every list is written out in full. Nothing is inherited, merged or defaulted
 * from another preset: an entry you can read top to bottom is an entry that
 * cannot surprise the wizard.
 */
export const CATEGORY_PRESETS: CategoryPreset[] = [
  /* ---------------------------------------------------------- existing 11 */
  {
    id: "retail",
    name: "Retail / general merchandise",
    recommendedFeatures: ["barcode_scanning", "multi_pack_units"],
    optionalFeatures: ["expiry_tracking", "crate_deposits", "customer_credit_tabs", "fast_pin_switch"],
  },
  {
    id: "pharmacy",
    name: "Pharmacy / health",
    recommendedFeatures: ["barcode_scanning", "expiry_tracking", "multi_pack_units"],
    optionalFeatures: ["customer_credit_tabs", "service_tickets", "fast_pin_switch", "shelf_locations"],
  },
  {
    id: "hardware",
    name: "Hardware",
    recommendedFeatures: ["weight_selling", "multi_pack_units", "customer_credit_tabs"],
    // A bin code is how a new attendant finds the 4-inch nails without asking.
    optionalFeatures: ["barcode_scanning", "expiry_tracking", "fast_pin_switch", "shelf_locations"],
  },
  {
    id: "boutique",
    name: "Boutique & apparel",
    recommendedFeatures: ["barcode_scanning", "multi_pack_units", "lot_grading_cogs"],
    optionalFeatures: ["customer_credit_tabs", "commission_tracking", "fast_pin_switch", "loyalty_points"],
  },
  {
    id: "wholesale",
    name: "Wholesale",
    recommendedFeatures: ["multi_pack_units", "customer_credit_tabs", "crate_deposits"],
    optionalFeatures: ["barcode_scanning", "expiry_tracking", "lot_grading_cogs", "fast_pin_switch"],
  },
  {
    id: "agro_inputs",
    name: "Agro-inputs",
    recommendedFeatures: ["weight_selling", "expiry_tracking", "multi_pack_units"],
    optionalFeatures: ["barcode_scanning", "customer_credit_tabs", "lot_grading_cogs", "fast_pin_switch"],
  },
  {
    id: "food_beverage",
    name: "Food & beverage",
    // The recipe book is the reason a bar/restaurant splits its catalogue at
    // all: a plate deducts its chicken, a bottle does not. It is recommended
    // rather than optional for that reason.
    recommendedFeatures: ["prep_waste_logs", "expiry_tracking", "recipe_bom"],
    optionalFeatures: [
      "table_tabs",
      "weight_selling",
      "crate_deposits",
      "multi_pack_units",
      "order_slips",
    ],
  },
  {
    id: "salon",
    name: "Salon & barbershop",
    recommendedFeatures: ["service_tickets", "commission_tracking", "fast_pin_switch"],
    optionalFeatures: ["expiry_tracking", "multi_pack_units", "customer_credit_tabs", "tester_tracking"],
  },
  {
    id: "workshop",
    name: "Repair & technical workshop",
    recommendedFeatures: ["service_tickets", "imei_serial_tracking"],
    optionalFeatures: [
      "barcode_scanning",
      "customer_credit_tabs",
      "multi_pack_units",
      "fast_pin_switch",
      "warranty_records",
      "trade_ins",
    ],
  },
  {
    id: "momo_agent",
    name: "Mobile money & utility agent",
    recommendedFeatures: ["float_shift_tracking", "commission_tracking", "fast_pin_switch"],
    optionalFeatures: ["barcode_scanning", "customer_credit_tabs", "multi_pack_units"],
  },
  {
    id: "hybrid",
    name: "Custom / hybrid shop",
    recommendedFeatures: ["barcode_scanning", "fast_pin_switch"],
    optionalFeatures: [
      "multi_pack_units",
      "expiry_tracking",
      "weight_selling",
      "imei_serial_tracking",
      "service_tickets",
      "table_tabs",
      "crate_deposits",
      "float_shift_tracking",
      "lot_grading_cogs",
      "customer_credit_tabs",
      "prep_waste_logs",
      "vehicle_compatibility",
      "commission_tracking",
      "serving_price_tiers",
      "tester_tracking",
      "shelf_locations",
      "loyalty_points",
      "warranty_records",
      "trade_ins",
      "core_exchange_ledger",
      "metered_services",
      "order_slips",
      "recipe_bom",
      "service_bays",
      "pump_meters",
    ],
  },

  /* -------------------------------------------------------------- new 10 */
  /*
   * Each of these is a shop whose day does not look like a duka's. The two
   * lists are the answer to "what does this till need on by default?", taken
   * from what the trade actually does at the counter — not from what would be
   * nice to have. A capability named in the trade's description that the
   * registry has no feature for yet is deliberately absent here rather than
   * faked as a switch.
   */
  {
    // Scanning is the whole point of a till that never stops; fast cashier
    // switching is the second counter on a Saturday. Four thousand lines need
    // somewhere to be — a bin code on every row, and a shelf that says when it
    // is running down. And the shop that lives on repeat baskets is the one that
    // can afford points: a phone number, a balance, and a discount at the till.
    id: "supermarket",
    name: "Supermarket / minimart",
    recommendedFeatures: [
      "barcode_scanning",
      "multi_pack_units",
      "expiry_tracking",
      "fast_pin_switch",
      "shelf_locations",
      "loyalty_points",
    ],
    optionalFeatures: ["weight_selling", "crate_deposits", "customer_credit_tabs"],
  },
  {
    // Tables and open tabs, a kitchen that writes off spoilage, and waiters
    // sharing one phone between them.
    id: "restaurant",
    name: "Restaurant / café & bar",
    recommendedFeatures: [
      "table_tabs",
      "prep_waste_logs",
      "fast_pin_switch",
      "order_slips",
      "recipe_bom",
    ],
    optionalFeatures: [
      "serving_price_tiers",
      "customer_credit_tabs",
      "weight_selling",
      "crate_deposits",
      "commission_tracking",
    ],
  },
  {
    // Sold by the kilo, cut that morning: weight rungs, a date on the meat, and
    // the spoilage log used daily.
    id: "butchery_bakery",
    name: "Butchery / bakery & fresh produce",
    recommendedFeatures: ["weight_selling", "multi_pack_units", "expiry_tracking", "prep_waste_logs"],
    optionalFeatures: [
      "barcode_scanning",
      "customer_credit_tabs",
      "fast_pin_switch",
      "recipe_bom",
    ],
  },
  {
    // Every box has a serial and a warranty date; returns are checked against
    // both before money moves.
    id: "electronics",
    name: "Electronics / phones & accessories",
    recommendedFeatures: [
      "imei_serial_tracking",
      "expiry_tracking",
      "barcode_scanning",
      "warranty_records",
      "trade_ins",
    ],
    optionalFeatures: ["multi_pack_units", "service_tickets", "customer_credit_tabs", "fast_pin_switch"],
  },
  {
    // "Does it fit a 2011 Premio?" is the sale; mechanics buy on account and
    // come back with the core.
    id: "auto_parts",
    name: "Auto parts / spare parts & tyres",
    recommendedFeatures: [
      "vehicle_compatibility",
      "customer_credit_tabs",
      "barcode_scanning",
      "core_exchange_ledger",
    ],
    // Spares live in a coded bin, not on a shelf: "where is the Premio filter?"
    optionalFeatures: ["multi_pack_units", "service_tickets", "fast_pin_switch", "shelf_locations"],
  },
  {
    // A book is stock; a photocopy is a service sold per page. Both sit on the
    // same counter, so both kinds of line exist.
    id: "stationery_printing",
    name: "Stationery / bookshop & printing / cyber café",
    recommendedFeatures: [
      "service_tickets",
      "barcode_scanning",
      "multi_pack_units",
      "metered_services",
    ],
    optionalFeatures: ["expiry_tracking", "customer_credit_tabs", "fast_pin_switch"],
  },
  {
    // A shade, a scent and a size are three packs of one product; skincare
    // carries a date.
    id: "cosmetics",
    name: "Cosmetics / beauty supply & perfumery",
    recommendedFeatures: ["multi_pack_units", "expiry_tracking", "barcode_scanning", "tester_tracking"],
    optionalFeatures: [
      "weight_selling",
      "commission_tracking",
      "customer_credit_tabs",
      "fast_pin_switch",
      "loyalty_points",
    ],
  },
  {
    // A single bottle and a crate are two units of one product, and the crate
    // comes back — the empties are money held by the customer.
    id: "liquor",
    name: "Liquor store / depot & wines & spirits",
    recommendedFeatures: ["crate_deposits", "multi_pack_units", "serving_price_tiers", "fast_pin_switch"],
    optionalFeatures: ["expiry_tracking", "barcode_scanning", "customer_credit_tabs"],
  },
  {
    // A ticket per bag, a deposit at drop-off and a balance at pickup.
    id: "laundry_tailoring",
    name: "Laundry / dry cleaning & tailoring",
    recommendedFeatures: ["service_tickets", "customer_credit_tabs"],
    optionalFeatures: ["imei_serial_tracking", "commission_tracking", "fast_pin_switch", "barcode_scanning"],
  },
  {
    // A bay is a ticket, the attendant is paid on the work, and the car is
    // identified by its plate.
    id: "carwash_garage",
    name: "Car wash / garage & fuel / lubricants",
    recommendedFeatures: [
      "service_tickets",
      "vehicle_compatibility",
      "commission_tracking",
      "service_bays",
    ],
    optionalFeatures: [
      "weight_selling",
      "customer_credit_tabs",
      "fast_pin_switch",
      "core_exchange_ledger",
      "pump_meters",
    ],
  },
];

/** The preset ids, in display order. */
export const CATEGORY_IDS: readonly string[] = CATEGORY_PRESETS.map((preset) => preset.id);

const PRESET_BY_ID: ReadonlyMap<string, CategoryPreset> = new Map(
  CATEGORY_PRESETS.map((preset) => [preset.id, preset]),
);

/** The preset for a category id, or `undefined` when the id is not one of ours. */
export function findPreset(id: string | null | undefined): CategoryPreset | undefined {
  return id ? PRESET_BY_ID.get(id) : undefined;
}

/**
 * The preset for a category id, falling back to the custom shop.
 *
 * Same rule as `profileOf()` in `lib/categories/registry.ts`: a category that
 * only exists in an old backup, or does not exist at all, must still land the
 * owner in a working shop rather than in an empty picker.
 */
export function presetOf(id: string | null | undefined): CategoryPreset {
  const found = findPreset(id);
  if (found) return found;

  const fallback = PRESET_BY_ID.get("hybrid");
  if (!fallback) throw new Error("feature registry: the hybrid preset is missing");
  return fallback;
}

/** Everything a preset turns on: recommended first, then the optional add-ons. */
export function presetFeatures(preset: CategoryPreset): FeatureKey[] {
  return [...preset.recommendedFeatures, ...preset.optionalFeatures];
}

/** True when the preset recommends this feature (as opposed to merely offering it). */
export function recommends(preset: CategoryPreset, key: FeatureKey): boolean {
  return preset.recommendedFeatures.includes(key);
}
