"use client";

import * as React from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  translate,
  type TranslationKey,
  type Vars,
} from "./index";
import {
  REFERENCE,
  coverageOf,
  loadDictionary,
  missingKeys,
  peekDictionary,
  type PartialDictionary,
} from "./dictionaries";
import {
  LANGUAGE_BY_CODE,
  isLocaleCode,
  languageOf,
  speechLocaleFor,
  type Language,
  type LocaleCode,
} from "@/locales/languages";
import { readLocaleFromDb, saveLocalePreference } from "@/lib/db/prefs";

type I18nContextValue = {
  locale: LocaleCode;
  language: Language;
  /** The active pack; missing keys fall through to English at `t()`. */
  messages: PartialDictionary;
  /** False until the selected pack has been read from cache or downloaded. */
  ready: boolean;
  /** 0–100, how much of English this pack covers. */
  coverage: number;
  missing: TranslationKey[];
  t: (key: TranslationKey, vars?: Vars) => string;
  setLocale: (locale: LocaleCode) => Promise<void>;
  /** Intl tag for dates / numbers (falls back to the language's own tag). */
  intlLocale: string;
  /** BCP-47 for the Web Speech API, or null when typing is the only option. */
  speechLocale: string | null;
  /** Language list for the picker. */
  languages: Language[];
};

const I18nContext = React.createContext<I18nContextValue | null>(null);

function readCookie(): string | null {
  if (typeof document === "undefined") return null;
  const row = document.cookie.split("; ").find((r) => r.startsWith(`${LOCALE_COOKIE}=`));
  return row ? decodeURIComponent(row.split("=")[1] ?? "") : null;
}

function writeCookie(code: LocaleCode) {
  if (typeof document === "undefined") return;
  document.cookie = `${LOCALE_COOKIE}=${code}; path=/; max-age=31536000; samesite=lax`;
}

function readLocal(): string | null {
  try {
    return window.localStorage.getItem(LOCALE_COOKIE);
  } catch {
    return null;
  }
}

function writeLocal(code: LocaleCode) {
  try {
    window.localStorage.setItem(LOCALE_COOKIE, code);
  } catch {
    /* private mode */
  }
}

/**
 * Choice of language, resolved in this order: this device's cookie/storage →
 * the offline database (a re-installed PWA or a synced second phone) → English.
 */
function resolveStartingLocale(initialLocale?: LocaleCode): LocaleCode {
  if (typeof window === "undefined") return initialLocale ?? DEFAULT_LOCALE;
  const cookie = readCookie();
  if (isLocaleCode(cookie)) return cookie;
  const local = readLocal();
  if (isLocaleCode(local)) return local;
  return initialLocale ?? DEFAULT_LOCALE;
}

export function I18nProvider({
  children,
  initialLocale = DEFAULT_LOCALE,
}: {
  children: React.ReactNode;
  initialLocale?: LocaleCode;
}) {
  const [locale, setLocaleState] = React.useState<LocaleCode>(initialLocale);
  const [messages, setMessages] = React.useState<PartialDictionary>(() =>
    peekDictionary(initialLocale),
  );
  const [ready, setReady] = React.useState(false);

  // First paint is English (SSR-safe). Immediately afterwards: this device's
  // choice, then the database's, then whatever the server guessed.
  React.useEffect(() => {
    let cancelled = false;

    (async () => {
      const device = resolveStartingLocale(initialLocale);
      let next = device;

      if (device === DEFAULT_LOCALE && !readCookie() && !readLocal()) {
        const stored = await readLocaleFromDb();
        if (stored) next = stored;
      }

      const pack = await loadDictionary(next);
      if (cancelled) return;
      setLocaleState(next);
      setMessages(pack);
      setReady(true);
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = "ltr";
  }, [locale]);

  const setLocale = React.useCallback(async (next: LocaleCode) => {
    if (!isLocaleCode(next)) return;
    // Optimistic: switch immediately with whatever is cached, then finish the
    // load. A slow network must not make the picker feel broken.
    setMessages(peekDictionary(next));
    setLocaleState(next);
    writeCookie(next);
    writeLocal(next);

    const pack = await loadDictionary(next);
    setMessages(pack);
    void saveLocalePreference(next);
  }, []);

  const value = React.useMemo<I18nContextValue>(() => {
    const language = LANGUAGE_BY_CODE[locale] ?? languageOf(locale);
    return {
      locale,
      language,
      messages,
      ready,
      coverage: coverageOf(locale, messages),
      missing: missingKeys(locale, messages),
      t: (key, vars) => translate(key, vars, messages ?? REFERENCE),
      setLocale,
      intlLocale: language.intl,
      speechLocale: speechLocaleFor(locale),
      languages: Object.values(LANGUAGE_BY_CODE),
    };
  }, [locale, messages, ready, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = React.useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside <I18nProvider>");
  return ctx;
}
