/**
 * Money + date formatting for the Ugandan market.
 * UGX has no minor units in practice: always whole shillings, comma grouped.
 */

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

const dateFmt = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatDate(value: string | number | Date) {
  return dateFmt.format(new Date(value));
}

export function formatTime(value: string | number | Date) {
  return timeFmt.format(new Date(value));
}

export function formatDateTime(value: string | number | Date) {
  return `${formatDate(value)} · ${formatTime(value)}`;
}

export function timeAgo(value: string | number | Date, now = Date.now()) {
  const diff = Math.max(0, now - new Date(value).getTime());
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatDate(value);
}

/** Human relative day label used across the ledgers. */
export function dayLabel(value: string | number | Date) {
  const d = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  if (same(d, yesterday)) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "2-digit",
    month: "short",
  }).format(d);
}

export function daysUntil(value: string | number | Date, now = Date.now()) {
  const ms = new Date(value).getTime() - now;
  return Math.ceil(ms / 86_400_000);
}
