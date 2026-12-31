/**
 * Mixed-size receiving — cartons and loose bottles on the same delivery.
 *
 * The three examples from the brief are pinned here as plain arithmetic, because
 * this is the part of the screen that must never drift:
 *
 *   Rockboom   5 × Carton (24) @ 18 000 + 6 × Bottle @ 750      → 126 units, 94 500
 *   Rwenzori   2 × Carton (12) @ 18 000 + 3 × Bottle @ 1 500    →  27 units, 40 500
 *   Blue Band  3 × Box (12) @ 24 500 + 2 × Tin @ 2 041.666…     →  38 units, 77 583.33…
 *
 * Plus the rule behind them: twelve loose tins of Blue Band are 24 500 — not
 * 24 504 (rounding the tin up to 2 042 first) and not 24 492.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { SizeEntry } from "../lib/inventory/mixed-intake.ts";

const BEAT = 24_500 / 12; // what one Blue Band tin costs: 2 041.6666…

test("bulk and loose sizes add up on one delivery", async () => {
  const m = await import("../lib/inventory/mixed-intake.ts");

  const entry = (key: string, pieces: number, quantity: number, base: number): SizeEntry => ({
    key,
    pieces,
    quantity,
    packCost: base * pieces,
    lineCost: base * pieces * quantity,
    anchor: "pack",
  });

  /* Rockboom: cartons of 24 and six loose bottles. */
  const rockboom = [entry("r1", 24, 5, 750), entry("r2", 1, 6, 750)];
  const rock = m.intakeTotals(rockboom);
  assert.equal(rock.baseUnits, 126);
  assert.equal(rock.cost, 94_500);
  assert.equal(rock.roundedCost, 94_500);
  assert.equal(rock.rows, 2);

  /* Rwenzori: cartons of 12 and three loose bottles. */
  const rwenzori = [entry("w1", 12, 2, 1_500), entry("w2", 1, 3, 1_500)];
  const rw = m.intakeTotals(rwenzori);
  assert.equal(rw.baseUnits, 27);
  assert.equal(rw.cost, 40_500);

  /* Blue Band: boxes of 12 and two loose tins, at the unrounded tin price. */
  const blueband = [entry("b1", 12, 3, BEAT), entry("b2", 1, 2, BEAT)];
  const bb = m.intakeTotals(blueband);
  assert.equal(bb.baseUnits, 38);
  assert.equal(Math.round(bb.cost * 10_000) / 10_000, 77_583.3333);
  assert.equal(bb.roundedCost, 77_583);
  assert.equal(m.sizeCost(blueband[0]), 73_500);
});

test("a piece cost is never rounded before it is multiplied", async () => {
  const m = await import("../lib/inventory/mixed-intake.ts");

  // 24 500 ÷ 12 = 2 041.666…, and twelve of those are exactly 24 500.
  const tin: SizeEntry = {
    key: "tin",
    pieces: 1,
    packCost: BEAT,
    quantity: 12,
    lineCost: BEAT * 12,
    anchor: "pack",
  };
  assert.equal(m.sizeCost(tin), 24_500);
  assert.notEqual(m.sizeCost({ ...tin, packCost: 2_042 }), 24_500, "rounding the tin first is the bug");

  // A carton at 24 500 is a tin at 2 041.666… — the same number, said differently.
  assert.equal(m.sizeBaseCost({ pieces: 12, packCost: 24_500 }), BEAT);
  assert.equal(m.sizeBaseCost({ pieces: 1, packCost: BEAT }), BEAT);

  // 5 × 18 000 + 6 × 750: no shilling invented or lost across the two rows.
  const carton: SizeEntry = { ...tin, pieces: 24, packCost: 750 * 24, quantity: 5 };
  const loose: SizeEntry = { ...tin, pieces: 1, packCost: 750, quantity: 6 };
  assert.equal(m.sizeCost(carton), 90_000);
  assert.equal(m.sizeCost(loose), 4_500);
});

test("pack cost and line total are two ways into the same fact", async () => {
  const m = await import("../lib/inventory/mixed-intake.ts");
  const base: SizeEntry = {
    key: "s1",
    pieces: 1,
    quantity: 12,
    packCost: BEAT,
    lineCost: BEAT * 12,
    anchor: "pack",
  };

  // Typing the line total re-derives the pack cost, exactly.
  const fromLine = m.withLineCost(base, 24_500);
  assert.equal(fromLine.lineCost, 24_500);
  assert.equal(fromLine.packCost, 24_500 / 12);
  assert.equal(fromLine.anchor, "line");

  // …and typing the pack cost re-derives the line total.
  const fromPack = m.withPackCost(fromLine, 2_000);
  assert.equal(fromPack.packCost, 2_000);
  assert.equal(fromPack.lineCost, 24_000);
  assert.equal(fromPack.anchor, "pack");

  // A quantity change follows whichever was typed last.
  assert.equal(m.withQuantity(fromPack, 3).lineCost, 6_000, "anchored on the pack");
  const anchored = m.withQuantity(fromLine, 6);
  assert.equal(anchored.lineCost, 24_500, "anchored on the line");
  assert.equal(anchored.packCost, 24_500 / 6);

  // Changing the size of the pack re-prices one pack from the base cost.
  const resized = m.withPieces(base, 24);
  assert.equal(resized.pieces, 24);
  assert.equal(Math.round(resized.packCost), 49_000);
  assert.equal(resized.lineCost, resized.packCost * 12);
});

test("a pack cost is guessed from the newest delivery, never a rounded one", async () => {
  const m = await import("../lib/inventory/mixed-intake.ts");

  // The last lorry sets the price: 750 a bottle → 18 000 a carton of 24.
  assert.equal(m.suggestedPackCost({ pieces: 24, lastBatchBaseCost: 750 }), 18_000);
  assert.equal(m.suggestedPackCost({ pieces: 1, lastBatchBaseCost: 750 }), 750);
  // With no batch, the shelf average stands in.
  assert.equal(m.suggestedPackCost({ pieces: 12, averageBaseCost: 1_500 }), 18_000);
  // With neither, the product's own buying price, divided by its own pack.
  assert.equal(m.suggestedPackCost({ pieces: 24, costPrice: 36_000, defaultPackSize: 12 }), 72_000);
  // A tin priced from the box keeps every decimal.
  assert.equal(m.suggestedPackCost({ pieces: 1, lastBatchBaseCost: BEAT }), BEAT);
  assert.equal(m.suggestedPackCost({ pieces: 12, lastBatchBaseCost: BEAT }), 24_500);
  // Nothing to go on is zero, not NaN and not one shilling.
  assert.equal(m.suggestedPackCost({ pieces: 24 }), 0);
});

test("the weighted average the delivery leaves behind", async () => {
  const m = await import("../lib/inventory/mixed-intake.ts");

  // 100 tins at 2 000 plus 38 at 2 041.666… blends to 2 011.47…
  const blended = m.blendedBaseCost({
    onHand: 100,
    averageBaseCost: 2_000,
    addedUnits: 38,
    addedCost: 77_583.3333,
  });
  assert.equal(Math.round(blended * 100) / 100, 2_011.47);

  // An empty shelf takes the delivery's own price, with no rounding.
  assert.ok(
    Math.abs(
      m.blendedBaseCost({ onHand: 0, averageBaseCost: 0, addedUnits: 38, addedCost: 77_583.3333 }) - BEAT,
    ) < 1e-6,
  );
  assert.equal(m.blendedBaseCost({ onHand: 0, averageBaseCost: 0, addedUnits: 0, addedCost: 0 }), 0);
});

test("row rounding gives the drift to the largest fraction, and totals hold", async () => {
  const m = await import("../lib/inventory/mixed-intake.ts");
  const rows = [73_500, 4_083.3333];
  const rounded = m.rowRounding(rows, 77_583);
  assert.deepEqual(rounded, [73_500, 4_083], "the exact total is the one the invoice prints");
  assert.equal(rounded.reduce((a, b) => a + b, 0), 77_583);

  // Nothing to spread is left alone.
  assert.deepEqual(m.rowRounding([1_000, 2_000], 3_000), [1_000, 2_000]);
  assert.deepEqual(m.rowRounding([], 0), []);
});
