"use client";

/**
 * "What kind of shop is this?" — the one screen that changes the whole app.
 *
 * A category is not a label: it decides which modules the counter shows, which
 * fields the product form asks for, and whether there is a bench at all. So this
 * card does the two things a shopkeeper needs and nothing else:
 *
 *   1. pick the shape (eleven now, not seven);
 *   2. switch modules on or off — except the ones the shape cannot live without,
 *      which are shown locked rather than hidden, so the list still explains
 *      itself.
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
import { cn } from "@/lib/utils";
import { CATEGORY_LIST, moduleChoices, profileOf, resolveModules } from "@/lib/categories/registry";
import { MODULES } from "@/lib/categories/modules";
import { BUSINESS_CATEGORIES, type BusinessCategory, type UserRoleRecord } from "@/types/domain";
import { PlatformLockedError } from "@/lib/platform/state";
import { setBusinessShape } from "@/lib/db/settings";
import type { TranslationKey } from "@/lib/i18n";

export function BusinessShapeCard() {
  const { t } = useI18n();
  const { business, staff, can, refresh } = useSession();
  const canManage = can("settings.manage");

  const [category, setCategory] = React.useState<BusinessCategory>(business?.category ?? "retail");
  const [addons, setAddons] = React.useState<string[]>((business?.settings.addons as string[]) ?? []);
  const [saving, setSaving] = React.useState(false);

  // The session can land after first paint (and the category can change
  // elsewhere — another phone, a restore), so keep the form in step with it.
  React.useEffect(() => {
    if (!business) return;
    setCategory(business.category);
    setAddons((business.settings.addons as string[]) ?? []);
  }, [business?.id, business?.category, business?.settings.addons]);

  const profile = profileOf(category);
  const choices = moduleChoices(category, { addons });
  const activeModules = resolveModules(category, { addons });
  const dirty =
    category !== (business?.category ?? "retail") ||
    [...addons].sort().join(",") !== [...((business?.settings.addons as string[]) ?? [])].sort().join(",");

  function pick(next: BusinessCategory) {
    setCategory(next);
    // Carry across only the add-ons the new shape understands; the rest would be
    // silently dropped anyway, and leaving them ticked would lie about the shop.
    setAddons((current) => {
      const allowed = new Set([...profileOf(next).addons]);
      return current.filter((id) => allowed.has(id as never));
    });
  }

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
        category,
        addons,
      });
      await refresh();
      toast.success(t("settings.shapeSaved"), {
        description: `${t(profile.labelKey)} · ${activeModules.length + (activeModules.length === 1 ? " " + t("settings.moduleOne") : " " + t("settings.moduleMany"))}`,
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

        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {CATEGORY_LIST.map((c) => {
            const active = c.code === category;
            return (
              <button
                key={c.code}
                type="button"
                disabled={!canManage}
                onClick={() => pick(c.code)}
                aria-pressed={active}
                className={cn(
                  "flex min-h-[58px] flex-col items-start gap-0.5 rounded-lg border-2 p-2 text-left transition-colors",
                  active ? "border-foreground bg-muted/60" : "border-input bg-card hover:border-foreground/25",
                  !canManage && "opacity-70",
                )}
              >
                <span className="text-[15px] leading-none">{c.emoji}</span>
                <span className="text-[10.5px] font-bold leading-tight">{t(c.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <p className="rounded-md bg-muted/50 px-2.5 py-1.5 text-[11px] leading-snug text-muted-foreground">
          {t(profile.blurbKey)}
        </p>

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

        {BUSINESS_CATEGORIES.includes(category) ? null : <p>{t("settings.shapeError")}</p>}
      </div>
    </section>
  );
}
