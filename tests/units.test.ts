/**
 * Base-unit arithmetic, pinned.
 *
 * The scenario these tests exist for is the ordinary one in a Ugandan duka:
 * a customer buys a sack of posho, three half-kilos and a quarter-kilo. The
 * shelf must lose exactly 51 750 grams — not 51 749.99, not 52 000, and not
 * "one sack and a bit". If that number is ever wrong, every profit figure the
 * owner sees is wrong too.
 *
 * Note on the brief: PROMPT 1 asks for "52 250 g exactly", but 50 000 + 1500
 * + 250 is 51 750. The extra 500 g cannot come from anywhere, so the
 * arithmetic — not the brief's typo — is what is pinned here.
 *
 *   npm test        # node --import tsx --test tests/*.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  COST_SCALE,
  UnitError,
  calculateWeightedCost,
  costPerBaseUnit,
  fromBaseUnits,
  lineTotal,
  marginPerBaseUnit,
  splitBaseUnits,
  toBaseUnits,
  totalBaseUnits,
  unitPriceForQuantity,
  valueOfBaseUnits,
} from "../lib/inventory/units.ts";
import {
  planBatchConsumption,
  planShelfTake,
  reconstructedBatch,
  fefoOrder,
  StockError,
} from "../lib/inventory/stock.ts";

/** A 50 kg sack of posho: 50 000 base grams, bought for UGX 180 000. */
const SACK = { name: "Sack 50kg", multiplier: 50_000, retail: 160_000 };
const HALF = { name: "Half Kg (500g)", multiplier: 500, retail: 1_800 };
const QUARTER = { name: "Quarter Kg (250g)", multiplier: 250, retail: 1_000 };
const TWO_KG = { name: "2 Kg", multiplier: 2_000, retail: 6_500 };

const BASKET = [SACK, HALF, HALF, HALF, QUARTER]; // 1 sack + 3 half-kg + 1 quarter-kg
const BASKET_GRAMS = 51_750;

test("packages convert to base units exactly", () => {
  assert.equal(toBaseUnits(1, SACK.multiplier), 50_000);
  assert.equal(toBaseUnits(3, HALF.multiplier), 1_500);
  assert.equal(toBaseUnits(1, QUARTER.multiplier), 250);
  assert.equal(toBaseUnits(0, SACK.multiplier), 0);
});

test("1 sack + 3 half-kgs + 1 quarter-kg is 51 750 g, with no rounding anywhere", () => {
  const lines = BASKET.map((unit) => ({
    quantity: unit === SACK ? 1 : unit === QUARTER ? 1 : 1,
    baseUnitMultiplier: unit.multiplier,
  }));

  for (const line of lines) {
    const base = toBaseUnits(line.quantity, line.baseUnitMultiplier);
    assert.ok(Number.isInteger(base), `${base} must be a whole number of grams`);
  }

  assert.equal(totalBaseUnits(lines), BASKET_GRAMS);
  // The same basket added in a different order must land on the same gram.
  assert.equal(totalBaseUnits([...lines].reverse()), BASKET_GRAMS);
});

test("a basket of 1 000 mixed packs does not drift by a single gram", () => {
  // 1000 rounds of the same basket would be the pattern of a busy month. In
  // floating point 500 × 0.25 loses precision; in integers it cannot.
  let grams = 0;
  for (let i = 0; i < 1_000; i += 1) {
    grams += totalBaseUnits(BASKET.map((u) => ({ quantity: 1, baseUnitMultiplier: u.multiplier })));
  }
  assert.equal(grams, BASKET_GRAMS * 1_000);
  assert.ok(Number.isSafeInteger(grams));
});

test("base units break back down into whole packs plus a remainder", () => {
  assert.deepEqual(fromBaseUnits(51_750, 50_000), { whole: 1, remainder: 1_750, exact: false });
  assert.deepEqual(fromBaseUnits(50_000, 50_000), { whole: 1, remainder: 0, exact: true });
  assert.deepEqual(fromBaseUnits(0, 250), { whole: 0, remainder: 0, exact: true });
});

test("a base quantity splits into the packages a shopkeeper would name", () => {
  // 51 750 g said out loud: one sack, three half-kilos, one quarter.
  const parts = splitBaseUnits(BASKET_GRAMS, [50_000, 2_000, 500, 250]);
  assert.deepEqual(parts, [
    { multiplier: 50_000, packages: 1 },
    { multiplier: 500, packages: 3 },
    { multiplier: 250, packages: 1 },
  ]);
  // Rebuilding from the parts must give back the exact base quantity. The 2 Kg
  // pack is skipped by splitBaseUnits because 1 750 g cannot fill one.
  const rebuilt = parts.reduce((sum, p) => sum + p.packages * p.multiplier, 0);
  assert.equal(rebuilt, BASKET_GRAMS);
});

test("bulk cost becomes a per-gram cost without losing the decimals", () => {
  // UGX 180 000 for 50 000 g is 3.6 shillings a gram. Stored in micros, that
  // is 36 000, and it is exact.
  assert.equal(costPerBaseUnit(180_000, 50_000), 36_000);
  assert.equal(costPerBaseUnit(180_000, 50_000) / COST_SCALE, 3.6);
  // 51 750 g of posho at 3.6 a gram is UGX 186 300 — the shelf value of the
  // exact basket we are selling.
  assert.equal(valueOfBaseUnits(BASKET_GRAMS, 36_000), 186_300);
});

test("weighted average blends two deliveries and rounds only at the end", () => {
  const blended = calculateWeightedCost({
    onHandBase: 100_000, // 100 kg already on the shelf
    averageCostMicros: 36_000, // at 3.6000/g
    receivedBase: 50_000, // a fresh 50 kg sack
    receivedCostMicros: 42_000, // at 4.2000/g
  });
  // (100 000 × 36 000 + 50 000 × 42 000) / 150 000 = 38 000 micros = 3.8000
  assert.equal(blended.totalBase, 150_000);
  assert.equal(blended.avgCostMicros, 38_000);
  assert.equal(blended.valueMicros, 5_700_000_000);
});

test("a delivery onto an empty shelf takes the supplier's price, unrounded", () => {
  const fresh = calculateWeightedCost({
    onHandBase: 0,
    averageCostMicros: 0,
    receivedBase: 50_000,
    receivedCostMicros: 36_000,
  });
  assert.equal(fresh.avgCostMicros, 36_000);
  assert.equal(fresh.valueMicros, 1_800_000_000);
});

test("twenty deliveries never drift the average by a shilling", () => {
  let qty = 0;
  let avg = 0;
  for (let i = 0; i < 20; i += 1) {
    // Same sack price every time: the average must not move at all.
    const next = calculateWeightedCost({
      onHandBase: qty,
      averageCostMicros: avg,
      receivedBase: 50_000,
      receivedCostMicros: 36_000,
    });
    qty = next.totalBase;
    avg = next.avgCostMicros;
  }
  assert.equal(qty, 1_000_000); // one tonne of posho
  assert.equal(avg, 36_000);
});

test("the wholesale tier only applies at its threshold", () => {
  const sugar = { retail_price: 5_000, wholesale_price: 4_700, wholesale_min_qty: 5 };
  assert.equal(unitPriceForQuantity(sugar, 1), 5_000);
  assert.equal(unitPriceForQuantity(sugar, 4), 5_000);
  assert.equal(unitPriceForQuantity(sugar, 5), 4_700);
  assert.equal(unitPriceForQuantity(sugar, 40), 4_700);
  // A price with no threshold must never leak into a retail sale.
  assert.equal(unitPriceForQuantity({ retail_price: 5_000, wholesale_price: 4_000 }, 99), 5_000);
});

test("line money is whole shillings", () => {
  assert.equal(lineTotal(3, 1_800), 5_400);
  assert.equal(lineTotal(12, 4_700), 56_400);
  assert.ok(Number.isInteger(lineTotal(7, 1_333)));
});

test("margin per base unit compares revenue and cost in the same unit", () => {
  // A 250 g quarter sold for UGX 1 000 is 4 UGX per gram of revenue (40 000
  // micros) against 3.6 of cost (36 000): 4 000 micros of margin per gram.
  assert.equal(marginPerBaseUnit(1_000, 250, 36_000), 4_000);
  // A kilo at 6 500 is 6.5 per gram (65 000 micros) − 36 000 = 29 000 micros.
  assert.equal(marginPerBaseUnit(6_500, 1_000, 36_000), 29_000);
});

test("fractional or malformed quantities are refused, not rounded", () => {
  assert.throws(() => toBaseUnits(1.5, 1_000), UnitError);
  assert.throws(() => toBaseUnits(-1, 1_000), UnitError);
  assert.throws(() => toBaseUnits(1, 0), UnitError);
  assert.throws(() => toBaseUnits(1, 2.5), UnitError);
  assert.throws(() => fromBaseUnits(10, 0), UnitError);
  assert.throws(() => costPerBaseUnit(100, 0), UnitError);
  assert.throws(() => valueOfBaseUnits(10, -1), UnitError);
});

test("batches are consumed first-expired-first-out", () => {
  const batches = [
    { id: "b-later", remaining_base_qty: 5_000, expiry_date: "2026-09-01", received_at: "2026-01-02" },
    { id: "b-soon", remaining_base_qty: 2_000, expiry_date: "2026-02-01", received_at: "2026-01-05" },
    { id: "b-none", remaining_base_qty: 3_000, expiry_date: null, received_at: "2025-12-20" },
  ];
  // Dated stock goes first; stock that never expires is only touched once the
  // dated batches are gone (there is no rush to sell it).
  assert.deepEqual(
    fefoOrder(batches).map((b) => b.id),
    ["b-soon", "b-later", "b-none"],
  );
  assert.deepEqual(planBatchConsumption(batches, 3_000), [
    { batch_id: "b-soon", taken: 2_000 },
    { batch_id: "b-later", taken: 1_000 },
  ]);
});

test("selling 1 sack + 3 half-kgs + 1 quarter-kg deducts exactly 51 750 g", () => {
  const shelf = {
    quantityOnHand: 120_000, // 120 kg of posho in the store
    batches: [
      { id: "bat-old", remaining_base_qty: 20_000, expiry_date: null, received_at: "2025-11-01" },
      { id: "bat-new", remaining_base_qty: 100_000, expiry_date: null, received_at: "2025-12-01" },
    ],
    baseQty: totalBaseUnits(
      BASKET.map((u) => ({ quantity: 1, baseUnitMultiplier: u.multiplier })),
    ),
  };

  const plan = planShelfTake(shelf);

  assert.equal(plan.baseQty, 51_750);
  assert.equal(plan.quantityBefore - plan.quantityAfter, 51_750);
  assert.equal(plan.quantityAfter, 68_250);
  assert.ok(Number.isInteger(plan.quantityAfter));

  // The oldest delivery goes first: 20 kg from bat-old, 31.75 kg from bat-new.
  assert.deepEqual(plan.takes, [
    { batch_id: "bat-old", taken: 20_000 },
    { batch_id: "bat-new", taken: 31_750 },
  ]);
  const remaining = plan.batches.reduce((sum, b) => sum + b.remaining_base_qty, 0);
  assert.equal(remaining, plan.quantityAfter);
});

test("a shelf with more stock than its batches still sells, and says which batch paid", () => {
  // A legacy shelf (seeded before batches existed) must not stop a real sale.
  const plan = planShelfTake({
    quantityOnHand: 60_000,
    batches: [{ id: "bat-1", remaining_base_qty: 10_000, expiry_date: null, received_at: "2025-12-01" }],
    baseQty: BASKET_GRAMS,
  });
  assert.equal(plan.quantityAfter, 60_000 - BASKET_GRAMS);
  assert.deepEqual(plan.takes, [{ batch_id: "bat-1", taken: BASKET_GRAMS }]);
});

test("a shelf whose batches are missing still sells, and admits what it cannot explain", () => {
  // The bug a brand-new shop hit at the counter: a starter catalogue counted
  // onto the shelf with no opening batch behind it. The shelf is the truth, so
  // the sale stands — the shortfall is reported, not thrown.
  const plan = planShelfTake({ quantityOnHand: 5, batches: [], baseQty: 1 });
  assert.equal(plan.quantityAfter, 4);
  assert.deepEqual(plan.takes, []);
  assert.equal(plan.unexplained, 1, "one unit left the shelf with no batch to name it");

  // Batches that exist but are empty are the same story.
  const exhausted = planShelfTake({
    quantityOnHand: 5,
    batches: [{ id: "bat-empty", remaining_base_qty: 0, expiry_date: null, received_at: "2025-11-01" }],
    baseQty: 2,
  });
  assert.equal(exhausted.quantityAfter, 3);
  assert.deepEqual(exhausted.takes, []);
  assert.equal(exhausted.unexplained, 2);

  // The reconstruction the till writes for that shortfall explains the shelf.
  const rebuilt = reconstructedBatch({
    id: "bat-fixed",
    business_id: "biz_1",
    branch_id: "br_1",
    product_id: "prd_1",
    supplier_id: null,
    shelfBefore: 5,
    taken: 1,
    costPerBaseUnit: 3.5,
    at: "2026-12-12T09:00:00.000Z",
    note: "Shelf count reconstructed at the till",
  });
  assert.equal(rebuilt.initial_base_qty, 5);
  assert.equal(rebuilt.remaining_base_qty, 4);
  assert.equal(rebuilt.batch_number, "RECONSTRUCTED");
  assert.equal(rebuilt.sync_status, "pending");
});

test("the shelf refuses to go negative, however the batches look", () => {
  assert.throws(
    () => planShelfTake({ quantityOnHand: 1_000, batches: [], baseQty: 2_000 }),
    StockError,
    "two thousand units cannot leave a shelf of one thousand",
  );
  assert.throws(
    () =>
      planShelfTake({
        quantityOnHand: 5_000,
        batches: [{ id: "b", remaining_base_qty: 1_000, expiry_date: null, received_at: "2025-12-01" }],
        baseQty: 9_000,
      }),
    StockError,
  );
  // Zero is a no-op, not an error: parked sales touch nothing.
  const parked = planShelfTake({ quantityOnHand: 5_000, batches: [], baseQty: 0 });
  assert.equal(parked.quantityAfter, 5_000);
  assert.deepEqual(parked.takes, []);
});

test("selling a 2 kg pack and a sack on the same shelf adds up to the same grams", () => {
  const lines = [
    { quantity: 2, baseUnitMultiplier: TWO_KG.multiplier },
    { quantity: 1, baseUnitMultiplier: SACK.multiplier },
    { quantity: 3, baseUnitMultiplier: QUARTER.multiplier },
  ];
  assert.equal(totalBaseUnits(lines), 4_000 + 50_000 + 750);
});
