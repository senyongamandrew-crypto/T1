"use client";

/**
 * Starting over on this phone — deliberately.
 *
 * The books live in this browser, not on a server, so "install it fresh to try
 * a different kind of shop" is not something uninstalling the app can do: the
 * database survives, and Settings' rebuild button only exists for the showroom
 * tenant. This module is the missing, explicit door. Two things it refuses to
 * do:
 *
 *   · **It never clears on its own.** No effect, no boot hook, no timer calls
 *     `startFreshOnThisDevice` — only the button behind the typed word does.
 *   · **It never clears without a copy first.** `readDeviceBooks()` hands the
 *     whole database to the caller, and Settings offers the download before the
 *     dialog opens, so the old shop can always be carried away as JSON.
 *
 * What a fresh start keeps: everything in `meta` except the sign-in session
 * (which names a business that no longer exists). Keeping `seed_version` is the
 * point — it stops the next boot from seeding the sample shop, so the device
 * lands on the setup wizard with nothing in it, which is what was asked for.
 */

import { getDb, hasIndexedDb } from "./index";
import { SESSION_META_KEY } from "./seed";

/** The word the owner types before the books are cleared. */
export const FRESH_START_WORD = "FRESH";

/** Meta key that records when this device was last cleared. */
export const FRESH_START_META_KEY = "fresh_start_v1";

/** The browser's savings on the seeded-at stamp are not worth an argument. */
export const FRESH_START_FILE_PREFIX = "hax-books";

/**
 * Only the session pointer dies with the books. `seed_version` must survive so
 * the next open does not helpfully re-install the sample shop.
 */
export function keepsMeta(key: string): boolean {
  return key !== SESSION_META_KEY;
}

export type FreshStartResult = {
  /** Tables that actually held something before the wipe. */
  tables: number;
  /** Rows removed, across every table. */
  rows: number;
  /** When it happened, so the wizard can say "cleared a moment ago". */
  at: string;
};

/**
 * Clear every table on this device, keep the language and the boot markers,
 * and leave the app ready for the setup wizard.
 *
 * One transaction, so a phone that dies halfway through cannot leave half a
 * shop behind: either the old books are whole or they are gone.
 */
export async function startFreshOnThisDevice(): Promise<FreshStartResult> {
  if (!hasIndexedDb()) throw new Error("This browser keeps no local books to clear.");
  const db = getDb();
  const at = new Date().toISOString();
  let tables = 0;
  let rows = 0;

  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) {
      if (table.name === "meta") continue;
      const count = await table.count();
      if (count === 0) continue;
      await table.clear();
      tables += 1;
      rows += count;
    }
    // `meta` is read and written key by key: a wholesale clear would drop the
    // seed marker and hand the demo shop back on the next load.
    const kept = await db.meta.toArray();
    for (const row of kept) {
      if (!keepsMeta(row.key)) await db.meta.delete(row.key);
    }
    await db.meta.put({ key: FRESH_START_META_KEY, value: at, updated_at: at });
  });

  return { tables, rows, at };
}

/** When this device was last cleared, if it ever was. */
export async function freshStartNote(): Promise<string | null> {
  if (!hasIndexedDb()) return null;
  const row = await getDb().meta.get(FRESH_START_META_KEY);
  return typeof row?.value === "string" ? row.value : null;
}

/** A portable copy of everything this device knows, shaped for a JSON file. */
export type DeviceBookCopy = {
  format: "hax-books";
  version: 1;
  exported_at: string;
  counts: Record<string, number>;
  tables: Record<string, unknown[]>;
};

/**
 * Read the whole database into one plain object. The `meta` table goes in with
 * the rest — the copy is for restoring by hand, and a copy that quietly drops
 * the seed and session markers would not be a copy.
 */
export async function readDeviceBooks(): Promise<DeviceBookCopy> {
  if (!hasIndexedDb()) throw new Error("This browser keeps no local books to copy.");
  const db = getDb();
  const copy: DeviceBookCopy = {
    format: "hax-books",
    version: 1,
    exported_at: new Date().toISOString(),
    counts: {},
    tables: {},
  };
  await db.transaction("r", db.tables, async () => {
    for (const table of db.tables) {
      const rows = (await table.toArray()) as unknown[];
      copy.tables[table.name] = rows;
      copy.counts[table.name] = rows.length;
    }
  });
  return copy;
}

/** `hax-books-2026-12-06.json` — the date comes from the clock, never a literal. */
export function deviceBooksFileName(at: Date = new Date()): string {
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(
    at.getDate(),
  ).padStart(2, "0")}`;
  return `${FRESH_START_FILE_PREFIX}-${day}.json`;
}

/**
 * Save a copy through the browser's own download path (no server, no popup).
 * Returns the file name so the toast can name what was saved.
 */
export function downloadDeviceBooks(copy: DeviceBookCopy): string {
  if (typeof document === "undefined") throw new Error("Downloads need a browser.");
  const name = deviceBooksFileName();
  const blob = new Blob([JSON.stringify(copy, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the click a tick to start before the blob goes away.
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return name;
}
