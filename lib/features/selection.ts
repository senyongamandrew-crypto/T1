/**
 * The arithmetic behind the two-step picker: which categories a search finds,
 * what a trade starts with, what is offered on top, and what the plan locks.
 *
 * Kept out of the component so it can be read — and tested — without a browser.
 * The component is then only layout, focus and toggles; every rule that could
 * quietly disagree with `isFeatureEnabled()` lives here.
 *
 * Ordering: a preset's own order is kept for display (it is hand-written, and it
 * reads better than the registry's grouping), while whatever is finally saved is
 * normalised by `saveFeatureSelection()` into registry order.
 */
import {
  CATEGORY_PRESETS,
  FEATURES,
  presetOf,
  type CategoryPreset,
  type FeatureDefinition,
  type FeatureKey,
} from "./registry";

/** Case- and accent-insensitive, so "cafe" finds "Café". */
export function normaliseSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

/** The categories a query matches — all of them when the box is empty. */
export function filterCategories(query: string): CategoryPreset[] {
  const needle = normaliseSearch(query);
  if (!needle) return [...CATEGORY_PRESETS];
  return CATEGORY_PRESETS.filter((preset) =>
    normaliseSearch(`${preset.name} ${preset.id}`).includes(needle),
  );
}

/** The name to print for a category id, falling back to the id itself. */
export function categoryName(categoryId: string): string {
  return CATEGORY_PRESETS.find((preset) => preset.id === categoryId)?.name ?? categoryId;
}

/** What a trade starts with: its recommendations, in the preset's own order. */
export function startingSelection(categoryId: string): FeatureKey[] {
  return [...presetOf(categoryId).recommendedFeatures];
}

/**
 * What the "Optional add-ons" section offers: the trade's add-ons, plus any
 * feature that is switched on but belongs to neither list.
 *
 * The second half matters when a shop changes trade: a feature the old trade
 * recommended may not exist in the new one's lists, and hiding a switch that is
 * on would be a lie. Anything on stays visible, and can be turned off.
 */
export function optionalKeys(categoryId: string, enabled: readonly FeatureKey[]): FeatureKey[] {
  const preset = presetOf(categoryId);
  const recommended = new Set(preset.recommendedFeatures);
  const offered = new Set(preset.optionalFeatures);
  const stray = enabled.filter((key) => !recommended.has(key) && !offered.has(key));
  return [...preset.optionalFeatures, ...stray];
}

export type FeatureSections = {
  recommended: FeatureDefinition[];
  optional: FeatureDefinition[];
};

/** The two sections, as definitions ready to render. */
export function sectionFor(categoryId: string, enabled: readonly FeatureKey[]): FeatureSections {
  const toDefinitions = (keys: readonly FeatureKey[]) => keys.map((key) => FEATURES[key]);
  return {
    recommended: toDefinitions(presetOf(categoryId).recommendedFeatures),
    optional: toDefinitions(optionalKeys(categoryId, enabled)),
  };
}

/** Has the plan left this feature out? No allow-list at all means nothing is locked. */
export function isLocked(key: FeatureKey, entitled: readonly FeatureKey[] | undefined): boolean {
  return Array.isArray(entitled) ? !entitled.includes(key) : false;
}

/**
 * The number in the bottom bar: the switches that are actually live.
 *
 * A feature can be held on the row but not covered by the plan (an old plan, or
 * one that was downgraded). Counting it would promise a panel that will not
 * appear, so it is not counted — `isFeatureEnabled()` is the same rule.
 */
export function activeCount(enabled: readonly FeatureKey[], entitled?: readonly FeatureKey[]): number {
  return enabled.filter((key) => !isLocked(key, entitled)).length;
}

/** Add or remove one key, never duplicating the one already there. */
export function toggleInList(list: readonly FeatureKey[], key: FeatureKey): FeatureKey[] {
  return list.includes(key) ? list.filter((current) => current !== key) : [...list, key];
}
