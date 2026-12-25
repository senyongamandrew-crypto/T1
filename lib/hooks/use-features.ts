"use client";

/**
 * The features this shop can use, for the components that gate on them.
 *
 * One question, asked in one place:
 *
 *     const weigh = useFeature("weight_selling");
 *     if (!weigh) return null;            // hidden, not deleted
 *
 * The answer comes from `isFeatureEnabled()` over the business's stored config —
 * never from a component reading `settings` itself and never from a hardcoded
 * list. That is what keeps "the Weigh button is gone" and "the scale never
 * appears" from drifting apart, and what makes a subscription gate (the Hub's
 * `entitledFeatures`) subtract from the owner's choices in exactly one spot.
 *
 * A shop with no session yet — first paint, onboarding — answers from the retail
 * recommendations, the same fallback `profileOf()` and `useModules()` use, so
 * nothing renders a panel it cannot later prove it has.
 */
import * as React from "react";
import { useSession } from "@/components/providers/session-provider";
import {
  isEntitled,
  isFeatureEnabled,
  migrateFeatureConfig,
  type ShopFeatureConfig,
} from "@/lib/features/config";
import { FEATURES, FEATURE_LIST, type FeatureDefinition, type FeatureKey } from "@/lib/features/registry";
import { setFeatureEnabled } from "@/lib/db/features";

/** The config in force, migrated in memory. Never throws, never writes. */
export function useFeatureConfig(): ShopFeatureConfig {
  const { business } = useSession();
  return React.useMemo(
    () =>
      migrateFeatureConfig(business?.settings?.featureConfig, business?.category ?? "retail").config,
    [business?.settings, business?.category],
  );
}

/**
 * Should this feature's UI be shown?
 *
 * `true` only when the owner switched it on **and** the plan entitles it.
 */
export function useFeature(key: FeatureKey): boolean {
  const config = useFeatureConfig();
  return isFeatureEnabled(config, key);
}

export type FeatureState = {
  /** The migrated config: what is on, what is entitled, which trade it belongs to. */
  config: ShopFeatureConfig;
  /** The features the owner has on, in registry order (entitlement not applied). */
  enabled: FeatureKey[];
  /** The features actually usable right now — `enabled` minus anything ungated. */
  usable: FeatureKey[];
  /** The definition list, for a settings screen to render. */
  catalogue: readonly FeatureDefinition[];
  isOn: (key: FeatureKey) => boolean;
  /** On, but the plan does not cover it — shown greyed with an upgrade hint. */
  isLocked: (key: FeatureKey) => boolean;
  /**
   * Flip a switch and persist it. Resolves `false` when there is nothing to
   * write to (no business yet) or the plan refuses to turn it on.
   */
  toggle: (key: FeatureKey) => Promise<boolean>;
};

/**
 * The whole switchboard for a settings screen: state, labels and the writer.
 *
 * `toggle` writes the config, then refreshes the session so every `useFeature()`
 * in the tree re-renders from the new row. The write is the only thing that
 * changes: no stock row, ticket, batch or sale is touched.
 */
export function useFeatures(): FeatureState {
  const { business, staff, refresh } = useSession();
  const config = useFeatureConfig();
  const [pending, setPending] = React.useState<FeatureKey | null>(null);

  const isOn = React.useCallback(
    (key: FeatureKey) => config.enabledFeatures.includes(key),
    [config],
  );
  const isLocked = React.useCallback(
    (key: FeatureKey) => config.enabledFeatures.includes(key) && !isEntitled(config, key),
    [config],
  );

  const toggle = React.useCallback(
    async (key: FeatureKey) => {
      if (!business || pending) return false;
      const enabled = !config.enabledFeatures.includes(key);

      setPending(key);
      try {
        // The row of record is the local database; `refresh()` re-reads it, so
        // every `useFeature()` in the tree re-renders from the new config.
        const next = await setFeatureEnabled({ business, key, enabled, actor: staff });
        if (next === business) return false;
        await refresh();
        return true;
      } catch (error) {
        console.error("[hax] feature toggle failed", error);
        return false;
      } finally {
        setPending(null);
      }
    },
    [business, config, pending, refresh, staff],
  );

  const enabled = React.useMemo(() => config.enabledFeatures, [config]);
  const usable = React.useMemo(
    () => config.enabledFeatures.filter((key) => isEntitled(config, key)),
    [config],
  );

  return {
    config,
    enabled,
    usable,
    catalogue: FEATURE_LIST,
    isOn,
    isLocked,
    toggle,
  };
}

/** The definition for a key — label, description, group — for a row or a chip. */
export function useFeatureDefinition(key: FeatureKey): FeatureDefinition {
  return FEATURES[key];
}
