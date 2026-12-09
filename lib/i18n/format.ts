"use client";

/**
 * The app's clock speaks the chosen language.
 *
 * Every screen that prints a date, a time or "2m ago" asks this hook instead of
 * calling `lib/format` directly, so switching to Runyankore switches the month
 * names and the relative words in the same render as the labels around them.
 * Pure helpers in `lib/format.ts` still take a locale for the places that are
 * not components (exports, scripts, the SMS builder).
 */

import * as React from "react";
import { useI18n } from "./provider";
import { dayLabel, formatDate, formatDayShort, formatTime, timeAgo } from "@/lib/format";

export type Formatters = {
  /** "06 Dec 2025" in the reader's locale */
  date: (value: string | number | Date) => string;
  /** "14:32" */
  time: (value: string | number | Date) => string;
  /** "06 Dec 2025 · 14:32" */
  dateTime: (value: string | number | Date) => string;
  /** "Sat 06 Dec" */
  day: (value: string | number | Date) => string;
  /** "Saturday, 6 December" — the masthead, in the reader's language */
  longDate: (value: string | number | Date) => string;
  /** "06 Dec" — shelf labels */
  dayShort: (value: string | number | Date) => string;
  /** "just now" / "12m ago" / "3d ago" / the date */
  ago: (value: string | number | Date) => string;
};

export function useFormat(): Formatters {
  const { intlLocale, t } = useI18n();
  return React.useMemo<Formatters>(
    () => ({
      date: (v) => formatDate(v, intlLocale),
      time: (v) => formatTime(v, intlLocale),
      dateTime: (v) => `${formatDate(v, intlLocale)} · ${formatTime(v, intlLocale)}`,
      day: (v) => dayLabel(v, intlLocale, t),
      longDate: (v) =>
        new Intl.DateTimeFormat(intlLocale, {
          weekday: "long",
          day: "numeric",
          month: "long",
        }).format(new Date(v)),
      dayShort: (v) => formatDayShort(v, intlLocale),
      ago: (v) => timeAgo(v, Date.now(), intlLocale, t),
    }),
    [intlLocale, t],
  );
}
