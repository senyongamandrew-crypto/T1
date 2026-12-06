/**
 * Small display helpers that need both the row and the translator.
 */
import type { TranslationKey } from "@/lib/i18n/en";

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

export function expiringLabel(
  row: { expiry: string; days_left: number | null },
  t: Translate,
): string | null {
  if (row.expiry === "none" || row.days_left === null) return null;
  const days = row.days_left;
  if (days === 0) return t("inv.expiresToday");
  if (days > 0) return t("inv.expiresIn", { days });
  return t("inv.expiredAgo", { days: -days });
}

/** "06 Jan" — the shortest date a shelf label can carry. */
export function formatDayShort(value: string): string {
  return new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short" }).format(new Date(value));
}
