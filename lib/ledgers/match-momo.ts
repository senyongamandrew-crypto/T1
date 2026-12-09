/**
 * Who does this money belong to?
 *
 * A confirmation SMS gives you an amount, a name and a number. The shop has
 * three possible homes for it: an unpaid sale, an ebanja debt, or the owner's
 * own pocket. Getting this wrong is worse than not reconciling at all — a
 * personal transfer booked as a sale inflates the till, and a debt repayment
 * booked as a sale gives the customer credit twice.
 *
 * So the matcher scores every possibility and explains itself. Nothing is
 * applied automatically; the merchant sees the reasons and taps Confirm.
 */

import type { ParsedMomo } from "./parse-momo";
import type { Customer, Sale } from "@/types/domain";

export type MatchKind = "sale" | "kukopa" | "personal";

export type MatchReasonCode =
  | "own_number"
  | "own_name"
  | "exact_amount"
  | "partial_amount"
  | "over_amount"
  | "phone_match"
  | "name_match"
  | "recent_sale"
  | "overdue"
  | "no_identity";

export type MatchCandidate = {
  kind: MatchKind;
  /** sale id, customer id, or staff id for personal. */
  id: string;
  label: string;
  /** What is still owed on that sale / debt, for the "is this enough?" check. */
  amount_due: number | null;
  /** 0–100. >= 60 is a confident suggestion. */
  score: number;
  reasons: MatchReasonCode[];
};

export type MatchContext = {
  /** Completed sales that still carry a balance. */
  openSales: Sale[];
  customers: Customer[];
  /** Balances by customer id (from creditState). */
  balances: Map<string, number>;
  /** Phones of the owner and staff — a transfer from these is personal. */
  staffPhones: string[];
  staffNames: string[];
  /** The shop's own numbers (till line, business phone). */
  businessPhones?: string[];
  businessName?: string | null;
  now?: Date;
};

const DAY = 86_400_000;

export function normalisePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const d = input.replace(/\D/g, "");
  if (d.length < 9) return null;
  if (d.startsWith("256")) return `0${d.slice(3, 12)}`;
  if (d.startsWith("0")) return d.slice(0, 10);
  return d.length === 9 ? `0${d}` : d.slice(-10);
}

const NAME_NOISE = new Set(["MRS", "MR", "MS", "DR", "THE", "AND", "OF", "BIN", "NA"]);

function nameTokens(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .toUpperCase()
    .replace(/[^A-Z ]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !NAME_NOISE.has(w));
}

/**
 * Ugandan names arrive in any order and with any spelling ("Nakato Sarah",
 * "SARAH NAKATO", "Nakatoh Sarah"). Two shared tokens is a match; one shared
 * token of six letters or more is also a match, because "Ssemakula" is not a
 * common name.
 */
export function namesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = nameTokens(a);
  const right = nameTokens(b);
  if (left.length === 0 || right.length === 0) return false;
  const shared = left.filter((token) => right.includes(token));
  if (shared.length >= 2) return true;
  if (shared.length === 1 && shared[0].length >= 6) return true;
  return false;
}

function amountScore(amount: number | null, due: number): { points: number; reason: MatchReasonCode | null } {
  if (amount === null || due <= 0) return { points: 0, reason: null };
  if (amount === due) return { points: 45, reason: "exact_amount" };
  if (amount < due) return { points: 18, reason: "partial_amount" };
  return { points: 6, reason: "over_amount" };
}

export function matchMomo(parsed: ParsedMomo, ctx: MatchContext): MatchCandidate[] {
  const now = ctx.now ?? new Date();
  const out: MatchCandidate[] = [];
  const senderPhone = normalisePhone(parsed.sender_phone);
  const staffPhones = [...ctx.staffPhones, ...(ctx.businessPhones ?? [])]
    .map(normalisePhone)
    .filter((p): p is string => Boolean(p));

  /* ---------------------------------------------------- 1 · personal money */
  if (senderPhone && staffPhones.includes(senderPhone)) {
    out.push({
      kind: "personal",
      id: `personal_${senderPhone}`,
      label: parsed.sender_name ?? senderPhone,
      amount_due: null,
      score: 96,
      reasons: ["own_number"],
    });
  } else if (
    namesMatch(parsed.sender_name, ctx.businessName ?? null) ||
    ctx.staffNames.some((name) => namesMatch(parsed.sender_name, name))
  ) {
    out.push({
      kind: "personal",
      id: "personal_name",
      label: parsed.sender_name ?? "Owner",
      amount_due: null,
      score: 92,
      reasons: ["own_name"],
    });
  }

  /* ------------------------------------------------------- 2 · open sales */
  for (const sale of ctx.openSales) {
    let score = 0;
    const reasons: MatchReasonCode[] = [];

    const due = sale.balance_due;
    const a = amountScore(parsed.amount, due);
    score += a.points;
    if (a.reason) reasons.push(a.reason);

    const salePhone = normalisePhone(sale.customer_id ? findCustomerPhone(ctx, sale.customer_id) : null);
    if (senderPhone && salePhone && senderPhone === salePhone) {
      score += 30;
      reasons.push("phone_match");
    }
    if (namesMatch(parsed.sender_name, sale.customer_name)) {
      score += 22;
      reasons.push("name_match");
    }

    const age = now.getTime() - new Date(sale.sale_at).getTime();
    if (age <= 7 * DAY) {
      score += 12;
      reasons.push("recent_sale");
    } else if (age > 30 * DAY) {
      score -= 15;
    }

    // A sale with no name and no phone can only ever match on amount.
    if (!sale.customer_id && !sale.customer_name && reasons.length === 1 && reasons[0] === "exact_amount") {
      score -= 10;
      reasons.push("no_identity");
    }

    if (score >= 20) {
      out.push({
        kind: "sale",
        id: sale.id,
        label: sale.customer_name ?? `Sale ${sale.receipt_no}`,
        amount_due: due,
        score: Math.min(100, Math.max(0, score)),
        reasons,
      });
    }
  }

  /* --------------------------------------------------------- 3 · ebanja */
  for (const customer of ctx.customers) {
    const balance = ctx.balances.get(customer.id) ?? 0;
    if (balance <= 0) continue;

    let score = 0;
    const reasons: MatchReasonCode[] = [];

    const customerPhone = normalisePhone(customer.phone);
    if (senderPhone && customerPhone && senderPhone === customerPhone) {
      score += 35;
      reasons.push("phone_match");
    }
    if (namesMatch(parsed.sender_name, customer.name)) {
      score += 22;
      reasons.push("name_match");
    }

    const a = amountScore(parsed.amount, balance);
    // A debt repayment is usually partial; full settlement is the happy path.
    score += a.points * 0.7;
    if (a.reason) reasons.push(a.reason);

    if (reasons.length === 0) continue;
    if (score >= 20) {
      out.push({
        kind: "kukopa",
        id: customer.id,
        label: customer.name,
        amount_due: balance,
        score: Math.min(100, Math.round(score)),
        reasons,
      });
    }
  }

  return out.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
}

function findCustomerPhone(ctx: MatchContext, customerId: string): string | null {
  return ctx.customers.find((c) => c.id === customerId)?.phone ?? null;
}

export function bestMatch(candidates: MatchCandidate[]): MatchCandidate | null {
  return candidates[0] ?? null;
}

/** Confident enough to pre-select, not confident enough to act alone. */
export function isConfident(candidate: MatchCandidate | null): boolean {
  return !!candidate && candidate.score >= 60;
}

export const MATCH_LABEL: Record<MatchKind, string> = {
  sale: "Sale",
  kukopa: "Ebanja debt",
  personal: "Personal",
};
