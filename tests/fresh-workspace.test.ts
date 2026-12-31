/**
 * The sandbox workspace — an empty app that cannot touch a shop's books.
 *
 * Three promises, each of which fails silently on its own:
 *
 *   1. **A different database.** `hax_v1_fresh`, never `hax_v1`: no table, no
 *      outbox row and no seed marker is shared with the shop.
 *   2. **Tab-scoped.** The flag lives in `sessionStorage`; a new tab, the
 *      installed icon or tomorrow's visit resolves to the shop.
 *   3. **Junk and silence both mean "shop".** A browser with storage disabled, or
 *      a value nobody wrote, must never land a shopkeeper in a sandbox.
 */
import test from "node:test";
import assert from "node:assert/strict";

test("the sandbox is its own database, and junk is the shop", async () => {
  const { DB_NAME } = await import("../lib/db/schema.ts");
  const { FRESH_DB_NAME, databaseNameFor, workspaceOf } = await import("../lib/db/workspace.ts");

  assert.equal(databaseNameFor("shop"), DB_NAME);
  assert.equal(databaseNameFor("fresh"), FRESH_DB_NAME);
  assert.notEqual(FRESH_DB_NAME, DB_NAME, "two databases, not two schemas");
  assert.equal(FRESH_DB_NAME.startsWith(DB_NAME), true, "…named so the shop's own is recognisable");

  assert.equal(workspaceOf("fresh"), "fresh");
  assert.equal(workspaceOf("shop"), "shop");
  assert.equal(workspaceOf(null), "shop");
  assert.equal(workspaceOf(undefined), "shop");
  assert.equal(workspaceOf("FRESH"), "shop", "an exact value, not a fuzzy one");
  assert.equal(workspaceOf(1), "shop");
});

test("entering and leaving the sandbox is a tab-scoped decision", async () => {
  const ws = await import("../lib/db/workspace.ts");

  const memory = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, String(value)),
      removeItem: (key: string) => void memory.delete(key),
    },
  };

  assert.equal(ws.isFreshWorkspace(), false, "a tab with nothing stored is a shop");
  assert.equal(ws.currentWorkspace(), "shop");

  ws.enterFreshWorkspace();
  assert.equal(memory.get(ws.WORKSPACE_STORAGE_KEY), "fresh");
  assert.equal(ws.isFreshWorkspace(), true);
  assert.equal(ws.currentWorkspace(), "fresh");
  assert.equal(ws.enterFreshWorkspace(), undefined, "entering twice is not an error");

  ws.leaveFreshWorkspace();
  assert.equal(ws.isFreshWorkspace(), false, "leaving puts the tab back on the shop");
  assert.equal(memory.has(ws.WORKSPACE_STORAGE_KEY), false, "and removes the flag entirely");

  // Storage that throws (private mode, a locked-down phone) is a shop, never a
  // crash and never a sandbox.
  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    },
  };
  assert.equal(ws.isFreshWorkspace(), false);
  assert.doesNotThrow(() => ws.enterFreshWorkspace());
  assert.doesNotThrow(() => ws.leaveFreshWorkspace());
  assert.equal(ws.currentWorkspace(), "shop");
});

test("only the database name is per-workspace; the schema is shared", async () => {
  const fs = await import("node:fs");
  const index = fs.readFileSync("lib/db/index.ts", "utf8");
  // The singleton asks the workspace which database to open…
  assert.match(index, /new HaxDatabase\(databaseNameFor\(currentWorkspace\(\)\)\)/);
  // …and every store still comes from one schema list.
  assert.match(index, /constructor\(name: string = DB_NAME\)/);

  const route = fs.readFileSync("app/fresh/page.tsx", "utf8");
  assert.match(route, /enterFreshWorkspace\(\)/);
  assert.match(route, /window\.location\.replace/, "a full load, so the singleton re-opens");

  const banner = fs.readFileSync("components/shell/fresh-workspace-banner.tsx", "utf8");
  assert.match(banner, /leaveFreshWorkspace\(\)/);
  assert.match(banner, /fresh\.banner/);

  const shell = fs.readFileSync("components/shell/app-shell.tsx", "utf8");
  assert.match(shell, /<FreshWorkspaceBanner \/>/);
});
