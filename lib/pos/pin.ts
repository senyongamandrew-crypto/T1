/**
 * Escrow delivery PINs.
 *
 * The shop never stores the 6-digit code the buyer gives the rider. It stores
 * sha256(order_ref + ":" + pin), the same digest the Postgres function
 * `fn_confirm_escrow()` compares against. Release is the only moment money
 * enters the merchant ledger.
 */

export async function hashPin(orderRef: string, pin: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${orderRef}:${pin}`);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Non-secure contexts (plain http on a LAN) fall back to FNV-1a. The server
  // always hashes with SHA-256, so a fallback hash is rejected on sync — which
  // is the safe direction to fail.
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `fnv1a:${h.toString(16).padStart(8, "0")}`;
}

const DIGITS = "0123456789";
const REF_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O/1/I

function randomFrom(chars: string, length: number): string {
  const out: string[] = [];
  const buf = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < length; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < length; i++) out.push(chars[buf[i] % chars.length]);
  return out.join("");
}

/** 6 digits, never starting with 0 so it reads cleanly aloud. */
export function generatePin(): string {
  return randomFrom("123456789", 1) + randomFrom(DIGITS, 5);
}

/** HX-4K7Q2 — short enough to read over the phone, unique enough per shop. */
export function generateOrderRef(): string {
  return `HX-${randomFrom(REF_CHARS, 5)}`;
}

/** HX-4K7Q2 → ••Q2 */
export function maskPin(pin: string): string {
  return `••${pin.slice(-2)}`;
}

export function isValidPin(pin: string): boolean {
  return /^\d{6}$/.test(pin);
}
