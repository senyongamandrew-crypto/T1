"use client";

/**
 * The language picker.
 *
 * Ten languages do not fit behind a toggle, and a dropdown of endonyms is
 * useless to someone who cannot read their own language yet. So: a searchable
 * list grouped by region, every row carrying the name speakers use, the English
 * name, the family, and how much of the interface that pack actually covers.
 *
 * The coverage badge is deliberate. A shopkeeper choosing Acholi deserves to
 * know that 23 phrases are translated and the rest will read in English, rather
 * than discovering it halfway through a receipt.
 *
 * A half-translated pack can therefore never be adopted silently. Tapping one
 * opens a confirmation that states the exact numbers, because the rule this
 * product promised is simple: the language you see in the picker is the
 * language every panel is in. If a pack cannot keep that promise, the user has
 * to say "yes, I know" before anything changes.
 */

import * as React from "react";
import { Check, ChevronDown, Languages, Search } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { REFERENCE_KEYS } from "@/lib/i18n/dictionaries";
import { LANGUAGES, REGION_LABEL_KEY, type Language, type Region } from "@/locales/languages";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const REGION_ORDER: Region[] = [
  "national",
  "central",
  "eastern",
  "western",
  "northern",
  "west_nile",
  "karamoja",
];

export function LanguagePicker({
  compact = false,
  className,
}: {
  /** Masthead button: just the code. The full picker shows the native name. */
  compact?: boolean;
  className?: string;
}) {
  const { locale, language, setLocale, t } = useI18n();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  /** A draft pack the user tapped: confirmed before it is adopted. */
  const [pending, setPending] = React.useState<Language | null>(null);

  async function adopt(next: Language) {
    setOpen(false);
    setPending(null);
    setQuery("");
    if (next.code === locale) return;
    try {
      await setLocale(next.code);
      toast.success(t("lang.switched", { lang: next.native }), {
        description:
          next.status === "complete"
            ? undefined
            : t("lang.coverage", { pct: coveragePercent(next) }),
      });
    } catch {
      // The pack could not be loaded (offline, never opened before): the app
      // stayed on the current language, and we say so instead of pretending.
      toast.error(t("lang.loadFailed", { lang: next.native, current: language.native }));
    }
  }

  function pick(next: Language) {
    if (next.code === locale) {
      setOpen(false);
      return;
    }
    // Complete packs switch immediately; drafts ask first.
    if (next.status !== "complete") {
      setPending(next);
      return;
    }
    void adopt(next);
  }

  React.useEffect(() => {
    if (!open) setPending(null);
  }, [open]);

  const matches = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return LANGUAGES;
    return LANGUAGES.filter(
      (l) =>
        l.native.toLowerCase().includes(q) ||
        l.english.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q) ||
        l.family.toLowerCase().includes(q) ||
        t(REGION_LABEL_KEY[l.region]).toLowerCase().includes(q) ||
        l.region.replace("_", " ").includes(q),
    );
  }, [query, t]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`${t("lang.pick")}: ${language.native}`}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-lg border bg-card font-bold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            compact ? "h-10 px-2 text-[11px] uppercase tracking-wide" : "h-10 px-2.5 text-[12px]",
            className,
          )}
        >
          <Languages className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="max-w-[8.5rem] truncate">{compact ? language.short : language.native}</span>
          {language.status !== "complete" && (
            <span className="tabular text-[9.5px] font-semibold text-muted-foreground">
              {coveragePercent(language)}%
            </span>
          )}
          {!compact && <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden />}
        </button>
      </DialogTrigger>

      <DialogContent className="max-w-md gap-3 p-0">
        <DialogHeader className="border-b px-4 pb-3 pt-4">
          <DialogTitle className="font-display text-[16px] font-bold">{t("lang.pick")}</DialogTitle>
          <DialogDescription className="text-[11px] leading-snug">
            {t("lang.fallback")}
          </DialogDescription>
        </DialogHeader>

        <div className="px-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("lang.search")}
              className="h-10 pl-8 text-[12.5px]"
              autoFocus
            />
          </div>
        </div>

        <div className="max-h-[52vh] overflow-y-auto px-2 pb-2">
          {REGION_ORDER.map((region) => {
            const rows = matches.filter((l) => l.region === region);
            if (rows.length === 0) return null;
            return (
              <section key={region} className="mb-1">
                <h3 className="sticky top-0 z-[1] flex items-center justify-between bg-card px-2 py-1.5 text-[9.5px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                  {t(REGION_LABEL_KEY[region])}
                  <span className="tabular opacity-60">{rows.length}</span>
                </h3>
                <ul>
                  {rows.map((l) => (
                    <li key={l.code}>
                      <button
                        type="button"
                        onClick={() => pick(l)}
                        aria-current={l.code === locale}
                        className={cn(
                          "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
                          l.code === locale ? "bg-muted" : "hover:bg-muted/60",
                        )}
                      >
                        <span
                          className={cn(
                            "flex size-8 shrink-0 items-center justify-center rounded-lg text-[10.5px] font-extrabold uppercase",
                            l.code === locale
                              ? "bg-foreground text-background"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {l.short.slice(0, 3)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-bold leading-tight">
                              {l.native}
                            </span>
                            {l.code === locale && <Check className="size-3.5 shrink-0 text-success" />}
                          </span>
                          <span className="block truncate text-[10.5px] leading-tight text-muted-foreground">
                            {l.english !== l.native ? `${l.english} · ` : ""}
                            {l.family}
                          </span>
                          {l.status !== "complete" && (
                            <span className="mt-0.5 block text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/80">
                              {t("lang.fallback")}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-0.5">
                          <Badge variant={statusTone(l.status)} size="sm" className="tabular">
                            {coveragePercent(l)}%
                          </Badge>
                          <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                            {l.status === "complete"
                              ? t("lang.complete")
                              : l.status === "draft"
                                ? t("lang.draftShort")
                                : t("lang.starter")}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}

          {matches.length === 0 && (
            <p className="px-2 py-6 text-center text-[12px] text-muted-foreground">
              {t("common.noResults")}
            </p>
          )}
        </div>

        {pending && (
          <div className="m-2 rounded-lg border border-border bg-muted/40 p-3">
            <div className="flex items-center gap-2">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-[10.5px] font-extrabold uppercase text-background">
                {pending.short}
              </span>
              <div className="min-w-0">
                <div className="text-[12.5px] font-bold leading-tight">
                  {t("lang.incompleteTitle", {
                    lang: pending.native,
                    pct: coveragePercent(pending),
                  })}
                </div>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                  {t("lang.incompleteBody", {
                    missing: REFERENCE_KEYS.length - translatedKeys(pending),
                    total: REFERENCE_KEYS.length,
                  })}
                </p>
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPending(null)}
                className="h-9 flex-1 rounded-lg bg-foreground px-3 text-[12px] font-bold text-background"
              >
                {t("lang.keepCurrent", { lang: language.native })}
              </button>
              <button
                type="button"
                onClick={async () => {
                  // The pack is a plain JSON file; hand a translator the exact
                  // command that lists what this language is still missing.
                  const cmd = `npx tsx scripts/check-i18n.ts --todo ${pending.code}`;
                  try {
                    await navigator.clipboard.writeText(cmd);
                    toast.success(t("common.copied", { what: cmd }));
                  } catch {
                    toast.error(t("err.clipboard"));
                  }
                }}
                className="h-9 rounded-lg border px-3 text-[11.5px] font-semibold text-muted-foreground"
              >
                {t("lang.helpTranslate")}
              </button>
            </div>
          </div>
        )}

        <footer className="border-t px-4 py-2.5">
          <p className={cn("text-[10.5px] leading-snug text-muted-foreground", pending && "hidden")}>
            {t("lang.coverage", { pct: coveragePercent(language) })}
            {language.status !== "complete" ? ` · ${t("lang.reviewNeeded")}` : ""}
          </p>
        </footer>
      </DialogContent>
    </Dialog>
  );
}

/** How many keys a pack carries: declared for drafts, all of them if complete. */
function translatedKeys(l: Language): number {
  return l.keys ?? REFERENCE_KEYS.length;
}

function coveragePercent(l: Language): number {
  return Math.max(0, Math.min(100, Math.floor((translatedKeys(l) / REFERENCE_KEYS.length) * 100)));
}

function statusTone(status: Language["status"]): "success" | "info" | "muted" {
  return status === "complete" ? "success" : status === "draft" ? "info" : "muted";
}
