"use client";

/**
 * The module switches — what this shop's panels are built from.
 *
 * This card used to *also* offer the business category, as a grid of the eleven
 * module shapes. That was a second, older list of "what kind of shop are you?"
 * next to the twenty-one-trade picker, and the two disagreed. The trade now has
 * exactly one owner ("Business category & features", above); this card reads the
 * shape that trade runs on and does the one job left to it:
 *
 *   · switch modules on or off — except the ones the shape cannot live without,
 *     which are shown locked rather than hidden, so the list still explains
 *     itself.
 *
 * The write goes through `setBusinessShape`, which re-derives the presets and
 * audits the change offline. Nothing here talks to the network.
 */
import * as React from "react";
import { Lock, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { moduleChoices, profileOf, resolveModules } from "@/lib/categories/registry";
import { MODULES } from "@/lib/categories/modules";
import type { UserRoleRecord } from "@/types/domain";
import { PlatformLockedError } from "@/lib/platform/state";
import { setBusinessShape } from "@/lib/db/settings";
import { readFeatureConfig } from "@/lib/db/features";
import { tradeName } from "@/lib/categories/trades";
import type { TranslationKey } from "@/lib/i18n";

export function BusinessShapeCard() {
  const { t } = useI18n();
  const { business, staff, can, refresh } = useSession();
  const canManage = can("settings.manage");

  const [addons, setAddons] = React.useState<string[]>((business?.settings.addons as string[]) ?? []);
  const [saving, setSaving] = React.useState(false);

  // The session can land after first paint (and the trade can change elsewhere —
  // another phone, a restore), so keep the form in step with it.
  React.useEffect(() => {
    if (!business) return;
    setAddons((business.settings.addons as string[]) ?? []);
  }, [business?.id, business?.category, business?.settings.addons]);

  /** The trade the owner picked, and the shape its panels run on. */
  const tradeId = readFeatureConfig(business).categoryId;
  const shape = business?.category ?? "retail";
  const profile = profileOf(shape);
  const choices = moduleChoices(shape, { addons });
  const activeModules = resolveModules(shape, { addons });
  const dirty =
    [...addons].sort().join(",") !== [...((business?.settings.addons as string[]) ?? [])].sort().join(",");

  function toggle(id: string, on: boolean) {
    setAddons((current) => (on ? [...new Set([...current, id])] : current.filter((x) => x !== id)));
  }

  async function save() {
    if (!business || !staff) return;
    setSaving(true);
    try {
      await setBusinessShape({
        business,
        actor: staff as UserRoleRecord,
        addons,
      });
      await refresh();
      toast.success(t("settings.shapeSaved"), {
        description: `${tradeName(tradeId)} · ${activeModules.length + (activeModules.length === 1 ? " " + t("settings.moduleOne") : " " + t("settings.moduleMany"))}`,
      });
    } catch (err) {
      const key =
        err instanceof PlatformLockedError
          ? err.code === "maintenance"
            ? "platform.toastMaintenance"
            : "platform.toastLocked"
          : "settings.shapeError";
      toast.error(t(key as TranslationKey), { description: err instanceof Error && !(err instanceof PlatformLockedError) ? err.message : undefined });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <SlidersHorizontal className="size-4 text-muted-foreground" />
          {t("settings.shape")}
        </h2>
        {canManage ? (
          <Button size="sm" variant={dirty ? "default" : "ghost"} disabled={!dirty || saving} onClick={save}>
            {saving ? t("common.saving") : dirty ? t("settings.shapeSave") : t("settings.shapeSavedTag")}
          </Button>
        ) : (
          <span className="text-[10px] font-semibold text-muted-foreground">{t("settings.ownerOnly")}</span>
        )}
      </header>

      <div className="space-y-3 p-3.5">
        <p className="text-[11.5px] leading-snug text-muted-foreground">{t("settings.shapeHint")}</p>

        {/* The trade is chosen above; this card only shows the shape it runs on. */}
        <div className="flex items-center gap-2.5 rounded-lg border bg-muted/40 p-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-lg">
            {profile.emoji}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-bold">{tradeName(tradeId)}</div>
            <div className="text-[10.5px] leading-snug text-muted-foreground">{t(profile.blurbKey)}</div>
          </div>
        </div>

        <div>
          <div className="hax-eyebrow mb-1.5">{t("settings.modules")}</div>
          <ul className="divide-y rounded-lg border">
            {choices.map(({ id, on, essential }) => (
              <li key={id} className="flex items-start gap-2.5 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[12px] font-semibold">{t(MODULES[id].labelKey)}</span>
                    {essential ? (
                      <Badge variant="default" className="gap-0.5">
                        <Lock className="size-2.5" /> {t("settings.moduleEssential")}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-[10.5px] leading-snug text-muted-foreground">{t(MODULES[id].hintKey)}</p>
                </div>
                <Switch
                  checked={on}
                  disabled={!canManage || essential}
                  onCheckedChange={(next) => toggle(id, next)}
                  aria-label={t(MODULES[id].labelKey)}
                />
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-[10.5px] leading-snug text-muted-foreground">{t("settings.modulesHint")}</p>
        </div>

      </div>
    </section>
  );
}
