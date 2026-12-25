/**
 * The two-step picker's arithmetic, pinned.
 *
 * The component itself is layout; everything that could disagree with the rest of
 * the app is in `lib/features/selection.ts`, and this is where those disagreements
 * would show up first: a search that cannot find a trade, a recommended feature
 * that also appears under add-ons, a locked feature counted as active, a toggle
 * that duplicates itself.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  activeCount,
  categoryName,
  filterCategories,
  isLocked,
  normaliseSearch,
  optionalKeys,
  sectionFor,
  startingSelection,
  toggleInList,
} from "../lib/features/selection.ts";
import { CATEGORY_PRESETS, presetOf, type FeatureKey } from "../lib/features/registry.ts";

test("the search finds a trade by name, by half a word, and without accents", () => {
  assert.equal(filterCategories("").length, 21, "an empty box lists every trade");
  assert.equal(filterCategories("   ").length, 21);

  const byName = filterCategories("Pharmacy").map((preset) => preset.id);
  assert.deepEqual(byName, ["pharmacy"]);

  // "café" written without the accent still finds the restaurant.
  assert.ok(filterCategories("cafe").some((preset) => preset.id === "restaurant"));
  assert.equal(normaliseSearch("Café"), "cafe");

  // A fragment of the trade, not just a prefix.
  assert.ok(filterCategories("minimart").some((preset) => preset.id === "supermarket"));
  assert.ok(filterCategories("tyres").some((preset) => preset.id === "auto_parts"));

  // Nothing matches nothing — an honest empty state, not the whole list.
  assert.equal(filterCategories("astrology").length, 0);
});

test("a trade starts with exactly its recommendations, in the preset's own order", () => {
  for (const preset of CATEGORY_PRESETS) {
    assert.deepEqual(startingSelection(preset.id), [...preset.recommendedFeatures], preset.id);
  }
  assert.deepEqual(startingSelection("pharmacy"), ["barcode_scanning", "expiry_tracking", "multi_pack_units"]);
});

test("the two sections partition what is shown, with no feature in both", () => {
  for (const preset of CATEGORY_PRESETS) {
    const sections = sectionFor(preset.id, preset.recommendedFeatures);
    const recommended = sections.recommended.map((feature) => feature.key);
    const optional = sections.optional.map((feature) => feature.key);

    assert.deepEqual(recommended, preset.recommendedFeatures, preset.id);
    assert.deepEqual(optional, preset.optionalFeatures, preset.id);
    assert.equal(new Set([...recommended, ...optional]).size, recommended.length + optional.length, preset.id);
    assert.ok(recommended.length > 0, `${preset.id} recommends nothing`);
  }
});

test("a switch that is on but belongs to no list stays visible, so it can be turned off", () => {
  // Pharmacy neither recommends nor offers table tabs.
  const stray: FeatureKey = "table_tabs";
  assert.equal(presetOf("pharmacy").optionalFeatures.includes(stray), false);

  const optional = optionalKeys("pharmacy", ["table_tabs", "barcode_scanning"]);
  assert.ok(optional.includes(stray), "the stray switch is offered");
  assert.equal(optional.includes("barcode_scanning"), false, "a recommended feature stays in its own section");
  assert.equal(new Set(optional).size, optional.length, "…and nothing is listed twice");
});

test("the plan locks a feature without hiding it, and a locked switch is not counted", () => {
  const enabled: FeatureKey[] = ["barcode_scanning", "multi_pack_units"];

  assert.equal(isLocked("multi_pack_units", undefined), false, "no allow-list, no lock");
  assert.equal(isLocked("multi_pack_units", ["barcode_scanning", "multi_pack_units"]), false);
  assert.equal(isLocked("multi_pack_units", ["barcode_scanning"]), true);
  assert.equal(isLocked("multi_pack_units", []), true, "an empty plan locks everything");

  assert.equal(activeCount(enabled, undefined), 2);
  assert.equal(activeCount(enabled, ["barcode_scanning"]), 1, "the locked one is not live");
  assert.equal(activeCount([], ["barcode_scanning"]), 0);
});

test("toggling adds once, removes once, and never mutates the list it was given", () => {
  const start: FeatureKey[] = ["barcode_scanning"];
  const added = toggleInList(start, "weight_selling");
  assert.deepEqual(added, ["barcode_scanning", "weight_selling"]);
  assert.deepEqual(start, ["barcode_scanning"], "the caller's list is untouched");

  assert.deepEqual(toggleInList(added, "weight_selling"), ["barcode_scanning"]);
  // Toggling the same key twice returns to where it started, and never duplicates it.
  assert.deepEqual(
    toggleInList(toggleInList(added, "weight_selling"), "weight_selling"),
    ["barcode_scanning", "weight_selling"],
  );
  assert.deepEqual(added, ["barcode_scanning", "weight_selling"], "…and the list it started from is intact");
  // An empty selection is a legitimate answer.
  assert.deepEqual(toggleInList(["barcode_scanning"], "barcode_scanning"), []);
});

test("a name is always printable, even for a trade the registry has never heard of", () => {
  assert.equal(categoryName("auto_parts"), "Auto parts / spare parts & tyres");
  assert.equal(categoryName("astrology"), "astrology");
});
