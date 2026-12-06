"use client";

import { Languages } from "lucide-react";
import { toast } from "sonner";
import { LOCALES, type Locale } from "@/lib/i18n";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";

/**
 * Compact segmented switch. Two languages only, so a toggle beats a menu:
 * one tap instead of two, which matters at a busy counter.
 */
export function LanguageSwitcher({
  className,
  compact = false,
}: {
  className?: string;
  /** Single-tap toggle (mobile masthead). The segmented control is desktop. */
  compact?: boolean;
}) {
  const { locale, setLocale, t } = useI18n();

  const change = (next: Locale) => {
    if (next === locale) return;
    setLocale(next);
    const label = LOCALES.find((l) => l.code === next)?.nativeLabel ?? next;
    toast.success(t("lang.switched", { lang: label }));
  };

  if (compact) {
    const next: Locale = locale === "en" ? "lg" : "en";
    const current = LOCALES.find((l) => l.code === locale);
    return (
      <button
        type="button"
        onClick={() => change(next)}
        aria-label={`${t("lang.label")}: ${current?.nativeLabel} → ${LOCALES.find((l) => l.code === next)?.nativeLabel}`}
        className={cn(
          "inline-flex h-10 items-center gap-1 rounded-lg border bg-card px-2 text-[11px] font-bold uppercase tracking-wide text-foreground transition-colors hover:bg-muted",
          className,
        )}
      >
        <Languages className="size-3.5 text-muted-foreground" aria-hidden />
        {current?.short}
      </button>
    );
  }

  return (
    <div
      className={cn(
        "inline-flex h-10 items-center gap-0.5 rounded-lg border bg-card p-0.5",
        className,
      )}
      role="group"
      aria-label={t("lang.label")}
    >
      <Languages className="ml-1.5 size-3.5 text-muted-foreground" aria-hidden />
      {LOCALES.map((l) => (
        <button
          key={l.code}
          type="button"
          onClick={() => change(l.code)}
          aria-pressed={locale === l.code}
          title={l.nativeLabel}
          className={cn(
            "h-8 rounded-[6px] px-2 text-[11px] font-bold uppercase tracking-wide transition-colors",
            locale === l.code
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {l.short}
        </button>
      ))}
    </div>
  );
}
