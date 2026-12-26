/**
 * The till's arithmetic, pinned.
 *
 * Two things must never drift:
 *
 *   1. **Stock is counted in base units, across every pack size.** A sack and
 *      three half-kilos are three cart lines at three different prices, but they
 *      come off one shelf. If the guard only looked at one line, the shop could
 *      sell 53 000 g of posho off a 52 000 g bag.
 *   2. **A spoken order lands on the right package.** "2 sacks of sugar at
 *      165000" must be the sack rung at the spoken price — not the default
 *      pack at the shelf price, which is how a counter loses money quietly.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  addJobToCart,
  addToCart,
  cartBaseQty,
  cartTotals,
  describeLine,
  lineBaseQty,
  packsAvailable,
  shortUnitLabel,
  setLineQuantity,
  stepLine,
  type CartLine,
  type SellableProduct,
} from "../lib/pos/cart.ts";
import { parseVoiceOrder, resolveUnit } from "../lib/pos/parse-voice.ts";
import type { Product, ProductSellingUnit } from "../types/domain.ts";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

function unit(
  id: string,
  name: string,
  multiplier: number,
  price: number,
  opts: { isDefault?: boolean; wholesale?: number; wholesaleMin?: number; barcode?: string } = {},
): ProductSellingUnit {
  return {
    id,
    business_id: "biz_test",
    branch_id: null,
    product_id: "prd_sugar",
    unit_name: name,
    unit_name_lg: null,
    base_unit_multiplier: multiplier,
    retail_price: price,
    wholesale_price: opts.wholesale ?? null,
    wholesale_min_qty: opts.wholesaleMin ?? null,
    barcode: opts.barcode ?? null,
    is_default_sale_unit: opts.isDefault ?? false,
    sort_order: 0,
    is_active: true,
    sync_status: "pending",
    version: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    last_device_id: null,
  };
}

function product(overrides: Partial<SellableProduct> = {}): SellableProduct {
  const base: SellableProduct = {
    id: "prd_sugar",
    business_id: "biz_test",
    sku: "SUGAR-1KG",
    barcode: "6001234500011",
    name: "Kabuye Sugar",
    name_lg: null,
    category_id: null,
    supplier_id: null,
    unit: "kg",
    base_unit: "g",
    cost_price: 4_000,
    sell_price: 6_500,
    wholesale_price: null,
    tax_rate: 0,
    vat_class: "exempt",
    track_stock: true,
    reorder_level: 10_000,
    expiry_tracked: false,
    emoji: "🧂",
    is_active: true,
    base_stock: 52_000,
    sync_status: "pending",
    version: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    deleted_at: null,
    last_device_id: null,
  } as SellableProduct;
  return { ...base, ...overrides };
}

const sack = unit("pu_sack", "Sack 50kg", 50_000, 165_000);
const half = unit("pu_half", "Half Kg (500g)", 500, 3_800);
const quarter = unit("pu_quarter", "Quarter Kg (250g)", 250, 2_000);
const kilo = unit("pu_kilo", "1 Kg", 1_000, 6_500, { isDefault: true });

/* -------------------------------------------------------------------------- */
/* Packages and the shelf                                                      */
/* -------------------------------------------------------------------------- */

test("a line's shelf movement is packages × multiplier", () => {
  assert.equal(lineBaseQty({ quantity: 1, unit: sack }), 50_000);
  assert.equal(lineBaseQty({ quantity: 3, unit: half }), 1_500);
  assert.equal(lineBaseQty({ quantity: 1, unit: undefined as unknown as null }), 1);
});

test("different pack sizes are different cart lines", () => {
  const first = addToCart({ lines: [], product: product(), unit: sack, quantity: 1 });
  const second = addToCart({ lines: first.lines, product: product(), unit: half, quantity: 3 });
  assert.equal(second.lines.length, 2);
  assert.deepEqual(
    second.lines.map(describeLine),
    ["1 × Sack 50kg", "3 × Half Kg"],
  );
  assert.equal(cartBaseQty(second.lines, "prd_sugar"), 51_500);
});

test("the same pack size merges into one line", () => {
  const first = addToCart({ lines: [], product: product(), unit: half, quantity: 1 });
  const second = addToCart({ lines: first.lines, product: product(), unit: half, quantity: 2 });
  assert.equal(second.lines.length, 1);
  assert.equal(second.lines[0].quantity, 3);
});

test("the stock guard counts every pack size of the product", () => {
  // 52 000 g on the shelf: one sack (50 000) leaves 2 000 g, so two half-kilos
  // (1 000 g) fit but three (1 500 g) still fit — four do not.
  let cart: CartLine[] = [];
  cart = addToCart({ lines: cart, product: product(), unit: sack, quantity: 1 }).lines;
  assert.equal(cartBaseQty(cart, "prd_sugar"), 50_000);

  const twoHalves = addToCart({ lines: cart, product: product(), unit: half, quantity: 2 });
  assert.equal(twoHalves.status, "added");
  cart = twoHalves.lines;

  const fourHalves = addToCart({ lines: cart, product: product(), unit: half, quantity: 3 });
  assert.equal(fourHalves.status, "stock");
  assert.deepEqual(fourHalves.lines, cart);
  // 1 500 g left after the sack and two halves → two half-kilos, not three.
  assert.equal(fourHalves.available, 2);
});

test("a cart cannot hold more than the shelf, and says how much is left", () => {
  const full = addToCart({
    lines: [],
    product: product({ base_stock: 40_000 }),
    unit: sack,
    quantity: 1,
  });
  assert.equal(full.status, "stock");
  assert.equal(full.lines.length, 0);
  assert.equal(full.available, 0);
});

test("untracked products are not stock-guarded", () => {
  const services = product({ track_stock: false, base_stock: 0 });
  const result = addToCart({ lines: [], product: services, unit: null, quantity: 2 });
  assert.equal(result.status, "added");
});

test("packages available accounts for what is already in the cart", () => {
  const cart = addToCart({ lines: [], product: product(), unit: sack, quantity: 1 }).lines;
  assert.equal(packsAvailable(product(), half, cart), 4); // 2 000 g left
  assert.equal(packsAvailable(product(), quarter, cart), 8);
});

test("typing a quantity straight into the cart obeys the shelf", () => {
  let cart = addToCart({ lines: [], product: product({ base_stock: 5_000 }), unit: kilo, quantity: 1 }).lines;
  const key = cart[0].key;

  // The bug this replaced: "1" could not be deleted, so 4 became 14.
  cart = setLineQuantity(cart, key, 4);
  assert.equal(cart[0].quantity, 4, "typing 4 sells 4, not 14");

  // The box may be emptied while the cashier types; the settled number wins.
  cart = setLineQuantity(cart, key, 24);
  assert.equal(cart[0].quantity, 5, "five kilos is all the shelf holds");

  cart = setLineQuantity(cart, key, 0);
  assert.equal(cart.length, 0, "typing zero drops the line");
});

test("typing a quantity cannot clone a metered job", () => {
  const cart = addJobToCart({
    lines: [],
    product: product(),
    unitPrice: 500,
    unit: null,
    note: "20 pages",
  });
  const key = cart[0].key;
  assert.equal(setLineQuantity(cart, key, 3)[0].quantity, 1);
});

test("stepping up respects the shelf; stepping down never goes below zero", () => {
  let cart = addToCart({ lines: [], product: product({ base_stock: 50_000 }), unit: sack, quantity: 1 }).lines;
  const key = cart[0].key;
  cart = stepLine(cart, key, 1);
  assert.equal(cart[0].quantity, 1, "a second sack would exceed the shelf");

  cart = stepLine(cart, key, -1);
  assert.equal(cart.length, 0, "the line disappears at zero");
});

/* -------------------------------------------------------------------------- */
/* Money                                                                       */
/* -------------------------------------------------------------------------- */

test("totals add pack prices, and VAT is extracted not added", () => {
  const taxed = product({ tax_rate: 18, vat_class: "standard", sell_price: 118_000 });
  const lines = addToCart({ lines: [], product: taxed, unit: null, quantity: 1, unitPrice: 118_000 }).lines;
  const totals = cartTotals(lines);
  assert.equal(totals.total, 118_000);
  assert.equal(totals.tax, 18_000);
  assert.equal(totals.count, 1);
});

test("the mixed-unit basket totals what the till would charge", () => {
  let lines = addToCart({ lines: [], product: product(), unit: sack, quantity: 1 }).lines;
  lines = addToCart({ lines, product: product(), unit: half, quantity: 3 }).lines;
  lines = addToCart({ lines, product: product(), unit: quarter, quantity: 1 }).lines;
  const totals = cartTotals(lines);
  assert.equal(totals.total, 165_000 + 3 * 3_800 + 2_000);
  assert.equal(totals.count, 5);
  assert.equal(cartBaseQty(lines, "prd_sugar"), 51_750);
});

test("unit labels are short enough for a tile or a cart row", () => {
  assert.equal(shortUnitLabel(half), "Half Kg");
  assert.equal(shortUnitLabel(sack), "Sack 50kg");
  assert.equal(shortUnitLabel(null), "");
});

/* -------------------------------------------------------------------------- */
/* Voice                                                                       */
/* -------------------------------------------------------------------------- */

const voiceProduct = product({ units: [sack, half, quarter, kilo] });

test("“2 sacks of sugar at 165000” is two sacks at the spoken price", () => {
  const [line] = parseVoiceOrder("2 sacks of sugar at 165000", [voiceProduct]);
  assert.ok(line.product, "the product is recognised");
  assert.equal(line.quantity, 2);
  assert.equal(line.unitPrice, 165_000);
  assert.equal(line.unit?.id, "pu_sack");
});

test("“three half kilos of sugar” lands on the half-kilo", () => {
  const [line] = parseVoiceOrder("three half kilos of sugar", [voiceProduct]);
  assert.equal(line.quantity, 3);
  assert.equal(line.unit?.id, "pu_half");
  assert.equal(line.unitPrice, null, "no price was spoken");
});

test("“1 kg of sugar” lands on the kilo, not the sack", () => {
  const [line] = parseVoiceOrder("1 kg of sugar", [voiceProduct]);
  assert.equal(line.unit?.id, "pu_kilo");
});

test("a phrase with no pack word keeps the till's default pack", () => {
  const [line] = parseVoiceOrder("2 sugar", [voiceProduct]);
  assert.equal(line.unit, null, "the caller falls back to the default sell unit");
  assert.equal(line.quantity, 2);
});

test("a barcode spoken as digits is not mistaken for a pack size", () => {
  const [line] = parseVoiceOrder("sugar 60012345", [voiceProduct]);
  assert.equal(line.unit, null);
  assert.ok(line.product);
});

test("one phrase can hold several items and several packs", () => {
  const lines = parseVoiceOrder("1 sack of sugar and 2 half kilos of sugar", [voiceProduct]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].unit?.id, "pu_sack");
  assert.equal(lines[1].unit?.id, "pu_half");
});

test("an unknown product still yields a line for the cashier to resolve", () => {
  const [line] = parseVoiceOrder("4 packets of cement", [voiceProduct]);
  assert.equal(line.product, null);
  assert.equal(line.quantity, 4);
});

test("resolveUnit prefers the pack whose own name was spoken", () => {
  const omo = product({
    id: "prd_omo",
    name: "Omo Sachet",
    sku: "OMO",
    base_unit: "pcs",
    base_stock: 1_000,
    units: [
      unit("pu_1", "Single Sachet", 1, 200, { isDefault: true }),
      unit("pu_10", "10-Pack", 10, 1_800),
      unit("pu_100", "Carton (100 pcs)", 100, 16_000),
    ],
  });
  assert.equal(resolveUnit(omo, "2 cartons of omo")?.id, "pu_100");
  assert.equal(resolveUnit(omo, "5 single sachets")?.id, "pu_1");
  assert.equal(resolveUnit(omo, "a 10-pack")?.id, "pu_10");
});
