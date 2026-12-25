/**
 * The twenty-one trades, and the eleven module shapes behind them.
 *
 * This is the test that would have caught the bug the owner hit: the settings
 * screen and onboarding were still offering `BUSINESS_CATEGORIES` (eleven) while
 * the feature registry knew twenty-one trades. The pickers now render
 * `TRADE_LIST`; these assertions pin the list, the mapping and the fallbacks so
 * no screen can quietly grow a second, shorter catalogue again.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { BUSINESS_CATEGORIES } from "../types/domain.ts";
import { CATEGORY_PRESETS } from "../lib/features/registry.ts";
import {
  SHAPE_BEHIND,
  TRADE_IDS,
  TRADE_LIST,
  isTradeId,
  profileForTrade,
  shapeBehind,
  tradeForShape,
  tradeName,
} from "../lib/categories/trades.ts";

test("the trade list is the registry, not a copy of it", () => {
  assert.equal(TRADE_LIST, CATEGORY_PRESETS);
  assert.equal(TRADE_LIST.length, 21);
  assert.deepEqual([...TRADE_IDS], CATEGORY_PRESETS.map((preset) => preset.id));
});

test("every trade maps to a real module shape, and the eleven map to themselves", () => {
  const shapes = new Set<string>(BUSINESS_CATEGORIES);
  assert.equal(Object.keys(SHAPE_BEHIND).length, TRADE_LIST.length);

  for (const trade of TRADE_LIST) {
    const shape = SHAPE_BEHIND[trade.id];
    assert.ok(shape, `${trade.id} has no shape`);
    assert.ok(shapes.has(shape), `${trade.id} maps to unknown shape ${shape}`);
  }

  for (const shape of BUSINESS_CATEGORIES) {
    assert.equal(
      shapeBehind(shape),
      shape,
      `the original trade ${shape} must keep its own shape`,
    );
    assert.ok(isTradeId(shape), `${shape} must still be one of the trades`);
  }
});

test("a shape can be read back as a trade — its own one, not a borrower", () => {
  assert.equal(tradeForShape("pharmacy"), "pharmacy");
  assert.equal(tradeForShape("workshop"), "workshop");
  assert.equal(tradeForShape("hybrid"), "hybrid");
  // A shape no trade owns by id falls back to the custom shop, never to a crash.
  assert.equal(tradeForShape("not_a_shape"), "hybrid");
});

test("the newer trades borrow the counter they behave like", () => {
  assert.equal(shapeBehind("supermarket"), "retail");
  assert.equal(shapeBehind("restaurant"), "food_beverage");
  assert.equal(shapeBehind("butchery_bakery"), "food_beverage");
  assert.equal(shapeBehind("auto_parts"), "hardware");
  assert.equal(shapeBehind("stationery_printing"), "workshop");
  assert.equal(shapeBehind("laundry_tailoring"), "workshop");
  assert.equal(shapeBehind("carwash_garage"), "workshop");
  assert.equal(shapeBehind("liquor"), "retail");
});

test("an unknown id never leaves the app without a profile", () => {
  assert.equal(shapeBehind("not_a_trade"), "hybrid");
  assert.equal(shapeBehind(null), "hybrid");
  assert.ok(profileForTrade("restaurant").starter.length > 0);
  assert.equal(profileForTrade("restaurant").code, "food_beverage");
});

test("a trade reads back with the name the picker shows", () => {
  assert.equal(tradeName("restaurant"), "Restaurant / café & bar");
  assert.equal(tradeName("carwash_garage"), "Car wash / garage & fuel / lubricants");
  assert.equal(tradeName("not_a_trade"), "not_a_trade");
});
