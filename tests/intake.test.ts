/**
 * Intake arithmetic, pinned.
 *
 * The scenario: a lorry brings five cartons of a hundred sachets and three sacks
 * of posho, and the delivery note ends in one number. These tests hold three
 * promises:
 *
 *   1. five cartons is five hundred pieces, never 5 and never a fraction;
 *   2. the batches created by that delivery add up to the invoice, to the
 *      shilling, including when the invoice does not divide evenly;
 *   3. "expiring in 30 days" never includes stock that has already expired.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  capitalAtRisk,
  daysUntil,
  expiryWindowOf,
  intakeMath,
  reconcileLineCosts,
  spreadInvoiceTotal,
} from "../lib/inventory/intake.ts";
import {
  presetByCode,
  rungsFor,
  suggestedPrice,
  roundToFriendly,
} from "../lib/inventory/presets.ts";
import { COST_SCALE } from "../lib/inventory/units.ts";

/* -------------------------------------------------------------------------- */
/* Bulk → base units                                                           */
/* -------------------------------------------------------------------------- */

test("five cartons of a hundred is five hundred pieces", () => {
  const math = intakeMath({ quantity: 5, multiplier: 100, lineCost: 80_000 });
  assert.equal(math.baseQty, 500);
  assert.equal(math.costPerPackage, 16_000);
  // 80 000 over 500 pieces is 160 a piece, held in micros so it stays exact.
  assert.equal(math.costPerBaseUnitMicros, 160 * COST_SCALE);
});

test("a sack of fifty kilos at 180 000 is 3.6000 a gram", () => {
  const math = intakeMath({ quantity: 1, multiplier: 50_000, lineCost: 180_000 });
  assert.equal(math.baseQty, 50_000);
  assert.equal(math.costPerBaseUnitMicros, 36_000);
  assert.equal(math.costPerBaseUnitMicros / COST_SCALE, 3.6);
});

test("three sacks are three sacks, not one", () => {
  const one = intakeMath({ quantity: 1, multiplier: 50_000, lineCost: 180_000 });
  const three = intakeMath({ quantity: 3, multiplier: 50_000, lineCost: 540_000 });
  assert.equal(three.baseQty, one.baseQty * 3);
  // Buying three at once must not change the cost of a gram.
  assert.equal(three.costPerBaseUnitMicros, one.costPerBaseUnitMicros);
});

test("profit per package uses the line's own cost, not the shelf average", () => {
  const math = intakeMath({
    quantity: 5,
    multiplier: 100,
    lineCost: 80_000,
    retailPrice: 20_000,
  });
  assert.equal(math.profitPerPackage, 4_000);
});

/* -------------------------------------------------------------------------- */
/* The invoice total                                                           */
/* -------------------------------------------------------------------------- */

test("spreading an invoice keeps every shilling and adds up exactly", () => {
  const spread = spreadInvoiceTotal([100_000, 50_000], 150_001);
  assert.equal(spread.reduce((a, b) => a + b, 0), 150_001);
  assert.deepEqual(spread, [100_001, 50_000]);
});

test("an invoice that does not divide evenly never loses a shilling", () => {
  const spread = spreadInvoiceTotal([1, 1, 1], 100);
  assert.equal(spread.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(spread, [34, 33, 33]);
});

test("weights of nothing split the invoice evenly", () => {
  const spread = spreadInvoiceTotal([0, 0, 0, 0], 10_000);
  assert.deepEqual(spread, [2_500, 2_500, 2_500, 2_500]);
});

test("an invoice lower than the lines is spread downwards, still exact", () => {
  const spread = spreadInvoiceTotal([60_000, 40_000], 90_000);
  assert.equal(spread.reduce((a, b) => a + b, 0), 90_000);
  assert.ok(spread.every((v) => v >= 0));
});

test("reconcileLineCosts is a no-op when the lines already match", () => {
  const result = reconcileLineCosts([50_000, 70_000], 120_000);
  assert.deepEqual(result.costs, [50_000, 70_000]);
  assert.equal(result.difference, 0);
});

test("reconcileLineCosts reports the difference and spreads it", () => {
  const result = reconcileLineCosts([50_000, 70_000], 121_000);
  assert.equal(result.lineSum, 120_000);
  assert.equal(result.difference, 1_000);
  assert.equal(result.costs.reduce((a, b) => a + b, 0), 121_000);
});

test("a null invoice total trusts the lines", () => {
  const result = reconcileLineCosts([12_500, 7_500], null);
  assert.deepEqual(result.costs, [12_500, 7_500]);
});

/* -------------------------------------------------------------------------- */
/* Expiry windows                                                              */
/* -------------------------------------------------------------------------- */

const NOW = new Date("2026-03-01T09:00:00Z");
const iso = (days: number) => {
  const d = new Date(NOW.getTime() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
};

test("days until expiry is counted from midnight, not from the clock", () => {
  assert.equal(daysUntil(iso(0), NOW), 0);
  assert.equal(daysUntil(iso(7), NOW), 7);
  assert.equal(daysUntil(iso(-2), NOW), -2);
});

test("the windows are nested: 30 is inside 60, 60 inside 90", () => {
  assert.equal(expiryWindowOf(iso(30), NOW), 30);
  assert.equal(expiryWindowOf(iso(31), NOW), 60);
  assert.equal(expiryWindowOf(iso(60), NOW), 60);
  assert.equal(expiryWindowOf(iso(61), NOW), 90);
  assert.equal(expiryWindowOf(iso(90), NOW), 90);
  assert.equal(expiryWindowOf(iso(91), NOW), null);
  assert.equal(expiryWindowOf(null, NOW), null);
});

test("expired stock is its own bucket, never part of the 30-day one", () => {
  assert.equal(expiryWindowOf(iso(-1), NOW), "expired");
  assert.equal(expiryWindowOf(iso(0), NOW), 30);
});

test("capital at risk values stock at what was paid and ignores empty batches", () => {
  const batches = [
    { expiry_date: iso(10), remaining_base_qty: 10_000, buying_cost_per_base_unit: 3.6 },
    { expiry_date: iso(45), remaining_base_qty: 5_000, buying_cost_per_base_unit: 2 },
    { expiry_date: iso(80), remaining_base_qty: 1_000, buying_cost_per_base_unit: 10 },
    { expiry_date: iso(-3), remaining_base_qty: 2_000, buying_cost_per_base_unit: 5 },
    { expiry_date: iso(10), remaining_base_qty: 0, buying_cost_per_base_unit: 99 },
    { expiry_date: null, remaining_base_qty: 7_000, buying_cost_per_base_unit: 99 },
  ];

  const thirty = capitalAtRisk(batches, 30, NOW);
  assert.equal(thirty.count, 1);
  assert.equal(thirty.units, 10_000);
  assert.equal(thirty.value, 36_000);

  // Expired stock has its own tab; counting it here would show the same loss
  // twice and would not match the rows the owner is looking at.
  const sixty = capitalAtRisk(batches, 60, NOW);
  assert.equal(sixty.count, 2); // 10d and 45d
  assert.equal(sixty.value, 36_000 + 10_000);

  const expired = capitalAtRisk(batches, "expired", NOW);
  assert.equal(expired.count, 1);
  assert.equal(expired.value, 10_000);

  const ninety = capitalAtRisk(batches, 90, NOW);
  assert.equal(ninety.count, 3);
  assert.equal(ninety.value, 36_000 + 10_000 + 10_000);
});

/* -------------------------------------------------------------------------- */
/* Presets                                                                     */
/* -------------------------------------------------------------------------- */

test("a quarter-kilo is priced above the same grams in a sack", () => {
  // 3.60 a gram: a quarter costs 900, a sack-gram costs 1 800 a kilo.
  const quarter = suggestedPrice(36_000, { multiplier: 250, share: 1.25 }, 25);
  const kilo = suggestedPrice(36_000, { multiplier: 1_000, share: 1.08 }, 25);
  assert.ok(quarter / 250 > kilo / 1_000, `${quarter}/250 vs ${kilo}/1 000`);
  assert.ok(quarter > 900, String(quarter));
});

test("a suggested price is a number a shopkeeper would say", () => {
  assert.equal(roundToFriendly(2_601), 2_700);
  assert.equal(roundToFriendly(16_240), 16_500);
  assert.equal(roundToFriendly(84_120), 84_500);
  assert.equal(roundToFriendly(0), 0);
});

test("a pharmacy template is not offered quarter-kilos", () => {
  const weight = rungsFor(presetByCode("weight_quarters"), false);
  assert.ok(weight.every((r) => r.multiplier >= 1_000), weight.map((r) => r.name).join(", "));
  const retail = rungsFor(presetByCode("weight_quarters"), true);
  assert.ok(retail.some((r) => r.multiplier === 250));
});

test("every preset ladder has exactly one default rung", () => {
  for (const code of ["piece_pack_carton", "weight_quarters", "bottle_crate", "single_piece"] as const) {
    const preset = presetByCode(code);
    assert.equal(preset.rungs.filter((r) => r.is_default).length, 1, code);
    assert.ok(preset.rungs.every((r) => Number.isInteger(r.multiplier) && r.multiplier > 0), code);
  }
});
