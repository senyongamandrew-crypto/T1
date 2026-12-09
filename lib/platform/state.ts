"use client";

/**
 * The live platform snapshot, and the one gate every write goes through.
 *
 * `PlatformProvider` computes a `PlatformAccess` from IndexedDB and stores it
 * here. That makes the check cheap and synchronous inside deeply nested write
 * functions (`completeSale`, `recordExpense`, `receiveStock` …) where an `await`
 * would be a transaction-ordering hazard.
 *
 * Failure mode chosen on purpose: **no snapshot, no block**. A phone that has
 * never synced, or that is upgrading from a build without this feature, must
 * still sell. Only a snapshot we actually hold can stop a sale.
 */
import type { PlatformAccess } from "./access";
import type { LockReason } from "./access";

export type WriteKind = "sale" | "ledger" | "stock" | "settings" | "shift" | "purchase";

/** Thrown by the write guard; the UI turns it into a translated toast. */
export class PlatformLockedError extends Error {
  readonly code: "maintenance" | LockReason;
  readonly access: PlatformAccess;

  constructor(access: PlatformAccess) {
    const code = access.state === "maintenance" ? "maintenance" : (access.lockReason ?? "suspended");
    super(`platform:${code}`);
    this.name = "PlatformLockedError";
    this.code = code;
    this.access = access;
  }
}

let snapshot: PlatformAccess | null = null;
let override: PlatformAccess | null = null;
const listeners = new Set<(access: PlatformAccess | null) => void>();

/** Called by the provider whenever the config or the subscription changes. */
export function setPlatformSnapshot(next: PlatformAccess | null) {
  snapshot = override ?? next;
  listeners.forEach((fn) => fn(snapshot));
}

export function getPlatformSnapshot(): PlatformAccess | null {
  return snapshot;
}

export function subscribePlatformSnapshot(fn: (access: PlatformAccess | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * The write guard.
 *
 * Two rules, and nothing else:
 *
 *   1. A locked shop writes nothing (its data stays readable, its queue drains).
 *   2. A maintenance window blocks only the *cloud-dependent* writes — the ones
 *      the caller marks `rails: true` (MoMo/Airtel collection, escrow). Everything
 *      else, including every sale, keeps running against IndexedDB, because a
 *      counter full of customers does not care about our migration.
 *
 * @param kind         What is being written (kept for call-site clarity and for
 *                     the check scripts).
 * @param opts.rails   True when this write needs the platform to confirm money
 *                     movement. Refused during maintenance.
 */
export function assertCanWrite(kind: WriteKind, opts: { rails?: boolean } = {}) {
  const access = snapshot;
  if (!access) return;

  if (!access.canWrite) throw new PlatformLockedError(access);
  if (opts.rails && !access.canUseMoneyRails) throw new PlatformLockedError(access);

  void kind;
}

/** True when a write of this kind would be refused — for disabling buttons. */
export function isWriteBlocked(kind: WriteKind, opts: { rails?: boolean } = {}): boolean {
  try {
    assertCanWrite(kind, opts);
    return false;
  } catch {
    return true;
  }
}

/**
 * Test seam. Exported because the check scripts need to assert the guard's
 * behaviour without a browser; app code never calls it.
 */
export function __setPlatformSnapshotForTests(next: PlatformAccess | null) {
  override = next;
  snapshot = next;
  listeners.forEach((fn) => fn(snapshot));
}
