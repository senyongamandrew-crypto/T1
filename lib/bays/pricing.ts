/**
 * Service bays — the price of a vehicle, and who shares it.
 *
 * A car wash is one list of services and four prices. The same wash is a bucket
 * and ten minutes on a boda, two workers and forty minutes on a truck, so the
 * price is resolved from **the vehicle's size**, not asked for at the gate. The
 * fitters' commission is the other half of the same money: the split is written
 * in whole percent, must add to exactly 100, and is paid to the shilling — the
 * last person takes the remainder, because 33 + 33 + 33 is not 100.
 *
 * Pure arithmetic, so the board, the till and the tests agree.
 */
import type { BayJobStatus, BayStatus, BayTariff, VehicleType } from "@/types/domain";

export const BAY_LIMITS = {
  maxPlateLength: 12,
  maxServices: 8,
  maxBayFeeUgx: 5_000_000,
  maxServicePriceUgx: 20_000_000,
  maxSplitPeople: 8,
  maxBayName: 20,
  /** A vehicle in a wash bay for longer than this was forgotten, not washed. */
  maxJobHours: 24,
} as const;

/**
 * The price of one service for one vehicle.
 *
 * A tariff with no price for that size falls back to the smallest size the shop
 * did price, rather than to zero: charging nothing for a truck because the row
 * was blank is the kind of mistake a shop only notices at the end of the month.
 */
export function priceFor(tariff: Pick<BayTariff, "prices">, vehicle: VehicleType): number {
  const direct = Math.max(0, Math.round(Number(tariff.prices?.[vehicle] ?? 0)));
  if (direct > 0) return direct;
  const fallbacks: VehicleType[] = ["SEDAN", "BODA", "SUV", "TRUCK"];
  for (const size of fallbacks) {
    const price = Math.max(0, Math.round(Number(tariff.prices?.[size] ?? 0)));
    if (price > 0) return price;
  }
  return 0;
}

export type BayService = { product_id: string; product_name: string; price_ugx: number };

/** The vehicle's bill before the bay fee: every chosen service at its size price. */
export function servicesTotal(services: readonly { price_ugx: number }[]): number {
  return services.reduce((sum, service) => sum + Math.max(0, Math.round(service.price_ugx)), 0);
}

/** What the customer owes: services plus the bay's own fee (a pit, a lift). */
export function jobTotal(services: readonly { price_ugx: number }[], bayFeeUgx: number): number {
  return servicesTotal(services) + Math.max(0, Math.round(bayFeeUgx));
}

/** The split, as a number the validator can compare to 100. */
export function commissionSum(split: readonly { pct: number }[]): number {
  return split.reduce((sum, person) => sum + (Number(person.pct) || 0), 0);
}

/**
 * Why a split cannot close a job, or null when it can.
 *
 * The rule is strict on purpose: a job closed at 99% silently leaves a shilling
 * in nobody's pocket, and 101% pays a shilling twice.
 */
export function commissionProblem(
  split: readonly { staff_id: string; pct: number }[],
): string | null {
  if (split.length === 0) return "Choose who did the work — a job with no split has no one to pay.";
  if (split.length > BAY_LIMITS.maxSplitPeople) return "That is more people than one bay job should share.";
  const seen = new Set<string>();
  for (const person of split) {
    if (!person.staff_id) return "Every share needs a person.";
    if (seen.has(person.staff_id)) return "One person cannot hold two shares of the same job — add the percentages together.";
    seen.add(person.staff_id);
    const pct = Number(person.pct);
    if (!Number.isFinite(pct) || pct <= 0) return "Every share needs a percentage above zero.";
    if (pct > 100) return "A share cannot be more than the whole job.";
    if (!Number.isInteger(pct)) return "Shares are whole percent — 33, 34, 33.";
  }
  const total = commissionSum(split);
  if (total !== 100) {
    return total < 100
      ? `The shares add up to ${total}% — ${100 - total}% is unassigned.`
      : `The shares add up to ${total}% — ${total - 100}% too much.`;
  }
  return null;
}

/** What each person is owed, to the shilling: the last share takes the remainder. */
export function payouts(
  split: readonly { staff_id: string; pct: number }[],
  baseUgx: number,
): { staff_id: string; amount_ugx: number }[] {
  const base = Math.max(0, Math.round(baseUgx));
  let paid = 0;
  return split.map((person, index) => {
    const amount =
      index === split.length - 1
        ? base - paid
        : Math.floor((base * Math.max(0, Math.round(person.pct))) / 100);
    paid += amount;
    return { staff_id: person.staff_id, amount_ugx: amount };
  });
}

/** What the board's colour means. */
export type BayColour = "green" | "amber" | "red" | "grey";

export function bayColour(status: BayStatus, job: { status: BayJobStatus } | null): BayColour {
  if (status === "CLEANING") return "grey";
  if (!job) return "green";
  if (job.status === "READY_TO_PAY") return "red";
  return "amber";
}

/** Seconds the vehicle has been in the bay (frozen once it is ready to pay). */
export function baySeconds(
  startedAtIso: string,
  nowIso: string,
  completedAtIso?: string | null,
): number {
  const started = new Date(startedAtIso).getTime();
  if (!Number.isFinite(started)) return 0;
  const end = completedAtIso ? new Date(completedAtIso).getTime() : new Date(nowIso).getTime();
  const seconds = Math.floor((Math.max(started, end) - started) / 1000);
  return Math.max(0, Math.min(seconds, BAY_LIMITS.maxJobHours * 3600));
}

/** A number plate the gate can read: 3–12 characters, letters and digits. */
export function plateProblem(plate: string): string | null {
  const clean = plate.trim().replace(/\s+/g, " ").toUpperCase();
  if (clean.length < 3) return "Enter the number plate — “UBG 123A”.";
  if (clean.length > BAY_LIMITS.maxPlateLength) return "That plate is too long to read at the gate.";
  if (!/^[A-Z0-9 -]+$/.test(clean)) return "A plate is letters, digits and spaces.";
  return null;
}

/** The plate as the board and the ticket print it. */
export function cleanPlate(plate: string): string {
  return plate.trim().replace(/\s+/g, " ").toUpperCase();
}

/** What one bay job means for the bay it sits in. */
export function bayStatusForJob(job: { status: BayJobStatus } | null): BayStatus {
  if (!job || job.status === "PAID") return "FREE";
  return "OCCUPIED";
}

/** Why a bay job cannot close, or null when it can. */
export function closeProblem(args: {
  status: BayJobStatus;
  services: readonly { price_ugx: number }[];
  split: readonly { staff_id: string; pct: number }[];
}): string | null {
  if (args.status !== "OPEN") return "That job is already closed.";
  if (args.services.length === 0) return "Add at least one service before closing the job.";
  return commissionProblem(args.split);
}
