/**
 * A shop's feature switchboard: which features it runs, and which it is entitled to.
 *
 * Pure functions only — nothing here touches the database, React or the clock
 * (a `now` argument is threaded in so a test can pin the timestamp). The storage
 * side lives in `lib/db/features.ts`, the React side in
 * `lib/hooks/use-features.ts`, and this file is the single place that decides
 * what "enabled" means.
 *
 * Three rules, and the reasons they exist:
 *
 *   1. **Switching a feature off hides its UI. It never deletes data.** There is
 *      no delete in this file and none in the writer — `enabledFeatures` is the
 *      only field a toggle changes. A butcher who stops using expiry tracking
 *      still has every batch date they ever recorded; the panel is hidden, the
 *      rows stay.
 *   2. **A missing `enabledFeatures` is seeded from the trade's preset; an empty
 *      one is respected.** Those are different facts. A shop that has never had
 *      a config gets the recommendations for its category; a shop whose owner
 *      switched everything off gets nothing, and is not "helped" back on.
 *   3. **Entitlement can only ever subtract.** `entitledFeatures` is the Hub
 *      Control Panel's allow-list (a subscription gate). Omitted means "no
 *      gate"; present means the shop may *hold* a switch it cannot *use*. We keep
 *      it in `enabledFeatures` regardless, so the day the plan is paid for the
 *      feature appears without the owner re-ticking anything.
 */
import { BUSINESS_CATEGORIES } from "@/lib/domain";
import {
  FEATURE_KEYS,
  isFeatureKey,
  presetOf,
  sanitiseFeatures,
  type FeatureKey,
} from "./registry";

/**
 * The eleven trades `Business.category` knows. The other ten exist only here.
 *
 * The distinction matters when reading: a stored *legacy* trade that no longer
 * matches the business means the owner changed category in the older module
 * card, so the switches should follow. A stored trade from the ten newer ones
 * cannot be compared with `Business.category` at all — that column only holds
 * its coarse shape — so it is left alone.
 */
const LEGACY_CATEGORIES = new Set<string>(BUSINESS_CATEGORIES);

/** One shop's answered switchboard. Stored in `Business.settings.featureConfig`. */
export type ShopFeatureConfig = {
  categoryId: string;
  /** What the owner turned on. Switch one off and its UI disappears — data stays. */
  enabledFeatures: FeatureKey[];
  /**
   * The allow-list a paid plan grants. Omitted means every enabled feature is
   * usable; present means a feature must appear here as well to be shown.
   */
  entitledFeatures?: FeatureKey[];
  updatedAt: string;
};

/**
 * The recommendation for a trade — the starting selection, never a ceiling.
 *
 * Returned in registry order (see `canonical`), because that is the order a
 * stored config is normalised into: seeding in the hand-written preset order
 * would make every fresh shop look "dirty" to the next boot's migration.
 */
export function applyCategoryPreset(categoryId: string): FeatureKey[] {
  return canonical(presetOf(categoryId).recommendedFeatures);
}

/** Does the plan allow this feature? No allow-list at all means yes. */
export function isEntitled(config: ShopFeatureConfig, key: FeatureKey): boolean {
  return config.entitledFeatures ? config.entitledFeatures.includes(key) : true;
}

/**
 * The one question the product asks: should this feature's UI be shown?
 *
 * Enabled *and* entitled — a switch the owner owns but the plan does not cover
 * stays hidden, and a feature the plan covers but the owner switched off stays
 * hidden too.
 */
export function isFeatureEnabled(config: ShopFeatureConfig, key: FeatureKey): boolean {
  return config.enabledFeatures.includes(key) && isEntitled(config, key);
}

/** Registry-order list, so a stored config does not depend on click order. */
function canonical(keys: readonly FeatureKey[]): FeatureKey[] {
  const wanted = new Set(keys);
  return FEATURE_KEYS.filter((key) => wanted.has(key));
}

/**
 * Set one switch, immutably.
 *
 * Turning *on* a feature the plan does not entitle is a no-op, not an error: the
 * picker should not offer it, and if a stale screen does, the worst that happens
 * is a switch that will not move. Turning *off* is always allowed — the owner can
 * always hide their own UI.
 */
export function setFeature(
  config: ShopFeatureConfig,
  key: FeatureKey,
  enabled: boolean,
  now: string = new Date().toISOString(),
): ShopFeatureConfig {
  if (!isFeatureKey(key)) return config;
  const wasOn = config.enabledFeatures.includes(key);
  if (wasOn === enabled) return config;
  if (enabled && !isEntitled(config, key)) return config;

  const next = enabled
    ? canonical([...config.enabledFeatures, key])
    : config.enabledFeatures.filter((current) => current !== key);

  return { ...config, enabledFeatures: next, updatedAt: now };
}

/** Flip one switch, immutably. The shape the settings screen calls. */
export function toggleFeature(
  config: ShopFeatureConfig,
  key: FeatureKey,
  now: string = new Date().toISOString(),
): ShopFeatureConfig {
  return setFeature(config, key, !config.enabledFeatures.includes(key), now);
}

/** Re-seed the switches for a new trade, keeping the plan's allow-list. */
export function withCategory(
  config: ShopFeatureConfig,
  categoryId: string,
  now: string = new Date().toISOString(),
): ShopFeatureConfig {
  return {
    categoryId,
    enabledFeatures: applyCategoryPreset(categoryId),
    ...(config.entitledFeatures ? { entitledFeatures: [...config.entitledFeatures] } : {}),
    updatedAt: now,
  };
}

/**
 * Read a stored config, or build one — the migration every existing shop takes.
 *
 * Shops that predate the registry have a `category` and no config at all: they
 * are seeded with their trade's recommendations. So are shops whose category the
 * owner has since changed, because the old trade's switches would otherwise
 * outlive the trade. Everything an owner actually chose survives: an explicit
 * empty list stays empty, a partial list keeps its features, and the plan's
 * allow-list is carried across untouched.
 *
 * `migrated` says whether the caller should write the result back. A config that
 * was already clean is returned unchanged with `migrated: false`, so a read on
 * every boot does not rewrite the row — or bump its timestamp.
 *
 * @param raw       whatever is in `settings.featureConfig` (unknown: backups, older builds)
 * @param categoryId the business's current category, which wins over a stale field
 */
export function migrateFeatureConfig(
  raw: unknown,
  categoryId: string,
  now: string = new Date().toISOString(),
): { config: ShopFeatureConfig; migrated: boolean } {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const storedCategory =
    typeof source.categoryId === "string" && source.categoryId.trim() ? source.categoryId.trim() : null;
  const businessCategory = (categoryId ?? "").trim();

  /**
   * A stored *legacy* category that no longer matches the business means the
   * owner changed trade in the module card, so the switches follow. A stored
   * trade from the ten newer ones is kept as it is: `Business.category` only
   * holds its coarse shape, and comparing the two would silently rewrite a
   * supermarket back into a general shop on every boot.
   */
  const categoryChanged =
    storedCategory !== null &&
    LEGACY_CATEGORIES.has(storedCategory) &&
    storedCategory !== businessCategory;

  const category = categoryChanged
    ? businessCategory
    : storedCategory ?? (businessCategory || "hybrid");

  const hadEnabled = Array.isArray(source.enabledFeatures);
  const enabledFeatures =
    hadEnabled && !categoryChanged
      ? sanitiseFeatures(source.enabledFeatures)
      : applyCategoryPreset(category);

  const entitledFeatures = Array.isArray(source.entitledFeatures)
    ? sanitiseFeatures(source.entitledFeatures)
    : undefined;

  // A migration is not an edit: an existing stamp is kept, so booting the app
  // does not reorder the owner's recent-activity list. Only a config created
  // from nothing is stamped now.
  const stamp =
    typeof source.updatedAt === "string" && source.updatedAt ? source.updatedAt : now;

  const config: ShopFeatureConfig = {
    categoryId: category,
    enabledFeatures,
    ...(entitledFeatures ? { entitledFeatures } : {}),
    updatedAt: stamp,
  };

  const sameList = (expected: FeatureKey[], actual: unknown) =>
    Array.isArray(actual) &&
    actual.length === expected.length &&
    expected.every((key, index) => actual[index] === key);

  const migrated =
    !hadEnabled ||
    categoryChanged ||
    storedCategory === null ||
    !sameList(enabledFeatures, source.enabledFeatures) ||
    (entitledFeatures !== undefined
      ? !sameList(entitledFeatures, source.entitledFeatures)
      : source.entitledFeatures !== undefined) ||
    typeof source.updatedAt !== "string";

  return { config, migrated };
}
