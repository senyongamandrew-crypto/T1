/**
 * Starting over on this device — the door that must not swing on its own.
 *
 * Uninstalling the PWA does not empty IndexedDB, so "install it fresh to try a
 * different trade" only works if Settings can clear the books deliberately.
 * The promises checked here:
 *
 *   1. **A copy can be taken first, and it is the whole database** — every table
 *      plus the meta markers, so nothing is lost by trusting the button.
 *   2. **Clearing empties every books table and keeps the boot markers** — the
 *      seed marker stays so the next open does not invent a sample shop, and the
 *      session (which names a dead tenant) goes.
 *   3. **Nothing else in the app can clear it** — no import of the wipe outside
 *      the card the owner presses.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { indexedDB, IDBKeyRange } from "fake-indexeddb";

(globalThis as unknown as { indexedDB: unknown }).indexedDB = indexedDB;
(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = IDBKeyRange;
(globalThis as unknown as { window: unknown }).window = globalThis;

test("a fresh start clears the books, keeps the boot markers, and lands on the wizard", async () => {
  const seed = await import("../lib/db/seed/index.ts");
  const fresh = await import("../lib/db/fresh-start.ts");
  const { getDb } = await import("../lib/db/index.ts");
  const db = getDb();

  // Only the sign-in pointer dies with the books: `seed_version` must survive or
  // the next open hands back the sample shop the owner just cleared.
  assert.equal(fresh.keepsMeta(seed.SESSION_META_KEY), false);
  assert.equal(fresh.keepsMeta(seed.SEED_META_KEY), true);
  assert.equal(fresh.keepsMeta(seed.DEMO_RETIRED_KEY), true);

  for (const table of db.tables) if (table.name !== "meta") await table.clear();
  await db.meta.clear();
  await seed.seedDatabase(true);

  const before = {
    businesses: await db.businesses.count(),
    products: await db.products.count(),
    sales: await db.sales.count(),
  };
  assert.ok(before.businesses > 0 && before.products > 0 && before.sales > 0, "the device has books");

  // 1. The copy is taken before anything is removed, and it is everything.
  const copy = await fresh.readDeviceBooks();
  assert.equal(copy.format, "hax-books");
  assert.equal(copy.version, 1);
  assert.equal(copy.counts.businesses, before.businesses);
  assert.equal(copy.counts.products, before.products);
  assert.equal(copy.tables.meta?.length, await db.meta.count(), "the markers travel with the copy");
  for (const table of db.tables) {
    assert.equal(copy.counts[table.name] ?? 0, await table.count(), `${table.name} is copied in full`);
  }
  assert.match(fresh.deviceBooksFileName(new Date(2026, 11, 6)), /^hax-books-2026-12-06\.json$/);

  // 2. The wipe itself.
  const result = await fresh.startFreshOnThisDevice();
  assert.ok(result.rows > 0, "rows were actually removed");
  assert.ok(result.tables > 0);
  for (const table of db.tables) {
    if (table.name === "meta") continue;
    assert.equal(await table.count(), 0, `${table.name} is empty`);
  }
  assert.equal(await db.meta.get(seed.SESSION_META_KEY), undefined, "the session pointed at a dead shop");
  assert.equal(await db.meta.get(seed.SEED_META_KEY).then((row) => row?.value), seed.SEED_VERSION);
  assert.equal(await fresh.freshStartNote(), result.at, "the wipe leaves a dated note");

  // 3. The next boot leaves the device empty rather than re-seeding it.
  const boot = await seed.seedIfNeeded();
  assert.equal(boot.seeded, false, "a cleared device is not handed a sample shop");
  assert.equal(await db.businesses.count(), 0, "…and the wizard is the only screen it can show");
  assert.equal(await seed.retireSampleShopOnce(), false, "there is nothing left to retire");

  // 4. Running it again on an empty device is harmless, not an error.
  const again = await fresh.startFreshOnThisDevice();
  assert.equal(again.rows, 0);
  assert.equal(again.tables, 0);
});

test("only the owner's card can clear the device", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const root = process.cwd();
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const src = fs.readFileSync(path.join(root, rel), "utf8");
        if (/startFreshOnThisDevice\s*\(/.test(src) && !rel.includes("lib/db/fresh-start.ts")) callers.push(rel);
      }
    }
  };
  for (const dir of ["app", "components", "features", "lib"]) walk(dir);

  assert.deepEqual(callers, ["features/settings/fresh-start-card.tsx"], "one door, and it is in Settings");

  const card = fs.readFileSync(path.join(root, "features/settings/fresh-start-card.tsx"), "utf8");
  // The typed word is the gate, and the copy button is not behind the dialog.
  assert.match(card, /FRESH_START_WORD/);
  assert.ok(card.indexOf("settings.freshBackup") < card.indexOf("<DialogContent"), "the copy sits outside the dialog");
  assert.match(card, /canManage/);

  const screen = fs.readFileSync(path.join(root, "features/settings/settings-screen.tsx"), "utf8");
  assert.match(screen, /<FreshStartCard canManage=\{canManage\}/);
  // Demo mode already rebuilds on every load; a second door there would lie.
  assert.match(screen, /!FRESH_START_ON_LOAD \? <FreshStartCard/);
});
