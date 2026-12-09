/**
 * MTN MoMo / Airtel Money confirmation-SMS parser.
 *
 * Deterministic on purpose. A merchant forwards the exact text the telco sent,
 * so the job is not "understand language", it is "read this one format
 * correctly every time". Regex over a normalised string beats a model here:
 * it is instant, works offline, and gives the same answer twice.
 *
 * The formats this handles (all real shapes seen on Ugandan phones):
 *
 *   MTN   Y'ello. You have received UGX 85,000 from NAMUKASA SARAH 256772345678.
 *         Ref: MP882134905. Your new balance is UGX 1,254,300. Fee UGX 850.
 *
 *   MTN   You have received UGX 45,000 from 256772345678 NAKATO SARAH. Financial
 *         Transaction Id: 1234567890. Balance: UGX 1,254,300. Date: 2025-12-06 14:32
 *
 *   AIR   Airtel Money: You have received UGX 30,000 from 0759887665 AISHA NABIRYE.
 *         TID 7734100221. Balance UGX 486,000.
 *
 *   AIR   Airtel Money UGX 18,500 received from 0703445990. TID: 7733990012.
 *
 * Anything it cannot read comes back with a low confidence and a list of what
 * was missing — never a guess dressed up as a fact.
 */

import type { MomoProvider } from "@/lib/domain";

export type MomoDirection = "in" | "out";

export type ParsedMomo = {
  provider: MomoProvider;
  direction: MomoDirection;
  amount: number | null;
  fee: number | null;
  balance_after: number | null;
  transaction_id: string | null;
  sender_name: string | null;
  /** Normalised to 07XXXXXXXX — what the shop actually dials. */
  sender_phone: string | null;
  occurred_at: string | null;
  /** 0–1. Below 0.75 the row must be reviewed by a human. */
  confidence: number;
  issues: string[];
  /** True when the text looks like a business confirmation at all. */
  recognised: boolean;
};

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/** Collapse whitespace and unify the apostrophes telcos love. */
export function normaliseSms(raw: string): string {
  return raw
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\u00a0/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function digits(value: string): string {
  return value.replace(/\D/g, "");
}

/** "85,000.00" | "85 000" | "85000" → 85000. Returns null when not a number. */
export function parseAmountToken(token: string): number | null {
  const cleaned = token.replace(/[,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/** 256772345678 / +256772345678 / 0772345678 / 772345678 → 0772345678 */
export function normalisePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const d = digits(input);
  if (d.length < 9) return null;
  if (d.startsWith("256") && d.length >= 12) return `0${d.slice(3, 12)}`;
  if (d.startsWith("0")) return d.slice(0, 10);
  if (d.length === 9) return `0${d}`;
  return d.slice(-10);
}

function providerOf(text: string): MomoProvider {
  const t = text.toLowerCase();
  if (t.includes("airtel")) return "airtel";
  if (t.includes("mtn") || t.includes("momo") || t.includes("y'ello") || t.includes("yello")) return "mtn";
  // A ref starting with MP is MTN's mobile-money prefix; TID is Airtel's.
  if (/\bref:\s*mp\d+/i.test(text)) return "mtn";
  return "airtel";
}

function directionOf(text: string): MomoDirection {
  const t = text.toLowerCase();
  if (/\b(you have sent|sent to|paid to|you paid|withdrawn|you have withdrawn|transferred to)\b/.test(t)) {
    return "out";
  }
  return "in";
}

/**
 * The amount. We prefer the figure that follows "received", because a message
 * also carries a fee and a balance, and picking the first number on the line
 * is how a 45,000 payment gets logged as an 850 shilling charge.
 */
/** A 10-digit run starting with 0 or 256 is a phone number, not money. */
function looksLikePhone(token: string): boolean {
  const d = token.replace(/[^\d]/g, "");
  return d.length >= 10 && (d.startsWith("0") || d.startsWith("256"));
}

export function extractAmount(text: string): number | null {
  // Every "UGX <number>" in the message, in order, skipping the ones that
  // belong to the balance or the fee. This is the only way to read
  // "UGX 18,500 received from 0703445990" without booking the phone number.
  const labelled = [...text.matchAll(/(?:UGX|USh|Shs)\s*([\d,]+(?:\.\d{1,2})?)/gi)];
  for (const match of labelled) {
    const preceding = text.slice(Math.max(0, (match.index ?? 0) - 20), match.index).toLowerCase();
    if (/(balance|fee|charge|charges|commission)\s*:?\s*$/.test(preceding)) continue;
    const value = parseAmountToken(match[1]);
    if (value !== null && value > 0) return value;
  }

  // Some telco templates drop the currency label but keep "received".
  const received = text.match(
    /(?:received|sent|paid|withdrawn|transferred)[^0-9]{0,24}([\d,]+(?:\.\d{1,2})?)/i,
  );
  if (received && !looksLikePhone(received[1])) {
    const value = parseAmountToken(received[1]);
    if (value !== null) return value;
  }
  return null;
}

export function extractFee(text: string): number | null {
  const match =
    text.match(/\b(?:fee|charge|charges|commission)\b[^0-9]{0,16}(?:UGX|USh)?\s*([\d,\s]+(?:\.\d{1,2})?)/i) ||
    text.match(/(?:UGX|USh)\s*([\d,\s]+(?:\.\d{1,2})?)\s*(?:fee|charge)/i);
  return match ? parseAmountToken(match[1]) : null;
}

export function extractBalance(text: string): number | null {
  const match =
    text.match(/balance(?:\s+is)?\s*:?\s*(?:UGX|USh)?\s*([\d,\s]+(?:\.\d{1,2})?)/i) ||
    text.match(/new\s+balance\s+(?:is\s+)?(?:UGX|USh)?\s*([\d,\s]+(?:\.\d{1,2})?)/i);
  return match ? parseAmountToken(match[1]) : null;
}

export function extractTransactionId(text: string): string | null {
  const patterns = [
    /\bfinancial\s+transaction\s+id\s*:?\s*([A-Za-z0-9]{6,})/i,
    /\btid\s*:?\s*([A-Za-z0-9]{6,})/i,
    /\btransaction\s+id\s*:?\s*([A-Za-z0-9]{6,})/i,
    /\bref(?:erence)?\s*:?\s*([A-Za-z]{1,3}\d{6,})/i,
    /\bref(?:erence)?\s*:?\s*(\d{6,})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].toUpperCase();
  }
  return null;
}

const NAME_STOP = new Set([
  "UGX", "USH", "SHS", "FROM", "TO", "REF", "TID", "BALANCE", "FEE", "CHARGE",
  "YOUR", "NEW", "IS", "THE", "ID", "TRANSACTION", "FINANCIAL", "DATE", "AT",
  "ON", "MONEY", "AIRTEL", "MTN", "MOMO", "MOBILE", "RECEIVED", "SENT",
]);

function cleanName(value: string): string | null {
  const words = value
    .replace(/[^A-Za-z' ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !NAME_STOP.has(w.toUpperCase()) && w.length > 1);
  if (words.length === 0) return null;
  return words.slice(0, 4).join(" ").toUpperCase();
}

/**
 * Sender as { name, phone }. MTN sometimes puts the number first, sometimes
 * last, and Airtel does the same the other way round — so we look at the
 * segment after "from" and classify the tokens inside it.
 */
export function extractSender(text: string): { name: string | null; phone: string | null } {
  const match = text.match(/\bfrom\s+(.+?)(?:\.|,|\bRef\b|\bTID\b|\bFinancial\b|\bBalance\b|\bYour new balance\b|$)/i);
  if (!match) return { name: null, phone: null };
  const segment = match[1].trim();

  const phoneToken = segment.match(/(\+?256\d{9}|0\d{9}|\d{9,12})/);
  const phone = phoneToken ? normalisePhone(phoneToken[1]) : null;

  const withoutPhone = phoneToken ? segment.replace(phoneToken[0], " ") : segment;
  const name = cleanName(withoutPhone);

  return { name, phone };
}

/** "2025-12-06 14:32" | "06/12/2025 14:32" | "06 Dec 2025 14:32" | "14:32". */
export function extractTimestamp(text: string, fallback: Date = new Date()): string | null {
  const year = fallback.getFullYear();

  let m = text.match(/(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 12), +(m[5] ?? 0)));
    return d.toISOString();
  }

  m = text.match(/(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})(?:[ ,]+(\d{1,2}):(\d{2}))?/);
  if (m) {
    const yy = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    // Ugandan telcos send day-first.
    const d = new Date(Date.UTC(yy, +m[2] - 1, +m[1], +(m[4] ?? 12), +(m[5] ?? 0)));
    return d.toISOString();
  }

  m = text.match(
    /(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(\d{4})?(?:[ ,]+(\d{1,2}):(\d{2})(?:\s*(am|pm))?)?/i,
  );
  if (m) {
    const month = MONTHS[m[2].toLowerCase().slice(0, 3)];
    let hours = +(m[4] ?? 12);
    const meridiem = m[6]?.toLowerCase();
    if (meridiem === "pm" && hours < 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
    const d = new Date(Date.UTC(m[3] ? Number(m[3]) : year, month, +m[1], hours, +(m[5] ?? 0)));
    return d.toISOString();
  }

  const timeOnly = text.match(/\b(?:at|time)\s*(\d{1,2}):(\d{2})\s*(am|pm)?/i);
  if (timeOnly) {
    let hours = Number(timeOnly[1]);
    const meridiem = timeOnly[3]?.toLowerCase();
    if (meridiem === "pm" && hours < 12) hours += 12;
    if (meridiem === "am" && hours === 12) hours = 0;
    const d = new Date(fallback);
    d.setHours(hours, Number(timeOnly[2]), 0, 0);
    return d.toISOString();
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* The parser                                                                  */
/* -------------------------------------------------------------------------- */

export function parseMomoSms(raw: string, now: Date = new Date()): ParsedMomo {
  const text = normaliseSms(raw);
  const lower = text.toLowerCase();

  const recognised =
    /(received|sent|paid|withdrawn|deposit)/.test(lower) &&
    /(ugx|ush|shs|airtel|mtn|momo|money)/.test(lower) &&
    lower.length >= 20;

  const provider = providerOf(text);
  const direction = directionOf(text);
  const amount = extractAmount(text);
  const fee = extractFee(text);
  const balance_after = extractBalance(text);
  const transaction_id = extractTransactionId(text);
  const sender = extractSender(text);
  const occurred_at = extractTimestamp(text, now);

  const issues: string[] = [];
  if (!recognised) issues.push("not_a_momo_message");
  if (amount === null) issues.push("amount_missing");
  if (!transaction_id) issues.push("transaction_id_missing");
  if (!sender.phone && !sender.name) issues.push("sender_missing");

  // Confidence is earned field by field, not declared.
  let confidence = 0;
  if (amount !== null) confidence += 0.3;
  if (transaction_id) confidence += 0.25;
  if (sender.phone) confidence += 0.2;
  if (sender.name) confidence += 0.1;
  if (balance_after !== null) confidence += 0.05;
  if (occurred_at) confidence += 0.05;
  if (!recognised) confidence = Math.min(confidence, 0.2);

  return {
    provider,
    direction,
    amount,
    fee,
    balance_after,
    transaction_id,
    sender_name: sender.name,
    sender_phone: sender.phone,
    occurred_at,
    confidence: Math.round(confidence * 100) / 100,
    issues,
    recognised,
  };
}

/** A message the shop should look at by hand rather than trust. */
export function needsReview(parsed: ParsedMomo): boolean {
  return !parsed.recognised || parsed.confidence < 0.75 || parsed.amount === null;
}

/** Two messages with the same transaction id are the same money. */
export function isDuplicate(parsed: ParsedMomo, existingIds: string[]): boolean {
  if (!parsed.transaction_id) return false;
  return existingIds.some((id) => id.toUpperCase() === parsed.transaction_id!.toUpperCase());
}
