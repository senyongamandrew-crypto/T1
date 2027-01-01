/**
 * Category capabilities — the one table that decides what a trade shows.
 *
 * The failure this pins is "bleed": a supermarket showing a QR menu because a
 * product carried the flag, or a restaurant losing its kitchen because a switch
 * was off. Three groups of assertions:
 *
 *   1. Every trade in the registry has a row, and each row is complete.
 *   2. The two ends are exact: shops have barcodes and cartons and *nothing*
 *      from the kitchen; a restaurant/bar has all seven.
 *   3. A business row resolves by its chosen trade first, its coarse shape
 *      second, and an unknown value to the shop (the set that shows the least).
 *
 * Plus a source gate: no screen may go back to asking the category string
 * itself, which is how the four disagreeing checks appeared in the first place.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const KITCHEN_FLAGS = [
  "hasRestaurantMenu",
  "hasKitchenPurchases",
  "hasFoodModifiers",
  "hasQrSelfOrdering",
  "hasLiveOrdersQueue",
] as const;

/** Every `.tsx`/`.ts` under the folders a screen can live in. */
function sourceFiles(dirs: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
  };
  for (const dir of dirs) if (fs.existsSync(dir)) walk(dir);
  return out;
}

test("every registered trade has a complete capability row", async () => {
  const { CAPABILITY_KEYS, capabilitiesFor } = await import("../lib/categories/capabilities.ts");
  const { TRADE_LIST } = await import("../lib/categories/trades.ts");

  assert.equal(CAPABILITY_KEYS.length, 7, "seven flags, no more");
  for (const trade of TRADE_LIST) {
    const caps = capabilitiesFor(trade.id);
    for (const key of CAPABILITY_KEYS) {
      assert.equal(typeof caps[key], "boolean", `${trade.id}.${key} must be decided`);
    }
  }
  // The coarse shapes, for a row written before the trade picker.
  for (const shape of ["retail", "food_beverage", "salon", "hybrid", "pharmacy"]) {
    const caps = capabilitiesFor(shape);
    for (const key of CAPABILITY_KEYS) assert.equal(typeof caps[key], "boolean");
  }
});

test("a shop scans and receives sizes, and has no kitchen at all", async () => {
  const { capabilitiesFor } = await import("../lib/categories/capabilities.ts");

  for (const shop of ["supermarket", "retail", "hardware", "pharmacy", "wholesale"]) {
    const caps = capabilitiesFor(shop);
    assert.equal(caps.hasBarcodeScanning, true, `${shop} scans barcodes`);
    assert.equal(caps.hasMultiSizeReceiving, true, `${shop} receives cartons and pieces`);
    for (const flag of KITCHEN_FLAGS) {
      assert.equal(caps[flag], false, `${shop} must not show ${flag}`);
    }
  }
});

test("a restaurant and a bar run the whole kitchen", async () => {
  const { capabilitiesFor } = await import("../lib/categories/capabilities.ts");
  const { TRADE_LIST } = await import("../lib/categories/trades.ts");

  for (const kitchen of ["restaurant", "food_beverage"]) {
    const caps = capabilitiesFor(kitchen);
    for (const flag of ["hasBarcodeScanning", "hasMultiSizeReceiving", ...KITCHEN_FLAGS] as const) {
      assert.equal(caps[flag], true, `${kitchen} must show ${flag}`);
    }
  }

  // The bar is the restaurant trade ("Restaurant / café & bar"), and it agrees
  // with the kitchen shape it sits on.
  const bar = TRADE_LIST.find((trade) => trade.id === "restaurant");
  assert.ok(bar, "the bar trade exists");
  assert.match(bar!.name, /bar/i);
  assert.equal(capabilitiesFor(bar!.id).hasRestaurantMenu, true);
  assert.equal(capabilitiesFor(bar!.id).hasLiveOrdersQueue, true);

  // A liquor *store* is not a bar: crates and deposits, no table service.
  const liquor = TRADE_LIST.find((trade) => trade.id === "liquor");
  assert.ok(liquor);
  assert.equal(capabilitiesFor(liquor!.id).hasMultiSizeReceiving, true);
  assert.equal(capabilitiesFor(liquor!.id).hasRestaurantMenu, false);
  assert.equal(capabilitiesFor(liquor!.id).hasQrSelfOrdering, false);
});

test("no bleed: nothing but a kitchen gets a kitchen flag", async () => {
  const { capabilitiesFor } = await import("../lib/categories/capabilities.ts");
  const { TRADE_LIST } = await import("../lib/categories/trades.ts");

  const kitchens = new Set(["food_beverage", "restaurant"]);
  for (const trade of TRADE_LIST) {
    const caps = capabilitiesFor(trade.id);
    const anyKitchen = KITCHEN_FLAGS.some((flag) => caps[flag]);
    if (kitchens.has(trade.id)) {
      assert.equal(anyKitchen, true, `${trade.id} is a kitchen`);
    } else if (trade.id === "butchery_bakery") {
      // A butchery buys carcasses (back door) but serves no plates.
      assert.equal(caps.hasKitchenPurchases, true);
      assert.equal(caps.hasRestaurantMenu, false);
      assert.equal(caps.hasQrSelfOrdering, false);
      assert.equal(caps.hasLiveOrdersQueue, false);
    } else {
      assert.equal(anyKitchen, false, `${trade.id} must not inherit kitchen screens`);
    }
  }

  // A service trade counts visits, so neither barcode nor carton applies.
  const salon = capabilitiesFor("salon");
  assert.equal(salon.hasBarcodeScanning, false);
  assert.equal(salon.hasMultiSizeReceiving, false);
});

test("a business resolves by its trade, then its shape, then the shop default", async () => {
  const { capabilitiesOfBusiness, capabilitiesFor, tradeIdOf } = await import(
    "../lib/categories/capabilities.ts"
  );

  const picked = {
    category: "retail",
    settings: { featureConfig: { categoryId: "restaurant" } },
  };
  assert.equal(tradeIdOf(picked), "restaurant", "the picker wins over the coarse column");
  assert.equal(capabilitiesOfBusiness(picked).hasRestaurantMenu, true);

  const legacy = { category: "food_beverage", settings: {} };
  assert.equal(tradeIdOf(legacy), "food_beverage");
  assert.equal(capabilitiesOfBusiness(legacy).hasLiveOrdersQueue, true);

  assert.equal(capabilitiesOfBusiness(null).hasRestaurantMenu, false);
  assert.equal(capabilitiesOfBusiness({}).hasBarcodeScanning, capabilitiesFor("").hasBarcodeScanning);
  assert.equal(capabilitiesFor("something_nobody_registered").hasQrSelfOrdering, false);
});

test("the launch chooser asks exactly when there is a choice to make", async () => {
  const { needsBusinessChoice } = await import("../lib/workspace/launch.ts");

  assert.equal(needsBusinessChoice({ ready: false, businessCount: 3, chosen: false }), false);
  assert.equal(needsBusinessChoice({ ready: true, businessCount: 0, chosen: false }), false, "no shop is the wizard's job");
  assert.equal(needsBusinessChoice({ ready: true, businessCount: 1, chosen: false }), false, "one shop needs no tap");
  assert.equal(needsBusinessChoice({ ready: true, businessCount: 2, chosen: false }), true);
  assert.equal(needsBusinessChoice({ ready: true, businessCount: 2, chosen: true }), false, "asked once per tab");
});

test("screens gate on capabilities, never on the category string", async () => {
  const files = sourceFiles(["features", "components", "lib/db"]);
  const offenders: string[] = [];
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    // The exact check this work replaced, in any of its four spellings.
    if (/profileOf\([^)]*\)\.code\s*===\s*"food_beverage"/.test(src)) offenders.push(file);
    if (/category\s*===\s*"food_beverage"/.test(src)) offenders.push(file);
    if (/code\s*!==\s*"food_beverage"/.test(src)) offenders.push(file);
  }
  assert.deepEqual(
    [...new Set(offenders)],
    [],
    "these read the category string instead of the capability table",
  );

  // …and the screens that showed kitchen UI do read the table.
  const gated = ["features/inventory/stock-screen.tsx", "features/pos/pos-screen.tsx", "features/marketing/marketing-screen.tsx"];
  for (const file of gated) {
    assert.match(fs.readFileSync(file, "utf8"), /useCapabilities\(\)/, `${file} reads the capabilities`);
  }

  // The chooser exists as a route of its own.
  assert.equal(fs.existsSync("app/choose/page.tsx"), true);
  assert.match(fs.readFileSync("components/shell/app-shell.tsx", "utf8"), /needsBusinessChoice/);
});
