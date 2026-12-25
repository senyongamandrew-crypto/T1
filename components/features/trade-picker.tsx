"use client";

/**
 * The one category picker in the product.
 *
 * Three screens ask a shopkeeper what their business is — onboarding, the
 * settings card, and step 1 of the two-step setup the two of them share. They
 * used to answer with three different lists (eleven shapes in onboarding, eleven
 * shapes in settings, eleven shapes in the profile form) while the feature
 * registry behind them knew twenty-one trades. This component removes the
 * question from the screens: it renders `TRADE_LIST` from
 * `lib/categories/trades.ts`, which *is* `CATEGORY_PRESETS` from the registry.
 *
 * There is no array in this file, deliberately. Adding a trade is one edit in the
 * registry; every picker in the app picks it up, including this one.
 *
 * Layout follows the rest of the app: 56px rows, the radio on the right where a
 * thumb expects it, a search box only where there is room for one, and the
 * trade's starting switch count under its name — never a number that the feature
 * config would disagree with (`recommendedFeatures.length` is the same list the
 * wizard seeds).
 */
import * as React from "react";
import { Check, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n/provider";
import { filterCategories } from "@/lib/features/selection";

export type TradePickerProps = {
  /** The selected trade id (`retail`, `restaurant`, `carwash_garage`, …). */
  value: string;
  onChange: (tradeId: string) => void;
  /** Show the search box. Off inside a compact settings card. */
  searchable?: boolean;
  disabled?: boolean;
  /** `touch` for a shop counter, `compact` for a form beside other fields. */
  density?: "touch" | "compact";
  className?: string;
};

export function TradePicker({
  value,
  onChange,
  searchable = true,
  disabled = false,
  density = "touch",
  className,
}: TradePickerProps) {
  const { t } = useI18n();
  const [query, setQuery] = React.useState("");
  const matches = React.useMemo(
    () => filterCategories(searchable ? query : ""),
    [query, searchable],
  );

  return (
    <div className={cn("space-y-2", className)}>
      {searchable ? (
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("feat.searchPlaceholder")}
            aria-label={t("feat.searchPlaceholder")}
            inputMode="search"
            autoComplete="off"
            disabled={disabled}
            className="pl-9"
          />
        </div>
      ) : null}

      <div role="radiogroup" aria-label={t("feat.stepOneTitle")} className="space-y-1.5">
        {matches.map((trade) => {
          const selected = trade.id === value;
          return (
            <button
              key={trade.id}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              onClick={() => onChange(trade.id)}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg border-2 text-left transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                density === "touch" ? "min-h-[56px] px-3 py-2" : "min-h-[44px] px-2.5 py-1.5",
                selected
                  ? "border-success/70 bg-success/10"
                  : "border-input bg-card hover:border-foreground/25",
                disabled && "opacity-60",
              )}
            >
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    "block truncate font-bold leading-tight",
                    density === "touch" ? "text-[12.5px]" : "text-[12px]",
                  )}
                >
                  {trade.name}
                </span>
                <span className="mt-0.5 block text-[10.5px] leading-tight text-muted-foreground">
                  {t("feat.countSummary", { recommended: trade.recommendedFeatures.length })}
                </span>
              </span>
              {/* The radio sits on the right, under the thumb, like every other
                  single-choice row in the app. */}
              <span
                aria-hidden
                className={cn(
                  "flex size-5 shrink-0 items-center justify-center rounded-full border-2",
                  selected
                    ? "border-success bg-success text-success-foreground"
                    : "border-muted-foreground/40",
                )}
              >
                {selected ? <Check className="size-3" strokeWidth={3} /> : null}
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
    </div>
  );
}
