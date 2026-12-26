/**
 * What the person at the counter is *called*.
 *
 * A supermarket has a cashier; a bar has a bartender; a pharmacy has a
 * dispenser. The permission set behind them is identical — one role, one set of
 * rights — but calling a bartender a "Cashier" on the till, the shift banner and
 * the audit trail makes the app look like it was written for somebody else's
 * shop. So the *label* is data, chosen from the business's category and the
 * trade behind it, and the *role key* stays constant.
 *
 * The constant is `OPERATOR_ROLE_KEY = "OPERATOR"` — the concept is "the person
 * who runs the counter for a shift". The stored role code is the existing
 * `cashier` value, because renaming a column that 4 000 rows, the RBAC matrix and
 * every audit row already point at would be a migration risk with no benefit to
 * the shop. `OPERATOR_ROLE` is the one place that bridge is written down.
 *
 * Pure functions: `tests/staff-titles.test.ts` pins every category.
 */

import type { BusinessCategory } from "@/types/domain";
import type { UserRole } from "@/lib/domain";
import { shapeBehind, isTradeId } from "@/lib/categories/trades";

/** The display concept. Never stored; the stored role stays `cashier`. */
export const OPERATOR_ROLE_KEY = "OPERATOR" as const;

/** The role code `OPERATOR_ROLE_KEY` maps onto. */
export const OPERATOR_ROLE: UserRole = "cashier";

export type OperatorTitle = {
  /** The best fit for this kind of shop. */
  label: string;
  /** Other names the owner may prefer, in the order they are offered. */
  alternatives: string[];
};

/**
 * One row per module shape.
 *
 * Fuel pumps are not a category in this app (they run as `retail` or
 * `momo_agent`), so "Pump Attendant" is offered as an alternative under retail —
 * and as the default for a `fuel_station` trade, should one be added.
 */
const BY_CATEGORY: Record<BusinessCategory, OperatorTitle> = {
  retail: { label: "Cashier", alternatives: ["Till Operator", "Shop Attendant", "Pump Attendant"] },
  wholesale: { label: "Sales Clerk", alternatives: ["Counter Staff", "Store Attendant"] },
  hardware: { label: "Sales Clerk", alternatives: ["Counter Staff", "Store Attendant"] },
  pharmacy: { label: "Dispenser", alternatives: ["Pharmacy Attendant", "Receptionist"] },
  boutique: { label: "Sales Attendant", alternatives: ["Shopkeeper", "Cashier"] },
  food_beverage: {
    label: "Waiter / Server",
    alternatives: ["Cashier", "Counter Staff", "Bartender"],
  },
  salon: { label: "Stylist / Attendant", alternatives: ["Receptionist", "Front Desk"] },
  workshop: { label: "Technician", alternatives: ["Counter Staff", "Store Attendant"] },
  momo_agent: { label: "Agent", alternatives: ["Float Attendant", "Cashier"] },
  agro_inputs: { label: "Agro Attendant", alternatives: ["Sales Clerk", "Shop Attendant"] },
  hybrid: { label: "Shop Attendant", alternatives: ["Cashier", "Counter Staff"] },
};

/**
 * Trades that deserve a better word than their module shape.
 *
 * A bar and a restaurant are both `food_beverage`, but nobody in a bar is a
 * waiter and nobody in a restaurant wants to be called a bartender. The trade is
 * the finer fact, so it wins whenever it is known.
 */
const BY_TRADE: Record<string, OperatorTitle> = {
  liquor: { label: "Bartender", alternatives: ["Counter Attendant", "Server"] },
  restaurant: { label: "Waiter / Server", alternatives: ["Cashier", "Counter Staff"] },
  butchery_bakery: { label: "Counter Attendant", alternatives: ["Cashier", "Server"] },
  supermarket: { label: "Cashier", alternatives: ["Till Operator", "Shop Attendant"] },
  electronics: { label: "Sales Attendant", alternatives: ["Shopkeeper", "Cashier"] },
  cosmetics: { label: "Sales Attendant", alternatives: ["Shopkeeper", "Cashier"] },
  auto_parts: { label: "Sales Clerk", alternatives: ["Counter Staff", "Store Attendant"] },
  stationery_printing: { label: "Counter Staff", alternatives: ["Sales Clerk", "Attendant"] },
  laundry_tailoring: { label: "Attendant", alternatives: ["Front Desk", "Counter Staff"] },
  carwash_garage: { label: "Attendant", alternatives: ["Forecourt Attendant", "Counter Staff"] },
  fuel_station: { label: "Pump Attendant", alternatives: ["Forecourt Attendant", "Cashier"] },
};

export type ShopShape = {
  /** The fine-grained trade id, when the shop has one. */
  tradeId?: string | null;
  /** The stored module shape. Ignored when the trade is known. */
  category?: BusinessCategory | null;
};

function shapeOf(input: ShopShape): BusinessCategory {
  if (isTradeId(input.tradeId)) return shapeBehind(input.tradeId);
  return input.category ?? "hybrid";
}

/** The best-fit title for this shop, with its alternatives. */
export function operatorTitleFor(input: ShopShape): OperatorTitle {
  const trade = (input.tradeId ?? "").trim();
  const byTrade = trade ? BY_TRADE[trade] : undefined;
  if (byTrade) return byTrade;
  return BY_CATEGORY[shapeOf(input)] ?? BY_CATEGORY.hybrid;
}

/** The label a new shop starts with. */
export function defaultOperatorLabel(input: ShopShape): string {
  return operatorTitleFor(input).label;
}

/** Every name offered for this shop, best fit first, without duplicates. */
export function operatorTitleChoices(input: ShopShape): string[] {
  const { label, alternatives } = operatorTitleFor(input);
  return [...new Set([label, ...alternatives])];
}

/**
 * A title as stored: trimmed, whitespace collapsed, control characters gone.
 * Two to twenty-four characters — long enough to mean something, short enough to
 * sit in a badge and a receipt header.
 */
export function cleanOperatorLabel(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  // Control characters go, except the whitespace ones — `\s+` turns those into
  // a single space, so a tab-pasted "Till\tOperator" reads as two words.
  // eslint-disable-next-line no-control-regex
  const clean = String(raw)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length < 2 || clean.length > 24) return null;
  return clean;
}

/**
 * What the shop calls its counter staff: the owner's choice when it is valid,
 * otherwise the category's best fit. Nothing returns blank.
 */
export function resolveOperatorLabel(stored: string | null | undefined, input: ShopShape): string {
  return cleanOperatorLabel(stored) ?? defaultOperatorLabel(input);
}

/**
 * One person's title: their own job title when set (a head bartender, a
 * pharmacist), else the shop's word for the role.
 */
export function staffOperatorTitle(
  staff: { job_title?: string | null; role?: UserRole } | null | undefined,
  storedLabel: string | null | undefined,
  input: ShopShape,
): string {
  if (staff?.role && staff.role !== OPERATOR_ROLE) {
    return staff.job_title ? (cleanOperatorLabel(staff.job_title) ?? "") : "";
  }
  return cleanOperatorLabel(staff?.job_title) ?? resolveOperatorLabel(storedLabel, input);
}

/** Is this person a counter operator (the role the label is about)? */
export function isOperator(role: UserRole | null | undefined): boolean {
  return role === OPERATOR_ROLE;
}

/** Every suggested title across the app — the custom-title palette. */
export function allSuggestedTitles(): string[] {
  const seen = new Set<string>();
  for (const row of [...Object.values(BY_CATEGORY), ...Object.values(BY_TRADE)]) {
    seen.add(row.label);
    for (const alt of row.alternatives) seen.add(alt);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}
