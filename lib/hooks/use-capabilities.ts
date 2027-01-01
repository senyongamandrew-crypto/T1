"use client";

/**
 * The active business's capabilities, for every screen that shows or hides a
 * kitchen feature.
 *
 *     const caps = useCapabilities();
 *     if (!caps.hasRestaurantMenu) return null;   // hidden, never deleted
 *
 * The answer comes from the **live business row**: its trade (`featureConfig`
 * categoryId, written by the category picker) with `Business.category` as the
 * fallback for older rows, resolved through `capabilitiesFor()`. Switching
 * business re-resolves it in the same render, so a supermarket never inherits the
 * restaurant's menu for a frame — and nothing in a component keeps its own list
 * of which trades are kitchens.
 *
 * No session yet (first paint, onboarding) resolves as a shop: the shape that
 * shows the least can never promise a screen the trade turns out not to run.
 */
import * as React from "react";
import { useSession } from "@/components/providers/session-provider";
import {
  capabilitiesFor,
  capabilitiesOfBusiness,
  tradeIdOf,
  type CategoryCapabilities,
} from "@/lib/categories/capabilities";
import { migrateFeatureConfig } from "@/lib/features/config";

export type ActiveCapabilities = CategoryCapabilities & {
  /** The trade id the flags came from — a badge or a debug line can print it. */
  categoryId: string;
};

/** The capability set for the business this device has open. */
export function useCapabilities(): ActiveCapabilities {
  const { business } = useSession();
  return React.useMemo(() => {
    const { config } = migrateFeatureConfig(
      business?.settings?.featureConfig,
      business?.category ?? "",
    );
    const categoryId = config.categoryId || business?.category || "";
    return { ...capabilitiesFor(categoryId), categoryId };
  }, [business]);
}

/** The capability set for one business row, without a session (cards, tests). */
export function capabilitiesOf(
  business: Parameters<typeof capabilitiesOfBusiness>[0],
): ActiveCapabilities {
  return { ...capabilitiesOfBusiness(business), categoryId: tradeIdOf(business) };
}
