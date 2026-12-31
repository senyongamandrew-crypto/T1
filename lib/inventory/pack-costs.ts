/**
 * What a shop last paid for a *package* — the price a supplier actually quotes.
 *
 * A base-unit average cannot remember a pack price. A crate of 24 at 18 000 and
 * six loose bottles at 750 blend into one number per bottle, and the next
 * delivery of cartons has to re-derive 18 000 — which is fine until the supplier
 * charges 17 500 for the crate because the shop is buying five. The pack price is
 * a fact the shop knows and the average cannot hold, so it is kept.
 *
 * It lives in the `meta` store rather than on `product_units`: this is a
 * convenience for filling a form, not a ledger fact — the money that matters is
 * in the batch that `receiveStock` wrote — and a `meta` row costs no schema
 * version, no migration and no sync conflict. A device that loses it loses a
 * prefilled price, never a shilling of stock value.
 *
 * Shape: `{ [productId]: { [piecesPerPack]: UGX per pack } }`, with the piece
 * count as the key so a carton renamed to "Box" still finds its price.
 */
import { getDb, hasIndexedDb } from "@/lib/db";
import { getMeta, setMeta } from "@/lib/db";

/** One key for the whole book — a row per product would be a table by stealth. */
export const PACK_COST_META_KEY = "pack_costs_v1";

export type PackCostBook = Record<string, Record<string, number>>;

/** A remembered pack price, or null when the shop has never set one. */
export function savedPackCost(book: PackCostBook, productId: string, pieces: number): number | null {
  const size = Math.max(1, Math.round(pieces));
  const cost = book[productId]?.[String(size)];
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null;
}

/**
 * Write pack prices into a copy of the book. Pure, so the merge rule is testable:
 * a later price wins, a zero is a real price (a free sample) and is kept, and an
 * untouched product is left exactly as it was.
 */
export function mergePackCosts(
  book: PackCostBook,
  productId: string,
  entries: readonly { pieces: number; cost: number }[],
): PackCostBook {
  if (entries.length === 0) return book;
  const sizes: Record<string, number> = { ...(book[productId] ?? {}) };
  for (const entry of entries) {
    const pieces = Math.max(1, Math.round(entry.pieces));
    if (!Number.isFinite(entry.cost) || entry.cost < 0) continue;
    // Four decimals is the same precision a batch cost keeps; a tin's
    // 2 041.6667 must survive the round trip or twelve of them drift.
    sizes[String(pieces)] = Math.round(entry.cost * 10_000) / 10_000;
  }
  return { ...book, [productId]: sizes };
}

/** Read the book from this device. A device with none gets an empty one. */
export async function readPackCosts(): Promise<PackCostBook> {
  if (!hasIndexedDb()) return {};
  const stored = await getMeta<PackCostBook>(PACK_COST_META_KEY);
  return stored && typeof stored === "object" ? stored : {};
}

/**
 * Remember what this delivery paid per package, so the next one auto-fills.
 *
 * Read-modify-write in one Dexie transaction: two products received from the same
 * lorry are written together, and a second sheet open in another tab cannot drop
 * the first one's prices.
 */
export async function rememberPackCosts(
  productId: string,
  entries: readonly { pieces: number; cost: number }[],
): Promise<PackCostBook> {
  if (!hasIndexedDb() || entries.length === 0) return readPackCosts();
  const db = getDb();
  let next: PackCostBook = {};
  await db.transaction("rw", db.meta, async () => {
    const stored = await db.meta.get(PACK_COST_META_KEY);
    const book = (stored?.value as PackCostBook | undefined) ?? {};
    next = mergePackCosts(book && typeof book === "object" ? book : {}, productId, entries);
    await setMeta(PACK_COST_META_KEY, next);
  });
  return next;
}
