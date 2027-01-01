"use client";

/**
 * "Choose a business" — the launch screen for a login that runs more than one.
 *
 * A tester (or a shopkeeper with a supermarket and a bar) must be able to say
 * which one they are opening *before* the workspace appears, because the workspace
 * is not one thing: the nav, the till, the stock screen and the settings all
 * change shape with the trade. Guessing "the most recent" is how a bar owner ends
 * up staring at a supermarket's barcode scanner.
 *
 * Everything is live: the cards are the businesses this login has a role in, read
 * from IndexedDB through the session; each card's badge is that business's own
 * trade (its stored feature config, with the coarse shape as a fallback); each
 * branch line is that business's own default branch. Nothing here is a constant,
 * and the list re-renders when a business is added or renamed.
 */

import * as React from "react";
import { useRouter } from "next/navigation";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowRight, Building2, MapPin, Plus } from "lucide-react";
import { getDb } from "@/lib/db";
import { readFeatureConfig } from "@/lib/db/features";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { categoryName } from "@/lib/features/selection";
import { capabilitiesOfBusiness } from "@/lib/categories/capabilities";
import { BusinessMark } from "@/components/shell/brand-mark";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { markLaunchChoice } from "@/lib/workspace/launch";
import { cn } from "@/lib/utils";
import type { Business } from "@/types/domain";

export function ChooseBusinessScreen() {
  const { t } = useI18n();
  const router = useRouter();
  const { ready, businesses, business, switchBusiness, refresh } = useSession();
  const [busy, setBusy] = React.useState<string | null>(null);

  /**
   * The default branch of every business on the list, read live. One query for
   * the whole list rather than one per card, and it follows a rename or a new
   * branch without a reload.
   */
  const branchByBusiness = useLiveQuery(async () => {
    const rows = await getDb().branches.toArray();
    const map = new Map<string, string>();
    for (const row of rows) {
      if (row.deleted_at) continue;
      const current = map.get(row.business_id);
      if (!current || row.is_default) map.set(row.business_id, row.name);
    }
    return map;
  }, []);

  /** Only tenants this login has a role in — the same rule the session applies. */
  const rows = React.useMemo(
    () => businesses.filter((row) => !row.deleted_at),
    [businesses],
  );

  async function open(tenant: Business) {
    setBusy(tenant.id);
    try {
      if (tenant.id !== business?.id) await switchBusiness(tenant.id);
      else await refresh();
      // The chooser has been answered for this tab, so the shell must not bounce
      // back here on the next route change.
      markLaunchChoice();
      router.replace("/home");
    } finally {
      setBusy(null);
    }
  }

  function addBusiness() {
    try {
      window.sessionStorage.setItem("hax_onboarding", "1");
    } catch {
      /* private mode */
    }
    router.push("/onboarding");
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-4 py-6">
      <header className="mb-4">
        <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
          {t("workspace.kicker")}
        </p>
        <h1 className="mt-0.5 font-display text-[22px] font-bold leading-tight">
          {t("workspace.chooseTitle")}
        </h1>
        <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">
          {t("workspace.chooseHint", { count: rows.length })}
        </p>
      </header>

      <ul className="space-y-2">
        {rows.map((tenant) => {
          const config = readFeatureConfig(tenant);
          const caps = capabilitiesOfBusiness(tenant);
          const active = tenant.id === business?.id;
          const branch = branchByBusiness?.get(tenant.id);
          const kind = caps.hasRestaurantMenu
            ? t("workspace.kindKitchen")
            : caps.hasKitchenPurchases
              ? t("workspace.kindProduce")
              : t("workspace.kindShop");
          return (
            <li key={tenant.id}>
              <button
                type="button"
                onClick={() => void open(tenant)}
                disabled={busy !== null}
                className={cn(
                  "flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left transition-colors",
                  "hover:bg-muted/50 active:bg-muted disabled:opacity-60",
                  active && "border-brand/50 bg-brand-soft/30",
                )}
              >
                <BusinessMark business={tenant} size={44} className="rounded-lg" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[14px] font-bold leading-tight">{tenant.name}</span>
                    {active ? (
                      <Badge variant="success" size="sm">
                        {t("workspace.openNow")}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-1.5">
                    <Badge variant="muted" size="sm">
                      {categoryName(config.categoryId || tenant.category)}
                    </Badge>
                    <span className="text-[10px] font-semibold text-muted-foreground">{kind}</span>
                  </span>
                  <span className="mt-1 flex items-center gap-1 text-[10.5px] text-muted-foreground">
                    <MapPin className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{branch ?? t("workspace.noBranch")}</span>
                  </span>
                </span>
                {busy === tenant.id ? (
                  <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-muted border-t-foreground" />
                ) : (
                  <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
              </button>
            </li>
          );
        })}
      </ul>

      {ready && rows.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-6 text-center text-[12px] text-muted-foreground">
          {t("workspace.none")}
        </p>
      ) : null}

      <div className="mt-4 space-y-2">
        <Button variant="outline" className="w-full gap-1.5" onClick={addBusiness}>
          <Plus className="size-4" />
          {t("workspace.addBusiness")}
        </Button>
        <Button variant="ghost" className="w-full gap-1.5" onClick={() => router.push("/settings")}>
          <Building2 className="size-4" />
          {t("workspace.manage")}
        </Button>
      </div>

      <p className="mt-auto pt-6 text-center text-[10px] leading-snug text-muted-foreground">
        {t("workspace.footer")}
      </p>
    </div>
  );
}
