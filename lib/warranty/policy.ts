/**
 * Warranty registration — the pure half.
 *
 * Three rules, each one a thing a counter gets wrong when the logic lives in the
 * screen instead of here:
 *
 *   · **A warranty is a serial, not a product.** Two identical phones have two
 *     promises; the one that comes back is the one with the cracked screen. So
 *     the record is keyed by the normalised IMEI and every lookup goes through it.
 *   · **A date, not a counter.** `end_date` is `start_date + duration_days` in
 *     calendar days, written once. Extending "the policy" later cannot lengthen
 *     a warranty already sold, and shortening it cannot take one away.
 *   · **A swap carries the days left, never restarts them.** Replacing a phone on
 *     day 40 of 365 gives the new serial 325 days — the same date, not a fresh
 *     year. Otherwise every claim is a free new warranty.
 *
 * This file touches no database and no clock.
 */
import type {
  ClaimEntry,
  WarrantyPolicy,
  WarrantyRecord,
  WarrantyResolution,
} from "@/types/domain";

/** What the device is called when the shop did not write its own policy. */
export const DEFAULT_WARRANTY_TERMS =
  "Covers manufacturing defects only. Screen breakage, liquid damage and physical damage are not covered.";

/** The three policies an electronics counter actually needs, offered at setup. */
export const SUGGESTED_POLICIES: { name: string; duration_days: number; coverage_terms: string }[] = [
  {
    name: "Dead on arrival (7 days)",
    duration_days: 7,
    coverage_terms: "Replaced outright if the device does not switch on out of the box.",
  },
  {
    name: "90-day warranty",
    duration_days: 90,
    coverage_terms: DEFAULT_WARRANTY_TERMS,
  },
  {
    name: "1-year warranty",
    duration_days: 365,
    coverage_terms: DEFAULT_WARRANTY_TERMS,
  },
];

export const WARRANTY_LIMITS = {
  minDays: 1,
  maxDays: 1_825,
  maxTerms: 400,
  maxClaims: 50,
} as const;

/**
 * One spelling for one serial: digits and letters, upper case, nothing else.
 *
 * An IMEI is read off a sticker, a box and a phone keypad, and the same phone
 * arrives as `356938 035344 22`, `356938-035344-22` and `35693803534422`. If the
 * lookup does not normalise, the shop tells the customer their phone is not in
 * the system while it is.
 */
export function normaliseSerial(input: string | null | undefined): string {
  return (input ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 40);
}

/** True for a 15-digit IMEI, or a manufacturer serial of 6+ characters. */
export function isValidSerial(input: string | null | undefined): boolean {
  const serial = normaliseSerial(input);
  if (/^\d{15}$/.test(serial)) return true;
  return serial.length >= 6 && /[A-Z0-9]/.test(serial);
}

/**
 * The Luhn check digit an IMEI carries.
 *
 * Not a security feature — a mistyped IMEI is the most common reason a warranty
 * cannot be found eighteen months later, and the check digit catches most of
 * those at the counter, while the customer is still standing there.
 */
export function isValidImei(input: string | null | undefined): boolean {
  const digits = normaliseSerial(input);
  if (!/^\d{15}$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let value = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
  }
  return sum % 10 === 0;
}

/** `start + days` as an ISO date-time, in whole days. */
export function endDateFor(startIso: string, durationDays: number): string {
  const days = Math.max(WARRANTY_LIMITS.minDays, Math.min(WARRANTY_LIMITS.maxDays, Math.round(durationDays)));
  const start = new Date(startIso);
  const end = new Date(start.getTime() + days * 86_400_000);
  return end.toISOString();
}

/** Whole days between two instants, floored at zero. */
export function daysBetween(fromIso: string, toIso: string): number {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.max(0, Math.ceil((to - from) / 86_400_000));
}

/**
 * What the record says today.
 *
 * `EXPIRED` is derived from the date, never trusted from a stale row: a phone
 * that was ACTIVE last March is expired now even if nothing ran to say so. A
 * `CLAIMED` record (the unit was replaced) or a `VOIDED` one is never re-dated —
 * those are facts, not calendar states.
 */
export function statusOf(
  record: Pick<WarrantyRecord, "status" | "end_date">,
  nowIso: string,
): WarrantyRecord["status"] {
  if (record.status === "CLAIMED" || record.status === "VOIDED") return record.status;
  return new Date(record.end_date).getTime() < new Date(nowIso).getTime() ? "EXPIRED" : "ACTIVE";
}

/** Days left, 0 once it has ended. */
export function daysRemaining(record: Pick<WarrantyRecord, "end_date" | "status">, nowIso: string): number {
  if (record.status === "VOIDED" || record.status === "EXPIRED") return 0;
  return daysBetween(nowIso, record.end_date);
}

/** The line the counter reads out: still covered, or how long it has been over. */
export function coverageLabel(record: Pick<WarrantyRecord, "end_date" | "status">, nowIso: string): string {
  if (record.status === "VOIDED") return "Voided with the sale";
  if (record.status === "CLAIMED") return "Replaced under warranty";
  const left = daysRemaining(record, nowIso);
  if (left > 0) return `${left} day${left === 1 ? "" : "s"} left`;
  const over = daysBetween(record.end_date, nowIso);
  return `Ended ${over} day${over === 1 ? "" : "s"} ago`;
}

/** The serial a lookup should try first, and the one it should also try. */
export function lookupKeys(input: string): string[] {
  const serial = normaliseSerial(input);
  const keys = [serial];
  // An IMEI read off a phone's settings occasionally loses its last digit in a
  // photo; the 14-digit prefix is a second chance, not a match.
  if (/^\d{15}$/.test(serial)) keys.push(serial.slice(0, 14));
  return [...new Set(keys.filter(Boolean))];
}

/** A record is claimable while it is ACTIVE on the day the claim is logged. */
export function canClaim(record: Pick<WarrantyRecord, "status" | "end_date">, nowIso: string): boolean {
  return statusOf(record, nowIso) === "ACTIVE";
}

/** A defect line the counter can log in one tap. */
export type ClaimDraft = {
  issue_reported: string;
  resolution: WarrantyResolution;
  replacement_imei?: string | null;
};

export function claimProblem(
  draft: ClaimDraft,
  record: Pick<WarrantyRecord, "status" | "end_date" | "serial_imei" | "claim_history">,
  nowIso: string,
): string | null {
  if (!canClaim(record, nowIso)) return "This warranty is no longer active.";
  if (draft.issue_reported.trim().length < 5) return "Write what the customer reported.";
  if (record.claim_history.length >= WARRANTY_LIMITS.maxClaims) return "This warranty has too many claims.";
  if (draft.resolution === "REPLACED" && !isValidSerial(draft.replacement_imei)) {
    return "A replacement needs the new device's IMEI/serial.";
  }
  if (draft.resolution === "REPLACED" && normaliseSerial(draft.replacement_imei) === record.serial_imei) {
    return "The replacement must be a different serial from the one coming back.";
  }
  return null;
}

/** The entry that goes into `claim_history`, and into the audit trail. */
export function claimEntry(args: {
  id: string;
  date: string;
  draft: ClaimDraft;
  staffId: string;
  staffName: string;
  approvedByName?: string | null;
}): ClaimEntry {
  return {
    id: args.id,
    date: args.date,
    issue_reported: args.draft.issue_reported.trim(),
    resolution: args.draft.resolution,
    replacement_imei: args.draft.resolution === "REPLACED" ? normaliseSerial(args.draft.replacement_imei) : null,
    staff_id: args.staffId,
    staff_name: args.staffName,
    approved_by_name: args.approvedByName ?? null,
  };
}

/**
 * The two records a swap produces.
 *
 * The old one is closed as `CLAIMED` and names the device that replaced it; the
 * new one starts **today** and ends on the old one's `end_date`, so the customer
 * keeps exactly the days they paid for. Both point at each other, which is what
 * makes a second swap two months later readable instead of a mystery.
 */
export function swapPlan(args: {
  record: WarrantyRecord;
  replacementImei: string;
  entry: ClaimEntry;
  newRecordId: string;
  nowIso: string;
}): {
  oldRecord: WarrantyRecord;
  newRecord: WarrantyRecord;
} {
  const replacement = normaliseSerial(args.replacementImei);
  const oldRecord: WarrantyRecord = {
    ...args.record,
    status: "CLAIMED",
    claim_history: [...args.record.claim_history, args.entry],
    replaced_by_imei: replacement,
    updated_at: args.nowIso,
    version: args.record.version + 1,
    sync_status: "pending",
  };
  const newRecord: WarrantyRecord = {
    ...args.record,
    id: args.newRecordId,
    serial_imei: replacement,
    start_date: args.nowIso,
    // The same end date — the remaining days carry over, they do not restart.
    end_date: args.record.end_date,
    status: statusOf({ status: "ACTIVE", end_date: args.record.end_date }, args.nowIso),
    claim_history: [],
    replaced_by_imei: null,
    replacement_of_imei: args.record.serial_imei,
    defective_product_id: null,
    voided_at: null,
    version: 1,
    created_at: args.nowIso,
    updated_at: args.nowIso,
    sync_status: "pending",
  };
  return { oldRecord, newRecord };
}

/** The record a claim that did not swap the device produces. */
export function claimOnlyRecord(record: WarrantyRecord, entry: ClaimEntry, nowIso: string): WarrantyRecord {
  return {
    ...record,
    // REPAIRED keeps its coverage; REJECTED is a note on a warranty that is
    // still running, so neither closes the record.
    status: record.status,
    claim_history: [...record.claim_history, entry],
    updated_at: nowIso,
    version: record.version + 1,
    sync_status: "pending",
  };
}

/** The record, as the shop would print it. */
export function warrantyFacts(record: Pick<WarrantyRecord,
  "serial_imei" | "product_name" | "policy_name" | "start_date" | "end_date" | "status" | "claim_history"
>) {
  return {
    serial: record.serial_imei,
    product: record.product_name,
    policy: record.policy_name,
    claims: record.claim_history.length,
    lastClaim: record.claim_history.at(-1)?.date ?? null,
  };
}

/** A policy line the settings screen shows: "90 days · 3 records". */
export function policySummary(policy: WarrantyPolicy, records: Pick<WarrantyRecord, "policy_id">[]): string {
  const count = records.filter((record) => record.policy_id === policy.id).length;
  return `${policy.duration_days} days · ${count} record${count === 1 ? "" : "s"}`;
}

/** Trim and validate a policy draft before it is written. */
export function cleanPolicyDraft(input: {
  name: string;
  duration_days: number;
  coverage_terms: string;
  is_active: boolean;
}): { name: string; duration_days: number; coverage_terms: string; is_active: boolean } {
  const name = input.name.trim();
  if (name.length < 2) throw new Error("Give the policy a name.");
  const days = Math.round(input.duration_days);
  if (!Number.isFinite(days) || days < WARRANTY_LIMITS.minDays || days > WARRANTY_LIMITS.maxDays) {
    throw new Error(`A warranty lasts between ${WARRANTY_LIMITS.minDays} and ${WARRANTY_LIMITS.maxDays} days.`);
  }
  const terms = input.coverage_terms.trim() || DEFAULT_WARRANTY_TERMS;
  return {
    name,
    duration_days: days,
    coverage_terms: terms.slice(0, WARRANTY_LIMITS.maxTerms),
    is_active: Boolean(input.is_active),
  };
}
