"use client";

/**
 * The two-step set-up: choose the trade, then choose the switches.
 *
 * One component, two homes. Onboarding drops it in after the shop's name and
 * phone number, starting at step 2 because the trade was already picked; Settings
 * ("Business category & features") opens it from step 1 so the trade can change.
 * The host decides what "confirm" means — advance a wizard, or write the row —
 * and this file never touches storage.
 *
 * Rules it enforces so the screens cannot drift apart:
 *
 *   · a category's `recommendedFeatures` are pre-ticked, and every one can still
 *     be unticked by the owner;
 *   · `optionalFeatures` are offered off, for the hybrid shop;
 *   · a feature outside the plan's `entitledFeatures` renders locked — disabled,
 *     badged, explained once at the bottom — never hidden and never writable;
 *   · the count in the bar is what `isFeatureEnabled()` will answer, not the
 *     number of ticks on screen.
 *
 * Touch first: 48px inputs, 56px rows, a bar that stays under the thumb.
 */
import * as React from "react";
import { ArrowLeft, ArrowRight, Check, Loader2, Lock, Search, Sparkles } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  CATEGORY_PRESETS,
  type CategoryPreset,
  type FeatureDefinition,
  type FeatureKey,
} from "@/lib/features/registry";
import {
  activeCount,
  categoryName,
  filterCategories,
  isLocked,
  sectionFor,
  startingSelection,
  toggleInList,
} from "@/lib/features/selection";

export type FeatureSetupResult = {
  categoryId: string;
  enabledFeatures: FeatureKey[];
};

export type CategoryFeatureSetupProps = {
  /** The trade the form opens on. Defaults to the first preset (retail). */
  initialCategoryId?: string;
  /** Switches already on. Omitted means "start from the trade's recommendations". */
  initialEnabledFeatures?: FeatureKey[];
  /** The plan's allow-list. Omitted means nothing is locked. */
  entitledFeatures?: FeatureKey[];
  /** Onboarding already picked the trade, so it opens on the switches. */
  startAtStep?: 1 | 2;
  /** Step 1's Back. Omitted in Settings, where step 1 is the first screen. */
  onBack?: () => void;
  /** Replaces "Confirm & Save" — the wizard advances with "Next". */
  confirmLabel?: string;
  onConfirm: (result: FeatureSetupResult) => void | Promise<void>;
  className?: string;
};

export function CategoryFeatureSetup({
  initialCategoryId = CATEGORY_PRESETS[0].id,
  initialEnabledFeatures,
  entitledFeatures,
  startAtStep = 1,
  onBack,
  confirmLabel,
  onConfirm,
  className,
}: CategoryFeatureSetupProps) {
  const { t } = useI18n();

  const [step, setStep] = React.useState<1 | 2>(startAtStep);
  const [categoryId, setCategoryId] = React.useState(initialCategoryId);
  const [enabled, setEnabled] = React.useState<FeatureKey[]>(
    initialEnabledFeatures ?? startingSelection(initialCategoryId),
  );
  /**
   * The trade whose recommendations are already in `enabled`. Walking back to
   * step 1 and pressing Next again keeps the owner's unticks; picking a
   * *different* trade re-seeds, because the old trade's list no longer applies.
   */
  const [seededFor, setSeededFor] = React.useState(
    initialEnabledFeatures ? initialCategoryId : "",
  );
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const matches = React.useMemo(() => filterCategories(query), [query]);
  const sections = React.useMemo(() => sectionFor(categoryId, enabled), [categoryId, enabled]);
  const active = activeCount(enabled, entitledFeatures);
  const lockedCount = enabled.filter((key) => isLocked(key, entitledFeatures)).length;
  const anyLocked =
    sections.recommended.some((feature) => isLocked(feature.key, entitledFeatures)) ||
    sections.optional.some((feature) => isLocked(feature.key, entitledFeatures));

  function choosePreset(preset: CategoryPreset) {
    setCategoryId(preset.id);
  }

  function next() {
    if (categoryId !== seededFor) {
      setEnabled(startingSelection(categoryId));
      setSeededFor(categoryId);
    }
    setStep(2);
  }

  function back() {
    // A host that starts us on step 2 (onboarding, where the trade was already
    // picked) means its own previous screen by "Back" — never our step 1, which
    // would let the two category pickers disagree.
    if (step === 2 && startAtStep !== 2) {
      setStep(1);
      return;
    }
    onBack?.();
  }

  function toggle(key: FeatureKey) {
    if (isLocked(key, entitledFeatures)) return;
    setEnabled((current) => toggleInList(current, key));
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm({ categoryId, enabledFeatures: enabled });
    } finally {
      setBusy(false);
    }
  }

  const showBack = step === 2 || Boolean(onBack);

  return (
    <div className={cn("flex flex-col", className)}>
      <div className="space-y-3 p-3.5">
        {/* stepper ------------------------------------------------------- */}
        <div className="flex items-center justify-between gap-2">
          <span className="hax-eyebrow">{t("feat.stepLabel", { n: step })}</span>
          <div className="flex items-center gap-1" aria-hidden>
            <span className={cn("h-1 w-7 rounded-full", step >= 1 ? "bg-success" : "bg-muted")} />
            <span className={cn("h-1 w-7 rounded-full", step >= 2 ? "bg-success" : "bg-muted")} />
          </div>
        </div>

        {step === 1 ? (
          <section className="space-y-3">
            <div>
              <h3 className="font-display text-[17px] font-bold leading-tight tracking-tight">
                {t("feat.stepOneTitle")}
              </h3>
              <p className="mt-1 text-[12px] leading-snug text-muted-foreground">
                {t("feat.stepOneDesc")}
              </p>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("feat.searchPlaceholder")}
                aria-label={t("feat.searchPlaceholder")}
                inputMode="search"
                autoComplete="off"
                className="pl-9"
              />
            </div>

            <div role="radiogroup" aria-label={t("feat.stepOneTitle")} className="space-y-1.5">
              {matches.map((preset) => {
                const selected = preset.id === categoryId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => choosePreset(preset)}
                    className={cn(
                      "flex min-h-[56px] w-full items-center gap-3 rounded-lg border-2 px-3 py-2 text-left transition-colors",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      selected
                        ? "border-success/70 bg-success/10"
                        : "border-input bg-card hover:border-foreground/25",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-5 shrink-0 items-center justify-center rounded-full border-2",
                        selected ? "border-success bg-success text-success-foreground" : "border-muted-foreground/40",
                      )}
                    >
                      {selected ? <Check className="size-3" strokeWidth={3} /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-bold leading-tight">
                        {preset.name}
                      </span>
                      <span className="mt-0.5 block text-[10.5px] leading-tight text-muted-foreground">
                        {t("feat.countSummary", { recommended: preset.recommendedFeatures.length })}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            {matches.length === 0 ? (
              <p className="rounded-md bg-muted/50 px-2.5 py-2 text-[11.5px] text-muted-foreground">
                {t("common.noResults")}
              </p>
            ) : null}
          </section>
        ) : (
          <section className="space-y-4">
            <div>
              <h3 className="font-display text-[17px] font-bold leading-tight tracking-tight">
                {t("feat.stepTwoTitle")}
              </h3>
              <p className="mt-1 text-[12px] leading-snug text-muted-foreground">
                {t("feat.stepTwoDesc")}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <Sparkles className="size-3.5 text-success" />
                <h4 className="text-[12px] font-bold">
                  {t("feat.recommendedFor", { category: categoryName(categoryId) })}
                </h4>
                <Badge variant="success" size="sm" className="ml-auto">
                  {sections.recommended.length}
                </Badge>
              </div>
              <p className="text-[10.5px] leading-snug text-muted-foreground">
                {t("feat.recommendedHint")}
              </p>
              <ul className="hax-list overflow-hidden rounded-lg border bg-card">
                {sections.recommended.map((feature) => (
                  <FeatureRow
                    key={feature.key}
                    feature={feature}
                    on={enabled.includes(feature.key)}
                    locked={isLocked(feature.key, entitledFeatures)}
                    disabled={busy}
                    onToggle={toggle}
                  />
                ))}
              </ul>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-warning" aria-hidden />
                <h4 className="text-[12px] font-bold">{t("feat.optionalTitle")}</h4>
                <Badge variant="warning" size="sm" className="ml-auto">
                  {sections.optional.length}
                </Badge>
              </div>
              <p className="text-[10.5px] leading-snug text-muted-foreground">
                {t("feat.optionalHint")}
              </p>
              <ul className="hax-list overflow-hidden rounded-lg border bg-card">
                {sections.optional.map((feature) => (
                  <FeatureRow
                    key={feature.key}
                    feature={feature}
                    on={enabled.includes(feature.key)}
                    locked={isLocked(feature.key, entitledFeatures)}
                    disabled={busy}
                    onToggle={toggle}
                  />
                ))}
              </ul>
            </div>

            {anyLocked ? (
              <p className="flex items-start gap-1.5 rounded-md bg-warning/10 px-2.5 py-2 text-[10.5px] leading-snug text-warning">
                <Lock className="mt-0.5 size-3 shrink-0" />
                <span>{t("feat.lockedHint")}</span>
              </p>
            ) : null}

            {enabled.length === 0 ? (
              <p className="rounded-md bg-muted/50 px-2.5 py-2 text-[11px] leading-snug text-muted-foreground">
                {t("feat.emptySelection")}
              </p>
            ) : null}
          </section>
        )}
      </div>

      {/* the bar that stays under the thumb --------------------------------- */}
      <div className="sticky bottom-0 z-10 border-t bg-card px-3.5 py-3 pb-safe">
        {step === 2 ? (
          <p className="mb-2 flex flex-wrap items-center gap-x-1.5 text-[11px] leading-snug text-muted-foreground">
            <span className="font-bold text-foreground">
              {t(active === 1 ? "feat.activeOne" : "feat.activeMany", { count: active })}
            </span>
            <span aria-hidden>·</span>
            <span>{t("feat.editableAnytime")}</span>
            {lockedCount > 0 ? (
              <>
                <span aria-hidden>·</span>
                <span className="text-warning">{t("feat.lockedSummary", { count: lockedCount })}</span>
              </>
            ) : null}
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          {showBack ? (
            <Button type="button" variant="outline" onClick={back} disabled={busy}>
              <ArrowLeft /> {t("feat.back")}
            </Button>
          ) : null}
          {step === 1 ? (
            <Button type="button" className="flex-1" onClick={next} disabled={busy}>
              {t("feat.next")} <ArrowRight />
            </Button>
          ) : (
            <Button type="button" className="flex-1" variant="brand" onClick={confirm} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Check />}
              {busy ? t("common.saving") : (confirmLabel ?? t("feat.confirmSave"))}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** One switch row: label, one line of plain English, the toggle. */
function FeatureRow({
  feature,
  on,
  locked,
  disabled,
  onToggle,
}: {
  feature: FeatureDefinition;
  on: boolean;
  locked: boolean;
  disabled: boolean;
  onToggle: (key: FeatureKey) => void;
}) {
  const { t } = useI18n();
  return (
    <li
      className={cn(
        "flex min-h-[56px] items-start gap-3 p-3",
        locked && "bg-muted/30",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "text-[12.5px] font-bold leading-tight",
              locked && "text-muted-foreground",
            )}
          >
            {feature.label}
          </span>
          {locked ? (
            <Badge variant="warning" size="sm">
              <Lock className="size-2.5" />
              {t("feat.locked")}
            </Badge>
          ) : null}
        </div>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{feature.description}</p>
      </div>
      <Switch
        checked={on}
        disabled={locked || disabled}
        onCheckedChange={() => onToggle(feature.key)}
        aria-label={feature.label}
        className="mt-0.5 data-[state=checked]:bg-success"
      />
    </li>
  );
}
