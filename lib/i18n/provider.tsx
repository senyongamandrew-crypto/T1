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
  isAdoptable,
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
  /**
   * Switches the whole app to `locale` and remembers it. Throws if the pack
   * cannot be loaded at all (offline, never cached) — in that case the app
   * stays on the previous language, so the picker can never claim a language
   * the screens are not actually using.
   */
  setLocale: (locale: LocaleCode) => Promise<void>;
  /** Intl tag for dates / numbers (falls back to the language's own tag). */
  intlLocale: string;
  /** BCP-47 for the Web Speech API, or null when typing is the only option. */
  speechLocale: string | null;
  /** Language list for the picker. */
  languages: Language[];
};

const I18nContext = React.createContext<I18nContextValue | null>(null);

/** Layout effect on the client, effect on the server (no SSR warning). */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? React.useLayoutEffect : React.useEffect;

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
 * whatever the server guessed → English. The offline database is consulted
 * afterwards (it needs an await) for a phone that has never chosen here.
 *
 * A stored code only wins if that pack can render the whole product. A device
 * that picked a draft before the pack was finished comes back in English —
 * with its badge, not a half-English screen.
 */
function resolveStartingLocale(initialLocale?: LocaleCode): LocaleCode {
  if (typeof window === "undefined") return initialLocale && isAdoptable(initialLocale) ? initialLocale : DEFAULT_LOCALE;
  const cookie = readCookie();
  if (isLocaleCode(cookie) && isAdoptable(cookie)) return cookie;
  const local = readLocal();
  if (isLocaleCode(local) && isAdoptable(local)) return local;
  return initialLocale && isAdoptable(initialLocale) ? initialLocale : DEFAULT_LOCALE;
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

  /** The truth about what is on screen, for callbacks that outlive a render. */
  const localeRef = React.useRef<LocaleCode>(initialLocale);

  const applyLocale = React.useCallback(async (next: LocaleCode, persist: boolean) => {
    const previous = localeRef.current;
    // Optimistic: switch immediately with whatever is cached, then finish the
    // load. A slow network must not make the picker feel broken.
    const optimistic = peekDictionary(next);
    localeRef.current = next;
    setLocaleState(next);
    setMessages(optimistic);
    if (persist) {
      writeCookie(next);
      writeLocal(next);
    }

    try {
      const pack = await loadDictionary(next);
      // Someone picked another language while this one was downloading.
      if (localeRef.current !== next) return;
      setMessages(pack);
      if (persist) void saveLocalePreference(next);
    } catch (err) {
      if (localeRef.current !== next) return;
      // Nothing cached and the chunk will not arrive: roll back rather than
      // showing English under a Luganda badge.
      localeRef.current = previous;
      setLocaleState(previous);
      setMessages(peekDictionary(previous));
      // Keep storage in step with what is on screen, or the next reload would
      // try the same unavailable pack again.
      if (persist) {
        writeCookie(previous);
        writeLocal(previous);
      }
      throw err;
    }
  }, []);

  // First paint: adopt the stored choice before the browser paints, so a
  // Luganda shop never flashes English on load.
  useIsomorphicLayoutEffect(() => {
    let cancelled = false;

    (async () => {
      const device = resolveStartingLocale(initialLocale);
      // Whatever was stored, the app only boots in a language it can finish.
      if (!isAdoptable(device)) {
        writeCookie(DEFAULT_LOCALE);
        writeLocal(DEFAULT_LOCALE);
      }
      const cached = peekDictionary(device);
      if (!cancelled && Object.keys(cached).length > 0) {
        localeRef.current = device;
        setLocaleState(device);
        setMessages(cached);
      }

      // No choice on this device yet: a reinstalled PWA or a second phone can
      // still find the business's language in the offline database.
      let next = device;
      if (device === DEFAULT_LOCALE && !readCookie() && !readLocal()) {
        const stored = await readLocaleFromDb();
        if (stored && isLocaleCode(stored) && isAdoptable(stored)) next = stored;
      }
      if (cancelled) return;

      try {
        const pack = await loadDictionary(next);
        if (cancelled) return;
        localeRef.current = next;
        setLocaleState(next);
        setMessages(pack);
      } catch {
        // English is already on screen and is the documented fallback.
      } finally {
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Another tab changed the language: adopt it here too, without re-saving.
  React.useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_COOKIE) return;
      const next = event.newValue;
      if (!isLocaleCode(next) || !isAdoptable(next) || next === localeRef.current) return;
      void applyLocale(next, false).catch(() => {
        /* keep the language we already have */
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [applyLocale]);

  React.useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = "ltr";
  }, [locale]);

  const setLocale = React.useCallback(
    (next: LocaleCode) => applyLocale(next, true),
    [applyLocale],
  );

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

/**
 * A `t` that survives a missing provider.
 *
 * Error and 404 boundaries render outside the normal page tree when something
 * has gone wrong, and a boundary that throws because the dictionary is gone is
 * worse than the error it was meant to explain. This falls back to the English
 * reference pack.
 */
export function useSafeT(): (key: TranslationKey, vars?: Vars) => string {
  const ctx = React.useContext(I18nContext);
  return ctx?.t ?? ((key, vars) => translate(key, vars));
}

export function useI18n() {
  const ctx = React.useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside <I18nProvider>");
  return ctx;
}
