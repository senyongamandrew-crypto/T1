/**
 * Shelf / aisle locations — the pure half.
 *
 * Three questions, and the same rule behind all three: **a location is a place,
 * not a stock count.** Moving stock from the store room to the shelf changes
 * nothing about what the branch owns, so none of this writes a number; it says
 * where the number already lives and when a shelf needs refilling.
 *
 *   · Where is it?      `bin_code` on the shelf edge, on the till card and on
 *                       the stock row (`A3-M2`).
 *   · Is the shelf low? `qty_on_shelf <= shelf_min_qty` → "move stock from
 *                       Store to A3-M2". Total stock is untouched.
 *   · What goes on the
 *     shelf edge?       a shelf talker: name, barcode, price and bin, laid out
 *                       for a 40-column thermal roll and for an A4 sheet.
 *
 * Everything here is a pure function of the rows passed in — no Dexie, no React,
 * no clock — so the rules can be wrong in exactly one place and pinned by a test.
 */
import { ugxPlain } from "@/lib/format";
import type { Product, ShelfLocation } from "@/types/domain";

/* -------------------------------------------------------------------------- */
/* Codes                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * How a bin code is written: upper case, no spaces, hyphens between the parts.
 *
 * "a3 m2", "A3-M2", " A3 - M2 " and "a3/m2" all become `A3-M2`, because the code
 * is printed on a shelf strip and typed on a phone with one thumb. Two spellings
 * of one bin would mean two bins.
 */
export function normaliseBinCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-")
    .slice(0, 12);
}

/** The longest bin code the shelf strip can print legibly. */
export const BIN_CODE_MAX = 12;

/** A bin code a person can read off a shelf: `A3-M2`, `CHILLER-2`, `B12`. */
export function isValidBinCode(code: string): boolean {
  return /^[A-Z0-9][A-Z0-9-]{0,11}$/.test(code);
}

/** The code suggested from the aisle and level the owner already typed. */
export function binCodeFrom(aisle: string, rackLevel?: string | null): string {
  const aislePart = normaliseBinCode(aisle);
  const rackPart = rackLevel ? normaliseBinCode(rackLevel) : "";
  if (!aislePart && !rackPart) return "";
  return normaliseBinCode(rackPart ? `${aislePart}-${rackPart}` : aislePart);
}

/** What a shelf edge says under the product: the label, or the zone and code. */
export function locationLabel(location: Pick<ShelfLocation, "zone" | "bin_code" | "label">): string {
  const label = location.label?.trim();
  if (label) return label;
  const zone = location.zone?.trim();
  return zone ? `${zone} · ${location.bin_code}` : location.bin_code;
}

/** Reading order for the map: live bins first, then zone, then the code itself. */
export function sortLocations(locations: ShelfLocation[]): ShelfLocation[] {
  return [...locations].sort((a, b) => {
    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
    const zone = a.zone.localeCompare(b.zone);
    if (zone !== 0) return zone;
    return a.bin_code.localeCompare(b.bin_code, "en", { numeric: true });
  });
}

/** The bins that match a typed search — zone, aisle, level, code or label. */
export function filterLocations(locations: ShelfLocation[], query: string): ShelfLocation[] {
  const q = query.trim().toLowerCase();
  if (!q) return locations;
  return locations.filter((location) =>
    [location.zone, location.aisle, location.rack_level ?? "", location.bin_code, location.label ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

/* -------------------------------------------------------------------------- */
/* The restock alert                                                           */
/* -------------------------------------------------------------------------- */

/** The product fields the restock rule reads. Everything but the name is optional. */
export type ShelfTracked = Pick<Product, "id" | "name"> & {
  qty_on_shelf?: number | null;
  shelf_min_qty?: number | null;
  shelf_location_id?: string | null;
};

/** The four facts a talker prints — loosely typed so a till card or a row can supply them. */
export type TalkerSource = {
  id: string;
  name: string;
  barcode?: string | null;
  /** Whole UGX for one unit. */
  sell_price?: number;
  /** "pc", "kg", "bottle" — how one unit is said. */
  unit?: string;
};

export type RestockAdvice = {
  /** True only when both numbers were written down and the shelf is at or below the minimum. */
  needed: boolean;
  /** Base units to carry out to the shelf. Zero when the shelf is exactly at its minimum. */
  shortfall: number;
  /** The minimum the owner set — the level a refill is meant to reach. */
  target: number;
  /** What the shelf holds now, or null when the shop does not track the split. */
  onShelf: number | null;
};

const hasNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * Is this shelf due a refill?
 *
 * The rule is deliberately narrow: **both** `qty_on_shelf` and `shelf_min_qty`
 * must exist. A shop that has not said where the split is gets no alert, because
 * "we do not know" is not "the shelf is empty" — a false refill warning every
 * morning is how an owner learns to ignore the screen.
 *
 * `<=` (not `<`) because the owner typed the minimum as the line they refuse to
 * cross: a shelf sitting exactly on it is already due.
 *
 * Nothing here changes a quantity. The alert is about **placement**, and the
 * units are already in the branch.
 */
export function restockAdvice(product: ShelfTracked): RestockAdvice {
  const onShelf = hasNumber(product.qty_on_shelf) ? product.qty_on_shelf : null;
  const target = hasNumber(product.shelf_min_qty) ? product.shelf_min_qty : null;
  if (onShelf === null || target === null) {
    return { needed: false, shortfall: 0, target: target ?? 0, onShelf };
  }
  const needed = onShelf <= target;
  return {
    needed,
    shortfall: needed ? Math.max(0, target - onShelf) : 0,
    target,
    onShelf,
  };
}

/** How the shelf is doing, for the badge: nothing assigned, fine, or due a refill. */
export type ShelfState = "none" | "ok" | "low";

export function shelfState(product: ShelfTracked): ShelfState {
  if (!product.shelf_location_id) return "none";
  return restockAdvice(product).needed ? "low" : "ok";
}

/**
 * The products that need a refill, the emptiest gap first: the shelf that is
 * four short gets walked to before the one that is one short.
 */
export function productsNeedingRestock<T extends ShelfTracked>(products: T[]): T[] {
  return products
    .filter((product) => Boolean(product.shelf_location_id) && restockAdvice(product).needed)
    .sort((a, b) => restockAdvice(b).shortfall - restockAdvice(a).shortfall);
}

export type RestockGroup = {
  bin_code: string;
  location_id: string;
  /** Base units the shelves are short by, summed — not a stock level. */
  shortfall: number;
  products: ShelfTracked[];
};

/**
 * The alert said once per bin, not once per product: a shopkeeper walks to
 * A3-M2 with one tray, not with four separate errands.
 */
export function restockGroups(
  products: ShelfTracked[],
  locations: Pick<ShelfLocation, "id" | "bin_code">[],
): RestockGroup[] {
  const codeById = new Map(locations.map((location) => [location.id, location.bin_code]));
  const groups = new Map<string, RestockGroup>();
  for (const product of productsNeedingRestock(products)) {
    const locationId = product.shelf_location_id;
    const bin = locationId ? codeById.get(locationId) : null;
    if (!locationId || !bin) continue;
    const group = groups.get(locationId) ?? { bin_code: bin, location_id: locationId, shortfall: 0, products: [] };
    group.shortfall += restockAdvice(product).shortfall;
    group.products.push(product);
    groups.set(locationId, group);
  }
  return [...groups.values()].sort((a, b) => a.bin_code.localeCompare(b.bin_code, "en", { numeric: true }));
}

/* -------------------------------------------------------------------------- */
/* The split                                                                   */
/* -------------------------------------------------------------------------- */

export type ShelfSplit = {
  /** Base units on the shop floor. */
  onShelf: number;
  /** Base units still in the store room — the remainder, never negative. */
  inStore: number;
  /** What the branch owns: the same number before and after a refill. */
  total: number;
  /** False when the shop does not split its stock; the numbers are then the total. */
  tracked: boolean;
};

/**
 * Split a stock level into shelf and store.
 *
 * The split is arithmetic on **one** number: it can never create or destroy a
 * unit, and a stale `qty_on_shelf` larger than the shelf itself is clamped to
 * what exists. This is the function that lets the app say "move 4 to A3-M2"
 * without touching `stock_levels`.
 */
export function splitOf(total: number, onShelf: number | null | undefined): ShelfSplit {
  const safeTotal = Math.max(0, Math.round(hasNumber(total) ? total : 0));
  if (!hasNumber(onShelf)) {
    return { onShelf: safeTotal, inStore: 0, total: safeTotal, tracked: false };
  }
  const shelf = Math.min(safeTotal, Math.max(0, Math.round(onShelf)));
  return { onShelf: shelf, inStore: safeTotal - shelf, total: safeTotal, tracked: true };
}

/* -------------------------------------------------------------------------- */
/* The shelf talker                                                            */
/* -------------------------------------------------------------------------- */

/** A 40-column thermal roll and the A4 sheet say the same four facts. */
export const TALKER_WIDTH = 40;

/** Wrap text to the printer's column count, never mid-word. */
export function wrapText(text: string, width = TALKER_WIDTH): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (candidate.length <= width) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    // A single word longer than the roll is cut, not dropped.
    line = word.length > width ? word.slice(0, width) : word;
  }
  if (line) lines.push(line);
  return lines;
}

export type ShelfTalker = {
  product_id: string;
  product_name: string;
  barcode: string | null;
  /** Whole UGX for one base piece — the price on the shelf edge. */
  price_ugx: number;
  /** What one unit is called: "pc", "kg", "bottle". */
  unit: string;
  bin_code: string;
  zone: string;
  label: string;
  /** Lines for an 80 mm / 40-column thermal roll. */
  thermal: string[];
  /** One field per line, for an A4 sheet of labels. */
  a4: string[];
};

/**
 * The printable label object.
 *
 * It is data, not a picture: the same object feeds the thermal preview, the A4
 * grid and (one day) a printer that speaks ESC/POS, so the price on the shelf
 * edge cannot disagree with the price at the till.
 */
export function shelfTalker(input: {
  product: TalkerSource;
  location: Pick<ShelfLocation, "bin_code" | "zone" | "label">;
  /** Override: the default selling unit's price, when the till opens on one. */
  priceUgx?: number;
}): ShelfTalker {
  const { product, location } = input;
  const price = Math.max(0, Math.round(input.priceUgx ?? product.sell_price ?? 0));
  const unit = product.unit ?? "pc";
  const barcode = product.barcode?.trim() || null;
  const nameLines = wrapText(product.name).slice(0, 3);
  const binLine = `BIN ${location.bin_code}`;

  const thermal = [
    location.zone ? location.zone.toUpperCase().slice(0, TALKER_WIDTH) : binLine,
    "-".repeat(TALKER_WIDTH),
    ...nameLines,
    `UGX ${ugxPlain(price)} / ${unit}`,
    ...(barcode ? [barcode] : []),
    "-".repeat(TALKER_WIDTH),
    binLine,
  ];

  return {
    product_id: product.id,
    product_name: product.name,
    barcode,
    price_ugx: price,
    unit,
    bin_code: location.bin_code,
    zone: location.zone,
    label: locationLabel(location),
    thermal,
    a4: [
      product.name,
      barcode ? `Barcode ${barcode}` : "No barcode",
      `UGX ${ugxPlain(price)} / ${unit}`,
      `${location.zone || "Shelf"} · ${location.bin_code}`,
    ],
  };
}

/** The talkers for one bin, in the order the shelves are read. */
export function talkersForBin(
  products: TalkerSource[],
  location: Pick<ShelfLocation, "bin_code" | "zone" | "label">,
  priceOf?: (productId: string) => number | null | undefined,
): ShelfTalker[] {
  return products.map((product) =>
    shelfTalker({ product, location, priceUgx: priceOf?.(product.id) ?? undefined }),
  );
}
