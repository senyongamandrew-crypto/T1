/**
 * The translation engine — pure, synchronous and React-free so the receipt
 * printer, the SMS builder and the QA scripts can use the same strings as the
 * screens.
 *
 * Resolution order for every key:
 *   active pack → English → the key itself (never blank, never "undefined").
 */

import {
  DEFAULT_LOCALE,
  FALLBACK_LOCALE,
  LANGUAGES,
  LANGUAGE_BY_CODE,
  isLocaleCode,
  languageOf,
  type Language,
  type LocaleCode,
} from "@/locales/languages";
import {
  REFERENCE,
  coverageOf as coverageOfPack,
  missingKeys as missingKeysOf,
  type Dictionary,
  type PartialDictionary,
  type TranslationKey,
} from "./dictionaries";

export type { Dictionary, PartialDictionary, TranslationKey, Language, LocaleCode };
export { DEFAULT_LOCALE, FALLBACK_LOCALE, LANGUAGES, LANGUAGE_BY_CODE, isLocaleCode, languageOf };

/** Kept for older imports: the picker reads the registry instead. */
export type Locale = LocaleCode;

export const LOCALE_COOKIE = "hax_locale";
/** Where the choice is mirrored inside the offline database. */
export const LOCALE_SETTING_KEY = "locale";

export type Vars = Record<string, string | number>;
export type Translator = (key: TranslationKey, vars?: Vars) => string;

const PLACEHOLDER = /\{(\w+)\}/g;

export function interpolate(raw: string, vars?: Vars): string {
  if (!vars) return raw;
  return raw.replace(PLACEHOLDER, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/**
 * One key → one string, with English as the safety net. A pack that translates
 * 2% of the app is still usable: the other 98% simply reads in English.
 */
export function translate(
  key: TranslationKey,
  vars?: Vars,
  pack?: PartialDictionary,
): string {
  const raw =
    (pack && typeof pack[key] === "string" && pack[key]) ||
    REFERENCE[key] ||
    key;
  return interpolate(raw, vars);
}

/** Builds a `t` for a specific language pack (used by non-React callers). */
export function translatorFor(pack: PartialDictionary): Translator {
  return (key, vars) => translate(key, vars, pack);
}

export const coverageOf = coverageOfPack;
export const missingKeys = missingKeysOf;

/** Every key has a {placeholder} set that the translation must reuse. */
export function placeholdersOf(raw: string): string[] {
  return [...raw.matchAll(PLACEHOLDER)].map((m) => m[1]).sort();
}

/** A translator that drops placeholders would print a receipt with no amount. */
export function hasSamePlaceholders(key: TranslationKey, translated: string): boolean {
  const a = placeholdersOf(REFERENCE[key] ?? "");
  const b = placeholdersOf(translated);
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

export { REFERENCE };
