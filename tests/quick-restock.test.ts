/**
 * Quick Restock, pinned.
 *
 * The scene at closing time: the lorry leaves a carton of 24 Oner Apple 500ml at
 * UGX 24 500 for the carton, the shelf already holds six bottles at an average
 * cost of UGX 860, and the owner wants the counter to say what the bottle now
 * costs the shop — before anything is written. Every number the sheet shows, and
 * every number it hands the database, comes from this one pure function.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import { marginPct, quickRestockMath, restockBanner } from "../lib/inventory/quick-restock";

test("24 bottles at 24 500 move the shelf by 24 pieces, not by one carton", () => {
  const math = quickRestockMath({
    pieces: 24,
    quantity: 1,
    costPerPack: 24_500,
    sellPrice: 1_500,
    stockBefore: 6,
    avgCostPerBaseBefore: 860,
  });
  assert.equal(math.packs, 1);
  assert.equal(math.baseQty, 24);
  assert.equal(math.stockAfter, 30);
  assert.equal(math.lineTotal, 24_500);
  assert.equal(math.costPerBase, 1020.8333);
  assert.equal(math.costPerPack, 24_500);
});

test("the average cost is weighted the way the ledger blends it", () => {
  const math = quickRestockMath({
    pieces: 24,
    quantity: 1,
    costPerPack: 24_500,
    sellPrice: 1_500,
    stockBefore: 6,
    avgCostPerBaseBefore: 860,
  });
  // (6 × 860 + 24 × 1020.8333) / 30
  assert.equal(math.avgCostPerBaseAfter, 988.6667);
  assert.ok(math.avgCostPerBaseAfter > 860, "the dearer carton lifts the average");
  assert.ok(math.avgCostPerBaseAfter < math.costPerBase, "but not all the way to it");
});

test("three cartons are three lines' worth of money", () => {
  const math = quickRestockMath({
    pieces: 12,
    quantity: 3,
    costPerPack: 9_000,
    sellPrice: 10_800,
    stockBefore: 0,
    avgCostPerBaseBefore: 0,
  });
  assert.equal(math.baseQty, 36);
  assert.equal(math.lineTotal, 27_000);
  assert.equal(math.costPerBase, 750);
  assert.equal(math.avgCostPerBaseAfter, 750);
  assert.equal(math.costPerPack, 9_000);
  assert.equal(math.marginPct, 16.7);
});

test("an empty shelf with a zero cost is honest: no margin, not infinity", () => {
  const math = quickRestockMath({
    pieces: 1,
    quantity: 1,
    costPerPack: 0,
    sellPrice: 0,
    stockBefore: 0,
    avgCostPerBaseBefore: 0,
  });
  assert.equal(math.baseQty, 1);
  assert.equal(math.lineTotal, 0);
  assert.equal(math.marginPct, 0);
});

test("a price below cost shows a negative margin — the sheet colours it red", () => {
  const math = quickRestockMath({
    pieces: 24,
    quantity: 1,
    costPerPack: 30_000,
    sellPrice: 24_000,
    stockBefore: 0,
    avgCostPerBaseBefore: 0,
  });
  assert.equal(math.marginPct, -25);
});

test("half a pack is not a thing: quantity rounds to whole packages", () => {
  const math = quickRestockMath({
    pieces: 24,
    quantity: 1.4,
    costPerPack: 24_500,
    sellPrice: 1_500,
    stockBefore: 0,
    avgCostPerBaseBefore: 0,
  });
  assert.equal(math.packs, 1);
  assert.equal(math.baseQty, 24);
});

test("a pack with no pieces still counts as one, never zero", () => {
  const math = quickRestockMath({
    pieces: 0,
    quantity: 2,
    costPerPack: 500,
    sellPrice: 800,
    stockBefore: 0,
    avgCostPerBaseBefore: 0,
  });
  assert.equal(math.baseQty, 2);
});

test("marginPct is the shelf's own rule: over price, one decimal", () => {
  assert.equal(marginPct(1_000, 1_500), 33.3);
  assert.equal(marginPct(1_500, 1_500), 0);
  assert.equal(marginPct(0, 1_500), 100);
  assert.equal(marginPct(1_000, 0), 0);
});

test("the toast names the pack the shop named, and never invents a plural", () => {
  assert.equal(restockBanner(4, "Carton", "Oner Apple 500ml"), "+4 × Carton · Oner Apple 500ml");
  assert.equal(restockBanner(1, "Sack 50kg", "Rice"), "+1 × Sack 50kg · Rice");
  assert.equal(restockBanner(1, "", "Water"), "+1 · Water");
  assert.equal(restockBanner(0, "Carton", "Water"), "+1 × Carton · Water");
});
