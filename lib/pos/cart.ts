/**
 * Cart arithmetic for the till — the part that must be right before any money
 * moves, and the part a shop notices immediately when it is wrong.
 *
 * The till sells **packages**, not base units: a customer asks for "one sack,
 * three half-kilos and a quarter". Each of those is a `product_units` row with
 * an exact integer multiplier, so the shelf movement is always
 * `packages × multiplier` — never a decimal, never a guess.
 *
 * Three rules live here:
 *
 *  1. Two pack sizes of one product are **separate cart lines** (a sack and a
 *     half-kilo are different prices), but they draw on **one** shelf count.
 *  2. The stock guard is in base units. Adding three sacks fails when the shelf
 *     holds two, and adding a sack after three half-kilos already in the cart
 *     fails too — because both are the same maize flour.
 *  3. Totals are whole shillings and the VAT is extracted from the inclusive
 *     price, exactly what the receipt and the EFRIS record print.
 *
 * Pure functions only: `tests/pos-cart.test.ts` pins them without a browser.
 */
import type { Product, ProductSellingUnit, ServingCondition } from "@/types/domain";
import { unitPriceForQuantity } from "@/lib/inventory/units";

/** A product as the till sees it: one shelf count, and its package ladder. */
export type SellableProduct = Product & {
  base_stock: number;
  /** The packs it can be sold in. Optional so a bare catalogue row still works. */
  units?: ProductSellingUnit[];
  /** The pack the tile opens on. */
  sell_unit?: ProductSellingUnit | null;
};

export type CartLine<P extends SellableProduct = SellableProduct> = {
  /** `productId::unitId` — one line per pack size, never merged across packs. */
  key: string;
  product: P;
  /** The package being sold. Null means "the product's own base unit". */
  unit: ProductSellingUnit | null;
  quantity: number;
  /** Price of ONE package, in whole shillings. */
  unitPrice: number;
  /**
   * The condition this line was sold under (warm / cold / bar) when the shop
   * prices drinks that way. The line sells **one base piece** in that case, so
   * every condition draws down the same shelf count — it is a price, not a
   * second product.
   */
  serving?: ServingCondition | null;
  /**
   * Refundable empty deposit for **one piece** of this line, in UGX. Set by the
   * till from the product and the condition (see `lib/pos/deposits.ts`), so the
   * cart, the receipt and the deposit ledger cannot disagree about it.
   */
  deposit?: number;
  /**
   * Refundable **core** deposit for one piece of this line, in UGX — the old
   * alternator the mechanic brings back. It is held, not earned, so it sits
   * inside `total` beside the empties and nowhere near `subtotal`.
   */
  core?: number;
  /**
   * What the guest chose on the dish — "Chips (+UGX 2,000)", "No onions".
   *
   * The choice **is** the price: a plate with chips costs more than the same
   * plate with matooke, so the line carries the extras inside `unitPrice` and
   * these words are what the kitchen and the receipt read. A line with choices
   * is never repriced from the product, because the product has no "with chips"
   * price to reprice from.
   */
  modifiers?: string[];
  /**
   * The chosen option ids, folded into a stable key: two Rolexes with different
   * sides are two cart lines, not one line of two.
   */
  choices?: string;
  /**
   * A metered job — a print run, a timed session — priced as one line. The work
   * is never merged with the tile's product (two 24-page jobs are two prices,
   * and the second may fall in a different tier), so the line carries its own
   * key, the sentence that explains the price, and the raw stock it ate.
   */
  job?: CartJob;
};

/** What a metered line knows that a product line does not. */
export type CartJob = {
  /** “24 pages · colour · A4 · double-sided”, printed on the receipt. */
  note: string;
  /** The paper (or toner) this job takes off a shelf, in base units. */
  consumables: { product: Product; quantity: number }[];
  /** The stopped timed session this line settles, when it bills one. */
  sessionId: string | null;
  /** Monotonic key part, so two identical jobs stay two lines. */
  seq: number;
};

export const EMPTY_CART: CartLine[] = [];

export function lineKey(
  productId: string,
  unitId: string | null,
  serving?: ServingCondition | null,
): string {
  // A cold and a warm bottle are two lines (two prices) on one shelf count, so
  // the condition belongs in the key — but nothing else about the product does.
  return `${productId}::${unitId ?? "base"}${serving ? `::${serving}` : ""}`;
}

/** How many base units one package of this line holds. */
export function multiplierOf(unit: ProductSellingUnit | null): number {
  const m = unit?.base_unit_multiplier ?? 1;
  return Number.isInteger(m) && m > 0 ? m : 1;
}

/** Base units the line removes from the shelf. */
export function lineBaseQty(line: { quantity: number; unit: ProductSellingUnit | null }): number {
  return Math.max(0, Math.round(line.quantity)) * multiplierOf(line.unit);
}

/**
 * The price one package of this line costs **at this quantity**.
 *
 * The wholesale tier is not a label on the tile — it turns on when the counter
 * reaches the threshold, which on a scan-first till happens one beep at a time
 * (the 12th bottle, not the first). Pricing therefore belongs to the quantity,
 * and every path that changes a count goes through here: add, step, type, scan.
 */
export function priceForQuantity<P extends SellableProduct>(
  product: P,
  unit: ProductSellingUnit | null,
  quantity: number,
): number {
  if (!unit) return Math.round(product.sell_price);
  return Math.round(unitPriceForQuantity(unit, Math.max(1, Math.round(quantity))));
}

/**
 * Reprice a line after its quantity changed — unless the line prices itself.
 * A serving line (warm/cold/bar) and a metered job carry their own price, and a
 * counter override is left exactly as the cashier put it.
 */
export function repriceLine<P extends SellableProduct>(
  line: CartLine<P>,
  quantity = line.quantity,
): CartLine<P> {
  if (line.job || line.serving || (line.modifiers && line.modifiers.length > 0)) {
    return quantity === line.quantity ? line : { ...line, quantity };
  }
  const unitPrice = priceForQuantity(line.product, line.unit, quantity);
  return unitPrice === line.unitPrice && quantity === line.quantity
    ? line
    : { ...line, quantity, unitPrice };
}

/** Base units already promised to this product, across every pack size. */
export function cartBaseQty<P extends SellableProduct>(
  lines: CartLine<P>[],
  productId: string,
): number {
  return lines
    .filter((line) => line.product.id === productId)
    .reduce((sum, line) => sum + lineBaseQty(line), 0);
}

/** Whole packages still sellable for one unit, given what is already in the cart. */
export function packsAvailable<P extends SellableProduct>(
  product: P,
  unit: ProductSellingUnit | null,
  lines: CartLine<P>[],
): number {
  const multiplier = multiplierOf(unit);
  const free = product.base_stock - cartBaseQty(lines, product.id);
  return Math.max(0, Math.floor(free / multiplier));
}

export type AddResult<P extends SellableProduct> = {
  lines: CartLine<P>[];
  status: "added" | "merged" | "stock";
  /** Packages of this size that could still be added — 0 when refused. */
  available: number;
};

/**
 * Put one more package in the cart, or refuse it.
 *
 * A refusal returns the *unchanged* cart and how many packages are actually
 * available, so the counter can say "only two sacks left" instead of silently
 * selling stock the shelf does not have.
 */
export function addToCart<P extends SellableProduct>(args: {
  lines: CartLine<P>[];
  product: P;
  unit: ProductSellingUnit | null;
  quantity?: number;
  unitPrice?: number;
  /** Sell one base piece under this condition (priced by the serving tier). */
  serving?: ServingCondition | null;
  /** Refundable deposit per piece, already decided by the till. */
  deposit?: number;
  /** Refundable core deposit per piece, from the product's core rule. */
  core?: number;
  /** The words the guest's choices print as ("Chips (+UGX 2,000)"). */
  modifiers?: string[];
  /** Stable signature of the chosen option ids — part of the line key. */
  choices?: string;
}): AddResult<P> {
  const { lines, product, unit } = args;
  const quantity = Math.max(1, Math.round(args.quantity ?? 1));
  const key = `${lineKey(product.id, unit?.id ?? null, args.serving ?? null)}${
    args.choices ? `::${args.choices}` : ""
  }`;
  const existing = lines.find((line) => line.key === key);
  // Price the package the customer will actually hold: the 12th bottle of a
  // scan-run is a wholesale bottle, so the merge below must not put the shelf
  // price back. A serving line keeps the price its condition decided.
  const resulting = (existing?.quantity ?? 0) + quantity;
  const unitPrice =
    args.unitPrice ??
    (args.serving
      ? unit?.retail_price ?? product.sell_price
      : priceForQuantity(product, unit, resulting));

  if (product.track_stock) {
    const wanted = cartBaseQty(lines, product.id) + quantity * multiplierOf(unit);
    if (wanted > product.base_stock) {
      return {
        lines,
        status: "stock",
        available: packsAvailable(product, unit, lines),
      };
    }
  }

  if (existing) {
    return {
      lines: lines.map((line) =>
        line.key === key
          ? { ...line, quantity: line.quantity + quantity, unitPrice }
          : line,
      ),
      status: "merged",
      available: packsAvailable(product, unit, lines),
    };
  }

  return {
    lines: [
      ...lines,
      {
        key,
        product,
        unit,
        quantity,
        unitPrice,
        serving: args.serving ?? null,
        deposit: Math.max(0, Math.round(args.deposit ?? 0)),
        core: Math.max(0, Math.round(args.core ?? 0)),
        modifiers: args.modifiers?.length ? args.modifiers : undefined,
        choices: args.choices || undefined,
      } as CartLine<P>,
    ],
    status: "added",
    available: packsAvailable(product, unit, lines),
  };
}

/**
 * Put a metered job in the cart as its own line.
 *
 * A job is sold one at a time: the page count is *inside* the price, so a
 * quantity of two would charge the second run at the first run's tier. The
 * next job is a new line, priced again.
 */
export function addJobToCart<P extends SellableProduct>(args: {
  lines: CartLine<P>[];
  product: P;
  unitPrice: number;
  unit: ProductSellingUnit | null;
  note: string;
  consumables?: { product: Product; quantity: number }[];
  sessionId?: string | null;
}): CartLine<P>[] {
  const seq = args.lines.reduce((max, line) => Math.max(max, line.job?.seq ?? 0), 0) + 1;
  return [
    ...args.lines,
    {
      key: `job::${args.product.id}::${seq}`,
      product: args.product,
      unit: args.unit,
      quantity: 1,
      unitPrice: Math.max(0, Math.round(args.unitPrice)),
      serving: null,
      deposit: 0,
      core: 0,
      job: {
        note: args.note,
        consumables: args.consumables ?? [],
        sessionId: args.sessionId ?? null,
        seq,
      },
    } as CartLine<P>,
  ];
}

/**
 * Type a quantity straight into the cart instead of tapping −/+.
 *
 * The tills reported the same trap as every other number box: clamp inside the
 * keystroke and "24" typed over "1" becomes "124". This takes the settled
 * number, so the field itself may be empty until the cashier finishes typing.
 * A typed count obeys the shelf exactly like a tapped one, and 0 drops the line.
 */
export function setLineQuantity<P extends SellableProduct>(
  lines: CartLine<P>[],
  key: string,
  quantity: number,
): CartLine<P>[] {
  const wanted = Math.max(0, Math.round(Number.isFinite(quantity) ? quantity : 0));
  return lines
    .map((line) => {
      if (line.key !== key) return line;
      // A job is one sale of one price; typing a count cannot clone it.
      if (line.job) return line;
      let next = wanted;
      if (next > 0 && line.product.track_stock) {
        const promised = cartBaseQty(
          lines.filter((row) => row.key !== key),
          line.product.id,
        );
        const room = Math.floor((line.product.base_stock - promised) / multiplierOf(line.unit));
        next = Math.min(next, Math.max(0, room));
      }
      return repriceLine(line, next);
    })
    .filter((line) => line.quantity > 0);
}

export function stepLine<P extends SellableProduct>(
  lines: CartLine<P>[],
  key: string,
  delta: number,
): CartLine<P>[] {
  return lines
    .map((line) => {
      if (line.key !== key) return line;
      // A job is one sale of one price. Minus removes it; plus does nothing,
      // because a second run is a second line with its own tier.
      if (line.job) return delta < 0 ? { ...line, quantity: 0 } : line;
      const next = line.quantity + delta;
      if (delta > 0 && line.product.track_stock) {
        const promised = cartBaseQty(lines, line.product.id) + multiplierOf(line.unit);
        if (promised > line.product.base_stock) return line;
      }
      // Stepping down off the threshold puts the shelf price back.
      return repriceLine(line, next);
    })
    .filter((line) => line.quantity > 0);
}

export function removeLine<P extends SellableProduct>(
  lines: CartLine<P>[],
  key: string,
): CartLine<P>[] {
  return lines.filter((line) => line.key !== key);
}

export type CartTotals = {
  /** What the goods cost before the discount — the figure the receipt prints. */
  subtotal: number;
  /** The discount actually applied, after rounding to whole shillings. */
  discount: number;
  count: number;
  tax: number;
  /**
   * Refundable empties in this cart. It is **inside** `total` (the customer pays
   * it) but never inside `subtotal`, which stays the price of the goods.
   */
  deposit: number;
  /** Refundable cores in this cart — held money, like the empties. */
  core: number;
  total: number;
};

/**
 * Spread one whole-cart discount across the lines, in proportion to what each
 * line costs.
 *
 * It exists because a discount is a *cart* decision ("knock 10 000 off") while
 * a sale line is a *product* decision ("cement, 2 bags"). Rounding each share
 * down leaves a few shillings on the table; the remainder goes to the biggest
 * line, so the parts always add back up to the discount exactly.
 */
export function allocateDiscount(lines: CartLine[], discount: number): number[] {
  const gross = lines.map((line) => line.unitPrice * line.quantity);
  const sum = gross.reduce((a, b) => a + b, 0);
  const wanted = Math.max(0, Math.min(Math.round(discount), sum));
  if (sum === 0 || wanted === 0) return lines.map(() => 0);

  const shares = gross.map((v) => Math.floor((v * wanted) / sum));
  let left = wanted - shares.reduce((a, b) => a + b, 0);
  // Remainder to the largest line(s), biggest first, one shilling each.
  const order = gross
    .map((value, index) => ({ value, index }))
    .sort((a, b) => b.value - a.value || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) break;
    // Never discount a line below zero.
    if (shares[index] < gross[index]) {
      shares[index] += 1;
      left -= 1;
    }
  }
  return shares;
}

/**
 * Cart totals. VAT is *inside* the shelf price in Uganda, so it is extracted
 * rather than added: 118 000 at 18% contains 18 000 of tax, not 21 240.
 *
 * A discount comes off the shelf price *before* the tax is extracted, because
 * that is what the law says: if a shop sells at 100 000 instead of 118 000, the
 * 18% inside it is 15 254, not 18 000 of tax on a bill nobody paid.
 */
export function cartTotals(lines: CartLine[], discount = 0): CartTotals {
  const shares = allocateDiscount(lines, discount);
  const subtotal = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const applied = shares.reduce((a, b) => a + b, 0);
  const tax = lines.reduce((sum, line, i) => {
    const lineTotal = line.unitPrice * line.quantity - shares[i];
    const rate = line.product.tax_rate;
    return sum + (rate > 0 ? Math.round((lineTotal * rate) / (100 + rate)) : 0);
  }, 0);
  // Empties are charged on top of the goods, and the bill is what the customer
  // hands over — so the deposit belongs in `total` and nowhere in `subtotal`.
  const deposit = lines.reduce(
    (sum, line) => sum + Math.max(0, Math.round(line.deposit ?? 0)) * Math.max(0, Math.round(line.quantity)),
    0,
  );
  // A core is the same kind of money as an empty: the customer pays it today,
  // the shop owes it back when the old part arrives.
  const core = lines.reduce(
    (sum, line) => sum + Math.max(0, Math.round(line.core ?? 0)) * Math.max(0, Math.round(line.quantity)),
    0,
  );
  return {
    subtotal,
    discount: applied,
    count,
    tax,
    deposit,
    core,
    total: subtotal - applied + deposit + core,
  };
}

/** "Sack 50kg" → "Sack 50kg"; "Half Kg (500g)" → "Half Kg". */
export function shortUnitLabel(unit: ProductSellingUnit | null): string {
  if (!unit) return "";
  return unit.unit_name.replace(/\s*\([^)]*\)\s*$/, "").trim();
}

/** "3 × Half Kg (500g)" — how a line reads on a cart, receipt or ticket. */
export function describeLine(line: CartLine): string {
  const unit = line.unit ? shortUnitLabel(line.unit) : "";
  return unit ? `${line.quantity} × ${unit}` : String(line.quantity);
}
