/**
 * Trade-in valuation — the pure half.
 *
 * The number is the whole deal. A customer walks in with a phone and walks out
 * with a new one plus a note, and the shop has to be able to say *why* the old
 * one was worth 180 000 and not 250 000 — months later, to the customer, and to
 * whoever counts the stock.
 *
 * So the appraisal is arithmetic on three visible inputs:
 *
 *   appraised = base × grade − battery − Σ faults        (never below zero)
 *
 * `base` is what this model sells for second-hand in good order; the grade is
 * the cosmetic discount; the battery and the faults are the same deductions the
 * customer watched the counter tick. Nothing is hidden in a margin.
 *
 * The appraised value is then used twice, at the same number: the credit the
 * customer gets, and the **cost** the device enters stock at. That is what makes
 * the resale margin on it real rather than imagined.
 *
 * This file touches no database and no clock.
 */
import { normaliseSerial } from "@/lib/warranty/policy";
import type { TradeInFault, TradeInGrade } from "@/types/domain";

/** A cosmetic grade is a fraction of "what a good one sells for". */
export const GRADE_FACTOR: Record<TradeInGrade, number> = {
  A: 1,
  B: 0.9,
  C: 0.75,
};

/** Below this battery health the cell is a real cost to the next owner. */
export const BATTERY_FLOOR_PCT = 85;

/** What the shop knocks off a device whose battery is at or under the floor. */
export const BATTERY_DEDUCTION_SHARE = 0.12;

/**
 * The inspection sheet every counter uses, with the deduction each fault
 * carries as a share of the base value. Editable on the ticket — these are the
 * starting numbers, not a law — but starting from a list beats a blank box,
 * because a blank box is how one cashier deducts 20 000 and another 80 000.
 */
export const STANDARD_FAULTS: { defect: string; share: number }[] = [
  { defect: "Cracked screen", share: 0.25 },
  { defect: "Back glass cracked", share: 0.1 },
  { defect: "Battery replaced / weak", share: 0.12 },
  { defect: "Camera fault", share: 0.12 },
  { defect: "Charging port fault", share: 0.1 },
  { defect: "Speaker / microphone fault", share: 0.08 },
  { defect: "Face ID / fingerprint fault", share: 0.12 },
  { defect: "Water damage", share: 0.35 },
  { defect: "No original box / accessories", share: 0.05 },
];

export const TRADE_IN_LIMITS = {
  maxBaseValue: 20_000_000,
  minBaseValue: 1_000,
  maxFaults: 20,
  maxModel: 80,
} as const;

/** A sensible default deduction for a defect, in whole shillings. */
export function defaultDeduction(defect: string, baseValueUgx: number): number {
  const row = STANDARD_FAULTS.find((item) => item.defect === defect);
  if (!row) return 0;
  return Math.round((Math.max(0, baseValueUgx) * row.share) / 1_000) * 1_000;
}

/** The checklist pre-filled for a base value — every line at zero until ticked. */
export function defaultChecklist(baseValueUgx: number): TradeInFault[] {
  return STANDARD_FAULTS.map((row) => ({
    defect: row.defect,
    deduction_ugx: defaultDeduction(row.defect, baseValueUgx),
  }));
}

export type Appraisal = {
  baseValueUgx: number;
  grade: TradeInGrade;
  /** base × factor, before the specific defects. */
  gradeValueUgx: number;
  /** The cosmetic gap, shown so the counter can explain it. */
  gradeDeductionUgx: number;
  batteryDeductionUgx: number;
  faultDeductionUgx: number;
  /** What the customer is offered, and what the device costs the shop. */
  appraisedValueUgx: number;
  /** Suggested shelf price for the used device, at a healthy but not silly margin. */
  suggestedResaleUgx: number;
};

/**
 * The quote.
 *
 * Deductions are taken from the **grade-adjusted** value, not the base: a phone
 * already marked down to grade C should not lose another quarter of the A price
 * for a cracked screen it was graded for. The battery line is skipped when the
 * device cannot report health, because "unknown" is not "dead".
 */
export function appraise(input: {
  baseValueUgx: number;
  grade: TradeInGrade;
  batteryHealthPct?: number | null;
  faults: TradeInFault[];
}): Appraisal {
  const base = Math.max(0, Math.round(input.baseValueUgx));
  const factor = GRADE_FACTOR[input.grade] ?? 1;
  const gradeValue = Math.round((base * factor) / 1_000) * 1_000;
  const gradeDeduction = base - gradeValue;

  const batteryKnown = input.batteryHealthPct !== null && input.batteryHealthPct !== undefined;
  // At the floor nothing is taken off; "under 85%" is the sentence the counter
  // says, so 85 itself is healthy.
  const batteryWeak = batteryKnown && Number(input.batteryHealthPct) < BATTERY_FLOOR_PCT;
  const batteryDeduction = batteryWeak ? Math.round((gradeValue * BATTERY_DEDUCTION_SHARE) / 1_000) * 1_000 : 0;

  const faultDeduction = Math.min(
    gradeValue,
    input.faults.reduce((sum, fault) => sum + Math.max(0, Math.round(fault.deduction_ugx)), 0),
  );

  const appraised = Math.max(0, gradeValue - batteryDeduction - faultDeduction);
  // A used phone needs headroom for negotiation and for the repair it may still
  // need; 30% is the floor of a real margin, not a wish.
  const suggestedResale = Math.round((appraised * 1.3) / 1_000) * 1_000;

  return {
    baseValueUgx: base,
    grade: input.grade,
    gradeValueUgx: gradeValue,
    gradeDeductionUgx: gradeDeduction,
    batteryDeductionUgx: batteryDeduction,
    faultDeductionUgx: faultDeduction,
    appraisedValueUgx: appraised,
    suggestedResaleUgx: suggestedResale,
  };
}

/** Why a ticket cannot be accepted yet. Null when it can. */
export function acceptanceProblem(input: {
  deviceModel: string;
  imei: string;
  baseValueUgx: number;
  appraisedValueUgx: number;
  customerName: string;
  customerPhone?: string | null;
}): string | null {
  if (input.deviceModel.trim().length < 2) return "Name the device — \"Tecno Spark 8\", not \"phone\".";
  if (input.deviceModel.trim().length > TRADE_IN_LIMITS.maxModel) return "The device name is too long for a ticket.";
  const imei = normaliseSerial(input.imei);
  if (!/^\d{15}$/.test(imei)) return "A trade-in needs the device's 15-digit IMEI.";
  if (input.baseValueUgx < TRADE_IN_LIMITS.minBaseValue) return "Enter what the device sells for second-hand.";
  if (input.baseValueUgx > TRADE_IN_LIMITS.maxBaseValue) return "That base value is not a phone's price.";
  if (input.appraisedValueUgx <= 0) return "After those deductions the device is worth nothing to the shop.";
  if (input.customerName.trim().length < 2) return "A trade-in is a person's device — write their name.";
  const phone = (input.customerPhone ?? "").replace(/[^\d]/g, "");
  if (phone.length < 9) return "A trade-in needs the customer's phone number.";
  return null;
}

/** The ticket number a branch hands out: TI-0007, padded, per branch. */
export function nextTicketNo(existing: Pick<{ ticket_no: string }, "ticket_no">[]): string {
  const highest = existing.reduce((max, row) => {
    const match = /^TI-(\d+)$/.exec(row.ticket_no);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `TI-${String(highest + 1).padStart(4, "0")}`;
}

/** The name the intake product carries: "Used A · iPhone 11 64GB". */
export function intakeName(args: {
  grade: TradeInGrade;
  deviceModel: string;
  storage?: string | null;
}): string {
  const grade = `Used ${args.grade}`;
  const storage = args.storage?.trim();
  return `${grade} · ${args.deviceModel.trim()}${storage ? ` ${storage}` : ""}`.slice(0, 80);
}

/** A SKU that cannot collide with a new unit's: `TI-<imei tail>`. */
export function intakeSku(ticketNo: string, imei: string): string {
  const tail = normaliseSerial(imei).slice(-6);
  return `TI-${ticketNo.replace(/^TI-/, "")}-${tail}`;
}

/**
 * What the credit is worth against a bill.
 *
 * A trade-in is a payment, not a discount: the customer hands over an asset and
 * the shop owes its value. It can never exceed the bill — the shop does not hand
 * cash back for a phone — so the applied amount is the smaller of the two, and
 * the caller says so plainly instead of silently swallowing the difference.
 */
export function creditForBill(appraisedValueUgx: number, billTotalUgx: number): {
  appliedUgx: number;
  shortfallUgx: number;
  fits: boolean;
} {
  const value = Math.max(0, Math.round(appraisedValueUgx));
  const bill = Math.max(0, Math.round(billTotalUgx));
  const applied = Math.min(value, bill);
  return { appliedUgx: applied, shortfallUgx: value - applied, fits: value <= bill };
}

/** The states a ticket may move to, and what each one means. */
export function canAccept(status: string): boolean {
  return status === "QUOTED";
}

export function canRestock(status: string): boolean {
  return status === "ACCEPTED";
}

export function canReject(status: string): boolean {
  return status === "QUOTED";
}
