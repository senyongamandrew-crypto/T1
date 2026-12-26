/**
 * Passkeys: what replaced the four-digit PIN.
 *
 * The old PIN was four digits typed in front of a queue. That was a deliberate
 * trade-off, and it stopped being acceptable the moment the same credential also
 * opened the audit trail and the manager's override: 10 000 guesses is a coffee
 * break. This module is the replacement.
 *
 *   · **At least six characters**, letters/digits/symbols. Short numeric strings
 *     are still refused, so "123456" is not a passkey by accident of length.
 *   · **PBKDF2-HMAC-SHA-256 via Web Crypto**, per-user random salt, 120 000
 *     iterations. `crypto.subtle` is part of the browser and works with the
 *     radio off, so a shop with no data still signs its people in.
 *   · **Nothing plain is stored**: the hash, the salt, the iteration count and
 *     the algorithm name go in the staff row; the last two characters go in the
 *     *hint* the owner can read back.
 *   · **Five wrong tries lock that account for sixty seconds**, and every
 *     failure is an audit row (written by `lib/db/staff.ts`, which owns the
 *     transaction; this file owns the arithmetic).
 *
 * The legacy hashes from before this change still verify — `verifyPassword`
 * reports `needsUpgrade`, and the sign-in screen forces a new passkey before the
 * person can carry on. A shop must never be locked out of its own books by an
 * upgrade.
 */

import { bytesToHex } from "./sha256";
import { verifyPin, type PinHash } from "./pin";

export const MIN_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 64;
/** Cost on a 1 GB Android: ~150 ms — slow enough to matter, quick enough to sign in. */
export const PBKDF2_ITERATIONS = 120_000;
export const PASSWORD_ALGO = "pbkdf2-sha256" as const;
/** The marker for hashes produced before passkeys existed. */
export const LEGACY_ALGO = "sha256-chain-v1" as const;

export const PASSWORD_MAX_ATTEMPTS = 5;
export const PASSWORD_LOCK_SECONDS = 60;

export type PasswordProblem = "empty" | "short" | "long" | "spaces" | "weak" | "unsupported" | null;

/**
 * Words and shapes a shop phone gets guessed with. Small on purpose: a real
 * dictionary belongs on the server, and this list is only the obvious ones.
 */
const COMMON = new Set([
  "password", "passwd", "passkey", "123456", "1234567", "12345678", "123456789",
  "654321", "111111", "000000", "abc123", "qwerty", "qwerty1", "iloveyou",
  "admin1", "letmein", "welcome", "hax123", "shop123", "owner1", "manager1",
]);

/**
 * Why this passkey is not good enough, or `null` when it is.
 *
 * A passkey may contain spaces in the middle ("blue door 42"); it may not begin
 * or end with one, because that is always a paste accident nobody can see.
 */
export function passwordProblem(password: string): PasswordProblem {
  const value = typeof password === "string" ? password : "";
  if (value.length === 0) return "empty";
  if (value.trim() !== value) return "spaces";
  if (value.length < MIN_PASSWORD_LENGTH) return "short";
  if (value.length > MAX_PASSWORD_LENGTH) return "long";
  // Six of the same character, or six digits: a PIN wearing a longer coat.
  if (/^(.)\1+$/u.test(value)) return "weak";
  if (/^\d+$/u.test(value) && value.length <= 8) return "weak";
  if (COMMON.has(value.toLowerCase())) return "weak";
  return null;
}

export function isAcceptablePassword(password: string): boolean {
  return passwordProblem(password) === null;
}

/** A hint the owner may read: the last two characters, never the whole key. */
export function passwordHint(password: string): string {
  const value = typeof password === "string" ? password : "";
  return value.length >= 2 ? value.slice(-2) : "";
}

export type PasswordHash = {
  hash: string;
  salt: string;
  iterations: number;
  algo: typeof PASSWORD_ALGO;
};

function subtleCrypto(): SubtleCrypto | null {
  const webcrypto = globalThis.crypto;
  return webcrypto && "subtle" in webcrypto ? webcrypto.subtle : null;
}

/** 16 random bytes, base64 — a per-person salt, stored beside the hash. */
export function newSalt(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Hash a passkey with PBKDF2-HMAC-SHA-256.
 *
 * Throws `PasswordError("unsupported")` only where Web Crypto is absent — a
 * browser opened over plain `http://` on a LAN address, typically. The caller
 * shows the message rather than silently falling back to a weaker hash.
 */
export async function hashPassword(
  password: string,
  salt: string = newSalt(),
  iterations: number = PBKDF2_ITERATIONS,
): Promise<PasswordHash> {
  const subtle = subtleCrypto();
  if (!subtle) throw new Error("This browser cannot hash passkeys (Web Crypto unavailable).");
  const encoder = new TextEncoder();
  const key = await subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations },
    key,
    256,
  );
  return { hash: bytesToHex(new Uint8Array(bits)), salt, iterations, algo: PASSWORD_ALGO };
}

/** Constant-time-ish string comparison; no early exit on the first wrong nibble. */
export function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type StoredSecret = {
  hash: string;
  salt: string;
  iterations?: number | null;
  algo?: string | null;
};

export type VerifyResult = {
  ok: boolean;
  /** The stored hash was a pre-passkey PIN: this secret must be replaced. */
  needsUpgrade: boolean;
};

/**
 * Check a typed secret against a stored one.
 *
 * Rows written before this change carry the SHA-256 chain and no `algo`; those
 * are verified by the old function and reported as needing an upgrade, so a
 * shop can sign in on the morning of the update and set a passkey at its own
 * pace. A 4-digit value is only ever accepted down that legacy path.
 */
export async function verifyPassword(
  password: string,
  stored: StoredSecret | null | undefined,
): Promise<VerifyResult> {
  if (!stored?.hash || !stored.salt) return { ok: false, needsUpgrade: false };

  if (stored.algo === PASSWORD_ALGO) {
    if (passwordProblem(password) === "long") return { ok: false, needsUpgrade: false };
    const candidate = await hashPassword(
      password,
      stored.salt,
      stored.iterations ?? PBKDF2_ITERATIONS,
    );
    return { ok: sameDigest(candidate.hash, stored.hash), needsUpgrade: false };
  }

  // Legacy: the salted SHA-256 chain from `lib/auth/pin.ts`.
  const legacy: PinHash = {
    hash: stored.hash,
    salt: stored.salt,
    iterations: stored.iterations ?? 6_000,
  };
  const ok = verifyPin(password, legacy);
  return { ok, needsUpgrade: ok };
}

/* -------------------------------------------------------------------------- */
/* Lockout — five tries, then a minute                                        */
/* -------------------------------------------------------------------------- */

export type LockState = { attempts: number; lockedUntil: string | null };

export const NO_LOCK: LockState = { attempts: 0, lockedUntil: null };

export function lockRemainingMs(state: LockState, now: Date): number {
  if (!state.lockedUntil) return 0;
  return Math.max(0, new Date(state.lockedUntil).getTime() - now.getTime());
}

export function isLocked(state: LockState, now: Date): boolean {
  return lockRemainingMs(state, now) > 0;
}

export function attemptsLeft(state: LockState, now: Date): number {
  if (isLocked(state, now)) return 0;
  return Math.max(0, PASSWORD_MAX_ATTEMPTS - Math.max(0, state.attempts));
}

/**
 * The state after one wrong secret.
 *
 * The counter belongs to the *person*, not the device: a queue at the till
 * cannot lock the owner out, and the owner cannot clear a lockout by handing the
 * phone to somebody else.
 */
export function afterFailedAttempt(
  state: LockState,
  now: Date,
): LockState & { justLocked: boolean; attemptsLeft: number } {
  const attempts = Math.max(0, state.attempts) + 1;
  if (attempts >= PASSWORD_MAX_ATTEMPTS) {
    const lockedUntil = new Date(now.getTime() + PASSWORD_LOCK_SECONDS * 1_000).toISOString();
    return { attempts, lockedUntil, justLocked: true, attemptsLeft: 0 };
  }
  return { attempts, lockedUntil: state.lockedUntil, justLocked: false, attemptsLeft: attemptsLeft({ attempts, lockedUntil: state.lockedUntil }, now) };
}

/** Seconds a locked account still has to wait, rounded up for the countdown. */
export function lockedForSeconds(state: LockState, now: Date): number {
  return Math.ceil(lockRemainingMs(state, now) / 1_000);
}
