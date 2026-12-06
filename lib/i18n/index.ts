import { en, type Dictionary, type TranslationKey } from "./en";
import { lg } from "./lg";

export type Locale = "en" | "lg";

export const LOCALES: {
  code: Locale;
  label: string;
  nativeLabel: string;
  short: string;
}[] = [
  { code: "en", label: "English", nativeLabel: "English", short: "EN" },
  { code: "lg", label: "Luganda", nativeLabel: "Luganda", short: "LG" },
];

export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "hax_locale";

export const dictionaries: Record<Locale, Dictionary> = { en, lg };

export type { Dictionary, TranslationKey };

type Vars = Record<string, string | number>;

export function translate(
  locale: Locale,
  key: TranslationKey,
  vars?: Vars,
): string {
  const dict = dictionaries[locale] ?? en;
  const raw = dict[key] ?? en[key] ?? key;
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "lg";
}
