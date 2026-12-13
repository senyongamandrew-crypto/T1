/**
 * The language registry — the single place a new Ugandan language is added.
 *
 * Uganda has around 40 living languages across Central, Eastern, Western,
 * Northern, West Nile and Karamoja. A two-language toggle would make Hax a
 * Central-region product, so the app ships a registry and one JSON pack per
 * language instead of a hard-coded pair.
 *
 * TO ADD A LANGUAGE
 *   1. drop `locales/<code>.json` in (only the keys you can translate — the
 *      rest falls back to English),
 *   2. add one entry below with the key count `scripts/check-i18n.ts` prints
 *      (omit it if you translated the whole pack — see `keys` below),
 *   3. that is the whole change. No component, no page, no bundle edit.
 *
 * The registry itself must stay tiny: it is the only part of the i18n system
 * that is always shipped, because the picker has to list every language before
 * any pack is downloaded.
 */

export const LOCALE_CODES = [
  "en",
  "lg",
  "sw",
  "xog",
  "nyn",
  "cgg",
  "ttj",
  "ach",
  "lgg",
  "kdi",
] as const;

export type LocaleCode = (typeof LOCALE_CODES)[number];

/** Where a language is mainly spoken, used to group the picker. */
export const REGIONS = [
  "central",
  "eastern",
  "western",
  "northern",
  "west_nile",
  "karamoja",
  "national",
] as const;
export type Region = (typeof REGIONS)[number];

export type PackStatus =
  /** Every key translated and reviewed. */
  | "complete"
  /** Broad coverage, machine-assisted, awaiting a native speaker review. */
  | "draft"
  /** A handful of high-frequency phrases; English carries the rest. */
  | "starter";

export type Language = {
  code: LocaleCode;
  /** English name, the second line in the picker. */
  english: string;
  /** What speakers call it. First line, bigger. */
  native: string;
  /** 2–3 letters on the masthead button. */
  short: string;
  region: Region;
  /** Language family, so speakers can find relatives quickly. */
  family: string;
  /** BCP-47 tag for Intl (dates, numbers, collation). */
  intl: string;
  /**
   * BCP-47 tag handed to the Web Speech API, or null when device speech
   * engines do not carry this language — in which case the UI offers typing
   * rather than pretending the mic will work.
   */
  speech: string | null;
  status: PackStatus;
  /**
   * Keys translated, declared for **draft** packs so the picker can show real
   * coverage before the file is downloaded. A complete pack omits it: 100% is
   * whatever the reference pack holds today, and a hard-coded number there goes
   * stale the first time a key is added (it did, at 1361).
   */
  keys?: number;
  /** One line shown under the name in the picker. */
  note?: string;
};

/**
 * Can this language render every panel?
 *
 * Only a complete pack may be adopted: the product's rule is that the language
 * a shop picks is the language of every screen. A draft pack is still listed
 * (people want to see their language coming) but it is never applied, so the
 * interface can never be part-Lusoga and mostly-English by accident.
 */
export function isAdoptable(code: string): boolean {
  const language = LANGUAGES.find((l) => l.code === code);
  return language?.status === "complete";
}

export const LANGUAGES: Language[] = [
  {
    code: "en",
    english: "English",
    native: "English",
    short: "EN",
    region: "national",
    family: "Germanic",
    intl: "en-UG",
    speech: "en-UG",
    status: "complete",
    note: "Reference language — every missing phrase falls back here.",
  },
  {
    code: "lg",
    english: "Luganda",
    native: "Luganda",
    short: "LG",
    region: "central",
    family: "Bantu · Nyoro–Ganda",
    intl: "lg-UG",
    speech: null,
    status: "complete",
    note: "Full pack, written in shop-floor Luganda.",
  },
  {
    code: "sw",
    english: "Swahili",
    native: "Kiswahili",
    short: "SW",
    region: "national",
    family: "Bantu · Swahili",
    intl: "sw-UG",
    speech: "sw-KE",
    status: "draft",
    keys: 93,
    note: "Trade language across the region; dictation usually works.",
  },
  {
    code: "xog",
    english: "Lusoga",
    native: "Lusoga",
    short: "XOG",
    region: "eastern",
    family: "Bantu · Nyoro–Ganda",
    intl: "xog-UG",
    speech: null,
    status: "draft",
    keys: 58,
    note: "Busoga. Interface and money vocabulary first.",
  },
  {
    code: "nyn",
    english: "Runyankole",
    native: "Runyankore",
    short: "NYN",
    region: "western",
    family: "Bantu · Nyoro–Ganda",
    intl: "nyn-UG",
    speech: null,
    status: "draft",
    keys: 53,
    note: "Ankole. Interface and money vocabulary first.",
  },
  {
    code: "cgg",
    english: "Rukiga",
    native: "Rukiga",
    short: "CGG",
    region: "western",
    family: "Bantu · Nyoro–Ganda",
    intl: "cgg-UG",
    speech: null,
    status: "draft",
    keys: 53,
    note: "Kigezi. Close to Runyankole, kept separate.",
  },
  {
    code: "ttj",
    english: "Rutooro",
    native: "Rutooro",
    short: "TTJ",
    region: "western",
    family: "Bantu · Nyoro–Ganda",
    intl: "ttj-UG",
    speech: null,
    status: "draft",
    keys: 53,
    note: "Tooro. Interface and money vocabulary first.",
  },
  {
    code: "ach",
    english: "Acholi",
    native: "Luo (Acholi)",
    short: "ACH",
    region: "northern",
    family: "Nilotic · Western Luo",
    intl: "ach-UG",
    speech: null,
    status: "starter",
    keys: 23,
    note: "Acholiland. Starter set — English carries the rest.",
  },
  {
    code: "lgg",
    english: "Lugbara",
    native: "Lugbara",
    short: "LGG",
    region: "west_nile",
    family: "Central Sudanic",
    intl: "lgg-UG",
    speech: null,
    status: "starter",
    keys: 17,
    note: "West Nile. Starter set — English carries the rest.",
  },
  {
    code: "kdi",
    english: "Karamojong",
    native: "Ŋakarimojong",
    short: "KDI",
    region: "karamoja",
    family: "Nilotic · Teso–Turkana",
    intl: "kdj-UG",
    speech: null,
    status: "starter",
    keys: 17,
    note: "Karamoja. Starter set — English carries the rest.",
  },
];

/** English is the fallback for every pack, so it can never be missing. */
export const DEFAULT_LOCALE: LocaleCode = "en";
export const FALLBACK_LOCALE: LocaleCode = "en";

export const LANGUAGE_BY_CODE: Record<LocaleCode, Language> = LANGUAGES.reduce(
  (acc, lang) => {
    acc[lang.code] = lang;
    return acc;
  },
  {} as Record<LocaleCode, Language>,
);

export function isLocaleCode(value: unknown): value is LocaleCode {
  return typeof value === "string" && (LOCALE_CODES as readonly string[]).includes(value);
}

export function languageOf(code: string | null | undefined): Language {
  return isLocaleCode(code) ? LANGUAGE_BY_CODE[code] : LANGUAGE_BY_CODE[DEFAULT_LOCALE];
}

/** Region label key, so the picker's headings are translatable too. */
export const REGION_LABEL_KEY = {
  central: "lang.region.central",
  eastern: "lang.region.eastern",
  western: "lang.region.western",
  northern: "lang.region.northern",
  west_nile: "lang.region.westNile",
  karamoja: "lang.region.karamoja",
  national: "lang.region.national",
} as const;

/**
 * Swahili is the one Ugandan trade language with realistic on-device dictation;
 * everything else is typed. The mapping lives here so adding a language that
 * *does* have a speech engine is a one-line change.
 */
export function speechLocaleFor(code: LocaleCode): string | null {
  return LANGUAGE_BY_CODE[code]?.speech ?? null;
}
