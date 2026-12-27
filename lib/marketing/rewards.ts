/**
 * The welcome reward: one code, one person, one use.
 *
 * A code is six alphanumeric characters and is printed as `HAX-4K9` — the prefix
 * so a staff member can tell a reward code from a receipt number at a glance, and
 * no `0/O` or `1/I/L` in the body because the code is read off a cracked phone
 * screen across a counter.
 *
 * The rules that stop it being farmed are all in this file, so the form, the till
 * and the audit trail cannot disagree:
 *
 *   · a phone number earns **one** welcome reward, ever;
 *   · a code is usable only while `ACTIVE` and unexpired;
 *   · expiry is computed at issue, not at redemption, so a phone with the wrong
 *     clock cannot resurrect a dead code.
 */

import type { RewardRedemption } from "@/types/domain";

export const REWARD_PREFIX = "HAX";
/** Characters that survive being read aloud: no 0/O, 1/I/L. */
export const REWARD_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const REWARD_BODY_LENGTH = 3;
export const REWARD_CODE_LENGTH = REWARD_PREFIX.length + REWARD_BODY_LENGTH;

/** `HAX4K9` — what is stored, indexed and compared. */
function bodyOf(code: string): string {
  return String(code ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** Anything a person might type → the stored form, or "" when it cannot be one. */
export function normaliseRewardCode(input: string): string {
  const raw = bodyOf(input);
  if (!raw.startsWith(REWARD_PREFIX)) return "";
  const body = raw.slice(REWARD_PREFIX.length);
  if (body.length !== REWARD_BODY_LENGTH) return "";
  for (const char of body) if (!REWARD_ALPHABET.includes(char)) return "";
  return `${REWARD_PREFIX}${body}`;
}

/** `HAX4K9` → `HAX-4K9`, for display only. */
export function formatRewardCode(code: string): string {
  const normal = normaliseRewardCode(code);
  return normal ? `${normal.slice(0, 3)}-${normal.slice(3)}` : String(code ?? "").toUpperCase();
}

/** A fresh code. `random` is injectable so a test can be deterministic. */
export function generateRewardCode(random: () => number = Math.random): string {
  let body = "";
  for (let i = 0; i < REWARD_BODY_LENGTH; i += 1) {
    const index = Math.floor(random() * REWARD_ALPHABET.length) % REWARD_ALPHABET.length;
    body += REWARD_ALPHABET[index];
  }
  return `${REWARD_PREFIX}${body}`;
}

/** The moment a code dies: issue + the shop's window, in whole days. */
export function rewardExpiry(issuedAt: string, days: number): string {
  const start = new Date(issuedAt).getTime();
  const window = Math.max(1, Math.round(days)) * 86_400_000;
  return new Date(start + window).toISOString();
}

export type RewardUsability =
  | { ok: true }
  | { ok: false; reason: "unknown" | "used" | "expired" | "other_business" };

/**
 * Can this code still be spent, here, now?
 *
 * A stored `EXPIRED` status is trusted first (the sweep may have run), then the
 * clock: a code whose expiry passed while the phone was offline is expired even
 * if no sweep has touched it.
 */
export function rewardUsability(
  row: Pick<RewardRedemption, "status" | "expires_at" | "business_id"> | null | undefined,
  args: { businessId: string; now?: Date },
): RewardUsability {
  if (!row) return { ok: false, reason: "unknown" };
  if (row.business_id !== args.businessId) return { ok: false, reason: "other_business" };
  if (row.status === "REDEEMED") return { ok: false, reason: "used" };
  const now = (args.now ?? new Date()).getTime();
  if (row.status === "EXPIRED" || new Date(row.expires_at).getTime() <= now) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true };
}

/** The status a row *should* carry at `now` — used by the sweep and the list. */
export function effectiveStatus(
  row: Pick<RewardRedemption, "status" | "expires_at">,
  now: Date = new Date(),
): RewardRedemption["status"] {
  if (row.status === "REDEEMED") return "REDEEMED";
  return new Date(row.expires_at).getTime() <= now.getTime() ? "EXPIRED" : "ACTIVE";
}

/** Has this customer already been given a welcome reward? */
export function alreadyRewarded(rows: RewardRedemption[], customerId: string): boolean {
  return rows.some((row) => row.customer_id === customerId);
}
