"use client";

/**
 * The page the service worker serves when a route was never cached.
 *
 * It renders outside `<AppProviders>` (no database, no session), so it cannot
 * use `useI18n`. It still speaks the shop's language: the choice is read from
 * the cookie / localStorage and the pack from the same on-demand loader, which
 * is exactly what the provider does — just without a context.
 */

import * as React from "react";
import { CloudOff, WifiOff } from "lucide-react";
import { LOCALE_COOKIE, translate } from "@/lib/i18n";
import { loadDictionary, peekDictionary, type PartialDictionary } from "@/lib/i18n/dictionaries";
import { DEFAULT_LOCALE, isLocaleCode, type LocaleCode } from "@/locales/languages";
import { withBasePath } from "@/lib/base-path";

function storedLocale(): LocaleCode {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  const cookie = document.cookie
    .split("; ")
    .find((row) => row.startsWith(`${LOCALE_COOKIE}=`));
  const fromCookie = cookie ? decodeURIComponent(cookie.split("=")[1] ?? "") : null;
  if (isLocaleCode(fromCookie)) return fromCookie;
  try {
    const fromLocal = window.localStorage.getItem(LOCALE_COOKIE);
    if (isLocaleCode(fromLocal)) return fromLocal;
  } catch {
    /* private mode */
  }
  return DEFAULT_LOCALE;
}

export default function OfflinePage() {
  const [locale, setLocale] = React.useState<LocaleCode>(DEFAULT_LOCALE);
  const [pack, setPack] = React.useState<PartialDictionary>({});

  React.useEffect(() => {
    const next = storedLocale();
    setLocale(next);
    setPack(peekDictionary(next));
    let cancelled = false;
    void loadDictionary(next)
      .then((dict) => {
        if (!cancelled) setPack(dict);
      })
      .catch(() => {
        /* English is the fallback */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const t = (key: Parameters<typeof translate>[0], vars?: Record<string, string | number>) =>
    translate(key, vars, pack);

  return (
    <main
      lang={locale}
      className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background p-6 text-center"
    >
      <span className="flex size-16 items-center justify-center rounded-lg bg-brand-soft">
        <WifiOff className="size-7 text-brand-ink" />
      </span>
      <div>
        <h1 className="font-display text-xl font-bold tracking-tight">{t("offline.title")}</h1>
        <p className="mx-auto mt-1.5 max-w-[34ch] text-sm leading-relaxed text-muted-foreground">
          {t("offline.body")}
        </p>
      </div>
      <a
        // A raw `<a>` is the exception Next cannot rewrite: it needs the mount
        // point by hand, or "Back to the shop" lands on the domain root — which
        // on a Pages project site is a different app entirely.
        href={withBasePath("/home")}
        className="inline-flex h-12 items-center gap-2 rounded-md bg-brand px-5 text-sm font-semibold text-brand-foreground"
      >
        <CloudOff className="size-4" />
        {t("offline.back")}
      </a>
    </main>
  );
}
