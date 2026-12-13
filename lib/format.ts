/**
 * Money + date formatting for the Ugandan market.
 *
 * Two different jobs live in this file, and confusing them is how a shop ends up
 * either printing "UGX 45,000.00" on a receipt or losing money on a gram:
 *
 *   · **Money a customer hands over** is whole shillings. `ugx()` rounds and
 *     groups, and never adds a decimal point — a UGX 45,000 sale reads 45,000.
 *   · **A unit cost** is not a price the customer pays. Sugarcane bought at
 *     4,500/kg costs 4.5 shillings per gram, and rounding that to "5" multiplies
 *     to a 10% error over a 100 kg sack. `ugxExact()` keeps the decimals that
 *     exist and drops them when they do not.
 *
 * So: totals and 3 of 4 call sites use `ugx`; per-gram, per-ml and per-piece
 * costs use `ugxExact`/`ugxPerUnit`; and fractional *quantities* (0.75 kg) get
 * `formatQty`, because "1 kg" of beef is a different order from "0.75 kg".
 */
import type { TranslationKey } from "@/lib/i18n/dictionaries";

/** The slice of the translator these helpers need (type-only, no bundle cost). */
type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

export const CURRENCY = "UGX" as const;
export type CurrencyCode = typeof CURRENCY;

const enUG = new Intl.NumberFormat("en-UG", {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});

/** 45000 -> "UGX 45,000" */
export function ugx(amount: number | null | undefined): string {
  const n = Number.isFinite(amount as number) ? (amount as number) : 0;
  return `UGX ${enUG.format(Math.round(n))}`;
}

/** 45000 -> "45,000" (use when the UGX label is already on screen) */
export function ugxPlain(amount: number | null | undefined): string {
  const n = Number.isFinite(amount as number) ? (amount as number) : 0;
  return enUG.format(Math.round(n));
}

/** 1250000 -> "1.25M" — for tight cards & chart axes */
export function ugxCompact(amount: number | null | undefined): string {
  const n = Math.abs(Number(amount) || 0);
  const sign = (Number(amount) || 0) < 0 ? "-" : "";
  if (n >= 1_000_000_000) return `${sign}${trim(n / 1_000_000_000)}B`;
  if (n >= 1_000_000) return `${sign}${trim(n / 1_000_000)}M`;
  if (n >= 1_000) return `${sign}${trim(n / 1_000)}K`;
  return `${sign}${enUG.format(Math.round(n))}`;
}

function trim(n: number) {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * 0.8333 -> "UGX 0.83"; 45000 -> "UGX 45,000".
 *
 * Used for unit costs, where the decimal is real information. `maxDp` caps the
 * noise (default 2), and trailing zeros are trimmed so a whole figure still
 * prints as a whole figure.
 */
export function ugxExact(amount: number | null | undefined, maxDp = 2): string {
  const n = Number.isFinite(amount as number) ? (amount as number) : 0;
  if (Number.isInteger(n)) return `UGX ${enUG.format(n)}`;
  const fixed = n.toFixed(Math.max(0, Math.min(4, maxDp))).replace(/\.?0+$/, "");
  const [whole, fraction] = fixed.split(".");
  const grouped = new Intl.NumberFormat("en-UG", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  }).format(Number(whole));
  return fraction ? `UGX ${grouped}.${fraction}` : `UGX ${grouped}`;
}

/**
 * A cost per base unit, spelled out: "UGX 4.50/g", "UGX 12,000/kg".
 *
 * The unit is a suffix, not a currency word, so it reads the way a Ugandan
 * wholesaler quotes it ("4,500 per kilo") without a second label on screen.
 */
export function ugxPerUnit(amount: number | null | undefined, unit: string, maxDp = 2): string {
  return `${ugxExact(amount, maxDp)}/${unit}`;
}

/**
 * Read money a human typed. Accepts "45,000", "UGX 45000", "45k", "1.2m",
 * "0.75" — and returns 0 for anything it cannot read rather than NaN.
 *
 * The thousands shortcut is not a gimmick: on a phone keypad in a busy shop,
 * "45k" is three taps where "45000" is five.
 */
export function parseUgx(input: string | number | null | undefined): number {
  if (typeof input === "number") return Number.isFinite(input) ? input : 0;
  if (!input) return 0;
  const cleaned = String(input).replace(/ugx/gi, "").replace(/[,\s_]/g, "").trim();
  if (!cleaned) return 0;
  const match = /^(\d+(?:\.\d+)?)([km])?$/i.exec(cleaned);
  if (!match) {
    const digits = cleaned.replace(/[^\d.]/g, "");
    const value = Number.parseFloat(digits);
    return Number.isFinite(value) ? value : 0;
  }
  const value = Number.parseFloat(match[1]);
  const scale = match[2]?.toLowerCase() === "m" ? 1_000_000 : match[2] ? 1_000 : 1;
  return value * scale;
}

/**
 * A quantity a shop actually sells: 0.75 kg, 2 cartons, 3.5 m.
 *
 * Up to three decimals, trailing zeros trimmed, grouped thousands for the odd
 * "1,200 pcs" — and never "1.000" for something counted in whole pieces.
 */
export function formatQty(quantity: number | null | undefined, maxDp = 3): string {
  const n = Number.isFinite(quantity as number) ? (quantity as number) : 0;
  if (Number.isInteger(n)) return enUG.format(n);
  return new Intl.NumberFormat("en-UG", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.max(0, Math.min(3, maxDp)),
  }).format(n);
}

/** Signed money for ledgers: +UGX 45,000 / −UGX 12,000 */
export function ugxSigned(amount: number): string {
  const sign = amount < 0 ? "\u2212" : "+";
  return `${sign}${ugx(Math.abs(amount))}`;
}

export function percent(value: number, digits = 0) {
  return `${value.toFixed(digits)}%`;
}

/** Uganda phone normalisation: 0772 345 678 / +256 772 345 678 -> 256772345678 */
export function normalizePhone(input: string): string {
  const digits = input.replace(/[^\d+]/g, "").replace(/^\+/, "");
  if (digits.startsWith("256")) return digits;
  if (digits.startsWith("0")) return `256${digits.slice(1)}`;
  return digits;
}

/** 256772345678 -> "0772 345 678" */
export function prettyPhone(input?: string | null): string {
  if (!input) return "—";
  const digits = normalizePhone(input);
  if (digits.length === 12 && digits.startsWith("256")) {
    const local = `0${digits.slice(3)}`;
    return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
  }
  return input;
}

/** East African mobile money rail detection from a phone prefix. */
export function railFromPhone(phone?: string | null): "mtn" | "airtel" | null {
  const p = normalizePhone(phone ?? "");
  const local = p.startsWith("256") ? p.slice(3) : p;
  // MTN Uganda: 77, 78, 76(MoMo agent), 39, 31
  if (/^(77|78|76|39|31)/.test(local)) return "mtn";
  // Airtel Uganda: 70, 75, 74, 20
  if (/^(70|75|74|20)/.test(local)) return "airtel";
  return null;
}

/**
 * Dates and times follow the reader's language too.
 *
 * Intl is cached per locale because constructing a formatter is the expensive
 * part, and these run inside list rows. A locale ICU does not know (Luganda has
 * no CLDR month names, for instance) degrades to the region default rather than
 * throwing — the label is still a date, just not a localised one.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, options: Intl.DateTimeFormatOptions, bucket: string) {
  const key = `${bucket}:${locale}`;
  const hit = formatters.get(key);
  if (hit) return hit;
  let made: Intl.DateTimeFormat;
  try {
    made = new Intl.DateTimeFormat(locale, options);
  } catch {
    made = new Intl.DateTimeFormat("en-GB", options);
  }
  formatters.set(key, made);
  return made;
}

const DATE_OPTS: Intl.DateTimeFormatOptions = { day: "2-digit", month: "short", year: "numeric" };
const TIME_OPTS: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };
const DAY_OPTS: Intl.DateTimeFormatOptions = { weekday: "short", day: "2-digit", month: "short" };
const SHORT_OPTS: Intl.DateTimeFormatOptions = { day: "2-digit", month: "short" };

export function formatDate(value: string | number | Date, locale = "en-GB") {
  return formatter(locale, DATE_OPTS, "date").format(new Date(value));
}

export function formatTime(value: string | number | Date, locale = "en-GB") {
  return formatter(locale, TIME_OPTS, "time").format(new Date(value));
}

export function formatDateTime(value: string | number | Date, locale = "en-GB") {
  return `${formatDate(value, locale)} · ${formatTime(value, locale)}`;
}

/** "06 Jan" — the shortest date a shelf label can carry. */
export function formatDayShort(value: string | number | Date, locale = "en-GB") {
  return formatter(locale, SHORT_OPTS, "day").format(new Date(value));
}

/**
 * "12m ago" / "3d ago" / the date after a week.
 * The words come from the dictionary when a translator is supplied, so a
 * Luganda queue does not say "2m ago" in the middle of a Luganda sentence.
 */
export function timeAgo(
  value: string | number | Date,
  now = Date.now(),
  locale = "en-GB",
  t?: Translate,
) {
  const diff = Math.max(0, now - new Date(value).getTime());
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return t ? t("time.justNow") : "just now";
  if (mins < 60) return t ? t("time.minutesAgo", { n: mins }) : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t ? t("time.hoursAgo", { n: hours }) : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return t ? t("time.daysAgo", { n: days }) : `${days}d ago`;
  return formatDate(value, locale);
}

/** Human relative day label used across the ledgers. */
export function dayLabel(
  value: string | number | Date,
  locale = "en-GB",
  t?: Translate,
) {
  const d = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return t ? t("time.today") : "Today";
  if (same(d, yesterday)) return t ? t("time.yesterday") : "Yesterday";
  return formatter(locale, DAY_OPTS, "dayLong").format(d);
}

export function daysUntil(value: string | number | Date, now = Date.now()) {
  const ms = new Date(value).getTime() - now;
  return Math.ceil(ms / 86_400_000);
}
