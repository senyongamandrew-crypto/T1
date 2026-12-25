"use client";

/**
 * "Business category & features" — the settings half of the two-step picker.
 *
 * The card shows what the shop runs today, and opens the picker when the owner
 * wants to change it. Confirming writes two things, in order and only when they
 * differ:
 *
 *   1. **the legacy module shape** (`Business.category`, 11 values) so the
 *      existing counters, benches and reports keep their panels — the ten trades
 *      the module system predates borrow the nearest shape they behave like,
 *      through the one table in `lib/categories/trades.ts`;
 *   2. **the feature switchboard** (21 trades, 15 features), which is what every
 *      `useFeature()` in the app reads.
 *
 * Nothing else moves: no product, batch, ticket or sale is touched by a category
 * change or by switching a feature off.
 */
import * as React from "react";
import { Lock, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CategoryFeatureSetup, type FeatureSetupResult } from "@/components/features/category-feature-setup";
import { useFeatureConfig } from "@/lib/hooks/use-features";
import { saveFeatureSelection } from "@/lib/db/features";
import { setBusinessShape } from "@/lib/db/settings";
import { profileOf } from "@/lib/categories/registry";
import { shapeBehind } from "@/lib/categories/trades";
import { PlatformLockedError } from "@/lib/platform/state";
import { activeCount, categoryName, isLocked } from "@/lib/features/selection";
import type { BusinessCategory, UserRoleRecord } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";

export function CategoryFeaturesCard() {
  const { t } = useI18n();
  const { business, staff, can, refresh } = useSession();
  const config = useFeatureConfig();
  const canManage = can("settings.manage");
  const [editing, setEditing] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  const active = activeCount(config.enabledFeatures, config.entitledFeatures);
  const locked = config.enabledFeatures.filter((key) =>
    isLocked(key, config.entitledFeatures),
  ).length;

  async function save(result: FeatureSetupResult) {
    if (!business) return;
    setSaving(true);
    try {
      let shaped = business;
      const legacy = shapeBehind(result.categoryId);
      if (legacy && legacy !== business.category) {
        // Carry only the add-ons the new shape understands, exactly as the
        // module card does; essentials are re-derived inside setBusinessShape.
        const profile = profileOf(legacy);
        const addons = ((business.settings.addons as string[]) ?? []).filter((id) =>
          profile.addons.includes(id as never),
        );
        shaped = await setBusinessShape({
          business,
          actor: staff as UserRoleRecord,
          category: legacy,
          addons,
        });
      }

      await saveFeatureSelection({
        business: shaped,
        categoryId: result.categoryId,
        enabledFeatures: result.enabledFeatures,
        actor: staff,
      });
      await refresh();
      setEditing(false);
      toast.success(t("feat.saved"), {
        description: t("feat.summary", {
          category: categoryName(result.categoryId),
          count: activeCount(result.enabledFeatures, config.entitledFeatures),
        }),
      });
    } catch (err) {
      const key: TranslationKey =
        err instanceof PlatformLockedError
          ? err.code === "maintenance"
            ? "platform.toastMaintenance"
            : "platform.toastLocked"
          : "feat.saveError";
      toast.error(t(key), {
        description:
          err instanceof Error && !(err instanceof PlatformLockedError) ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="hax-card">
      <header className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <SlidersHorizontal className="size-4 text-muted-foreground" />
          {t("feat.title")}
        </h2>
        {canManage ? (
          editing ? (
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
              {t("common.cancel")}
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
              {t("feat.change")}
            </Button>
          )
        ) : (
          <span className="text-[10px] font-semibold text-muted-foreground">
            {t("settings.ownerOnly")}
          </span>
        )}
      </header>

      {editing && canManage ? (
        <CategoryFeatureSetup
          initialCategoryId={config.categoryId}
          initialEnabledFeatures={config.enabledFeatures}
          entitledFeatures={config.entitledFeatures}
          onConfirm={save}
        />
      ) : (
        <div className="space-y-2 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-[13px] font-bold leading-tight">
              {t("feat.summary", {
                category: categoryName(config.categoryId),
                count: active,
              })}
            </p>
            <Badge variant="success" size="sm" className="tabular">
              {t(active === 1 ? "feat.activeOne" : "feat.activeMany", { count: active })}
            </Badge>
          </div>

          {locked > 0 ? (
            <p className="flex items-start gap-1.5 rounded-md bg-warning/10 px-2.5 py-2 text-[10.5px] leading-snug text-warning">
              <Lock className="mt-0.5 size-3 shrink-0" />
              <span>{t("feat.lockedSummary", { count: locked })}</span>
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
