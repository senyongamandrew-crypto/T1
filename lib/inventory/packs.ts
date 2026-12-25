/**
 * Packs — the sizes a delivery actually arrives in.
 *
 * A duka buys "one carton" of Oner juice, and that carton holds 12 bottles in
 * Nakawa and 24 in Kikuubo; the same product may arrive as a 6-pack next month.
 * The till's ladder (`product_units`) is the *selling* shape and is deliberately
 * narrow — one name per pack size — while this module is the *buying* vocabulary
 * a shopkeeper uses at the counter: a short list of familiar presets, free text
 * for the label (Carton, Box, Crate, Bale, Tray, Packet, Sack) and a piece count
 * the owner types.
 *
 * Three rules, and why:
 *
 *   1. **A pack is a name plus a whole number of pieces.** "Carton (24 pcs)" is
 *      one value, not two columns the UI has to join. `packName()` writes it and
 *      `piecesOf()` reads it back, so an old row that only carried a name still
 *      resolves.
 *   2. **Pieces are >= 1 and whole.** Zero pieces is a pack that holds nothing;
 *      a fraction is a pack the phone cannot count into stock. `piecesProblem()`
 *      is the single validator both the form and the writer call.
 *   3. **Cost per piece is package cost ÷ pieces.** Not per base unit, not per
 *      line: the number the owner checks against the supplier's invoice.
 *
 * Pure: no database, no React, no rounding to a float's habits.
 */
import { COST_SCALE } from "./units";

/** The presets a shopkeeper recognises, in the order the dropdown lists them. */
export type PackPreset = {
  code: string;
  /** What the option reads in the dropdown. */
  label: string;
  /** Whole pieces in one of these. */
  pieces: number;
};

export const PACK_PRESETS: PackPreset[] = [
  { code: "single", label: "Single Piece", pieces: 1 },
  { code: "six", label: "6-Pack", pieces: 6 },
  { code: "ten", label: "10-Pack", pieces: 10 },
  { code: "dozen", label: "Dozen", pieces: 12 },
  { code: "crate", label: "Crate / Carton", pieces: 24 },
  { code: "carton", label: "Carton", pieces: 100 },
];

/** The labels the owner picks from when saving a custom pack. */
export const PACK_LABELS = [
  "Carton",
  "Box",
  "Crate",
  "Bale",
  "Tray",
  "Packet",
  "Sack",
  "6-Pack",
  "10-Pack",
  "Dozen",
  "Single Piece",
] as const;

/** A label as the owner typed it, without a count that is stored separately. */
export function cleanPackLabel(label: string): string {
  return label
    .replace(/\(\s*[\d.,]+\s*(?:pcs|pieces|bottles|tablets|sachets)?\s*\)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * The word that gets saved, when a preset offers two ("Crate / Carton").
 *
 * A dropdown may need to say "Crate / Carton" so both trades recognise it, but a
 * ladder row, a receipt and a batch note want one noun: "Carton (24 pcs)". The
 * last option wins, because "Crate / Carton" is written from the general to the
 * specific in both Luganda and English.
 */
export function packLabelForSave(label: string): string {
  const parts = label
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : label.trim();
}

/**
 * "Carton (24 pcs)" — the one string the dropdown, the receipt and the batch
 * note all print.
 *
 * A label that already carries a count ("Carton (24)") is kept as written, so a
 * shop used to its own naming sees exactly what it typed.
 */
export function packName(label: string, pieces: number): string {
  const base = label.trim();
  const count = Math.max(1, Math.round(pieces));
  // One piece is not a pack: "Single Piece" stays "Single Piece".
  if (count === 1) return base || "Single Piece";
  if (!base) return `Pack (${count} pcs)`;
  if (/\(\s*\d/.test(base) || /\d+\s*(?:pcs|pieces)\b/i.test(base)) return base;
  return `${base} (${count} pcs)`;
}

/** The pieces a pack name carries, or `fallback` when it does not say. */
export function piecesOf(name: string, fallback = 1): number {
  const paren = name.match(/\(\s*(\d+)\s*(?:pcs|pieces|bottles|tablets|sachets)?\s*\)/i);
  if (paren) return Math.max(1, Number(paren[1]));
  const trailing = name.match(/(\d+)\s*(?:pcs|pieces)\b/i);
  if (trailing) return Math.max(1, Number(trailing[1]));
  const dashed = name.match(/(\d+)-pack/i);
  if (dashed) return Math.max(1, Number(dashed[1]));
  // Words a shop uses instead of a digit.
  if (/\bdozen\b/i.test(name)) return 12;
  if (/\bsingle\b|\bpiece\b/i.test(name)) return 1;
  return Math.max(1, Math.round(fallback));
}

/** Why a piece count cannot be saved, or `null` when it can. */
export type PiecesProblem = "empty" | "zero" | "fraction" | "huge" | null;

export function piecesProblem(value: string | number): PiecesProblem {
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (raw === "") return "empty";
  if (!/^\d+$/.test(raw)) return "fraction";
  const pieces = Number(raw);
  if (!Number.isFinite(pieces) || pieces < 1) return "zero";
  // A million pieces in one pack is a typo, not a delivery.
  if (pieces > 1_000_000) return "huge";
  return null;
}

/** A validated piece count, or 1 — for display code that cannot throw. */
export function safePieces(value: string | number, fallback = 1): number {
  return piecesProblem(value) === null ? Math.round(Number(value)) : fallback;
}

/**
 * What one piece costs out of a package price.
 *
 *   24 500 for a carton of 24  ->  1 020.833333…
 *
 * Returned as a float for display; money is never *stored* from it — the batch
 * cost per base unit is the rounded figure the ledger keeps.
 */
export function costPerPiece(packageCost: number, pieces: number): number {
  const count = Math.max(1, Math.round(pieces));
  if (!Number.isFinite(packageCost) || packageCost <= 0) return 0;
  return packageCost / count;
}

/** The same figure in micros, which is how the stock engine carries cost. */
export function costPerPieceMicros(packageCost: number, pieces: number): number {
  const count = Math.max(1, Math.round(pieces));
  if (!Number.isFinite(packageCost) || packageCost <= 0) return 0;
  return Math.round((packageCost * COST_SCALE) / count);
}

/**
 * A selling price for a pack the product does not sell yet, taken from the
 * ladder it already has: the same shillings per piece the shop charges today.
 *
 * A 24-pack added to a shop that sells a 100 carton at 60 000 (600 a piece)
 * comes out at 14 400 — no new margin is invented by adding a buying pack.
 * When the product has no ladder at all, `fallbackPerPiece` (its cost, marked
 * up by the caller) is used, so the row is never written at 0.
 */
export function retailForPack(
  ladder: readonly { base_unit_multiplier: number; retail_price: number; is_default_sale_unit?: boolean }[],
  pieces: number,
  fallbackPerPiece = 0,
): number {
  const count = Math.max(1, Math.round(pieces));
  const priced = ladder.filter((r) => r.retail_price > 0 && r.base_unit_multiplier > 0);
  const reference =
    priced.find((r) => r.is_default_sale_unit) ??
    // The smallest rung is the closest to a piece price, so it lies the least
    // when a ladder only has cartons on it.
    [...priced].sort((a, b) => a.base_unit_multiplier - b.base_unit_multiplier)[0];

  const perPiece = reference ? reference.retail_price / reference.base_unit_multiplier : fallbackPerPiece;
  if (!Number.isFinite(perPiece) || perPiece <= 0) return 0;
  return Math.max(1, Math.round(perPiece * count));
}

/** Does this ladder already sell exactly this pack? */
export function packOnLadder(
  ladder: readonly { base_unit_multiplier: number }[],
  pieces: number,
): boolean {
  return ladder.some((r) => r.base_unit_multiplier === Math.max(1, Math.round(pieces)));
}

/* -------------------------------------------------------------------------- */
/* One row, one pack: deciding what an edit does to the ladder                */
/* -------------------------------------------------------------------------- */

/** The slice of a ladder row this module reasons about. */
export type LadderRung = {
  key: string;
  unit_name: string;
  base_unit_multiplier: number;
  retail_price: number;
};

/** What editing the pack row should do to the product's ladder. */
export type PackEdit =
  | { kind: "none" }
  | {
      kind: "rename";
      key: string;
      unit_name: string;
      base_unit_multiplier: number;
      /** True when the size changed, so the price has to follow the new pack. */
      repriced: boolean;
    }
  | { kind: "select"; key: string }
  | { kind: "add"; unit_name: string; pieces: number };

/**
 * Decide what the owner's edit means.
 *
 * The distinction is the whole reason this is a function and not four lines of
 * JSX: **typing** in the row redefines the pack already on screen (100 -> 24
 * renames that rung), while **picking** a pack from the dropdown points the row
 * at a size — selecting it when the product already sells it, adding it when the
 * delivery introduced something new.
 *
 * Two refusals keep the ladder honest:
 *   · a rename onto a size another rung already holds is skipped rather than
 *     written — the database refuses duplicate sizes, and half-typed numbers
 *     ("1" on the way to "12") pass through such sizes constantly;
 *   · a rename with nothing selected does nothing, because there is no row to
 *     rename yet.
 */
export function packEdit(
  rungs: readonly LadderRung[],
  currentKey: string | null,
  next: { label: string; pieces: number; code?: string | null },
  source: "pieces" | "label" | "preset",
): PackEdit {
  const pieces = Math.max(0, Math.round(next.pieces));
  if (pieces < 1) return { kind: "none" };
  const name = packName(packLabelForSave(next.label), pieces);
  const sameSize = (r: LadderRung) => Math.round(r.base_unit_multiplier) === pieces;
  const existing = rungs.find(sameSize);

  if (source === "pieces" || source === "label") {
    if (!currentKey) return { kind: "none" };
    const clash = rungs.some((r) => r.key !== currentKey && sameSize(r));
    if (clash) return { kind: "none" };
    return { kind: "rename", key: currentKey, unit_name: name, base_unit_multiplier: pieces, repriced: source === "pieces" };
  }

  if (existing) return { kind: "select", key: existing.key };
  return { kind: "add", unit_name: name, pieces };
}
