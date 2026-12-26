/**
 * Passkeys, pinned.
 *
 * The day a shop upgrades, three things must be true at once:
 *
 *   1. a four-digit PIN is no longer something you can *choose*;
 *   2. the PINs that already exist still open the door, once, and say so;
 *   3. five wrong tries cost sixty seconds, not the account.
 *
 * Node 22 ships Web Crypto, so the PBKDF2 path is exercised for real here, not
 * mocked.
 *
 *   npm test
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  MIN_PASSWORD_LENGTH,
  PASSWORD_ALGO,
  PASSWORD_LOCK_SECONDS,
  PASSWORD_MAX_ATTEMPTS,
  afterFailedAttempt,
  attemptsLeft,
  hashPassword,
  isAcceptablePassword,
  isLocked,
  lockedForSeconds,
  passwordHint,
  passwordProblem,
  verifyPassword,
} from "../lib/auth/password";
import { hashPin, saltFor } from "../lib/auth/pin";

test("a passkey is at least six characters — a four-digit PIN is refused", () => {
  assert.equal(MIN_PASSWORD_LENGTH, 6);
  assert.equal(passwordProblem("1234"), "short");
  assert.equal(passwordProblem("abcde"), "short");
  assert.equal(passwordProblem("kikuubo7"), null);
  assert.ok(isAcceptablePassword("blue door 42"));
});

test("numeric strings are refused even when long enough to pass the length rule", () => {
  assert.equal(passwordProblem("123456"), "weak");
  assert.equal(passwordProblem("98765432"), "weak");
  // Eight digits are a phone number, not a passkey; a mix is fine.
  assert.equal(passwordProblem("24680011"), "weak");
  assert.equal(passwordProblem("2468oner"), null);
});

test("the obvious guesses and the obvious shapes are refused", () => {
  assert.equal(passwordProblem("password"), "weak");
  assert.equal(passwordProblem("aaaaaa"), "weak");
  assert.equal(passwordProblem("Qwerty"), "weak");
  assert.equal(passwordProblem(""), "empty");
  assert.equal(passwordProblem("hunter2 extra"), null);
});

test("a leading or trailing space is a paste accident, not a secret", () => {
  assert.equal(passwordProblem(" kikuubo7"), "spaces");
  assert.equal(passwordProblem("kikuubo7 "), "spaces");
  assert.equal(passwordProblem("kiku ubo7"), null);
});

test("too long is refused, so a paste of a whole document is not a silent truncation", () => {
  assert.equal(passwordProblem("x".repeat(65)), "long");
});

test("the hash is salted, deterministic for a salt, and never the password", async () => {
  const first = await hashPassword("kikuubo7");
  const second = await hashPassword("kikuubo7");
  assert.equal(first.algo, PASSWORD_ALGO);
  assert.notEqual(first.salt, second.salt, "two people with the same passkey get different salts");
  assert.notEqual(first.hash, second.hash);
  assert.ok(!first.hash.includes("kikuubo7"));

  const again = await hashPassword("kikuubo7", first.salt, first.iterations);
  assert.equal(again.hash, first.hash, "the same salt and cost reproduce the hash");
});

test("verification accepts the right passkey and refuses a near miss", async () => {
  const stored = await hashPassword("kikuubo7");
  assert.equal((await verifyPassword("kikuubo7", stored)).ok, true);
  assert.equal((await verifyPassword("kikuubo8", stored)).ok, false);
  assert.equal((await verifyPassword("KIKUUBO7", stored)).ok, false);
  assert.equal((await verifyPassword("kikuubo7", null)).ok, false);
});

test("a legacy four-digit PIN still opens the door, and says it needs replacing", async () => {
  const id = "usr_cashier_brian";
  const legacy = hashPin("4321", saltFor(id));
  const check = await verifyPassword("4321", { ...legacy, algo: null });
  assert.equal(check.ok, true);
  assert.equal(check.needsUpgrade, true, "the UI must insist on a passkey after this");

  const modern = await hashPassword("kikuubo7");
  assert.equal((await verifyPassword("kikuubo7", modern)).needsUpgrade, false);
});

test("the hint is the last two characters, never the secret", () => {
  assert.equal(passwordHint("kikuubo7"), "o7");
  assert.equal(passwordHint("x"), "");
  assert.equal(passwordHint(""), "");
});

test("five wrong tries lock the account for exactly sixty seconds", () => {
  const start = new Date("2026-12-06T09:00:00.000Z");
  let state = { attempts: 0, lockedUntil: null as string | null };

  for (let i = 1; i < PASSWORD_MAX_ATTEMPTS; i += 1) {
    const next = afterFailedAttempt(state, start);
    assert.equal(next.justLocked, false, `attempt ${i} must not lock`);
    assert.equal(next.attemptsLeft, PASSWORD_MAX_ATTEMPTS - i);
    state = { attempts: next.attempts, lockedUntil: next.lockedUntil };
  }

  const locked = afterFailedAttempt(state, start);
  assert.equal(locked.justLocked, true);
  assert.equal(PASSWORD_LOCK_SECONDS, 60);
  assert.equal(
    new Date(locked.lockedUntil!).getTime() - start.getTime(),
    60_000,
    "the lock is one minute, to the millisecond",
  );
  assert.equal(isLocked(locked, start), true);
  assert.equal(attemptsLeft(locked, start), 0);
  assert.equal(lockedForSeconds(locked, start), 60);
  // The countdown runs out on its own; nothing has to be cleared by hand.
  assert.equal(isLocked(locked, new Date(start.getTime() + 60_001)), false);
});

test("a lockout does not reset the counter it came from", () => {
  const at = new Date("2026-12-06T09:00:00.000Z");
  const locked = afterFailedAttempt({ attempts: 4, lockedUntil: null }, at);
  assert.equal(locked.attempts, 5, "the fifth failure is still counted");
  assert.equal(locked.justLocked, true);
});
