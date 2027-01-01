/**
 * What a trade is allowed to show — one table, read by every screen.
 *
 * Hax grew three ways to ask "is this a restaurant?", and they disagreed:
 * `profileOf(category).code === "food_beverage"` in Stock Control, a shape check
 * in the till, `business.category === "food_beverage"` in the product form, and
 * a feature switch in the settings list. The result was exactly the bleed this
 * table exists to stop: a supermarket whose owner once ticked "menu & drinks"
 * showing a QR code, or a restaurant hiding its kitchen because a flag was off.
 *
 * The rule now is one sentence per capability, keyed by **trade id** (the
 * twenty-one in `lib/features/registry.ts`), with the eleven coarse shapes as a
 * fallback for rows written before the trade picker existed:
 *
 *   · **a shop** sells goods. Barcodes and mixed-size receiving, nothing else.
 *   · **a kitchen** (restaurant, bar, café, food vendor) also has a menu, a back
 *     door of raw ingredients, modifiers, a guest QR menu and a live order queue.
 *   · **a butchery / bakery** has the back door and cartons, but no menu, no
 *     table service and no guest ordering — it sells cuts, not plates.
 *   · **a service trade** (salon, agent, laundry, car wash) counts visits and
 *     minutes, so neither barcodes nor cartons apply.
 *
 * Pure and total: any unknown id resolves to a shop, because a shop is the shape
 * that shows the least and can never invent a screen the trade does not run.
 * `tests/capabilities.test.ts` pins every trade and the no-bleed matrix.
 */

/** The flags. Booleans only — a screen decides, this table never renders. */
export type CategoryCapabilities = {
  /** Scan a barcode with the camera to find or receive an item. */
  hasBarcodeScanning: boolean;
  /** Receive cartons, boxes, crates *and* loose pieces of one product at once. */
  hasMultiSizeReceiving: boolean;
  /** A menu of dishes and drinks as the till's front door ("Menu & drinks"). */
  hasRestaurantMenu: boolean;
  /** Raw ingredients bought on the back door ("Kitchen purchases"). */
  hasKitchenPurchases: boolean;
  /** Sides, sauces and accompaniments chosen when an item is sold. */
  hasFoodModifiers: boolean;
  /** A published guest menu a customer can order from by scanning a code. */
  hasQrSelfOrdering: boolean;
  /** The live board of guest orders waiting to be cooked and served. */
  hasLiveOrdersQueue: boolean;
};

export const CAPABILITY_KEYS = [
  "hasBarcodeScanning",
  "hasMultiSizeReceiving",
  "hasRestaurantMenu",
  "hasKitchenPurchases",
  "hasFoodModifiers",
  "hasQrSelfOrdering",
  "hasLiveOrdersQueue",
] as const satisfies readonly (keyof CategoryCapabilities)[];

/** Goods shop: barcodes and cartons, and nothing from the kitchen. */
const SHOP: CategoryCapabilities = {
  hasBarcodeScanning: true,
  hasMultiSizeReceiving: true,
  hasRestaurantMenu: false,
  hasKitchenPurchases: false,
  hasFoodModifiers: false,
  hasQrSelfOrdering: false,
  hasLiveOrdersQueue: false,
};

/** Salons, agents, laundries, car washes: counted in visits, not in cartons. */
const SERVICE: CategoryCapabilities = {
  hasBarcodeScanning: false,
  hasMultiSizeReceiving: false,
  hasRestaurantMenu: false,
  hasKitchenPurchases: false,
  hasFoodModifiers: false,
  hasQrSelfOrdering: false,
  hasLiveOrdersQueue: false,
};

/** Restaurant, bar, café, food vendor: the full front door / back door split. */
const KITCHEN: CategoryCapabilities = {
  hasBarcodeScanning: true,
  hasMultiSizeReceiving: true,
  hasRestaurantMenu: true,
  hasKitchenPurchases: true,
  hasFoodModifiers: true,
  hasQrSelfOrdering: true,
  hasLiveOrdersQueue: true,
};

/** Butchery & bakery: buys carcasses and flour, sells cuts and loaves. */
const PRODUCE: CategoryCapabilities = {
  hasBarcodeScanning: true,
  hasMultiSizeReceiving: true,
  hasRestaurantMenu: false,
  hasKitchenPurchases: true,
  hasFoodModifiers: false,
  hasQrSelfOrdering: false,
  hasLiveOrdersQueue: false,
};

/**
 * The twenty-one trades, spelled out one row at a time.
 *
 * Written in full rather than derived: a reader must be able to check
 * "does a liquor store get a QR menu?" without running code, and a new trade
 * must be a deliberate decision rather than an accident of which shape it
 * borrowed.
 */
const BY_TRADE: Record<string, CategoryCapabilities> = {
  retail: SHOP,
  pharmacy: SHOP,
  hardware: SHOP,
  boutique: SHOP,
  wholesale: SHOP,
  agro_inputs: SHOP,
  food_beverage: KITCHEN,
  salon: SERVICE,
  workshop: SHOP,
  momo_agent: SERVICE,
  hybrid: SHOP,
  supermarket: SHOP,
  restaurant: KITCHEN,
  butchery_bakery: PRODUCE,
  electronics: SHOP,
  auto_parts: SHOP,
  stationery_printing: SHOP,
  cosmetics: SHOP,
  // A liquor *store* — crates in, bottles out. The bar is the `restaurant` trade
  // ("Restaurant / café & bar"), which is the one that serves at a table.
  liquor: SHOP,
  laundry_tailoring: SERVICE,
  carwash_garage: SERVICE,
};

/**
 * The eleven coarse shapes, for a business that predates the trade picker.
 * A `food_beverage` row is the only one that is a kitchen; the rest are shops.
 */
const BY_SHAPE: Record<string, CategoryCapabilities> = {
  retail: SHOP,
  pharmacy: SHOP,
  hardware: SHOP,
  boutique: SHOP,
  wholesale: SHOP,
  agro_inputs: SHOP,
  food_beverage: KITCHEN,
  salon: SERVICE,
  workshop: SHOP,
  momo_agent: SERVICE,
  hybrid: SHOP,
};

/**
 * The capabilities of a trade id, a coarse shape, or nothing at all.
 *
 * Trade first, then shape: a shop created by the newer wizard stores the trade
 * in its feature config and its shape in `Business.category`, and the trade is
 * the more specific answer.
 */
export function capabilitiesFor(categoryId: string | null | undefined): CategoryCapabilities {
  const id = (categoryId ?? "").trim();
  return BY_TRADE[id] ?? BY_SHAPE[id] ?? SHOP;
}

/** The trade a business row is actually running: its picker first, shape second. */
export function tradeIdOf(
  business:
    | { category?: string | null; settings?: { featureConfig?: { categoryId?: string } } | null }
    | null
    | undefined,
): string {
  const stored = business?.settings?.featureConfig?.categoryId;
  return (stored || business?.category || "").trim();
}

/** The flags for a stored business row — no session, no React, no migration. */
export function capabilitiesOfBusiness(
  business:
    | { category?: string | null; settings?: { featureConfig?: { categoryId?: string } } | null }
    | null
    | undefined,
): CategoryCapabilities {
  return capabilitiesFor(tradeIdOf(business));
}

/** Does this trade run any of the kitchen's own screens? */
export function isKitchenTrade(categoryId: string | null | undefined): boolean {
  const caps = capabilitiesFor(categoryId);
  return caps.hasRestaurantMenu || caps.hasKitchenPurchases;
}

/** Every trade and shape whose capability set matches this one — for the tests. */
export function tradesWith(capability: keyof CategoryCapabilities): string[] {
  return Object.keys(BY_TRADE).filter((id) => BY_TRADE[id][capability]);
}
