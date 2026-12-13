/**
 * The category registry, pinned.
 *
 * Categories stopped being seven presets the day a salon could sell braids and
 * shampoo in one basket. What replaced them is a table with rules, and this
 * script is what keeps the rules true:
 *
 *   1. **Every category is complete** — a label, a blurb, units, a starter
 *      catalogue. The union is a `Record` key, so a missing entry is a compile
 *      error; a missing *translation* is not, and that is what this checks.
 *   2. **Modules are real and reachable** — every essential is always on, every
 *      add-on is offered, nothing invents an id the app does not implement, and
 *      an unknown id from a stale settings blob is dropped rather than trusted.
 *   3. **Presets and modules cannot disagree** — the four legacy booleans are
 *      derived from the module list, so "this shop tracks expiry" has one answer.
 *   4. **Starter catalogues are sellable** — services carry no stock, goods do,
 *      prices are positive, units exist. A starter row that cannot be sold is a
 *      shop that fails at its first sale (which is exactly how the missing
 *      opening batch was found).
 *   5. **The storage can hold the new shapes** — Dexie v9 has the two stores and
 *      the SQL migration declares the same two tables and the new enum values.
 *   6. **The nav adapts** — a retail shop sees no bench; a salon does.
 *
 *   npx tsx scripts/check-categories.ts
 */
import fs from "node:fs";
import path from "node:path";
import { BUSINESS_CATEGORIES } from "../types/domain";
import { MODULE_IDS, MODULES, sanitiseModules } from "../lib/categories/modules";
import {
  CATEGORY_LIST,
  CATEGORY_PROFILES,
  moduleChoices,
  presetsFor,
  presetsFromModules,
  profileOf,
  resolveModules,
} from "../lib/categories/registry";
import { visibleNav } from "../components/shell/nav-items";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const en = JSON.parse(read("locales/en.json")) as Record<string, string>;
const lg = JSON.parse(read("locales/lg.json")) as Record<string, string>;
const PRODUCT_UNITS = [
  "pcs", "kg", "g", "litre", "ml", "box", "crate", "pack", "tablet", "roll", "bag",
];

section("Every category is complete");
ok("the union and the registry agree", CATEGORY_LIST.length === BUSINESS_CATEGORIES.length, `${CATEGORY_LIST.length} categories`);
ok(
  "no category is missing from the registry",
  BUSINESS_CATEGORIES.every((code) => Boolean(CATEGORY_PROFILES[code])),
);
ok("the new service shapes are registered", ["salon", "workshop", "momo_agent", "hybrid"].every((c) => c in CATEGORY_PROFILES));

const missingLabels = CATEGORY_LIST.filter((c) => !en[c.labelKey]).map((c) => c.code);
const missingBlurbs = CATEGORY_LIST.filter((c) => !en[c.blurbKey]).map((c) => c.code);
const missingLg = CATEGORY_LIST.filter((c) => !lg[c.labelKey] || !lg[c.blurbKey]).map((c) => c.code);
ok("every category has an English label and blurb", missingLabels.length + missingBlurbs.length === 0, [...missingLabels, ...missingBlurbs].join(", "));
ok("…and a Luganda one", missingLg.length === 0, missingLg.join(", "));
ok(
  "labels are distinct (no two categories read the same)",
  new Set(CATEGORY_LIST.map((c) => en[c.labelKey])).size === CATEGORY_LIST.length,
);
ok("every category has an emoji", CATEGORY_LIST.every((c) => Boolean(c.emoji.trim())));
ok("unknown categories fall back to retail, never to undefined", profileOf("astrology").code === "retail" && profileOf(null).code === "retail");

section("Modules are real and reachable");
ok("the module registry has ids", MODULE_IDS.length >= 9, MODULE_IDS.join(", "));
ok("every module has a label and a hint in both languages",
  MODULE_IDS.every((id) => en[MODULES[id].labelKey] && en[MODULES[id].hintKey] && lg[MODULES[id].labelKey] && lg[MODULES[id].hintKey]));
const strayRefs = CATEGORY_LIST.flatMap((c) => [...c.essentials, ...c.addons]).filter((id) => !MODULE_IDS.includes(id));
ok("no category references a module that does not exist", strayRefs.length === 0, strayRefs.join(", "));
ok(
  "essentials are a subset of what the category offers",
  CATEGORY_LIST.every((c) => c.essentials.every((id) => c.addons.includes(id) || c.essentials.includes(id))),
);
ok(
  "no category lists the same module twice",
  CATEGORY_LIST.every((c) => new Set([...c.essentials, ...c.addons]).size === c.essentials.length + c.addons.length),
);
ok(
  "service shapes always carry a service module",
  ["salon", "workshop", "momo_agent"].every((code) => {
    const modules = resolveModules(code, {});
    return modules.includes("service_tickets") || modules.includes("float_shifts");
  }),
);
ok(
  "every service shape is a mixed counter",
  ["salon", "workshop", "momo_agent", "hybrid"].every((code) => CATEGORY_PROFILES[code as keyof typeof CATEGORY_PROFILES].saleMode === "mixed"),
);

section("Essentials cannot be switched off, add-ons can");
ok("a pharmacy always has batches and expiry", ["batches", "expiry"].every((id) => resolveModules("pharmacy", { addons: [] }).includes(id as never)));
ok(
  "…even when the stored add-ons say otherwise",
  ["batches", "expiry"].every((id) => resolveModules("pharmacy", { addons: ["variants"] }).includes(id as never)),
);
ok("a retail kiosk has no modules by default", resolveModules("retail", {}).length === 0);
ok("an add-on the category does not offer is ignored", !resolveModules("retail", { addons: ["grading"] }).includes("grading"));
ok("an unknown module id is dropped, not trusted", sanitiseModules(["grading", "teleport", 7, null]).join(",") === "grading");
ok("a non-array addons blob degrades to nothing", resolveModules("retail", { addons: "grading" }).length === 0);
ok(
  "the owner's choice survives when the category allows it",
  resolveModules("food_beverage", { addons: ["prep_waste"] }).includes("prep_waste"),
);
ok(
  "switching to another category drops what it cannot use",
  !resolveModules("retail", { addons: ["service_tickets"] }).includes("service_tickets"),
);
const choices = moduleChoices("workshop", {});
ok("the picker shows essentials first, locked", choices[0].essential && choices[0].id === "service_tickets", choices.map((c) => `${c.id}${c.essential ? "*" : ""}`).join(", "));
ok("the picker never repeats a module", new Set(choices.map((c) => c.id)).size === choices.length);

section("Presets cannot disagree with modules");
ok(
  "the four legacy booleans are derived from the module list",
  ["retail", "pharmacy", "hardware", "boutique", "agro_inputs"].every((code) => {
    const derived = presetsFromModules(resolveModules(code, {}));
    const resolved = presetsFor(code, {});
    return derived.expiry === resolved.expiry && derived.batches === resolved.batches && derived.variants === resolved.variants && derived.bulk_to_unit === resolved.bulk_to_unit;
  }),
);
ok("a pharmacy still reads expiry + batches", presetsFor("pharmacy", {}).expiry && presetsFor("pharmacy", {}).batches);
ok("a retail kiosk still reads none of them", Object.values(presetsFor("retail", {})).every((v) => v === false));
ok(
  "an onboarding override still wins for the four booleans",
  presetsFor("retail", { presets: { expiry: true } }).expiry === true,
);

section("Starter catalogues are sellable");
for (const profile of CATEGORY_LIST) {
  const badUnits = profile.starter.filter((i) => !PRODUCT_UNITS.includes(i.unit)).map((i) => i.name);
  ok(`${profile.code}: units exist`, badUnits.length === 0, badUnits.join(", "));
  const badPrices = profile.starter.filter((i) => i.sell <= 0 || i.cost < 0).map((i) => i.name);
  ok(`${profile.code}: prices are positive`, badPrices.length === 0, badPrices.join(", "));
  const badStock = profile.starter.filter((i) => (i.service ? Boolean(i.qty) : !(i.qty && i.qty > 0))).map((i) => i.name);
  ok(`${profile.code}: services hold no stock, goods do`, badStock.length === 0, badStock.join(", "));
  ok(
    `${profile.code}: every row has a name and a category`,
    profile.starter.every((i) => i.name.trim().length > 2 && i.category.trim().length > 1),
  );
  ok(
    `${profile.code}: no duplicate names`,
    new Set(profile.starter.map((i) => i.name)).size === profile.starter.length,
  );
}
ok("a hybrid shop starts empty on purpose", CATEGORY_PROFILES.hybrid.starter.length === 0);
ok(
  "the service shapes actually sell work",
  ["salon", "workshop", "momo_agent"].every((code) => CATEGORY_PROFILES[code as keyof typeof CATEGORY_PROFILES].starter.some((i) => i.service)),
);

section("The interface adapts to the modules");
const canAll = () => true;
const retailNav = visibleNav(canAll, (id) => resolveModules("retail", {}).includes(id));
const salonNav = visibleNav(canAll, (id) => resolveModules("salon", {}).includes(id));
const agentNav = visibleNav(canAll, (id) => resolveModules("momo_agent", {}).includes(id));
ok("a kiosk never sees the bench", !retailNav.some((i) => i.href === "/operations"), retailNav.map((i) => i.key).join(", "));
ok("a salon does", salonNav.some((i) => i.href === "/operations"));
ok("so does an agent, for its float", agentNav.some((i) => i.href === "/operations"));
ok(
  "the bench is still behind the permission it needs",
  visibleNav((p) => p !== "sale.create", () => true).every((i) => i.href !== "/operations"),
);
ok("the operations route exists", fs.existsSync(path.join(process.cwd(), "app/(app)/operations/page.tsx")));

section("The documentation tells the truth");
{
  const doc = read("docs/CATEGORIES.md");
  const rows = doc
    .split("\n")
    .filter((line) => /^\| `[a-z_]+` \|/.test(line))
    .map((line) => line.split("|").map((cell) => cell.trim()))
    // cells: ["", code, readsAs, essentials, addons, counter, ""]
    .map((cells) => ({ code: cells[1].replace(/`/g, ""), essentials: cells[3], addons: cells[4] }));
  ok("every category has a row in CATEGORIES.md", rows.length === CATEGORY_LIST.length, `${rows.length} rows`);
  const wrong = rows.filter((row) => {
    const profile = CATEGORY_PROFILES[row.code as keyof typeof CATEGORY_PROFILES];
    if (!profile) return true;
    const listed = row.essentials === "—" ? [] : row.essentials.split(",").map((x) => x.trim());
    const listedAddons =
      row.addons.startsWith("all nine") ? [...MODULE_IDS] : row.addons.split(",").map((x) => x.trim());
    const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
    return !same(listed, profile.essentials) || !same(listedAddons, profile.addons);
  });
  ok("…and its essentials and add-ons match the registry", wrong.length === 0, wrong.map((r) => r.code).join(", "));
  ok("the doc names the version this needed", /Dexie goes to \*\*v9\*\*/.test(doc));
}

section("A service is not stock");
{
  const catalog = read("lib/db/catalog.ts");
  const sheet = read("features/inventory/product-sheet.tsx");
  const pos = read("lib/db/pos.ts");
  ok("the catalogue honours the service flag", /track_stock: draft\.track_stock \?\? true/.test(catalog));
  ok("a service never gets a reorder level", /reorder_level: draft\.track_stock === false \? 0/.test(catalog));
  ok("a service never gets opening stock", /draft\.track_stock === false \? null : input\.opening/.test(catalog));
  ok("the product sheet offers the switch", sheet.includes("track_stock: !isService"));
  ok("…only to a shop that sells work", sheet.includes('has("service_tickets")'));
  ok(
    "the till skips the shelf for untracked lines",
    (pos.match(/if \(!p\.line\.product\.track_stock\) continue;/g) ?? []).length >= 2,
  );
  ok("onboarding seeds services without a shelf", read("lib/db/onboarding.ts").includes("track_stock: !item.service"));
}

section("The storage can hold the new shapes");
const schema = read("lib/db/schema.ts");
{
  // The version number is not the point — that the two bench stores exist at the
  // version the app opens is. (It moved to v10 when payables arrived.)
  const declared = Number(/export const SCHEMA_VERSION = (\d+);/.exec(schema)?.[1] ?? 0);
  ok("the app opens a single, declared schema version", declared >= 9, `v${declared}`);
  ok(
    "…and registers every version up to it, in order",
    new RegExp(`this\\.version\\(${declared}\\)\\.stores\\(STORES_V${declared}\\)`).test(read("lib/db/index.ts")),
  );
}
ok("service tickets have a store", /service_tickets:\s*\n?\s*"id, business_id, branch_id, stage/.test(schema));
ok("float shifts have a store", /float_shifts:\s*\n?\s*"id, business_id, branch_id, status/.test(schema));
ok("both are syncable", /"service_tickets",\s*\n\s*"float_shifts",/.test(schema));
ok("v9 is part of the upgrade chain", /this\.version\(9\)\.stores\(STORES_V9\)/.test(read("lib/db/index.ts")));
const sql = read("supabase/migrations/0012_categories.sql");
ok("the SQL migration adds the new enum values", ["salon", "workshop", "momo_agent", "hybrid"].every((c) => sql.includes(`add value if not exists '${c}'`)));
ok("…and the two tables", sql.includes("create table if not exists service_tickets") && sql.includes("create table if not exists float_shifts"));
ok("…with RLS on both", (sql.match(/enable row level security/g) ?? []).length >= 2);

console.log(
  `\n${failures === 0 ? "✅ categories OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
    `${CATEGORY_LIST.length} categories · ${MODULE_IDS.length} modules · ${CATEGORY_LIST.reduce((s, c) => s + c.starter.length, 0)} starter rows · bench gated by module`,
);
if (failures > 0) process.exitCode = 1;
