/**
 * Barcodes, pinned.
 *
 * The story: Oner Apple 500ml carries a carton sticker (`6001234500011`) and a
 * bottle sticker (`6001234500028`), and one of them was printed with a leading
 * zero. The same label is read by the till, by the stock room, and by the £20
 * laser gun on the counter — three places, one product. These tests pin the
 * rule that makes that safe: a barcode is a **string**, compared trimmed and
 * case-folded, and the pack travels with the hit so a carton scans as a carton.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  SCAN_FORMATS,
  barcodeKey,
  barcodeOwner,
  findSaleMatch,
  findStockMatch,
  normaliseBarcode,
  packForBarcode,
  sameBarcode,
} from "../lib/inventory/barcode";

type Unit = {
  id: string;
  barcode?: string | null;
  base_unit_multiplier: number;
  unit_name?: string;
  is_default_sale_unit?: boolean;
};

const carton: Unit = { id: "u-carton", barcode: "6001234500012", base_unit_multiplier: 24, unit_name: "Carton" };
const bottle: Unit = {
  id: "u-bottle",
  barcode: "6001234500011",
  base_unit_multiplier: 1,
  unit_name: "Single Piece",
  is_default_sale_unit: true,
};

function product(over: Partial<{ id: string; sku: string; barcode: string | null; units: Unit[]; sell_unit: Unit | null }> = {}) {
  return {
    id: over.id ?? "p-oner",
    sku: over.sku ?? "ONR-500",
    barcode: over.barcode ?? null,
    units: over.units ?? [bottle, carton],
    sell_unit: over.sell_unit ?? bottle,
  };
}

test("a barcode is a string: leading zeros survive normalisation", () => {
  assert.equal(normaliseBarcode("0012345678905"), "0012345678905");
  assert.equal(normaliseBarcode("  0012345678905  "), "0012345678905");
  assert.notEqual(normaliseBarcode("001"), normaliseBarcode("1"));
});

test("the control characters a laser appends are stripped, spaces kept inside", () => {
  assert.equal(normaliseBarcode("6001234500011\r\n"), "6001234500011");
  assert.equal(normaliseBarcode("6001\u00002345"), "60012345");
  assert.equal(normaliseBarcode(null), "");
  assert.equal(normaliseBarcode(undefined), "");
});

test("the comparison key folds case for Code 128 labels, never digits", () => {
  assert.equal(barcodeKey("HAX-0001"), "hax-0001");
  assert.equal(barcodeKey(" 007 "), "007");
  assert.ok(sameBarcode("HAX-0001", "hax-0001"));
  assert.ok(!sameBarcode("", ""));
  assert.ok(!sameBarcode(null, "001"));
});

test("a carton sticker brings the carton, not the bottle price", () => {
  const hit = findSaleMatch([product()], "6001234500012");
  assert.ok(hit);
  assert.equal(hit.unit?.id, "u-carton");
  assert.equal(hit.unit?.base_unit_multiplier, 24);
  assert.equal(hit.matched, "barcode");
});

test("a bottle sticker with surrounding whitespace still finds the bottle", () => {
  const hit = findSaleMatch([product()], " 6001234500011 ");
  assert.equal(hit?.unit?.id, "u-bottle");
});

test("a leading-zero label survives a round trip through the scanner", () => {
  const zeroed = product({ units: [{ ...bottle, barcode: "0012345678905" }], sell_unit: { ...bottle, barcode: "0012345678905" } });
  assert.equal(findSaleMatch([zeroed], "0012345678905")?.product.id, "p-oner");
  assert.equal(findSaleMatch([zeroed], "12345678905"), null);
});

test("a pack barcode beats a product barcode, which beats the SKU", () => {
  const both = product({ barcode: "6009999999999" });
  assert.equal(findSaleMatch([both], "6009999999999")?.unit?.id, "u-bottle");
  assert.equal(findSaleMatch([both], "6001234500012")?.unit?.id, "u-carton");
  assert.equal(findSaleMatch([both], "onr-500")?.matched, "sku");
  assert.equal(findSaleMatch([both], "p-oner")?.matched, "id");
});

test("nothing matches an empty code or an empty catalogue", () => {
  assert.equal(findSaleMatch([product()], ""), null);
  assert.equal(findSaleMatch([product()], "   "), null);
  assert.equal(findSaleMatch([], "6001234500011"), null);
});

test("an inactive pack is simply not there — no match, no guess", () => {
  const off = product({ units: [], sell_unit: null });
  assert.equal(findSaleMatch([off], "6001234500011"), null);
});

test("stock control reads the same sticker as the till", () => {
  const rows = [{ product: product() }];
  const hit = findStockMatch(rows, "6001234500012");
  assert.equal(hit?.product.id, "p-oner");
  assert.equal(hit?.unit?.id, "u-carton");
  assert.equal(findStockMatch(rows, "nope"), null);
});

test("the duplicate guard names the owner and ignores the product being edited", () => {
  const units = [
    { id: "u1", product_id: "p-oner", unit_name: "Single Piece", barcode: "0012345678905" },
    { id: "u2", product_id: "p-bread", unit_name: "Loaf", barcode: "6001111111111" },
  ];
  assert.equal(barcodeOwner(units, " 0012345678905 ")?.product_id, "p-oner");
  assert.equal(barcodeOwner(units, "0012345678905", "p-oner"), null);
  assert.equal(barcodeOwner(units, "6001111111111", "p-oner")?.unit_name, "Loaf");
  assert.equal(barcodeOwner(units, ""), null);
});

test("the sheet opens on the scanned pack, else the default, else the smallest", () => {
  assert.equal(packForBarcode([bottle, carton], "6001234500012")?.id, "u-carton");
  assert.equal(packForBarcode([bottle, carton], "unknown")?.id, "u-bottle");
  assert.equal(packForBarcode([{ ...carton, is_default_sale_unit: false }], "unknown")?.id, "u-carton");
  assert.equal(packForBarcode([], "x"), null);
});

test("the decoder is asked for the five symbologies a duka actually sees", () => {
  assert.deepEqual([...SCAN_FORMATS], ["ean_13", "ean_8", "upc_a", "code_128", "qr_code"]);
});
