"use client";

/**
 * Which modules this shop runs, for the components that care.
 *
 * The answer always comes from `resolveModules(category, settings)` — never from
 * a component reading `settings.addons` itself, and never from a hardcoded list.
 * That is what keeps "the nav shows a Services tab" and "the Services screen
 * exists" from drifting apart: both ask the same function.
 *
 * A shop with no session yet (first paint, onboarding) resolves to the retail
 * defaults, so nothing renders a module it cannot later prove it has.
 */
import * as React from "react";
import { useSession } from "@/components/providers/session-provider";
import { profileOf, resolveModules } from "@/lib/categories/registry";
import type { ModuleId } from "@/lib/categories/modules";
import type { CategoryProfile } from "@/lib/categories/types";

export type ModuleState = {
  modules: ModuleId[];
  has: (id: ModuleId) => boolean;
  /** True when any of the given modules is on — used by nav entries. */
  hasAny: (ids: readonly ModuleId[]) => boolean;
  category: CategoryProfile;
  /** `goods` shops never see a bench; `mixed` shops may. */
  saleMode: CategoryProfile["saleMode"];
};

export function useModules(): ModuleState {
  const { business } = useSession();

  const modules = React.useMemo(
    () => resolveModules(business?.category, business?.settings),
    [business?.category, business?.settings],
  );
  const category = React.useMemo(() => profileOf(business?.category), [business?.category]);

  const has = React.useCallback((id: ModuleId) => modules.includes(id), [modules]);
  const hasAny = React.useCallback(
    (ids: readonly ModuleId[]) => ids.some((id) => modules.includes(id)),
    [modules],
  );

  return { modules, has, hasAny, category, saleMode: category.saleMode };
}
