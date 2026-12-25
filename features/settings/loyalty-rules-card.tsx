"use client";

/**
 * Settings → Loyalty rules.
 *
 * The whole programme is five numbers and two exclusions, so the card is a form,
 * not a wizard: what a customer must spend to earn a point, what a point is
 * worth, the least they may redeem, when points die, and what earns nothing.
 *
 * The worked example under the fields is not decoration — it is the only way an
 * owner can see that "1 point per 1,000" and "1 point = 50" means a 10,000
 * purchase is worth 500 shillings, before they print it on a poster.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { platformErrorText } from "@/lib/platform/messages";
import {
  LoyaltyError,
  defaultLoyaltyConfig,
  saveLoyaltyConfig,
  type LoyaltyConfigDraft,
} from "@/lib/db/loyalty";
import { pointsForSpend, valueOfPoints } from "@/lib/loyalty/points";
import type { Category } from "@/types/domain";
import { useLoyaltyConfig } from "@/features/loyalty/use-loyalty";

export function LoyaltyRulesCard() {
  const { t } = useI18n();
  const { business, branch, staff, role, can } = useSession();
  const on = useFeature("loyalty_points");
  const config = useLoyaltyConfig(on ? branch?.id : undefined);
  const canManage = can("settings.manage");

  const categories = useLiveQuery(
    async (): Promise<Category[]> =>
      business?.id
        ? (await getDb().categories.where("business_id").equals(business.id).toArray())
            .filter((row) => row.deleted_at === null)
            .sort((a, b) => a.sort_order - b.sort_order)
        : [],
    [business?.id],
  );

  const [draft, setDraft] = React.useState<LoyaltyConfigDraft>(() => defaultLoyaltyConfig());
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!config) return;
    setDraft({
      earn_rate_ugx: config.earn_rate_ugx,
      redeem_value_ugx: config.redeem_value_ugx,
      min_redeem_points: config.min_redeem_points,
      expiry_days: config.expiry_days,
      excluded_category_ids: [...config.excluded_category_ids],
      exclude_wholesale_sales: config.exclude_wholesale_sales,
      is_active: config.is_active,
    });
  }, [config]);

  if (!on) return null;
  if (config === undefined) return <Skeleton className="h-40 rounded-lg" />;

  const setNumber = (key: keyof LoyaltyConfigDraft, value: string) =>
    setDraft((current) => ({ ...current, [key]: Number(value.replace(/[^\d]/g, "")) || 0 }));

  const toggleCategory = (id: string) =>
    setDraft((current) => ({
      ...current,
      excluded_category_ids: current.excluded_category_ids.includes(id)
        ? current.excluded_category_ids.filter((value) => value !== id)
        : [...current.excluded_category_ids, id],
    }));

  const exampleSpend = 10_000;
  const examplePoints = pointsForSpend(exampleSpend, { earn_rate_ugx: Math.max(1, draft.earn_rate_ugx) });
  const exampleWorth = valueOfPoints(examplePoints, { redeem_value_ugx: Math.max(1, draft.redeem_value_ugx) });

  async function save() {
    if (!business || !branch || !staff) return;
    setBusy(true);
    try {
      await saveLoyaltyConfig({
        ctx: {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role: role ?? staff.role,
        },
        draft,
      });
      toast.success(t("loyalty.saved"), {
        description: `${draft.earn_rate_ugx} UGX = 1 ${t("loyalty.pts")} · 1 ${t("loyalty.pts")} = ${ugx(draft.redeem_value_ugx)}`,
      });
    } catch (error) {
      toast.error(
        error instanceof LoyaltyError ? error.message : platformErrorText(error, t) || t("common.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <Sparkles className="size-4 text-muted-foreground" />
          {t("loyalty.rulesTitle")}
        </h2>
        <span className="text-[10px] font-semibold text-muted-foreground">
          {draft.is_active ? t("loyalty.running") : t("loyalty.paused")}
        </span>
      </header>

      <div className="space-y-3 p-3.5">
        <div className="grid grid-cols-2 gap-2">
          <label>
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("loyalty.earnRate")}
            </span>
            <Input
              value={draft.earn_rate_ugx ? String(draft.earn_rate_ugx) : ""}
              onChange={(event) => setNumber("earn_rate_ugx", event.target.value)}
              inputMode="numeric"
              disabled={!canManage}
              className="tap h-10 tabular"
            />
            <span className="mt-0.5 block text-[9.5px] text-muted-foreground">{t("loyalty.earnRateHint")}</span>
          </label>
          <label>
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("loyalty.redeemValue")}
            </span>
            <Input
              value={draft.redeem_value_ugx ? String(draft.redeem_value_ugx) : ""}
              onChange={(event) => setNumber("redeem_value_ugx", event.target.value)}
              inputMode="numeric"
              disabled={!canManage}
              className="tap h-10 tabular"
            />
            <span className="mt-0.5 block text-[9.5px] text-muted-foreground">{t("loyalty.redeemValueHint")}</span>
          </label>
          <label>
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("loyalty.minPoints")}
            </span>
            <Input
              value={draft.min_redeem_points ? String(draft.min_redeem_points) : ""}
              onChange={(event) => setNumber("min_redeem_points", event.target.value)}
              inputMode="numeric"
              disabled={!canManage}
              className="tap h-10 tabular"
            />
          </label>
          <label>
            <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("loyalty.expiry")}
            </span>
            <Input
              value={draft.expiry_days === null ? "" : String(draft.expiry_days)}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  expiry_days: event.target.value ? Number(event.target.value.replace(/[^\d]/g, "")) || null : null,
                }))
              }
              inputMode="numeric"
              placeholder={t("loyalty.expiryNever")}
              disabled={!canManage}
              className="tap h-10 tabular"
            />
          </label>
        </div>

        <p className="rounded-lg bg-muted px-2 py-1.5 text-[10.5px] leading-snug text-foreground/80 tabular">
          {t("loyalty.example", { spend: ugx(exampleSpend), points: examplePoints, worth: ugx(exampleWorth) })}
        </p>

        <div>
          <span className="mb-1 block text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("loyalty.excluded")}
          </span>
          {(categories ?? []).length === 0 ? (
            <p className="text-[10.5px] text-muted-foreground">{t("loyalty.noCategories")}</p>
          ) : (
            <div className="flex flex-wrap gap-1">
              {(categories ?? []).map((category) => {
                const off = draft.excluded_category_ids.includes(category.id);
                return (
                  <button
                    key={category.id}
                    type="button"
                    disabled={!canManage}
                    onClick={() => toggleCategory(category.id)}
                    aria-pressed={off}
                    className={cn(
                      "h-7 rounded-md border px-2 text-[10.5px] font-semibold",
                      off
                        ? "border-destructive/40 bg-destructive/10 text-destructive"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {category.emoji ? `${category.emoji} ` : ""}
                    {category.name}
                  </button>
                );
              })}
            </div>
          )}
          <p className="mt-1 text-[9.5px] text-muted-foreground">{t("loyalty.excludedHint")}</p>
        </div>

        <label className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5">
          <span className="text-[11px] font-semibold">{t("loyalty.excludeWholesale")}</span>
          <input
            type="checkbox"
            checked={draft.exclude_wholesale_sales}
            disabled={!canManage}
            onChange={(event) => setDraft((current) => ({ ...current, exclude_wholesale_sales: event.target.checked }))}
            className="size-4"
          />
        </label>

        <label className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1.5">
          <span className="text-[11px] font-semibold">{t("loyalty.active")}</span>
          <input
            type="checkbox"
            checked={draft.is_active}
            disabled={!canManage}
            onChange={(event) => setDraft((current) => ({ ...current, is_active: event.target.checked }))}
            className="size-4"
          />
        </label>

        {canManage ? (
          <Button onClick={() => void save()} disabled={busy} className="w-full">
            {t("common.save")}
          </Button>
        ) : (
          <p className="text-[10px] text-muted-foreground">{t("settings.ownerOnly")}</p>
        )}
      </div>
    </section>
  );
}
