/**
 * Barcodes — one spelling, everywhere.
 *
 * A barcode is an **identifier, not a number**. `0012345678905` and
 * `12345678905` are two different products on the shelf, so nothing in this app
 * may ever run a barcode through `Number()`, `parseInt()` or `+code`. That single
 * rule is why this module exists: the till, the stock screen and the scanner all
 * normalize through `normaliseBarcode()` and compare through `barcodeKey()`, so a
 * label printed with a leading zero still finds its product after a round trip
 * through IndexedDB, a re-scan, or a checkout on another device.
 *
 * The database field is the same one in both places: a pack's `barcode` on
 * `product_units` (a carton of 24 and a single bottle are two packs, two prices,
 * two stickers). `product.barcode` and `sku` stay as a fallback for shops that
 * print their own labels.
 *
 * Pure functions only — `tests/barcode.test.ts` pins them without a browser.
 */

/** The symbologies the camera decoder is asked for, in the order shops use them. */
export const SCAN_FORMATS = ["ean_13", "ean_8", "upc_a", "code_128", "qr_code"] as const;
export type ScanFormat = (typeof SCAN_FORMATS)[number];

/**
 * What gets stored and compared: the label as printed, minus the control
 * characters a laser wedge sometimes appends, minus surrounding spaces.
 * Leading zeros are *kept* — that is the whole point.
 */
export function normaliseBarcode(raw: string | null | undefined): string {
  if (raw == null) return "";
  // eslint-disable-next-line no-control-regex
  return String(raw).replace(/[\u0000-\u001f\u007f]/g, "").trim();
}

/**
 * The comparison key. Lower-cased because a Code 128 label may be alphanumeric
 * (`HAX-0001` vs `hax-0001`), never because the digits are case-insensitive.
 */
export function barcodeKey(raw: string | null | undefined): string {
  return normaliseBarcode(raw).toLowerCase();
}

/** True when both sides name the same label. Two blanks are never a match. */
export function sameBarcode(a: string | null | undefined, b: string | null | undefined): boolean {
  const key = barcodeKey(a);
  return key.length > 0 && key === barcodeKey(b);
}

/** Why a code matched — the till says "by barcode" and stock says the same. */
export type CodeMatch = "barcode" | "sku" | "id";

type ScanUnit = { id: string; barcode?: string | null; base_unit_multiplier: number };

type SaleLike<U extends ScanUnit> = {
  id: string;
  sku: string;
  barcode?: string | null;
  units?: U[];
  sell_unit?: U | null;
};

export type SaleHit<P, U> = { product: P; unit: U | null; matched: CodeMatch };

/**
 * The till's lookup: a pack barcode wins, then a product barcode, then the SKU,
 * then the internal id (a scanned QR may carry any of them). The **pack** is
 * returned with the hit, because a carton sticker must add a carton — not the
 * bottle price with a carton's stock movement.
 */
export function findSaleMatch<P extends SaleLike<U>, U extends ScanUnit>(
  products: readonly P[],
  code: string | null | undefined,
): SaleHit<P, U> | null {
  const key = barcodeKey(code);
  if (!key) return null;
  for (const product of products) {
    const unit = (product.units ?? []).find((u) => barcodeKey(u.barcode) === key);
    if (unit) return { product, unit, matched: "barcode" };
  }
  for (const product of products) {
    if (barcodeKey(product.barcode) === key) {
      return { product, unit: product.sell_unit ?? null, matched: "barcode" };
    }
  }
  for (const product of products) {
    if (barcodeKey(product.sku) === key) {
      return { product, unit: product.sell_unit ?? null, matched: "sku" };
    }
  }
  for (const product of products) {
    if (barcodeKey(product.id) === key) {
      return { product, unit: product.sell_unit ?? null, matched: "id" };
    }
  }
  return null;
}

export type StockHit<P, U> = { product: P; unit: U | null; matched: CodeMatch };

/**
 * Stock control's lookup — the same rules as the till, over the rows the stock
 * screen already holds, so a delivery scan and a sale scan can never disagree
 * about which pack a sticker belongs to.
 */
export function findStockMatch<P extends SaleLike<U>, U extends ScanUnit>(
  rows: readonly { product: P }[],
  code: string | null | undefined,
): StockHit<P, U> | null {
  const hit = findSaleMatch<P, U>(
    rows.map((row) => row.product),
    code,
  );
  return hit ? { product: hit.product, unit: hit.unit, matched: hit.matched } : null;
}

export type BarcodeOwner = { product_id: string; unit_id: string; unit_name: string };

/**
 * Who already owns this sticker? Used for the duplicate guard before a product
 * is saved, and for the "open the existing product instead" link when a shop
 * scans a barcode that is already on the shelf. A product's *own* packs are not
 * duplicates of itself, so the product being edited is excluded.
 */
export function barcodeOwner(
  units: readonly { id: string; product_id: string; unit_name: string; barcode?: string | null }[],
  code: string | null | undefined,
  exceptProductId: string | null = null,
): BarcodeOwner | null {
  const key = barcodeKey(code);
  if (!key) return null;
  const hit = units.find(
    (unit) => unit.product_id !== exceptProductId && barcodeKey(unit.barcode) === key,
  );
  return hit ? { product_id: hit.product_id, unit_id: hit.id, unit_name: hit.unit_name } : null;
}

/**
 * The pack a shop most likely means by "this sticker": the pack whose own
 * barcode was scanned when there is one, otherwise the product's default pack —
 * the one the till opens on — otherwise its smallest.
 */
export function packForBarcode<U extends ScanUnit>(
  units: readonly U[],
  code: string | null | undefined,
  defaultUnitId?: string | null,
): U | null {
  const key = barcodeKey(code);
  const own = key ? units.find((unit) => barcodeKey(unit.barcode) === key) : undefined;
  if (own) return own;
  return (
    units.find((unit) => unit.id === defaultUnitId) ??
    units.find((unit) => (unit as { is_default_sale_unit?: boolean }).is_default_sale_unit) ??
    [...units].sort((a, b) => a.base_unit_multiplier - b.base_unit_multiplier)[0] ??
    null
  );
}
