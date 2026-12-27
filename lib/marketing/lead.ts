/**
 * Turning a typed phone number into a person the CRM can recognise.
 *
 * A QR form is filled in by a customer standing up, on a phone keyboard, in a
 * hurry. The two rules that make the directory useful afterwards:
 *
 *   1. **one normal form** — `0704 111 222`, `+256 704 111222` and
 *      `256704111222` are the same key, or the same customer gets three records
 *      and three welcome rewards;
 *   2. **a real Ugandan mobile** — `+256` then either a `7X` or a `3X` prefix and
 *      eight more digits. A landline or a typo is refused at the form, not
 *      discovered at send time when the credit is already spent.
 *
 * A birthday is stored as `MM-DD` with no year: the campaign needs "today's
 * birthday", and asking a customer for the year they were born to send a soda
 * voucher is how a form stops being filled in.
 */

import { normalizePhone } from "@/lib/format";

export type LeadDraft = {
  fullName: string;
  phone: string;
  email?: string;
  /** 1–31; absent when the customer skipped it. */
  dobDay?: number | null;
  /** 1–12; absent when the customer skipped it. */
  dobMonth?: number | null;
  /** The explicit consent checkbox. Never implied, never pre-ticked in data. */
  optIn?: boolean;
};

export type LeadProblem = "name" | "phone" | "email" | "dob";

export type NormalisedLead = {
  fullName: string;
  /** `+256704111222` — the dedupe key. */
  phoneNormalized: string;
  email: string | null;
  /** `MM-DD`, or null when the birthday was skipped. */
  dobMonthDay: string | null;
  /** Consent, as ticked. */
  optIn: boolean;
};

export type LeadResult =
  | { ok: true; lead: NormalisedLead }
  | { ok: false; problem: LeadProblem };

const NAME_MAX = 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** Is this a Ugandan mobile that can receive an SMS? */
export function isUgandanMobile(input: string): boolean {
  const digits = normalizePhone(String(input ?? ""));
  if (!/^256\d{9}$/.test(digits)) return false;
  const local = digits.slice(3);
  // 77/78/76/39/31 MTN · 70/75/74/20 Airtel · 72/73 Lycamobile · 79 Smile.
  return /^[73]\d{8}$/.test(local);
}

/** `0704 111 222` → `+256704111222`; anything unusable → `""`. */
export function toE164(input: string): string {
  const digits = normalizePhone(String(input ?? ""));
  return /^256\d{9}$/.test(digits) ? `+${digits}` : "";
}

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** `MM-DD` from two numbers, or a reason it is not a date a person can have. */
export function dobMonthDayOf(month: number | null | undefined, day: number | null | undefined): string | null {
  if (month == null || day == null) return null;
  if (!Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > MONTH_DAYS[month - 1]) return null;
  return `${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** `MM-DD` → `{month, day}`, or nulls. */
export function parseDobMonthDay(value: string | null | undefined): { month: number | null; day: number | null } {
  const match = /^(\d{2})-(\d{2})$/.exec(value ?? "");
  if (!match) return { month: null, day: null };
  return { month: Number(match[1]), day: Number(match[2]) };
}

export function normaliseLead(draft: LeadDraft): LeadResult {
  const fullName = String(draft.fullName ?? "").replace(/\s+/g, " ").trim();
  if (fullName.length < 2 || fullName.length > NAME_MAX) return { ok: false, problem: "name" };

  if (!isUgandanMobile(draft.phone)) return { ok: false, problem: "phone" };

  const rawEmail = String(draft.email ?? "").trim();
  if (rawEmail && !EMAIL_RE.test(rawEmail)) return { ok: false, problem: "email" };

  const anyDob = draft.dobDay != null && draft.dobMonth != null;
  const dob = dobMonthDayOf(draft.dobMonth, draft.dobDay);
  if (anyDob && !dob) return { ok: false, problem: "dob" };

  return {
    ok: true,
    lead: {
      fullName,
      phoneNormalized: toE164(draft.phone),
      email: rawEmail ? rawEmail.toLowerCase() : null,
      dobMonthDay: dob,
      optIn: draft.optIn === true,
    },
  };
}

/** The tag list a CRM row carries, derived from what the person has done. */
export function tagsFor(input: {
  visits: number;
  source: string | null;
  creditBalance?: number;
}): string[] {
  const tags: string[] = [];
  if (input.visits <= 1) tags.push("First-Timer");
  if (input.visits >= 3) tags.push("Regular");
  if (input.visits >= 8) tags.push("VIP");
  if (input.source === "TILL_CREDIT" || (input.creditBalance ?? 0) > 0) tags.push("Credit Customer");
  return tags;
}
