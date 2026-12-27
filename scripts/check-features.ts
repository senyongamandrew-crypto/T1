/**
 * The feature registry, pinned.
 *
 * `lib/features/registry.ts` is a table with a contract around it: twenty-one
 * features, twenty-one trades, and every trade saying plainly which features it
 * needs and which it merely offers. TypeScript already refuses an unknown key or
 * a missing `Record` entry. This script covers the things a type cannot see:
 *
 *   1. **The counts** — 21 features, 21 categories, no duplicate ids.
 *   2. **The presets are readable** — recommended and optional never overlap,
 *      neither list repeats a key, no preset is empty, and the custom/hybrid
 *      shop offers every feature it does not recommend (that is what "custom"
 *      means: the whole catalogue, your choice).
 *   3. **Nothing ships dead** — every feature is recommended by at least one
 *      trade, and every group holds at least one feature.
 *   4. **The copy is real** — a label and a one-line description, no placeholder
 *      text, no doubled spaces.
 *   5. **Lookup is total** — an unknown or missing id falls back to the custom
 *      shop instead of returning nothing.
 *
 *   npx tsx scripts/check-features.ts
 */
import fs from "node:fs";
import path from "node:path";
import {
  applyCategoryPreset,
  isFeatureEnabled,
  migrateFeatureConfig,
  setFeature,
  toggleFeature,
  type ShopFeatureConfig,
} from "../lib/features/config";
import {
  CATEGORY_IDS,
  CATEGORY_PRESETS,
  FEATURES,
  FEATURE_GROUPS,
  FEATURE_GROUP_LABELS,
  FEATURE_KEYS,
  FEATURE_LIST,
  featuresInGroup,
  findPreset,
  isFeatureKey,
  presetFeatures,
  presetOf,
  recommends,
  type FeatureKey,
  sanitiseFeatures,
} from "../lib/features/registry";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);

section("The counts");
ok("exactly 27 features", FEATURE_KEYS.length === 27, `${FEATURE_KEYS.length} features`);
ok("exactly 21 categories", CATEGORY_PRESETS.length === 21, `${CATEGORY_PRESETS.length} categories`);
ok("the 11 existing trades are still here", [
  "retail",
  "pharmacy",
  "hardware",
  "boutique",
  "wholesale",
  "agro_inputs",
  "food_beverage",
  "salon",
  "workshop",
  "momo_agent",
  "hybrid",
].every((id) => Boolean(findPreset(id))));
ok("the 10 new trades are registered", [
  "supermarket",
  "restaurant",
  "butchery_bakery",
  "electronics",
  "auto_parts",
  "stationery_printing",
  "cosmetics",
  "liquor",
  "laundry_tailoring",
  "carwash_garage",
].every((id) => Boolean(findPreset(id))));
ok("no category id is used twice", new Set(CATEGORY_IDS).size === CATEGORY_PRESETS.length);
ok("every category has a name", CATEGORY_PRESETS.every((preset) => preset.name.trim().length > 3));
ok("category names are distinct", new Set(CATEGORY_PRESETS.map((preset) => preset.name)).size === CATEGORY_PRESETS.length);
ok(
  "the feature table and the key list agree",
  FEATURE_LIST.length === FEATURE_KEYS.length &&
    FEATURE_KEYS.every((key) => FEATURES[key]?.key === key),
);

section("Every feature is usable");
ok(`all ${FEATURE_KEYS.length} keys are real feature keys`, FEATURE_KEYS.every((key) => isFeatureKey(key)));
ok(
  "each definition carries its own key",
  FEATURE_LIST.every((feature) => feature.key === FEATURES[feature.key].key),
);
ok(
  "every group is declared and labelled",
  FEATURE_GROUPS.every((group) => Boolean(FEATURE_GROUP_LABELS[group]?.trim())),
);
ok(
  "every group holds at least one feature",
  FEATURE_GROUPS.every((group) => featuresInGroup(group).length > 0),
  FEATURE_GROUPS.map((group) => `${group}: ${featuresInGroup(group).length}`).join(", "),
);
ok(
  "every feature belongs to exactly one declared group",
  FEATURE_LIST.every((feature) => FEATURE_GROUPS.includes(feature.group)) &&
    FEATURE_GROUPS.reduce((total, group) => total + featuresInGroup(group).length, 0) === FEATURE_LIST.length,
);
ok(
  "every feature has a label and a one-line description",
  FEATURE_LIST.every(
    (feature) =>
      feature.label.trim().length > 2 &&
      feature.description.trim().length > 20 &&
      !feature.description.startsWith("//"),
  ),
);
ok(
  "descriptions are one sentence, not a paragraph",
  FEATURE_LIST.every((feature) => feature.description.split(/[.!?]\s/).length === 1 && feature.description.length <= 140),
);
ok(
  "no placeholder or TODO text anywhere",
  FEATURE_LIST.every(
    (feature) =>
      !/\b(TODO|TBD|lorem|placeholder|add more|coming soon)\b/i.test(`${feature.label} ${feature.description}`),
  ) && CATEGORY_PRESETS.every((preset) => !/\b(TODO|TBD|lorem|placeholder|add more|coming soon)\b/i.test(preset.name)),
);
ok(
  "no doubled spaces or trailing whitespace in the copy",
  FEATURE_LIST.every((feature) => !/\s{2,}/.test(`${feature.label} ${feature.description}`)) &&
    CATEGORY_PRESETS.every((preset) => !/\s{2,}/.test(preset.name)),
);

section("Every preset is complete and readable");
const emptyLists = CATEGORY_PRESETS.filter(
  (preset) => preset.recommendedFeatures.length === 0 || preset.optionalFeatures.length === 0,
).map((preset) => preset.id);
ok("no preset leaves a list empty", emptyLists.length === 0, emptyLists.join(", "));

const overlaps = CATEGORY_PRESETS.flatMap((preset) =>
  preset.recommendedFeatures
    .filter((key) => preset.optionalFeatures.includes(key))
    .map((key) => `${preset.id}:${key}`),
);
ok("recommended and optional never overlap", overlaps.length === 0, overlaps.join(", "));

const repeats = CATEGORY_PRESETS.flatMap((preset) => {
  const all = presetFeatures(preset);
  return new Set(all).size === all.length ? [] : [preset.id];
});
ok("no preset repeats a key", repeats.length === 0, repeats.join(", "));

const unknown = CATEGORY_PRESETS.flatMap((preset) =>
  presetFeatures(preset)
    .filter((key) => !isFeatureKey(key))
    .map((key) => `${preset.id}:${String(key)}`),
);
ok("no preset references a feature that does not exist", unknown.length === 0, unknown.join(", "));

const recommendedEverywhere = new Set(CATEGORY_PRESETS.flatMap((preset) => preset.recommendedFeatures));
/**
 * The add-on-only features, named once.
 *
 * Pump meters are the one switch no trade is created with: a garage may have a
 * pit and no pumps, so recommending the tank to every car wash would hand most of
 * them a screen they cannot fill in. It is offered (car wash, custom) and the gate
 * below still proves somebody can turn it on.
 */
const OPTIONAL_ONLY: FeatureKey[] = ["pump_meters"];
const unusedDefaults = FEATURE_KEYS.filter(
  (key) => !recommendedEverywhere.has(key) && !OPTIONAL_ONLY.includes(key),
);
ok(
  "every feature is recommended by at least one trade, or named as a deliberate add-on",
  unusedDefaults.length === 0,
  unusedDefaults.join(", "),
);
ok(
  "an add-on-only feature is still offered by somebody",
  OPTIONAL_ONLY.every((key) => CATEGORY_PRESETS.some((preset) => presetFeatures(preset).includes(key))),
  OPTIONAL_ONLY.filter((key) => !CATEGORY_PRESETS.some((preset) => presetFeatures(preset).includes(key))).join(", "),
);

const hybrid = presetOf("hybrid");
const hybridOffered = new Set(presetFeatures(hybrid));
ok(
  "the custom shop offers the whole catalogue",
  hybridOffered.size === FEATURE_KEYS.length && FEATURE_KEYS.every((key) => hybridOffered.has(key)),
);
ok(
  "the custom shop recommends what every counter needs",
  recommends(hybrid, "barcode_scanning") && recommends(hybrid, "fast_pin_switch"),
);

section("The ten specialised trades recommend their day, not a generic till");
/*
 * Each row is the trade's own reason for existing, taken from what happens at
 * that counter — the scanner that never stops, the tab that settles at the end,
 * the empties that come back, the bay that pays its attendant. If a preset
 * stops recommending one of these, the picker would quietly hand that shop a
 * duka's till.
 */
const SPECIAL_RECOMMENDS: [string, FeatureKey[]][] = [
  ["supermarket", ["barcode_scanning", "fast_pin_switch", "shelf_locations"]],
  ["restaurant", ["table_tabs", "prep_waste_logs"]],
  ["butchery_bakery", ["weight_selling", "prep_waste_logs", "expiry_tracking"]],
  ["electronics", ["imei_serial_tracking", "expiry_tracking", "warranty_records", "trade_ins"]],
  ["auto_parts", ["vehicle_compatibility", "customer_credit_tabs", "core_exchange_ledger"]],
  ["stationery_printing", ["service_tickets", "barcode_scanning", "metered_services"]],
  ["cosmetics", ["multi_pack_units", "expiry_tracking", "tester_tracking"]],
  ["liquor", ["crate_deposits", "multi_pack_units"]],
  ["laundry_tailoring", ["service_tickets", "customer_credit_tabs"]],
  ["carwash_garage", ["service_tickets", "vehicle_compatibility", "commission_tracking"]],
];
for (const [id, keys] of SPECIAL_RECOMMENDS) {
  ok(
    `${id} recommends ${keys.join(" + ")}`,
    keys.every((key) => recommends(presetOf(id), key)),
  );
}

section("Lookup is total");
ok("a known id finds its preset", findPreset("pharmacy")?.id === "pharmacy");
ok("an unknown id falls back to the custom shop", presetOf("astrology").id === "hybrid" && presetOf(null).id === "hybrid");
ok("a missing id does not throw", findPreset(undefined) === undefined && presetOf("").id === "hybrid");

section("Stored settings cannot smuggle in a stranger");
ok("unknown keys are dropped, known ones kept in registry order", (() => {
  const cleaned = sanitiseFeatures(["fast_pin_switch", "astrology", "barcode_scanning", "fast_pin_switch"]);
  return cleaned.length === 2 && cleaned[0] === "barcode_scanning" && cleaned[1] === "fast_pin_switch";
})());
ok("a non-array sanitises to nothing", sanitiseFeatures("barcode_scanning").length === 0 && sanitiseFeatures(null).length === 0);

section("The switch hides, it never deletes");
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
/** Source with comments stripped: prose about stock is not a query against it. */
const code = (file: string) =>
  read(file)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\/\/.*$/gm, "");

const writer = code("lib/db/features.ts");
const configSource = code("lib/features/config.ts");
const hookSource = code("lib/hooks/use-features.ts");
ok("no delete anywhere in the feature writer", !/\.(delete|bulkDelete|clear)\(/.test(writer));
ok("no delete anywhere in the feature config", !/\.(delete|bulkDelete|clear)\(/.test(configSource));
ok(
  "the writer never reaches for a stock, ticket or sales table",
  !/\b(products|product_units|stock_levels|stock_batches|stock_movements|sales|sale_items|service_tickets|float_shifts|customers_credit_ledger)\b/.test(
    writer,
  ),
);

const base: ShopFeatureConfig = {
  categoryId: "retail",
  enabledFeatures: ["barcode_scanning"],
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const flipped = toggleFeature(base, "weight_selling", "2026-01-02T00:00:00.000Z");
const changedKeys = new Set(
  [...Object.keys(base), ...Object.keys(flipped)].filter(
    (key) =>
      (base as unknown as Record<string, unknown>)[key] !==
      (flipped as unknown as Record<string, unknown>)[key],
  ),
);
ok(
  "a toggle changes enabledFeatures (and its stamp) — nothing else",
  changedKeys.size === 2 && changedKeys.has("enabledFeatures") && changedKeys.has("updatedAt"),
  [...changedKeys].join(", "),
);
ok("the original config is not mutated by a toggle", base.enabledFeatures.join() === "barcode_scanning");

section("The gate is asked in one place");
/** The body of `useFeature` alone — the switchboard also asks "is it on?" elsewhere. */
const useFeatureBody = hookSource.slice(
  hookSource.indexOf("export function useFeature("),
  hookSource.indexOf("export type FeatureState"),
);
ok("useFeature() answers through isFeatureEnabled()", /isFeatureEnabled\(config, key\)/.test(useFeatureBody));
ok(
  "the storage layer exposes the same answer to non-React callers",
  /export function featureOn/.test(writer) && /isFeatureEnabled\(/.test(writer),
);

const gated: ShopFeatureConfig = { ...base, enabledFeatures: ["barcode_scanning"], entitledFeatures: [] };
ok("an empty allow-list hides everything", !isFeatureEnabled(gated, "barcode_scanning"));
ok(
  "an omitted allow-list hides nothing",
  isFeatureEnabled({ ...base, enabledFeatures: ["barcode_scanning"] }, "barcode_scanning"),
);
ok(
  "a plan cannot switch a feature on the owner does not own",
  setFeature(gated, "weight_selling", true) === gated,
);

section("Every shop gets a switchboard");
ok("a shop with no config is seeded from its trade", migrateFeatureConfig(undefined, "salon").migrated === true);
ok(
  "…and the seed is the preset, not an empty list",
  migrateFeatureConfig(undefined, "salon").config.enabledFeatures.join() === applyCategoryPreset("salon").join(),
);
ok(
  "an existing config is not rewritten on boot",
  migrateFeatureConfig(
    { categoryId: "retail", enabledFeatures: ["barcode_scanning"], updatedAt: "2026-01-01T00:00:00.000Z" },
    "retail",
  ).migrated === false,
);
ok(
  "an owner who switched everything off is left alone",
  migrateFeatureConfig(
    { categoryId: "retail", enabledFeatures: [], updatedAt: "2026-01-01T00:00:00.000Z" },
    "retail",
  ).config.enabledFeatures.length === 0,
);
ok(
  "a change of trade re-seeds the switches",
  migrateFeatureConfig(
    { categoryId: "retail", enabledFeatures: ["barcode_scanning"], updatedAt: "2026-01-01T00:00:00.000Z" },
    "pharmacy",
  ).config.enabledFeatures.join() === applyCategoryPreset("pharmacy").join(),
);
ok(
  "the session provider seeds before anything reads a feature",
  /ensureFeatureConfig\(/.test(read("components/providers/session-provider.tsx")),
);

section("The picker is wired into both homes");
const picker = code("components/features/category-feature-setup.tsx");
const tradePicker = code("components/features/trade-picker.tsx");
const trades = code("lib/categories/trades.ts");
const selection = code("lib/features/selection.ts");
const settingsCard = code("features/settings/category-features.tsx");
const settingsScreen = code("features/settings/settings-screen.tsx");
const settingsForms = code("features/settings/settings-forms.tsx");
const shapeCard = code("features/settings/business-shape.tsx");
const wizard = code("features/onboarding/onboarding-wizard.tsx");

ok("the picker exists", picker.length > 0);
ok("its step 1 renders the shared trade picker", /<TradePicker\b/.test(picker) && picker.includes("./trade-picker"));
ok("its step 2 builds both sections from the preset", /sectionFor\(/.test(picker));
ok("a locked feature is disabled, not hidden", /disabled=\{locked \|\| disabled\}/.test(picker) && /isLocked\(/.test(picker));
ok("the bar counts what the app will actually show", /activeCount\(/.test(picker));
ok("the bar stays under the thumb", /sticky bottom-0/.test(picker));
ok("the confirm button is Confirm & Save unless the host renames it", /feat\.confirmSave/.test(picker));
ok("the picker writes no storage of its own", !/getDb\(|saveFeatureSelection|setBusinessShape/.test(picker));
ok("selection logic is testable without a browser", /export function sectionFor/.test(selection) && !/react/i.test(selection));
ok("Settings renders the card", /CategoryFeaturesCard/.test(settingsScreen) && /CategoryFeatureSetup/.test(settingsCard));
ok("Onboarding renders the picker", /CategoryFeatureSetup/.test(wizard));
ok("Onboarding stores the answer with the shop", /features: \{ categoryId: draft\.tradeId/.test(wizard));

section("One category list: the twenty-one trades, read live from the registry");
{
  // The bug this section exists for: three surfaces still offered the eleven
  // legacy module shapes as a picker, while the registry knew twenty-one trades.
  ok("the shared picker exists", tradePicker.length > 0);
  ok("it searches the registry", /filterCategories\(/.test(tradePicker));
  ok("it holds no list of its own", !/BUSINESS_CATEGORIES|CATEGORY_PRESETS\s*=|\[\s*\{\s*id:/.test(tradePicker));
  ok(
    "the trade list *is* the registry",
    /export const TRADE_LIST: readonly CategoryPreset\[\] = CATEGORY_PRESETS/.test(trades),
  );
  ok(
    "the ten new trades borrow a module shape the app knows",
    /supermarket: "retail"/.test(trades) &&
      /laundry_tailoring: "workshop"/.test(trades) &&
      /auto_parts: "hardware"/.test(trades),
  );
  ok(
    "and the mapping lives in exactly one file",
    !/SHAPE_BEHIND/.test(settingsCard) && /export const SHAPE_BEHIND/.test(trades),
  );
  ok("onboarding's step 1 is the shared picker", /<TradePicker\b/.test(wizard));
  ok(
    "onboarding stores the shape as well as the trade",
    /category: shapeBehind\(draft\.tradeId\)/.test(wizard),
  );
  const legacyPickers = [
    ["the profile form", settingsForms],
    ["the module card", shapeCard],
    ["onboarding", wizard],
  ].filter(([, src]) => /BUSINESS_CATEGORIES\.map\(|CATEGORY_LIST\.map\(/.test(src));
  ok(
    "no screen offers the eleven legacy shapes",
    legacyPickers.length === 0,
    legacyPickers.map(([name]) => name).join(", "),
  );
  ok(
    "the settings summary reads the trade back, not the shape",
    /categoryName\(readFeatureConfig\(business\)\.categoryId\)/.test(settingsScreen),
  );
  ok(
    "the module card names the trade it is shaped by",
    /tradeName\(tradeId\)/.test(shapeCard),
  );
}

section("Cold & bar pricing is a price list, not a switch");
{
  const domain = read("types/domain.ts");
  const engine = code("lib/pos/serving.ts");
  const catalog = code("lib/db/catalog.ts");
  const form = code("features/inventory/product-sheet.tsx");
  const grid = code("features/pos/product-grid.tsx");
  const pos = code("lib/db/pos.ts");
  const cart = code("lib/pos/cart.ts");

  ok("the product row carries a price per condition", /serving_prices\?: ServingPrice\[\]/.test(domain));
  ok(
    "three conditions, named once",
    /"WARM_TAKEAWAY"/.test(engine) && /"CHILLED_COUNTER"/.test(engine) && /"DINE_IN_BAR"/.test(engine),
  );
  ok(
    "the product form saves the price list",
    /serving_prices:/.test(catalog) && /serving_prices: servingOn/.test(form),
  );
  ok(
    "…and refuses a condition priced under cost",
    /priced below cost/.test(catalog) && /isBelowCost/.test(form),
  );
  ok(
    "the form only shows it behind the switch",
    /useFeature\("serving_price_tiers"\)/.test(form) && /\{servingOn \?/.test(form),
  );
  ok(
    "the till offers only conditions the shop actually priced",
    /activeServingPrices\(p\)/.test(grid) && /servingOn/.test(grid),
  );
  ok(
    "a serving line is one base piece, never the default pack",
    /line\.serving\s*\?\s*null/.test(pos),
  );
  ok(
    "the cart keeps warm and cold apart without inventing a product",
    /serving\?: ServingCondition \| null/.test(cart) && /serving \? `::\$\{serving\}`/.test(cart),
  );
  ok(
    "nothing writes a per-condition product row or stock level",
    !/(products|stock_levels)\.add\(/.test(engine) && !/condition.*newId\("prd"\)/.test(engine),
  );
  ok(
    "the docs no longer list it as absent",
    !/cold-vs-takeaway pricing/i.test(read("docs/CATEGORIES.md")),
  );
}

section("A refundable empty has a way back");
{
  const form = code("features/inventory/product-sheet.tsx");
  const pos = code("lib/db/pos.ts");
  const ledger = code("lib/db/deposits.ts");
  const sheet = code("features/pos/deposits-sheet.tsx");
  const screen = code("features/pos/pos-screen.tsx");
  const schema = code("lib/db/schema.ts");
  const catalog = code("lib/db/catalog.ts");

  ok("the form asks for a deposit only behind its switch", /useFeature\("crate_deposits"\)/.test(form));
  ok("the product keeps the amount", /deposit_ugx: normaliseDepositUgx/.test(catalog));
  ok("a sale writes the held rows in its own transaction", /db\.crate_deposits\.bulkPut/.test(pos));
  ok("the store exists in the offline schema", /crate_deposits:/.test(schema));
  ok(
    "refunding turns the row, never deletes it",
    /status: "refunded"/.test(ledger) && !/crate_deposits\.delete/.test(ledger),
  );
  ok("a second refund is refused, not paid twice", /already_refunded/.test(ledger));
  ok(
    "the till carries the way back",
    /DepositsSheet/.test(screen) && /refundDeposit/.test(sheet),
  );
  ok(
    "the deposit is held money, not revenue",
    /deposit_total/.test(pos) && /depositLine/.test(pos),
  );
}

section("A tester is a piece, a cost and a signature");
{
  const domain = read("types/domain.ts");
  const engine = code("lib/inventory/tester.ts");
  const ledger = code("lib/db/testers.ts");
  const sheet = code("features/inventory/tester-sheet.tsx");
  const stock = code("features/inventory/stock-screen.tsx");
  const panel = code("features/operations/testers-panel.tsx");
  const ops = code("features/operations/operations-screen.tsx");
  const schema = code("lib/db/schema.ts");
  const sql = read("supabase/migrations/0017_tester_tracking.sql");

  ok("the record carries the spec's fields", /export type TesterRecord = SyncColumns & \{/.test(domain) &&
    /pao_months: number \| null/.test(domain) &&
    /cost_expensed_ugx: number/.test(domain) &&
    /override_reason: string \| null/.test(domain));
  ok(
    "three reasons and three states, named once",
    /"COUNTER_TESTER"/.test(domain) && /"SALON_USE"/.test(domain) && /"EXPIRED_WRITE_OFF"/.test(domain) &&
      /"ACTIVE"/.test(domain) && /"EMPTY"/.test(domain) && /"DAMAGED"/.test(domain),
  );
  ok(
    "PAO is calendar arithmetic and a board state",
    /export function addMonths/.test(engine) && /export function paoState/.test(engine),
  );
  ok(
    "the duplicate guard is variant-aware",
    /export function findOpenTester/.test(engine) && /sameVariant/.test(engine),
  );
  ok("the store exists in the offline schema", /testers:/.test(schema) && /testers!: Table/.test(read("lib/db/index.ts")));
  ok(
    "opening takes one base piece, writes the row, the expense and the movement in one transaction",
    /await db\.transaction\(/.test(ledger) &&
      /db\.testers\.put\(tester\)/.test(ledger) &&
      /db\.expenses\.put\(expense\)/.test(ledger) &&
      /movement_type: "adjustment"/.test(ledger),
  );
  ok("its cost is Marketing, and no cash moved", /category: "marketing"/.test(ledger) && /payment_method: "internal"/.test(ledger));
  ok(
    "an Owner/Manager approval is required and re-checked against the roster",
    /assertApproved/.test(ledger) && /person\.role !== "owner" && person\.role !== "manager"/.test(ledger),
  );
  ok(
    "nothing ever deletes a tester",
    !/db\.testers\.(delete|bulkDelete|clear)/.test(ledger) && /status: input\.status/.test(ledger),
  );
  ok(
    "the stock row only offers it behind the switch",
    /useFeature\("tester_tracking"\)/.test(stock) && /onTester \? \(/.test(stock),
  );
  ok(
    "the open sheet asks for the PIN, not a role",
    /ManagerOverrideDialog/.test(sheet) && /permission="stock\.adjust"/.test(sheet),
  );
  ok(
    "the board shows PAO and one-tap close, and Operations carries it",
    /paoState/.test(panel) && /closeTester/.test(panel) && /TestersPanel/.test(ops) &&
      /useFeature\("tester_tracking"\)/.test(ops),
  );
  ok("Postgres mirrors the table and the two money words", /create table if not exists testers/.test(sql) &&
    /add value if not exists 'marketing'/.test(sql) && /add value if not exists 'internal'/.test(sql));
  ok("the docs no longer list tester stock as absent", !/tester stock/i.test(read("docs/CATEGORIES.md")));
}

section("Every bottle has a home, and the shelf says when it is low");
{
  const domain = read("types/domain.ts");
  const engine = code("lib/inventory/shelf.ts");
  const ledger = code("lib/db/shelves.ts");
  const schema = code("lib/db/schema.ts");
  const index = code("lib/db/index.ts");
  const stock = code("features/inventory/stock-screen.tsx");
  const grid = code("features/pos/product-grid.tsx");
  const map = code("features/inventory/shelf-map-sheet.tsx");
  const talker = code("features/inventory/shelf-talker-sheet.tsx");
  const data = code("features/inventory/use-shelf-data.ts");
  const css = read("app/globals.css");
  const sql = read("supabase/migrations/0018_shelf_locations.sql");

  ok(
    "the location carries the spec's fields",
    /export type ShelfLocation = SyncColumns & \{/.test(domain) &&
      /bin_code: string/.test(domain) &&
      /rack_level: string \| null/.test(domain) &&
      /is_active: boolean/.test(domain),
  );
  ok(
    "the product keeps a shelf id, a split and a refill point",
    /shelf_location_id\?: string \| null/.test(domain) &&
      /qty_on_shelf\?: number \| null/.test(domain) &&
      /qty_in_store\?: number \| null/.test(domain) &&
      /shelf_min_qty\?: number \| null/.test(domain),
  );
  ok(
    "a bin code is normalised once, so one shelf has one spelling",
    /export function normaliseBinCode/.test(engine) && /export function binCodeFrom/.test(engine),
  );
  ok(
    "the refill alert fires at or below the minimum, and only when both numbers exist",
    /export function restockAdvice/.test(engine) && /onShelf <= target/.test(engine),
  );
  ok(
    "the split is arithmetic on one number — it cannot create or destroy a unit",
    /export function splitOf/.test(engine) && /Math\.min\(safeTotal/.test(engine),
  );
  ok(
    "the talker is printed for a thermal roll and an A4 sheet",
    /export function shelfTalker/.test(engine) &&
      /thermal: string\[\]/.test(engine) &&
      /a4: string\[\]/.test(engine) &&
      /TALKER_WIDTH = 40/.test(engine),
  );
  ok("the store exists in the offline schema", /shelf_locations:/.test(schema) && /shelf_locations!: Table/.test(index));
  ok(
    "a v14 phone is not handed the shelf store early",
    /STORES_V14: Record<string, string \| null> = Object\.fromEntries\(/.test(schema) &&
      /store !== "shelf_locations"/.test(schema),
  );
  ok(
    "many products go into one bin in one transaction",
    /export async function assignProducts/.test(ledger) &&
      /await db\.products\.bulkPut\(changed\)/.test(ledger) &&
      /await db\.transaction\("rw"/.test(ledger),
  );
  ok(
    "a bin still holding products cannot be archived",
    /export async function archiveShelfLocation/.test(ledger) && /"in_use"/.test(ledger),
  );
  ok(
    "counting a shelf never touches the stock level, a movement or an expense",
    /const level: StockLevel \| undefined = await db\.stock_levels/.test(ledger) &&
      !/db\.stock_levels\.(put|bulkPut|update|delete)/.test(ledger) &&
      !/db\.(stock_movements|expenses|payments)\./.test(ledger),
  );
  ok("nothing ever deletes a shelf", !/db\.shelf_locations\.(delete|bulkDelete|clear)/.test(ledger));
  ok(
    "the stock row and the till card badge the bin behind the switch",
    /useFeature\("shelf_locations"\)/.test(stock) &&
      /ShelfBadge/.test(stock) &&
      /ShelfMapSheet/.test(stock) &&
      /useFeature\("shelf_locations"\)/.test(grid) &&
      /ShelfBadge/.test(grid),
  );
  ok(
    "the map creates, filters and bulk-places bins",
    /export function ShelfMapSheet/.test(map) &&
      /saveShelfLocation/.test(map) &&
      /assignProducts/.test(map) &&
      /setShelfPlan/.test(map),
  );
  ok(
    "the map reads one branch's bins and the branch's stock level",
    /db\.shelf_locations\.where\("branch_id"\)/.test(data) && /db\.stock_levels\.where\("branch_id"\)/.test(data),
  );
  ok(
    "the talker prints through the browser, on both papers",
    /window\.print\(\)/.test(talker) && /@page \{ size: A4 portrait/.test(talker) && /\.talker-print/.test(css),
  );
  ok("Postgres mirrors the table, the code format and the product columns", /create table if not exists shelf_locations/.test(sql) &&
    /bin_code ~ /.test(sql) && /add column if not exists shelf_location_id/.test(sql));
  ok("the docs no longer list shelf locations as absent", !/shelf\/aisle locations/i.test(read("docs/CATEGORIES.md")));
}

section("Points are a ledger, not a number on a card");
{
  const domain = read("types/domain.ts");
  const engine = code("lib/loyalty/points.ts");
  const ledger = code("lib/db/loyalty.ts");
  const pos = code("lib/db/pos.ts");
  const checkout = code("features/pos/checkout-dialog.tsx");
  const history = code("features/loyalty/loyalty-history-sheet.tsx");
  const rules = code("features/settings/loyalty-rules-card.tsx");
  const sql = read("supabase/migrations/0019_loyalty_points.sql");
  const docs = read("docs/CATEGORIES.md");

  ok(
    "the ledger carries the spec's fields, and money is a snapshot on the sale",
    /export type LoyaltyLedger = SyncColumns & \{/.test(domain) &&
      /export const LOYALTY_ENTRY_TYPES = \["EARN", "REDEEM", "ADJUST", "EXPIRE"\] as const/.test(domain) &&
      /balance_after: number/.test(domain) &&
      /loyalty_points_redeemed\?: number/.test(domain) &&
      /loyalty_discount_ugx\?: number/.test(domain),
  );
  ok(
    "the rules are five numbers and two exclusions",
    /export type LoyaltyConfig = SyncColumns & \{/.test(domain) &&
      /earn_rate_ugx: number/.test(domain) &&
      /redeem_value_ugx: number/.test(domain) &&
      /min_redeem_points: number/.test(domain) &&
      /excluded_category_ids: string\[\]/.test(domain) &&
      /exclude_wholesale_sales: boolean/.test(domain),
  );
  ok(
    "the engine is pure arithmetic — no database, no clock, no rounding drift",
    !/from "@\/lib\/db/.test(engine) &&
      /export function eligibleSpend/.test(engine) &&
      /export function pointsForSpend/.test(engine) &&
      /export function redeemPlan/.test(engine) &&
      /export const LOYALTY_LIMITS/.test(engine),
  );
  ok(
    "a balance is only ever the sum of its rows",
    /export function balanceOf/.test(engine) &&
      /export function nextBalance/.test(engine) &&
      /nextBalance\(/.test(ledger) &&
      !/balance_after: balance_after \+/.test(ledger),
  );
  ok(
    "the ledger has no edit or delete path at all",
    !/loyalty_ledger\.(update|delete|bulkDelete|clear)/.test(ledger) &&
      !/loyalty_ledger\.(update|delete|bulkDelete|clear)/.test(pos),
  );
  ok(
    "a void appends ADJUST rows against the sale: earned clawed back, spent returned",
    /export function buildVoidEntries/.test(ledger) &&
      /push\(-earned,/.test(ledger) &&
      /push\(-spent,/.test(ledger) &&
      /"ADJUST",/.test(ledger) &&
      /export async function voidSale/.test(pos) &&
      /buildVoidEntries\(/.test(pos) &&
      /movement_type: "return_in"/.test(pos),
  );
  ok(
    "a manual ADJUST needs a written reason and a manager's PIN",
    /export async function adjustPoints/.test(ledger) &&
      /reason\.length < 5/.test(ledger) &&
      /approved_by/.test(ledger) &&
      /ManagerOverrideDialog/.test(history),
  );
  ok(
    "the till earns inside the sale's own transaction, and rolls back if the points do not fit",
    /loyalty_ledger\.bulkPut/.test(pos) &&
      /buildRedeemEntry/.test(pos) &&
      /buildEarnEntry/.test(pos) &&
      /balance_after/.test(pos),
  );
  ok(
    "redemption arrives as a discount, so cash, MoMo and credit still settle the split",
    /loyalty\?: \{ points: number; discountUgx: number \}/.test(pos) &&
      /redeemPlan/.test(checkout) &&
      /setRedeemOn/.test(checkout) &&
      !/payment_method: "loyalty_points"/.test(pos),
  );
  ok(
    "the customer profile is the ledger, row by row",
    /historyNewestFirst|sortHistory/.test(code("features/loyalty/use-loyalty.ts")) &&
      /<table/.test(history) &&
      /balance_after/.test(history),
  );
  ok(
    "the rules are edited in Settings, behind the switch",
    /saveLoyaltyConfig/.test(rules) && /excluded_category_ids/.test(rules) && /exclude_wholesale_sales/.test(rules),
  );
  ok(
    "Postgres refuses an edit, and refuses a row whose sign contradicts its type",
    /create table if not exists loyalty_ledger/.test(sql) &&
      /for insert/.test(sql) &&
      !/create policy loyalty_ledger_tenant_update/.test(sql) &&
      !/create policy loyalty_ledger_tenant_delete/.test(sql) &&
      /check \(/.test(sql),
  );
  ok(
    "the docs describe it and no longer list loyalty as absent",
    /### Loyalty points/.test(docs) && !/yet — loyalty/.test(docs),
  );
}

section("The sales floor asks the gate");
/**
 * The switches are only worth having if the screens read them. Each entry is a
 * feature and the file that must ask for it by name — no screen reads
 * `settings.featureConfig` itself, and no screen hardcodes a trade.
 */
const GATES: [string, string][] = [
  ["barcode_scanning", "features/pos/pos-screen.tsx"],
  ["barcode_scanning", "features/pos/product-grid.tsx"],
  ["multi_pack_units", "features/pos/product-grid.tsx"],
  ["multi_pack_units", "features/inventory/product-sheet.tsx"],
  ["weight_selling", "features/inventory/product-sheet.tsx"],
  ["expiry_tracking", "features/inventory/product-sheet.tsx"],
  ["expiry_tracking", "features/inventory/intake-sheet.tsx"],
  ["expiry_tracking", "features/inventory/stock-screen.tsx"],
  ["customer_credit_tabs", "features/pos/checkout-dialog.tsx"],
  ["fast_pin_switch", "features/pos/staff-switch.tsx"],
  ["float_shift_tracking", "features/pos/pos-screen.tsx"],
  ["float_shift_tracking", "features/operations/operations-screen.tsx"],
  ["service_tickets", "features/operations/operations-screen.tsx"],
  ["service_tickets", "features/inventory/product-sheet.tsx"],
  ["prep_waste_logs", "features/inventory/stock-screen.tsx"],
  ["commission_tracking", "features/operations/float-panel.tsx"],
  ["shelf_locations", "features/inventory/stock-screen.tsx"],
  ["shelf_locations", "features/pos/product-grid.tsx"],
  ["loyalty_points", "features/pos/pos-screen.tsx"],
  ["loyalty_points", "features/settings/loyalty-rules-card.tsx"],
  ["warranty_records", "features/pos/checkout-dialog.tsx"],
  ["warranty_records", "features/pos/pos-screen.tsx"],
  ["warranty_records", "features/operations/operations-screen.tsx"],
  ["warranty_records", "features/inventory/product-sheet.tsx"],
  ["trade_ins", "features/pos/checkout-dialog.tsx"],
  ["trade_ins", "features/pos/pos-screen.tsx"],
  ["trade_ins", "features/operations/operations-screen.tsx"],
  ["trade_ins", "features/inventory/product-sheet.tsx"],
];
ok(
  "every gated key is a real feature",
  GATES.every(([key]) => (FEATURE_KEYS as readonly string[]).includes(key)),
  [...new Set(GATES.map(([key]) => key))].join(", "),
);
const gateSources = new Map<string, string>();
for (const [key, file] of GATES) {
  if (!gateSources.has(file)) gateSources.set(file, code(file));
  ok(`${path.basename(file)} gates on ${key}`, gateSources.get(file)!.includes(`useFeature("${key}")`));
}
const checkout = gateSources.get("features/pos/checkout-dialog.tsx") ?? "";
ok(
  "a shop without Pay Later is not offered the credit tender",
  /visibleTenders/.test(checkout) && /method !== "credit"/.test(checkout),
);
const ops = gateSources.get("features/operations/operations-screen.tsx") ?? "";
ok(
  "operations needs both the module and the feature",
  /has\("service_tickets"\) && ticketsFeature/.test(ops) &&
    /has\("float_shifts"\) && floatFeature/.test(ops),
);
const batchHealth = code("features/inventory/stock-screen.tsx");
ok(
  "the loss write-off survives with prep/spoilage switched off",
  /wasteOn \?/.test(batchHealth) && /onWastage=\{/.test(batchHealth),
);
/** Every gated screen reads the hook, never the stored config. */
const screens = [...gateSources.keys()].map((file) => [file, gateSources.get(file)!] as const);
ok(
  "no gated screen reads featureConfig directly",
  screens.every(([, src]) => !/featureConfig/.test(src)),
);

section("A warranty follows the IMEI, and a trade-in is stock at its own price");
{
  const domain = read("types/domain.ts");
  const policy = code("lib/warranty/policy.ts");
  const valuation = code("lib/trade-in/valuation.ts");
  const ledger = code("lib/db/warranty.ts");
  const tickets = code("lib/db/trade-ins.ts");
  const pos = code("lib/db/pos.ts");
  const checkoutDialog = code("features/pos/checkout-dialog.tsx");
  const warrantyPanel = code("features/warranty/warranty-panel.tsx");
  const tradeInSheet = code("features/trade-in/trade-in-sheet.tsx");
  const schema = code("lib/db/schema.ts");
  const index = code("lib/db/index.ts");
  const sql = read("supabase/migrations/0020_warranty_trade_ins.sql");

  ok(
    "the record carries the spec's fields",
    /export type WarrantyRecord = SyncColumns & \{/.test(domain) &&
      /serial_imei: string/.test(domain) &&
      /policy_id: string;/.test(domain) &&
      /customer_phone: string \| null/.test(domain) &&
      /claim_history: ClaimEntry\[\]/.test(domain) &&
      /replaced_by_imei: string \| null/.test(domain),
  );
  ok(
    "four statuses and three resolutions, named once",
    /WARRANTY_STATUSES = \["ACTIVE", "CLAIMED", "EXPIRED", "VOIDED"\]/.test(domain) &&
      /WARRANTY_RESOLUTIONS = \["REPAIRED", "REPLACED", "REJECTED"\]/.test(domain),
  );
  ok(
    "an IMEI is validated, not typed twice",
    /export function isValidImei/.test(policy) && /export function normaliseSerial/.test(policy),
  );
  ok(
    "a swap carries the remaining days onto the new serial",
    /export function swapPlan/.test(policy) &&
      /end_date: args\.record\.end_date/.test(policy) &&
      /replacement_of_imei/.test(policy),
  );
  ok(
    "the policy is frozen onto the record at issue",
    /policy_name: args\.policy\.name/.test(ledger) && /end_date: endDateFor/.test(ledger),
  );
  ok(
    "a REPLACED claim moves stock, parks the old unit and links both IMEIs",
    /defective_product_id/.test(ledger) &&
      /movement_type: "adjustment"/.test(ledger) &&
      /return_in/.test(ledger) &&
      /replaced_by_imei/.test(ledger),
  );
  ok(
    "the till refuses a policy line without one serial per unit",
    /one serial per unit sold/.test(ledger) && /serials\.length !== Math\.max\(1, Math\.round\(line\.quantity\)\)/.test(ledger),
  );
  ok(
    "checkout issues the records inside the sale's own transaction",
    /warrantyPlanForSale/.test(pos) &&
      /db\.warranty_records\.bulkPut/.test(pos) &&
      /row\.receipt_no = receiptNo/.test(pos),
  );
  ok(
    "a void withdraws the promises it printed",
    /voidWarrantyRecords/.test(pos) && /warrantiesVoided/.test(pos),
  );
  ok(
    "the till asks for the IMEI before it will charge",
    /warrantyOn/.test(checkoutDialog) && /serials: l\.product\.warranty_policy_id \? serialValue\(l\) : \[\]/.test(checkoutDialog),
  );
  ok(
    "the lookup answers by serial and by phone",
    /warrantyBySerial/.test(warrantyPanel) && /customer_phone/.test(warrantyPanel),
  );
  ok(
    "a replacement is signed for with a manager's PIN",
    /ManagerOverrideDialog/.test(warrantyPanel) && /permission="stock\.adjust"/.test(warrantyPanel),
  );
  ok(
    "the appraisal deducts from the grade-adjusted value, not the base",
    /gradeValueUgx/.test(valuation) && /appraisedValueUgx/.test(valuation),
  );
  ok(
    "accepting creates the used unit at the appraised cost",
    /cost_price: cost/.test(tickets) && /condition: gradeKey === "a"/.test(tickets),
  );
  ok(
    "a ticket pays a bill exactly once, and a void hands it back",
    /tradeInForTender/.test(tickets) &&
      /restockPatch/.test(pos) &&
      /releasePatch\(row, at\)/.test(pos),
  );
  ok(
    "«trade_in» is a tender, not a discount",
    /method !== "credit" && t\.method !== "escrow"/.test(pos) && /trade_in/.test(read("lib/domain.ts")),
  );
  ok(
    "the trade-in desk is reachable from the till and from Operations",
    /TradeInSheet/.test(read("features/pos/pos-screen.tsx")) &&
      /TradeInPanel/.test(read("features/operations/operations-screen.tsx")),
  );
  ok(
    "the product form offers a policy and a used grade behind their switches",
    /useFeature\("warranty_records"\)/.test(read("features/inventory/product-sheet.tsx")) &&
      /warranty_policy_id: warrantyOn \? policyId/.test(read("features/inventory/product-sheet.tsx")),
  );
  ok(
    "the stores exist offline",
    /warranty_records:/.test(schema) &&
      /trade_ins:/.test(schema) &&
      /warranty_records!: Table/.test(index) &&
      /trade_ins!: Table/.test(index),
  );
  ok(
    "Postgres mirrors the tables, the three enums and the new tender",
    /create table if not exists warranty_policies/.test(sql) &&
      /create table if not exists warranty_records/.test(sql) &&
      /create table if not exists trade_ins/.test(sql) &&
      /create type warranty_status/.test(sql) &&
      /add value if not exists 'trade_in'/.test(sql) &&
      /alter table sale_items/.test(sql),
  );
  {
    // With feature 7 the "what these presets do not pretend to have" sentence
    // named the four engines still missing. They exist now, so the sentence is
    // gone: a trade description may not claim a capability the registry lacks,
    // and no paragraph may name one as absent.
    const docs = read("docs/CATEGORIES.md");
    ok(
      "the docs no longer list warranty registration or trade-in values as absent",
      !/no feature in the registry yet/i.test(docs) && /### Core exchange/.test(docs),
    );
  }
}

section("A core deposit has a clock, a rail back, and a PIN");
{
  const domain = read("types/domain.ts");
  const engine = code("lib/core-exchange/ledger.ts");
  const ledger = code("lib/db/core-exchange.ts");
  const pos = code("lib/db/pos.ts");
  const cart = code("lib/pos/cart.ts");
  const panel = code("features/operations/operations-screen.tsx");
  const board = code("features/core-exchange/core-returns-panel.tsx");
  const form = code("features/inventory/product-sheet.tsx");
  const till = code("features/pos/pos-screen.tsx");
  const schema = code("lib/db/schema.ts");
  const index = code("lib/db/index.ts");
  const sql = read("supabase/migrations/0021_core_exchange.sql");
  const docs = read("docs/CATEGORIES.md");

  ok(
    "the rule and the entry carry the spec's fields",
    /export type CoreDepositRule = SyncColumns & \{/.test(domain) &&
      /core_value_ugx: number/.test(domain) &&
      /return_window_days: number/.test(domain) &&
      /condition_notes: string/.test(domain) &&
      /export type CoreLedgerEntry = SyncColumns & \{/.test(domain) &&
      /qty_owed: number/.test(domain) &&
      /qty_returned: number/.test(domain) &&
      /due_date: string/.test(domain) &&
      /CORE_STATUSES = \["AWAITING_CORE", "RETURNED_FULL", "FORFEITED", "REFUNDED"\]/.test(domain),
  );
  ok(
    "the engine is pure arithmetic — a rule, a window, a split refund, a forfeiture test",
    !/from "@\/lib\/db/.test(engine) &&
      /export function cleanCoreRule/.test(engine) &&
      /export function coreDepositFor/.test(engine) &&
      /export function refundFor/.test(engine) &&
      /export function forfeitProblem/.test(engine) &&
      /export function summariseCores/.test(engine),
  );
  ok(
    "the bill carries the core apart from the goods, in the sale's own transaction",
    /core_total: coreTotal/.test(pos) &&
      /coreLinesFor\(/.test(pos) &&
      /buildCoreEntries\(/.test(pos) &&
      /db\.core_ledger_entries\.bulkPut\(coreEntries\)/.test(pos),
  );
  ok(
    "the cart shows a refundable core line, not a discount",
    /core\?: number/.test(cart) && /total: subtotal - applied \+ deposit \+ core/.test(cart),
  );
  ok(
    "a refund is money out of the rail the customer chose",
    /direction: "out"/.test(ledger) && /movement_type: "return_in"/.test(ledger) && /condition: "scrap"/.test(ledger),
  );
  ok(
    "only a manager can keep a deposit, and the row says who",
    /person\.role !== "owner" && person\.role !== "manager"/.test(ledger) &&
      /status: "FORFEITED"/.test(ledger) &&
      /approved_by_name: approval\.approved_by_name/.test(ledger),
  );
  ok(
    "a void releases the core without paying it out twice",
    /releaseCoreEntriesForVoid/.test(pos) && /coresReleased: releasedCores\.length/.test(pos),
  );
  ok(
    "the product form offers the rule behind its switch",
    /useFeature\("core_exchange_ledger"\)/.test(form) && /saveCoreRule\(/.test(form),
  );
  ok(
    "the board lives in Operations and the till carries the core",
    /CoreReturnsPanel/.test(panel) &&
      /useFeature\("core_exchange_ledger"\)/.test(panel) &&
      /returnCore/.test(board) &&
      /ManagerOverrideDialog/.test(board) &&
      /coreRules/.test(till),
  );
  ok(
    "the stores exist offline and a newer phone keeps them additive",
    /core_deposit_rules:/.test(schema) &&
      /core_ledger_entries:/.test(schema) &&
      /core_deposit_rules!: Table/.test(index) &&
      /STORES_V17: Record<string, string \| null> = Object\.fromEntries\(/.test(schema) &&
      /store !== "core_deposit_rules"/.test(schema),
  );
  ok(
    "Postgres mirrors the two tables, the enum and the sale column",
    /create table if not exists core_deposit_rules/.test(sql) &&
      /create table if not exists core_ledger_entries/.test(sql) &&
      /create type core_status/.test(sql) &&
      /alter table sales/.test(sql) &&
      /add column if not exists core_total/.test(sql),
  );
  {
    ok(
      "the docs describe the core ledger as a feature and no longer as absent",
      /### Core exchange/.test(docs) && !/no feature in the registry yet/i.test(docs),
    );
  }
}

section("The pass, the recipe book, the bays and the pumps are engines");
{
  const domain = read("types/domain.ts");
  const schema = code("lib/db/schema.ts");
  const index = code("lib/db/index.ts");
  const pass = code("lib/orders/pass.ts");
  const passDb = code("lib/db/order-slips.ts");
  const tabs = code("features/orders/tabs-panel.tsx");
  const board = code("features/orders/pass-board.tsx");
  const cost = code("lib/recipes/cost.ts");
  const recipeDb = code("lib/db/recipes.ts");
  const pos = code("lib/db/pos.ts");
  const recipeCard = code("features/inventory/recipe-card.tsx");
  const prepPanel = code("features/inventory/prep-panel.tsx");
  const bays = code("lib/bays/pricing.ts");
  const bayDb = code("lib/db/bays.ts");
  const bayBoard = code("features/bays/bay-board.tsx");
  const meter = code("lib/pumps/meter.ts");
  const pumpDb = code("lib/db/pumps.ts");
  const pumpScreen = code("features/pumps/pump-board.tsx");
  const ops = code("features/operations/operations-screen.tsx");
  const sheet = code("features/inventory/product-sheet.tsx");
  const sql23 = read("supabase/migrations/0023_order_slips_recipes.sql");
  const sql24 = read("supabase/migrations/0024_service_bays_pumps.sql");

  ok(
    "the fourteen stores exist offline",
    [
      "order_stations",
      "table_tabs",
      "table_tab_lines",
      "order_slips",
      "order_slip_items",
      "recipes",
      "recipe_ingredients",
      "service_bays",
      "bay_tariffs",
      "bay_jobs",
      "fuel_tanks",
      "pump_nozzles",
      "pump_shift_readings",
      "staff_commissions",
    ].every(
      (store) =>
        new RegExp(`\\n  ${store}:`).test(schema) && new RegExp(`${store}!: Table`).test(index),
    ),
  );
  ok(
    "the schema is at v21 and the upgrade names it",
    /SCHEMA_VERSION = 21/.test(schema) &&
      /this\.version\(20\)\.stores\(STORES_V20\)/.test(index) &&
      /this\.version\(21\)\.stores\(STORES_V21\)/.test(index),
  );
  ok(
    "they all sync",
    [
      "order_slips",
      "table_tab_lines",
      "recipe_ingredients",
      "bay_jobs",
      "staff_commissions",
      "pump_shift_readings",
    ].every((store) => new RegExp(`"${store}"`).test(schema.split("SYNCABLE_TABLES")[1] ?? "")),
  );

  // The pass --------------------------------------------------------------
  ok(
    "the delta is qty minus voided minus fired, and can never go negative",
    /qty - voided - sent/.test(pass) && /Math\.max\(0, qty - voided - sent\)/.test(pass),
  );
  ok(
    "a fire plans inside the transaction and writes sent_qty in the same act",
    /sendPlan\(sendLines, fallback\)/.test(passDb) && /sent_qty: nextQty/.test(passDb),
  );
  ok(
    "the station is routed from the shop's own history, not asked for",
    /export async function routeProduct/.test(passDb) && /remembered\.station_id/.test(passDb),
  );
  ok(
    "a fired item cannot be deleted, only voided with a reason and a PIN",
    /voidProblem/.test(pass) &&
      /approval/.test(passDb) &&
      /status: "VOIDED"/.test(passDb) &&
      /void it with a reason/.test(passDb),
  );
  ok(
    "the kitchen screen colours by minutes: 15 warm, 25 late",
    /warmAfterMinutes: 15/.test(pass) &&
      /lateAfterMinutes: 25/.test(pass) &&
      /waitBand/.test(board) &&
      /nextSlipStatus/.test(board),
  );
  ok(
    "the slip prints on a thermal roll",
    /receipt-print/.test(board) && /size: 80mm auto/.test(board),
  );
  ok(
    "the pass is mounted behind its switch",
    /TabsPanel/.test(ops) &&
      /PassBoard/.test(ops) &&
      /useFeature\("order_slips"\)/.test(ops) &&
      /fireTab/.test(tabs),
  );

  // The recipes -----------------------------------------------------------
  ok(
    "the sale takes (qty x (1 + waste) / yield) x sold",
    /withWaste/.test(cost) &&
      /perUnitBaseQty/.test(cost) &&
      /\(1 \+ safe \/ 100\)/.test(cost) &&
      /saleTakes/.test(cost),
  );
  ok(
    "the deduction runs inside the sale's transaction and never blocks it",
    /deductRecipesForSale/.test(pos) &&
      /db\.recipes, db\.recipe_ingredients/.test(pos) &&
      /pantry/.test(recipeDb) &&
      !/only \$\{.*\} left/.test(recipeDb),
  );
  ok(
    "a plate's cost and margin come from the same function the till uses",
    /plateCost/.test(recipeCard) && /marginPct/.test(recipeCard) && /plateCost/.test(prepPanel),
  );
  ok(
    "a batch prep takes raws out and puts finished units on the shelf",
    /batch_prep_raw/.test(recipeDb) &&
      /batch_prep_output/.test(recipeDb) &&
      /batchTakes/.test(recipeDb),
  );
  ok(
    "the real form carries a Recipe / Ingredients panel",
    /RecipeCard/.test(sheet) &&
      /useFeature\("recipe_bom"\)/.test(recipeCard) &&
      /PrepPanel/.test(ops),
  );

  // The bays --------------------------------------------------------------
  ok(
    "a vehicle's price is resolved by its size, with a fallback",
    /export function priceFor/.test(bays) && /tariff\.prices\?\.\[vehicle\]/.test(bays),
  );
  ok(
    "the split must total exactly 100 and pays to the shilling",
    /total !== 100/.test(bays) &&
      /commissionProblem/.test(bays) &&
      /payouts\(job\.commission_split, total\)/.test(bayDb),
  );
  ok(
    "closing writes commission rows and the board turns green when paid",
    /staff_commissions\.bulkPut/.test(bayDb) &&
      /status: "READY_TO_PAY"/.test(bayDb) &&
      /status: "FREE"/.test(bayDb),
  );
  ok(
    "the bay board draws green, amber and red from the job",
    /bayColour/.test(bayBoard) &&
      /baySeconds/.test(bayBoard) &&
      /useFeature\("service_bays"\)/.test(ops),
  );

  // The pumps -------------------------------------------------------------
  ok(
    "litres = closing - opening - returned, cash = litres x price",
    /closing - opening - returned/.test(meter) &&
      /Math\.max\(0, litres\) \* Math\.max\(0, Number\(unitPriceUgx\)/.test(meter),
  );
  ok(
    "the opening meter is the last closing, and typing one needs a manager",
    /last_closing_meter/.test(pumpDb) &&
      /meterProblem/.test(pumpDb) &&
      /approval/.test(pumpDb) &&
      /only a manager can type a different opening meter/i.test(meter),
  );
  ok(
    "closing a shift takes the litres off the tank and compares the dipstick",
    /current_litres: Math\.max\(0, tankAfter\)/.test(pumpDb) &&
      /dipstickVariance/.test(pumpDb) &&
      /variance_litres/.test(pumpDb),
  );
  ok(
    "the pump screen has a keypad and variance badges",
    /Keypad/.test(pumpScreen) && /cashBand/.test(pumpScreen) && /pump_meters/.test(ops),
  );

  // Postgres --------------------------------------------------------------
  ok(
    "Postgres mirrors the pass and the recipe book",
    /create table if not exists order_slips/.test(sql23) &&
      /create table if not exists table_tab_lines/.test(sql23) &&
      /create table if not exists recipe_ingredients/.test(sql23) &&
      /create type order_slip_status/.test(sql23) &&
      /table_tabs_one_open_per_code/.test(sql23),
  );
  ok(
    "Postgres mirrors the bays, the commissions and the pumps",
    /create table if not exists bay_jobs/.test(sql24) &&
      /create table if not exists staff_commissions/.test(sql24) &&
      /create table if not exists pump_shift_readings/.test(sql24) &&
      /pump_shift_readings_one_per_shift/.test(sql24) &&
      /create type vehicle_type/.test(sql24),
  );
  ok(
    "the domain carries every record the engines write",
    /export type OrderSlip =/.test(domain) &&
      /export type RecipeIngredient =/.test(domain) &&
      /export type StaffCommission =/.test(domain) &&
      /export type PumpShiftReading =/.test(domain) &&
      /export type FuelTank =/.test(domain),
  );
}

section("A page and a minute are priced by a list, and the clock is derived");
{
  const domain = read("types/domain.ts");
  const pricing = code("lib/metered/pricing.ts");
  const clock = code("lib/metered/session.ts");
  const store = code("lib/db/metered.ts");
  const pos = code("lib/db/pos.ts");
  const cart = code("lib/pos/cart.ts");
  const till = code("features/pos/pos-screen.tsx");
  const calculator = code("features/metered/print-calculator.tsx");
  const board = code("features/metered/sessions-board.tsx");
  const panel = code("features/operations/operations-screen.tsx");
  const settings = code("features/settings/settings-screen.tsx");
  const priceCard = code("features/metered/price-list-sheet.tsx");
  const schema = code("lib/db/schema.ts");
  const index = code("lib/db/index.ts");
  const sql = read("supabase/migrations/0022_metered_services.sql");
  const docs = read("docs/CATEGORIES.md");

  ok(
    "the price list and the session carry the spec's fields",
    /export type MeteredService = SyncColumns & \{/.test(domain) &&
      /METERED_BILLING_MODES = \["PER_UNIT_TIERED", "PER_MINUTE"\]/.test(domain) &&
      /min_charge_ugx: number/.test(domain) &&
      /rounding_step: number/.test(domain) &&
      /tiers: MeteredTier\[\]/.test(domain) &&
      /consumable_links: MeteredConsumable\[\]/.test(domain) &&
      /export type TimedSession = SyncColumns & \{/.test(domain) &&
      /export const TIMED_SESSION_STATUSES = \[/.test(domain) &&
      /"STOPPED_UNPAID"/.test(domain) &&
      /total_paused_sec: number/.test(domain) &&
      /total_ugx: number/.test(domain),
  );
  ok(
    "the calculator is pure arithmetic — the break, the modifiers, the floor, the rounding",
    !/from "@\/lib\/db/.test(pricing) &&
      /export function unitRateFor/.test(pricing) &&
      /export function modifiedRate/.test(pricing) &&
      /export function sheetsFor/.test(pricing) &&
      /export function consumablesFor/.test(pricing) &&
      /export function priceMetered/.test(pricing) &&
      /export function roundUpTo/.test(pricing) &&
      /export const ROUNDING_STEPS/.test(pricing),
  );
  ok(
    "a sheet is counted, not a side: duplex halves the ream's loss",
    /export function sheetsFor\(pages: number, duplex: boolean\)/.test(pricing) &&
      /Math\.ceil\(sides \/ 2\)/.test(pricing) &&
      /consumablesFor\(service\.consumable_links \?\? \[\], sheets\)/.test(pricing),
  );
  ok(
    "elapsed time is subtraction from the row, never a stored counter or a tick",
    /export function elapsedSeconds/.test(clock) &&
      /end - start/.test(clock) &&
      /total_paused_sec/.test(clock) &&
      !/setInterval|setTimeout/.test(clock) &&
      !/elapsed/.test(store) &&
      /elapsedSeconds\(session, now\)/.test(board),
  );
  ok(
    "stopping freezes the price, and a write-off needs a reason",
    /const charge = sessionCharge\(stamped, at\)/.test(store) &&
      /status: "STOPPED_UNPAID" as const/.test(store) &&
      /Only a cashier allowed to void can write off a session/.test(store) &&
      /note\.length < 5/.test(store),
  );
  ok(
    "the till deducts the paper the job ate, on the same shelf check as the goods",
    /line\.consumables \?\? \[\]/.test(pos) &&
      /const consumables = new Map/.test(pos) &&
      /perProduct\.set\(productId, \(perProduct\.get\(productId\) \?\? 0\) \+ used\.quantity\)/.test(pos) &&
      /this job needs/.test(pos) &&
      /metered_note/.test(pos),
  );
  ok(
    "the bill settles the session at the figure it froze, and a void hands it back",
    /session\[0\]\.unitPrice !== session\.total_ugx|line\[0\]\.unitPrice !== session\.total_ugx/.test(pos) &&
      /status: "PAID" as const/.test(pos) &&
      /reopenedSessions/.test(pos) &&
      /db\.timed_sessions\.where\("sale_id"\)/.test(pos),
  );
  ok(
    "a metered job is its own cart line, never merged into a product line",
    /export type CartJob/.test(cart) &&
      /export function addJobToCart/.test(cart) &&
      /job\?: CartJob/.test(cart) &&
      /if \(line\.job\) return delta < 0/.test(cart),
  );
  ok(
    "the till carries the calculator and the board, both behind the switch",
    /useFeature\("metered_services"\)/.test(till) &&
      /PrintCalculatorDialog/.test(till) &&
      /SessionsBoard/.test(till) &&
      /priceMetered\(/.test(calculator) &&
      /jobSummary\(/.test(calculator),
  );
  ok(
    "the board starts, pauses and stops, and Operations offers the tab",
    /startTimedSession\(/.test(board) &&
      /pauseTimedSession\(/.test(board) &&
      /resumeTimedSession\(/.test(board) &&
      /stopTimedSession\(/.test(board) &&
      /SessionsBoard/.test(panel) &&
      /useFeature\("metered_services"\)/.test(panel),
  );
  ok(
    "Settings writes the price list, and retires rather than deletes",
    /MeteredPriceListCard/.test(settings) &&
      /saveMeteredService\(/.test(priceCard) &&
      /retireMeteredService\(/.test(priceCard) &&
      /useFeature\("metered_services"\)/.test(priceCard),
  );
  ok(
    "the stores exist offline and a newer phone keeps them additive",
    /metered_services:/.test(schema) &&
      /timed_sessions:/.test(schema) &&
      /metered_services!: Table/.test(index) &&
      /timed_sessions!: Table/.test(index) &&
      /export const STORES_V19: Record<string, string \| null> = Object\.fromEntries\(/.test(schema) &&
      /export const STORES_V20: Record<string, string \| null> = Object\.fromEntries\(/.test(schema) &&
      /export const STORES_V21 = \{ \.\.\.STORES \} as Record<string, string \| null>/.test(schema) &&
      /store !== "metered_services"/.test(schema),
  );
  ok(
    "Postgres mirrors the two tables, the enums and the receipt column",
    /create table if not exists metered_services/.test(sql) &&
      /create table if not exists timed_sessions/.test(sql) &&
      /create type metered_billing_mode/.test(sql) &&
      /create type timed_session_status/.test(sql) &&
      /add column if not exists metered_note/.test(sql) &&
      /enable row level security/.test(sql),
  );
  {
    ok(
      "the docs describe metered services as a feature and no longer as absent",
      /### Metered services/.test(docs) && !/no feature in the registry yet/i.test(docs),
    );
  }
}

console.log(failures === 0 ? "\n✅ feature registry: all checks passed" : `\n❌ feature registry: ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
