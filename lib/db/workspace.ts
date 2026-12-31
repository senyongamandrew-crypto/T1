/**
 * Two workspaces on one device: the shop, and a sandbox you can break.
 *
 * The books live in IndexedDB, so "let me look at the app with nothing in it"
 * used to mean one of two bad things — wiping a real shop, or opening a private
 * window that forgets everything the moment it closes. This is the third option:
 * a **fresh workspace** in its own database, started from a link, kept in the
 * tab's `sessionStorage` so every screen in that tab stays in it, and gone the
 * moment the tab is closed.
 *
 * The promises, because each one is easy to get wrong:
 *
 *   · **It cannot collide with a shop.** The sandbox is a different IndexedDB
 *     database (`hax_v1_fresh`), so no read, no write and no outbox row from the
 *     sandbox can reach the shop's tables or the other way round.
 *   · **It cannot follow you home.** The flag is `sessionStorage`, not a cookie
 *     and not `localStorage`: a new tab, a bookmark, the installed icon or the
 *     same browser tomorrow all open the real shop.
 *   · **It starts empty.** A new database has no tenant, so onboarding runs and
 *     nothing is invented — no sample shop, no placeholder business.
 *
 * `lib/db/index.ts` reads `databaseNameFor(currentWorkspace())` when it lazily
 * builds the singleton, which is why entering the sandbox reloads the page.
 */

import { DB_NAME } from "./schema";

/** Where the tab remembers which workspace it is in. Tab-scoped, never durable. */
export const WORKSPACE_STORAGE_KEY = "hax_workspace";

/** The only non-default value: anything else is the shop. */
export const FRESH_WORKSPACE = "fresh";

/** A separate database, not a separate schema — same stores, same migrations. */
export const FRESH_DB_NAME = `${DB_NAME}_fresh`;

export type Workspace = "shop" | "fresh";

/** Read back whatever storage said. Junk is the shop, never a surprise sandbox. */
export function workspaceOf(stored: unknown): Workspace {
  return stored === FRESH_WORKSPACE ? "fresh" : "shop";
}

/** The IndexedDB database a workspace reads and writes. */
export function databaseNameFor(workspace: Workspace): string {
  return workspace === "fresh" ? FRESH_DB_NAME : DB_NAME;
}

/** Is this tab in the sandbox? False during SSR, and false when storage is off. */
export function isFreshWorkspace(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return workspaceOf(window.sessionStorage.getItem(WORKSPACE_STORAGE_KEY)) === "fresh";
  } catch {
    // A browser with storage disabled simply never gets a sandbox.
    return false;
  }
}

/** Which workspace this tab is in, resolved from storage. */
export function currentWorkspace(): Workspace {
  return isFreshWorkspace() ? "fresh" : "shop";
}

/** Put this tab in the sandbox. The caller reloads so the singleton re-opens. */
export function enterFreshWorkspace(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(WORKSPACE_STORAGE_KEY, FRESH_WORKSPACE);
  } catch {
    /* storage disabled: the link still lands on an empty app for this load */
  }
}

/** Put this tab back on the shop's books. */
export function leaveFreshWorkspace(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(WORKSPACE_STORAGE_KEY);
  } catch {
    /* nothing stored, nothing to leave */
  }
}
