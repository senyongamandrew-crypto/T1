/**
 * The pump — a meter, a tank, and the cash in a hand.
 *
 * Three accounts of the same fuel, and the shop's whole job is to keep them
 * honest:
 *
 *   1. **the meter** — what the nozzle says went out this shift,
 *   2. **the tank** — what the tank says is left, after that shift's litres are
 *      taken off it,
 *   3. **the dipstick** — what a person actually measured in the ground.
 *
 * `litresSold = closing − opening − testLitresReturned`, and the money the shop
 * expects is that figure × the litre price. The meter is continuous: a new shift
 * opens on the last shift's closing number, and a hand-typed opening needs a
 * manager, because changing it is changing yesterday's takings. The dipstick is
 * the independent check: whatever the tank's arithmetic and the stick disagree by
 * is evaporation, a leak or a hose that ended up in a jerrycan.
 *
 * Two decimals, everywhere: 12 345.75 litres is a normal reading, and rounding it
 * to 12 346 loses a half-litre of somebody's money.
 */
import type { PumpShiftReading } from "@/types/domain";

export const PUMP_LIMITS = {
  /** A tank above this is a depot, not a station. */
  maxCapacityLitres: 200_000,
  /** A nozzle cannot pass this much in one shift. */
  maxLitresPerShift: 100_000,
  /** UGX per litre. Petrol in Uganda sits far below this. */
  maxUnitPriceUgx: 20_000,
  maxMeter: 9_999_999,
  /** Dipstick disagreement, as a share of the litres moved: green → amber → red. */
  amberVariancePct: 0.5,
  redVariancePct: 2,
  /** A tank below this is a delivery, not a rounding difference. */
  minTankLitres: 0,
  maxNoteLength: 160,
} as const;

/** Meters and litres are read to two decimals; everything here is that precise. */
export function round3(value: number): number {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

/** Litres the nozzle passed: closing − opening − what was pumped and returned. */
export function litresSold(args: {
  openingMeter: number;
  closingMeter: number;
  testLitresReturned: number;
}): number {
  const opening = Number(args.openingMeter) || 0;
  const closing = Number(args.closingMeter) || 0;
  const returned = Math.max(0, Number(args.testLitresReturned) || 0);
  return round3(closing - opening - returned);
}

/** What the shop should be holding for those litres. */
export function expectedCash(litres: number, unitPriceUgx: number): number {
  return Math.round(Math.max(0, litres) * Math.max(0, Number(unitPriceUgx) || 0));
}

/** The hand minus the meter: negative means cash is missing. */
export function varianceUgx(actualCashUgx: number, expectedCashUgx: number): number {
  return Math.round((Number(actualCashUgx) || 0) - (Number(expectedCashUgx) || 0));
}

/**
 * The stick against the tank: positive means the tank holds **more** than the
 * meters say (a delivery not recorded, or a meter under-reading), negative means
 * it holds less (evaporation, a leak, or fuel that left through a hose nobody
 * wrote down).
 */
export function dipstickVariance(dipstickLitres: number, tankLitres: number): number {
  return round3((Number(dipstickLitres) || 0) - (Number(tankLitres) || 0));
}

export type VarianceBand = "green" | "amber" | "red";

/**
 * The dipstick's colour, as a share of the litres the shift moved.
 *
 * Measuring against throughput rather than against the tank is the only way the
 * number means the same thing in a full tank and an empty one: 5 litres missing
 * out of 40 is a leak; 5 litres out of 4 000 is a rounding of the stick.
 */
export function dipstickBand(varianceLitres: number, litresMoved: number): VarianceBand {
  const moved = Math.max(0, Math.abs(Number(litresMoved) || 0));
  const gap = Math.abs(Number(varianceLitres) || 0);
  if (moved === 0) return gap > 0 ? "red" : "green";
  const pct = (gap / moved) * 100;
  if (pct > PUMP_LIMITS.redVariancePct) return "red";
  if (pct > PUMP_LIMITS.amberVariancePct) return "amber";
  return "green";
}

/** The cash's colour: any shortfall is red; a small overage is amber. */
export function cashBand(variance: number, expected: number): VarianceBand {
  const expectedSafe = Math.max(0, expected);
  if (variance < 0) return "red";
  if (variance === 0) return "green";
  if (expectedSafe === 0) return "amber";
  return variance / expectedSafe > 0.02 ? "amber" : "green";
}

/**
 * Why an opening meter cannot be trusted, or null when it can.
 *
 * The default is always last shift's closing reading. A hand-typed opening is a
 * manager's act — it rewrites the boundary between two attendants' takings — and
 * an opening **below** the previous closing is a backwards meter, which is either
 * a replaced head or a shift that never happened.
 */
export function meterProblem(args: {
  openingMeter: number;
  previousClosingMeter: number;
  closingMeter: number;
  hasApproval: boolean;
  allowedToOverride: boolean;
}): string | null {
  const opening = Number(args.openingMeter);
  const previous = Number(args.previousClosingMeter);
  const closing = Number(args.closingMeter);
  if (!Number.isFinite(opening) || !Number.isFinite(closing)) return "Enter the meter readings.";
  if (opening < 0 || closing < 0) return "A meter reading cannot be negative.";
  if (opening > PUMP_LIMITS.maxMeter || closing > PUMP_LIMITS.maxMeter) {
    return "That meter reading is not a number a pump can show — check the zeros.";
  }
  if (Math.abs(opening - previous) > 0.0001) {
    if (!args.allowedToOverride && !args.hasApproval) {
      return `This shift opens on ${previous.toFixed(2)} — only a manager can type a different opening meter.`;
    }
  }
  if (closing < opening) {
    return "The closing meter is below the opening meter — the meter does not run backwards, so check the reading.";
  }
  return null;
}

/** Why a shift cannot be closed, or null when it can. */
export function readingProblem(draft: {
  openingMeter: number;
  closingMeter: number;
  testLitresReturned: number;
  unitPriceUgx: number;
  actualCashUgx: number;
}): string | null {
  const litres = litresSold(draft);
  if (!Number.isFinite(draft.closingMeter)) return "Enter the closing meter.";
  if (draft.closingMeter < draft.openingMeter) return "The closing meter is below the opening meter.";
  if (draft.testLitresReturned < 0) return "Test litres returned cannot be negative.";
  if (litres > PUMP_LIMITS.maxLitresPerShift) return "That is more litres than a nozzle passes in a shift — check the meters.";
  if (litres < 0) return "More was returned as test litres than the meter moved.";
  if (!(draft.unitPriceUgx > 0)) return "Set the litre price for this fuel before signing off a shift.";
  if (draft.unitPriceUgx > PUMP_LIMITS.maxUnitPriceUgx) return "That litre price is not a price — check the zeros.";
  if (!Number.isFinite(draft.actualCashUgx)) return "Enter the cash handed in.";
  if (draft.actualCashUgx < 0) return "Cash handed in cannot be negative.";
  return null;
}

/** A tank cannot be filled past its capacity, and its dipstick is not a guess. */
export function tankProblem(draft: {
  capacityLitres: number;
  currentLitres: number;
  lowLevelAlertLitres: number;
  dipstickLastReading: number | null;
}): string | null {
  if (!(draft.capacityLitres > 0)) return "A tank needs a capacity in litres.";
  if (draft.capacityLitres > PUMP_LIMITS.maxCapacityLitres) return "That capacity is not a station tank — check the zeros.";
  if (draft.currentLitres < 0) return "A tank cannot hold negative litres — reconcile it with a dipstick instead.";
  if (draft.currentLitres > draft.capacityLitres) return "The tank holds more than its capacity — check the delivery or the dipstick.";
  if (draft.lowLevelAlertLitres < 0) return "The low-level alert cannot be negative.";
  if (draft.lowLevelAlertLitres >= draft.capacityLitres) return "The low-level alert must be below the tank's capacity.";
  if (draft.dipstickLastReading !== null) {
    if (draft.dipstickLastReading < 0) return "A dipstick reading cannot be negative.";
    if (draft.dipstickLastReading > draft.capacityLitres) return "That dipstick reading is above the tank's capacity.";
  }
  return null;
}

/** Below this, the shop should be ringing for a delivery. */
export function isLow(litres: number, alertLitres: number): boolean {
  return litres <= Math.max(0, alertLitres);
}

/** The shift a reading belongs to, when the shop runs no float shift. */
export function shiftKey(atIso: string): string {
  return `pump-${String(atIso).slice(0, 10)}`;
}

/** The signed-off row's one-line verdict for the log. */
export function readingSummary(row: Pick<PumpShiftReading, "litres_sold" | "expected_cash_ugx" | "variance_ugx">): string {
  const sign = row.variance_ugx === 0 ? "even" : row.variance_ugx > 0 ? `+${row.variance_ugx}` : `${row.variance_ugx}`;
  return `${row.litres_sold.toFixed(2)} L · ${row.expected_cash_ugx.toLocaleString()} UGX · ${sign}`;
}

/** Meters print with two decimals so a half-litre is never rounded away. */
export function formatMeter(value: number): string {
  return (Number(value) || 0).toFixed(2);
}
