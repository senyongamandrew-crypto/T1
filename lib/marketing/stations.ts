/**
 * The places a QR code can live.
 *
 * A code is only useful if the shop can tell *where* the scan happened: "Table 3
 * asked for the menu" is a service instruction, "somebody scanned the poster
 * once" is a statistic. Each station therefore owns a short, URL-safe code that
 * is unique inside the business and stable once printed — a sticker on a table
 * must not start pointing at a different table because somebody renamed it.
 */

import type { QrStation, QrStationKind } from "@/types/domain";
import { slugify } from "./gate";

export const STATION_KIND_META: Record<QrStationKind, { labelKey: string; icon: "counter" | "table" | "chair" | "bay" | "room" }> = {
  counter: { labelKey: "mkt.kind.counter", icon: "counter" },
  table: { labelKey: "mkt.kind.table", icon: "table" },
  chair: { labelKey: "mkt.kind.chair", icon: "chair" },
  bay: { labelKey: "mkt.kind.bay", icon: "bay" },
  room: { labelKey: "mkt.kind.room", icon: "room" },
};

const CODE_MAX = 32;

/**
 * `"Barber Chair 3"` → `"barber-chair-3"`, and `"table-1"` → `"table-1-2"` when
 * the first is taken. Deterministic on the set it is given, so a test can pin it.
 */
export function stationCode(name: string, taken: Iterable<string> = []): string {
  const used = new Set([...taken].map((code) => code.toLowerCase()));
  const base = (slugify(name) || "station").slice(0, CODE_MAX);
  if (!used.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base.slice(0, CODE_MAX - String(suffix).length - 1)}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base.slice(0, CODE_MAX - 5)}-${Date.now() % 99_999}`;
}

/**
 * Codes that must never be generated.
 *
 * `counter` and `menu` are reserved so a printed "the counter" card can never be
 * shadowed by a table somebody happened to name "Menu".
 */
export const RESERVED_CODES = ["menu", "qr", "hax", "admin", "public"];

export function nextStationCode(name: string, rows: Pick<QrStation, "code">[]): string {
  return stationCode(name, [...rows.map((row) => row.code), ...RESERVED_CODES]);
}

/** The stations a brand-new shop starts with: a counter and a few tables. */
export function starterStations(): { name: string; kind: QrStationKind }[] {
  return [
    { name: "Counter", kind: "counter" },
    { name: "Table 1", kind: "table" },
    { name: "Table 2", kind: "table" },
  ];
}
