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
 * Emergency till, for a maintenance window.
 *
 * It is a *per-session* escape hatch, not a permission: it only unlocks a
 * cash-only sale, it is cleared on reload, and the guard still refuses
 * everything else. A customer with cash at a counter cannot be told to come back
 * after the migration.
 */
const EMERGENCY_KEY = "hax_emergency_till";

export function enterEmergencyTill() {
  try {
    window.sessionStorage.setItem(EMERGENCY_KEY, "1");
  } catch {
    // A browser with storage disabled simply cannot use the escape hatch.
  }
}

export function leaveEmergencyTill() {
  try {
    window.sessionStorage.removeItem(EMERGENCY_KEY);
  } catch {
    /* ignore */
  }
}

export function isEmergencyTill(): boolean {
  try {
    return window.sessionStorage.getItem(EMERGENCY_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The write guard.
 *
 * @param kind        What is being written. Only a cash sale has an exception.
 * @param opts.cashOnly  The caller proves the sale is cash-only. During a
 *                    maintenance window that is the one allowed write.
 */
export function assertCanWrite(kind: WriteKind, opts: { cashOnly?: boolean } = {}) {
  const access = snapshot;
  if (!access) return;
  if (access.canWrite) return;

  // Maintenance: a cash sale queued locally is still allowed, because the money
  // has already changed hands. Nothing else is.
  if (access.state === "maintenance" && kind === "sale" && opts.cashOnly) {
    return;
  }

  throw new PlatformLockedError(access);
}

/** True when a write of this kind would be refused — for disabling buttons. */
export function isWriteBlocked(kind: WriteKind, opts: { cashOnly?: boolean } = {}): boolean {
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
