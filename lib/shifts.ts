/**
 * Shift mathematics — the cash-up control.
 *
 * A shift is the period one attendant is responsible for a drawer. At close we
 * compare two independent records:
 *
 *   1. what the *money* says  — cash + mobile money actually recorded
 *   2. what the *stock* says  — units deducted from the shelf for real sales
 *
 * If the counted drawer is short, that is theft or a pricing error. If stock
 * moved without a matching sale line, something was written off by hand.
 * Both are computed here, never trusted from a stored field, so a clever
 * client cannot fake a clean close.
 */
import type {
  Expense,
  Payment,
  Sale,
  SaleItem,
  Shift,
  StockMovement,
} from "@/types/domain";

/**
 * Expenses that genuinely come out of the till. Rent, stock purchases,
 * licensing and tax are paid from the bank or by MoMo in a Ugandan shop — if
 * they were all treated as drawer outflows, the expected cash would go
 * negative and the cash-up would become meaningless.
 */
export const PETTY_CASH_CATEGORIES: Expense["category"][] = [
  "transport",
  "utilities",
  "airtime_data",
  "security",
  "other",
];

/** Cash that physically left the drawer during a window. */
export function cashPaidFromDrawer(
  expenses: Expense[],
  branchId: string,
  from: number,
  to: number,
): number {
  return expenses
    .filter(
      (e) =>
        e.branch_id === branchId &&
        e.payment_method === "cash" &&
        PETTY_CASH_CATEGORIES.includes(e.category) &&
        inWindow(e.spent_at, from, to),
    )
    .reduce((sum, e) => sum + e.amount, 0);
}

/** Below this a variance is ordinary counting noise, not a red flag. */
export const VARIANCE_THRESHOLD = 5_000;
/** Cash counts in Uganda round to the nearest thousand in practice. */
export const CASH_TOLERANCE = 1_000;

export type ShiftMath = {
  from: string;
  to: string;
  openingFloat: number;
  cashIn: number;
  cashOut: number;
  mtn: number;
  airtel: number;
  expectedCash: number;
  expectedMtn: number;
  expectedAirtel: number;
  expectedMomo: number;
  salesTotal: number;
  salesCount: number;
  creditIssued: number;
  escrowHeld: number;
  /** cash + momo + kukopa + escrow — how much of the shelf value was billed for. */
  accounted: number;
  /** salesTotal − accounted. Clean trading leaves this at zero. */
  gap: number;
  /**
   * Sale lines sold in the window. Counted in LINES, not quantities, because a
   * line can be "3 × half-kilo": the shelf number is in grams while the
   * receipt is in packages, and comparing those two directly would always
   * show a variance after multi-unit pricing.
   */
  unitsSold: number;
  /** `sale_out` movements in the window — one per sale line. */
  unitsDeducted: number;
  /** Sale lines that have no stock movement, or a movement with no line. */
  stockGap: number;
  unmatchedMomo: number;
};

const inWindow = (value: string, from: number, to: number) => {
  const t = new Date(value).getTime();
  return t >= from && t <= to;
};

export function computeShift(args: {
  shift: Shift;
  payments: Payment[];
  sales: Sale[];
  saleItems: SaleItem[];
  movements: StockMovement[];
  expenses: Expense[];
  unmatchedMomo?: number;
  now?: Date;
}): ShiftMath {
  const { shift, payments, sales, saleItems, movements, expenses } = args;
  const now = args.now ?? new Date();
  const from = new Date(shift.opened_at).getTime();
  const to = shift.closed_at ? new Date(shift.closed_at).getTime() : now.getTime();
  const branch = shift.branch_id;

  const shiftPayments = payments.filter(
    (p) => p.branch_id === branch && inWindow(p.paid_at, from, to),
  );

  let cashIn = 0;
  let cashOut = 0;
  let mtn = 0;
  let airtel = 0;
  for (const p of shiftPayments) {
    const sign = p.direction === "in" ? 1 : -1;
    if (p.method === "cash") (sign > 0 ? (cashIn += p.amount) : (cashOut += p.amount));
    else if (p.method === "mtn_momo" && sign > 0) mtn += p.amount;
    else if (p.method === "airtel_money" && sign > 0) airtel += p.amount;
  }

  // Money paid out of the drawer during the shift (petty cash only).
  cashOut += cashPaidFromDrawer(expenses, branch, from, to);

  const shiftSales = sales.filter(
    (s) => s.branch_id === branch && s.status === "completed" && inWindow(s.sale_at, from, to),
  );
  const saleIds = new Set(shiftSales.map((s) => s.id));

  let salesTotal = 0;
  let creditIssued = 0;
  let escrowHeld = 0;
  for (const s of shiftSales) {
    salesTotal += s.total;
    // Kukopa: the shop is owed, not short — it is still accounted for.
    if (s.balance_due > 0) creditIssued += s.balance_due;
    // Escrow: Hax holds the buyer's money until delivery.
    else if (s.amount_paid === 0 && s.payment_status === "paid") escrowHeld += s.total;
  }

  const unitsSold = saleItems.filter((i) => saleIds.has(i.sale_id) && !i.is_voided).length;
  const unitsDeducted = movements.filter(
    (m) =>
      m.branch_id === branch &&
      m.movement_type === "sale_out" &&
      inWindow(m.occurred_at, from, to),
  ).length;

  const expectedCash = shift.opening_float + cashIn - cashOut;
  const accounted = cashIn + mtn + airtel + creditIssued + escrowHeld;

  return {
    from: shift.opened_at,
    to: new Date(to).toISOString(),
    openingFloat: shift.opening_float,
    cashIn,
    cashOut,
    mtn,
    airtel,
    expectedCash,
    expectedMtn: mtn,
    expectedAirtel: airtel,
    expectedMomo: mtn + airtel,
    salesTotal,
    salesCount: shiftSales.length,
    creditIssued,
    escrowHeld,
    accounted,
    gap: salesTotal - accounted,
    unitsSold,
    unitsDeducted,
    stockGap: unitsDeducted - unitsSold,
    unmatchedMomo: args.unmatchedMomo ?? 0,
  };
}

export type VarianceVerdict = {
  amount: number;
  direction: "short" | "over" | "balanced";
  severity: "ok" | "noise" | "alert";
};

export function verdictOf(counted: number | null, expected: number): VarianceVerdict {
  const amount = counted === null ? 0 : Math.round(counted - expected);
  const direction = amount === 0 ? "balanced" : amount < 0 ? "short" : "over";
  const abs = Math.abs(amount);
  const severity = abs === 0 ? "ok" : abs < VARIANCE_THRESHOLD ? "noise" : "alert";
  return { amount, direction, severity };
}

/** Human label for a variance, used in the widget and the audit trail. */
export function varianceLabel(v: VarianceVerdict, money: (n: number) => string): string {
  if (v.severity === "ok") return "balanced";
  return `${v.direction === "short" ? "short" : "over"} by ${money(Math.abs(v.amount))}`;
}
