/**
 * Packs, pinned.
 *
 * The scenario: a duka in Kikuubo restocks Oner Apple 500ml. It has always
 * bought cartons of 100; today the supplier sends cartons of 24 at 24 500 each,
 * and the owner wants the counter to say "UGX 1 020.83 a bottle" right there and
 * then — and wants the 24-carton to still be there the next time the same juice
 * arrives, without every other product growing a 24-carton it does not have.
 *
 * These tests pin the four things that can go wrong in that story: the name the
 * pack carries, the number read back out of it, the cost per piece, and the
 * refusal of a pack that holds nothing.
 *
 *   npm test        # node --import tsx --test tests/*.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  PACK_LABELS,
  PACK_PRESETS,
  cleanPackLabel,
  costPerPiece,
  costPerPieceMicros,
  packName,
  packOnLadder,
  piecesOf,
  piecesProblem,
  retailForPack,
  safePieces,
} from "@/lib/inventory/packs";
import { COST_SCALE } from "@/lib/inventory/units";

test("the dropdown offers the six presets a shopkeeper recognises", () => {
  assert.deepEqual(
    PACK_PRESETS.map((p) => [p.label, p.pieces]),
    [
      ["Single Piece", 1],
      ["6-Pack", 6],
      ["10-Pack", 10],
      ["Dozen", 12],
      ["Crate / Carton", 24],
      ["Carton", 100],
    ],
  );
  // Codes are what the UI stores in its select; duplicates would shadow options.
  assert.equal(new Set(PACK_PRESETS.map((p) => p.code)).size, PACK_PRESETS.length);
  // Every preset is a pack you can actually save.
  for (const preset of PACK_PRESETS) assert.equal(piecesProblem(preset.pieces), null);
});

test("the custom labels cover carton, box, crate, bale, tray, packet and sack", () => {
  for (const label of ["Carton", "Box", "Crate", "Bale", "Tray", "Packet", "Sack"]) {
    assert.ok((PACK_LABELS as readonly string[]).includes(label), `missing ${label}`);
  }
});

test('"Carton (24 pcs)" is one value: written by packName, read back by piecesOf', () => {
  assert.equal(packName("Carton", 24), "Carton (24 pcs)");
  assert.equal(piecesOf(packName("Carton", 24)), 24);
  assert.equal(packName("Box", 6), "Box (6 pcs)");
  assert.equal(piecesOf(packName("Box", 6)), 6);
  // A blank label still produces something the ladder accepts.
  assert.equal(packName("   ", 12), "Pack (12 pcs)");
  // One piece is not a pack, so no "(1 pcs)" ever reaches a receipt.
  assert.equal(packName("Single Piece", 1), "Single Piece");
  assert.equal(packName("   ", 1), "Single Piece");
});

test("a label the shop already counts is kept exactly as typed", () => {
  assert.equal(packName("Crate (24)", 24), "Crate (24)");
  assert.equal(packs24(), true);
  function packs24() {
    return piecesOf("Crate (24)") === 24;
  }
});

test("old rows that only carry a name still resolve their pieces", () => {
  assert.equal(piecesOf("10-Pack"), 10);
  assert.equal(piecesOf("Dozen"), 12, "a dozen says twelve without a count");
  assert.equal(piecesOf("Carton"), 1, "no count anywhere falls back");
  assert.equal(piecesOf("Carton", 24), 24);
});

test("cleaning a label drops the count so it can be re-counted", () => {
  assert.equal(cleanPackLabel("Carton (24 pcs)"), "Carton");
  assert.equal(cleanPackLabel("  Bale ( 12 ) "), "Bale");
  assert.equal(cleanPackLabel("Tray"), "Tray");
});

test("empty, zero, fractional and absurd piece counts are blocked", () => {
  assert.equal(piecesProblem(""), "empty");
  assert.equal(piecesProblem("   "), "empty");
  assert.equal(piecesProblem(0), "zero");
  assert.equal(piecesProblem("0"), "zero");
  assert.equal(piecesProblem("-3"), "fraction");
  assert.equal(piecesProblem("2.5"), "fraction");
  assert.equal(piecesProblem("abc"), "fraction");
  assert.equal(piecesProblem("1500000"), "huge");
  assert.equal(piecesProblem("1 500"), "fraction", "spaces are not digits");
  assert.equal(piecesProblem(1), null);
  assert.equal(piecesProblem("24"), null);
});

test("safePieces never lets a bad count into arithmetic", () => {
  assert.equal(safePieces("24"), 24);
  assert.equal(safePieces(""), 1);
  assert.equal(safePieces("0"), 1);
  // Explicit fallbacks win when the count is unusable.
  assert.equal(safePieces("", 100), 100);
});

test("cost per piece is package cost divided by pieces", () => {
  // The brief's own example: 24 500 / 24 = 1 020.83.
  assert.equal(costPerPiece(24_500, 24).toFixed(2), "1020.83");
  assert.equal(costPerPiece(12_000, 12), 1000);
  assert.equal(costPerPiece(500, 1), 500);
  // A free or malformed line is zero, not NaN or Infinity.
  assert.equal(costPerPiece(0, 24), 0);
  assert.equal(costPerPiece(-100, 24), 0);
  assert.equal(costPerPiece(24_500, 0), 24_500, "0 pieces is treated as 1, never a divide-by-zero");
});

test("the same division in micros is what the ledger keeps", () => {
  assert.equal(costPerPieceMicros(24_500, 24), Math.round((24_500 * COST_SCALE) / 24));
  assert.equal(costPerPieceMicros(24_500, 24), 10_208_333, "24 500 x 10 000 / 24, rounded");
  assert.equal(costPerPieceMicros(0, 24), 0);
});

test("a new pack is priced off the ladder the shop already sells on", () => {
  const ladder = [
    { base_unit_multiplier: 1, retail_price: 1_500, is_default_sale_unit: true },
    { base_unit_multiplier: 100, retail_price: 135_000 },
  ];
  // 1 500 a piece stays 1 500 a piece in a 24-pack: no margin invented.
  assert.equal(retailForPack(ladder, 24), 36_000);
  // With no default marked, the smallest rung is the safest reference.
  assert.equal(
    retailForPack(
      [
        { base_unit_multiplier: 100, retail_price: 135_000 },
        { base_unit_multiplier: 6, retail_price: 8_400 },
      ],
      24,
    ),
    33_600,
  );
});

test("an unpriced ladder falls back to cost, and never writes a zero price", () => {
  assert.equal(retailForPack([], 24, 1_020), 24_480);
  assert.equal(retailForPack([], 24, 0), 0, "caller refuses to save a 0-price pack");
  assert.equal(retailForPack([{ base_unit_multiplier: 100, retail_price: 0 }], 24, 0), 0);
});

test("the ladder knows when it already sells this size", () => {
  const ladder = [{ base_unit_multiplier: 1 }, { base_unit_multiplier: 24 }];
  assert.equal(packOnLadder(ladder, 24), true);
  assert.equal(packOnLadder(ladder, 12), false);
  // Sizes are compared as whole pieces, so "24.4" cannot sneak a duplicate in.
  assert.equal(packOnLadder(ladder, 24.4), true);
});

test("a delivery of 24-cartons lands 24 pieces each, not 100", async () => {
  const { intakeMath } = await import("@/lib/inventory/intake");
  // Three cartons the owner re-counted to 24, at 24 500 each = 73 500 on the note.
  const math = intakeMath({ quantity: 3, multiplier: safePieces("24"), lineCost: 73_500 });
  assert.equal(math.baseQty, 72);
  assert.equal(math.costPerPackage, 24_500);
  assert.equal(costPerPiece(math.costPerPackage, 24).toFixed(2), "1020.83");
  assert.equal((math.costPerBaseUnitMicros / COST_SCALE).toFixed(4), "1020.8333");

  // The same money arriving as cartons of 100 is a different shelf.
  const asHundreds = intakeMath({ quantity: 3, multiplier: 100, lineCost: 73_500 });
  assert.equal(asHundreds.baseQty, 300);
  assert.equal(costPerPiece(asHundreds.costPerPackage, 100).toFixed(2), "245.00");
});

test('a two-word preset saves as one noun: "Crate / Carton" -> "Carton"', async () => {
  const { packLabelForSave } = await import("@/lib/inventory/packs");
  assert.equal(packLabelForSave("Crate / Carton"), "Carton");
  assert.equal(packLabelForSave("Carton"), "Carton");
  assert.equal(packLabelForSave("  Box  "), "Box");
  assert.equal(packName(packLabelForSave("Crate / Carton"), 24), "Carton (24 pcs)");
});

test("typing 24 where a carton of 100 stood renames that rung, and reprices it", async () => {
  const { packEdit } = await import("@/lib/inventory/packs");
  const rungs = [
    { key: "a", unit_name: "Single Piece", base_unit_multiplier: 1, retail_price: 1_500 },
    { key: "b", unit_name: "Carton (100 pcs)", base_unit_multiplier: 100, retail_price: 135_000 },
  ];
  const edit = packEdit(rungs, "b", { label: "Carton", pieces: 24 }, "pieces");
  assert.deepEqual(edit, {
    kind: "rename",
    key: "b",
    unit_name: "Carton (24 pcs)",
    base_unit_multiplier: 24,
    repriced: true,
  });
  // Renaming only ("Carton" -> "Box") never reprices: the size did not move.
  assert.deepEqual(packEdit(rungs, "b", { label: "Box", pieces: 100 }, "label"), {
    kind: "rename",
    key: "b",
    unit_name: "Box (100 pcs)",
    base_unit_multiplier: 100,
    repriced: false,
  });
});

test("a half-typed size never overwrites another pack", async () => {
  const { packEdit } = await import("@/lib/inventory/packs");
  const rungs = [
    { key: "a", unit_name: "Single Piece", base_unit_multiplier: 1, retail_price: 1_500 },
    { key: "b", unit_name: "Carton (100 pcs)", base_unit_multiplier: 100, retail_price: 135_000 },
  ];
  // Typing "1" on the way to "12" must not eat the single-piece rung.
  assert.deepEqual(packEdit(rungs, "b", { label: "Carton", pieces: 1 }, "pieces"), { kind: "none" });
  // 12 is free, so the carton may become one.
  assert.equal(packEdit(rungs, "b", { label: "Dozen", pieces: 12 }, "pieces").kind, "rename");
});

test("picking a size the ladder holds selects it; a new size is added with its count", async () => {
  const { packEdit } = await import("@/lib/inventory/packs");
  const rungs = [
    { key: "a", unit_name: "Single Piece", base_unit_multiplier: 1, retail_price: 1_500 },
    { key: "b", unit_name: "Dozen (12 pcs)", base_unit_multiplier: 12, retail_price: 16_200 },
  ];
  assert.deepEqual(packEdit(rungs, "a", { label: "Dozen", pieces: 12 }, "preset"), { kind: "select", key: "b" });
  assert.deepEqual(packEdit(rungs, "a", { label: "Bale", pieces: 30 }, "preset"), {
    kind: "add",
    unit_name: "Bale (30 pcs)",
    pieces: 30,
  });
  // "Crate / Carton" is a dropdown word, not a receipt word.
  assert.deepEqual(packEdit(rungs, "a", { label: "Crate / Carton", pieces: 24 }, "preset"), {
    kind: "add",
    unit_name: "Carton (24 pcs)",
    pieces: 24,
  });
});

test("an empty pieces box edits nothing at all", async () => {
  const { packEdit } = await import("@/lib/inventory/packs");
  const rungs = [{ key: "b", unit_name: "Carton (100 pcs)", base_unit_multiplier: 100, retail_price: 135_000 }];
  assert.deepEqual(packEdit(rungs, "b", { label: "Carton", pieces: 0 }, "pieces"), { kind: "none" });
  assert.deepEqual(packEdit(rungs, null, { label: "Carton", pieces: 24 }, "pieces"), { kind: "none" });
});
