/**
 * Staff PINs: hashing, verification and the lockout arithmetic.
 *
 * A PIN is how a shared counter device knows *which* person is at the till. It
 * is not a password: it is four digits, typed in front of a queue, and the thing
 * protecting the shop is not its entropy but three other facts:
 *
 *   1. it is never stored — only a salted, iterated hash and the last two digits
 *      as a *hint* for the owner ("PIN ••21");
 *   2. five wrong attempts lock that person's PIN for a few minutes, and every
 *      failure is an audit row;
 *   3. it is only ever checked on the device that already holds the data.
 *
 * Pure functions, so `tests/rbac.test.ts` can prove the lockout without a DOM and
 * the demo can seed real hashes in one synchronous pass.
 */
import { bytesToHex, sha256Bytes, sha256Hex } from "./sha256";

export const PIN_LENGTH = 4;
/**
 * Iterations of SHA-256 chained over the salt+PIN. Enough to make an offline
 * sweep of all 10 000 PINs cost minutes rather than milliseconds, cheap enough
 * to feel instant on a 1 GB Android (~30 ms).
 */
export const PIN_ITERATIONS = 6_000;
/** Wrong attempts before the PIN stops answering. */
export const PIN_MAX_ATTEMPTS = 5;
/** How long a locked PIN stays locked. */
export const PIN_LOCK_MINUTES = 5;

export type PinHash = { hash: string; salt: string; iterations: number };

export function isWellFormedPin(pin: string): boolean {
  return new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin);
}

/** A PIN a shop would never guess: rejects 0000, 1111 … 9999 and 1234. */
export function isTrivialPin(pin: string): boolean {
  if (!isWellFormedPin(pin)) return false;
  if (/^(\d)\1{3}$/.test(pin)) return true;
  const digits = pin.split("").map(Number);
  const ascending = digits.every((d, i) => i === 0 || d === digits[i - 1] + 1);
  const descending = digits.every((d, i) => i === 0 || d === digits[i - 1] - 1);
  return ascending || descending;
}

/** A deterministic salt per staff row: the id is unique and never a secret. */
export function saltFor(staffId: string): string {
  return sha256Hex(`hax:pin:v1:${staffId}`).slice(0, 32);
}

/**
 * Chain the digest `iterations` times.
 *
 * Each round hashes the previous 32 raw bytes rather than a hex string, so the
 * work per iteration stays the same as the input grows.
 */
export function hashPin(pin: string, salt: string, iterations = PIN_ITERATIONS): PinHash {
  if (!isWellFormedPin(pin)) throw new Error("A PIN is exactly four digits.");
  let digest = sha256Bytes(`${salt}:${pin}`);
  for (let i = 1; i < iterations; i += 1) {
    digest = sha256Bytes(bytesToHex(digest) + salt);
  }
  return { hash: bytesToHex(digest), salt, iterations };
}

/** Constant-time-ish comparison: no early exit on the first wrong nibble. */
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function verifyPin(pin: string, stored: PinHash): boolean {
  if (!isWellFormedPin(pin) || !stored.hash) return false;
  const candidate = hashPin(pin, stored.salt, stored.iterations || PIN_ITERATIONS);
  return sameHash(candidate.hash, stored.hash);
}

/* -------------------------------------------------------------------------- */
/* Lockout                                                                     */
/* -------------------------------------------------------------------------- */

export type LockState = {
  /** Wrong attempts since the last success. */
  attempts: number;
  /** ISO timestamp the PIN becomes usable again, or null. */
  lockedUntil: string | null;
};

export const NO_LOCK: LockState = { attempts: 0, lockedUntil: null };

export function isLocked(state: LockState, now: Date): boolean {
  if (!state.lockedUntil) return false;
  return new Date(state.lockedUntil).getTime() > now.getTime();
}

/**
 * The state after a wrong PIN.
 *
 * The counter is *per staff member*, not per device: a cashier cannot lock the
 * owner out by guessing at the till, and the owner cannot clear their own
 * lockout by switching seats.
 */
export function afterFailedAttempt(state: LockState, now: Date): LockState & { justLocked: boolean } {
  const attempts = state.attempts + 1;
  if (attempts >= PIN_MAX_ATTEMPTS) {
    return {
      attempts,
      lockedUntil: new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000).toISOString(),
      justLocked: true,
    };
  }
  return { attempts, lockedUntil: state.lockedUntil, justLocked: false };
}

/** How many tries are left before the lock, for the keypad's countdown. */
export function attemptsLeft(state: LockState, now: Date): number {
  if (isLocked(state, now)) return 0;
  return Math.max(0, PIN_MAX_ATTEMPTS - Math.max(0, state.attempts));
}
