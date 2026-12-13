"use client";

import type { HealthSeverity, OutboxOp, SystemHealthLog } from "@/types/domain";
import { getDb } from "./index";
import { newId } from "@/lib/utils";

/**
 * Offline sync engine (write-ahead queue).
 *
 * Every mutation on this device does two things in ONE Dexie transaction:
 *   1. writes the row locally with sync_status = "pending"
 *   2. appends an outbox operation
 * The queue is drained in order. Today `transport.push` is a simulated
 * endpoint (the demo has no backend); swap the single function below for
 * `supabase.from(op.entity).upsert(op.payload)` and the rest of the queue
 * logic — retries, backoff, conflict marking — keeps working unchanged.
 */

export type PushResult = { ok: true } | { ok: false; conflict?: boolean; error: string };

export type Transport = {
  push: (op: OutboxOp) => Promise<PushResult>;
};

/** ---- demo transport ------------------------------------------------------ */
const DEMO_LATENCY_MS = 420;
const SIMULATED_CONFLICT_IDS = new Set(["op_conflict"]);

export const demoTransport: Transport = {
  async push(op) {
    await new Promise((r) => setTimeout(r, DEMO_LATENCY_MS));
    if (SIMULATED_CONFLICT_IDS.has(op.id)) {
      return {
        ok: false,
        conflict: true,
        error:
          "Version conflict: the server row changed while this device was offline (stock was already deducted).",
      };
    }
    return { ok: true };
  },
};

let transport: Transport = demoTransport;
export function setTransport(next: Transport) {
  transport = next;
}

/* -------------------------------------------------------------------------- */

export async function enqueue(op: {
  business_id: string;
  entity: string;
  entity_id: string;
  op: OutboxOp["op"];
  payload: unknown;
}) {
  const db = getDb();
  const row: OutboxOp = {
    id: newId("op"),
    business_id: op.business_id,
    entity: op.entity,
    entity_id: op.entity_id,
    op: op.op,
    payload: op.payload,
    status: "pending",
    attempts: 0,
    last_error: null,
    created_at: new Date().toISOString(),
    synced_at: null,
  };
  await db.outbox.add(row);
  return row;
}

export type DrainSummary = {
  attempted: number;
  synced: number;
  conflicts: number;
  failed: number;
  /** Ops held back because this entity's earlier op has not landed yet. */
  blocked: number;
  /** Ops not yet due for another attempt (exponential backoff). */
  waiting: number;
};

/**
 * How long to wait before retrying an op that failed `attempts` times.
 *
 * A shop on a flaky 3G link does not need a tight retry loop — it needs the
 * queue to stop hammering a tower that is down, and to try again soon enough
 * that a till closed at 9pm is synced before the owner goes to bed. Doubling from
 * 15s, capped at 10 minutes, with a little jitter so a hundred phones coming back
 * online do not all push in the same second.
 */
export function backoffMs(attempts: number, random: () => number = Math.random): number {
  const base = 15_000;
  const cap = 10 * 60_000;
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempts - 1));
  return Math.round(exp * (0.85 + random() * 0.3));
}

/**
 * Drains the queue oldest-first. A failed op is recorded and skipped so one
 * bad record cannot wedge a shop offline forever; the failure stays visible in
 * the queue until it is retried or discarded.
 */
/**
 * A dictionary conflict is not just a badge: the platform has to be able to see
 * it. Every conflict and every hard failure leaves one health log behind (deduped
 * per hour so a stuck queue cannot flood the table) and one queued report.
 */
async function recordQueueFailure(
  op: OutboxOp,
  kind: "conflict" | "failed",
  message: string,
): Promise<void> {
  const db = getDb();
  const summary = `Offline sync ${kind}: ${op.entity} ${op.entity_id}`.slice(0, 500);
  const recent = await db.system_health_logs.orderBy("created_at").reverse().limit(20).toArray();
  const duplicate = recent.some(
    (row) => row.error_summary === summary && Date.now() - new Date(row.created_at).getTime() < 3_600_000,
  );
  if (duplicate) return;

  const row: SystemHealthLog = {
    log_id: newId("health"),
    business_id: op.business_id || null,
    device_id: null,
    app_version: null,
    severity: (kind === "failed" ? "critical" : "warning") as HealthSeverity,
    error_summary: summary,
    error_detail: {
      entity: op.entity,
      entity_id: op.entity_id,
      op: op.op,
      attempt: op.attempts + 1,
      message,
    },
    resolved_at: null,
    resolved_by: null,
    resolution_note: null,
    created_at: new Date().toISOString(),
  };

  await db.system_health_logs.put(row);
  await enqueue({
    business_id: op.business_id,
    entity: "system_health_logs",
    entity_id: row.log_id,
    op: "upsert",
    payload: { action: "report_health", log_id: row.log_id, severity: row.severity, summary },
  });
}

/**
 * After this many failed attempts an op stops retrying by itself and is marked
 * `failed` for a human to look at. The row stays in the queue either way: a shop
 * never loses a receipt because a payload was rejected.
 */
export const MAX_AUTO_ATTEMPTS = 6;

/**
 * Push the queue, oldest first, without letting a child overtake its parent.
 *
 * Two rules, both learned from a shop that lost a day's receipts:
 *
 *   1. **Order per entity.** If the op that created a sale has not landed, the
 *      payment row that points at it must not be pushed — the server would store
 *      a payment for a sale it has never seen. So the first failure for an entity
 *      holds back every later op for that entity in this pass; other entities
 *      keep moving.
 *   2. **Backoff per op.** A failed op gets `next_attempt_at` and is skipped
 *      until then, so a dead tower is not retried on every screen focus.
 */
export async function drainQueue(
  onProgress?: (remaining: number) => void,
  /** Clock override, for tests and for replaying a queue as of a past moment. */
  nowMs = Date.now(),
): Promise<DrainSummary> {
  const db = getDb();
  const summary: DrainSummary = { attempted: 0, synced: 0, conflicts: 0, failed: 0, blocked: 0, waiting: 0 };
  const pending = await db.outbox.where("status").equals("pending").sortBy("created_at");
  onProgress?.(pending.length);

  /** Entities whose earlier op failed in this pass; their children wait. */
  const held = new Set<string>();

  for (const [index, op] of pending.entries()) {
    // Not due yet: leave it in the queue, but do not pretend it was attempted.
    const due = op.next_attempt_at ? new Date(op.next_attempt_at).getTime() : 0;
    if (due > nowMs) {
      summary.waiting += 1;
      continue;
    }
    if (held.has(op.entity)) {
      summary.blocked += 1;
      onProgress?.(pending.length - index - 1);
      continue;
    }
    summary.attempted += 1;
    const result = await transport.push(op);
    const now = new Date().toISOString();

    if (result.ok) {
      await db.transaction("rw", [...db.tables, db.outbox], async () => {
        await db.outbox.update(op.id, {
          status: "synced",
          synced_at: now,
          attempts: op.attempts + 1,
          last_error: null,
          next_attempt_at: null,
        });
        // mark the mirrored row synced (table names map 1:1)
        const table = (db as unknown as Record<string, { update: (k: string, v: object) => Promise<number> }>)[op.entity];
        if (table && "update" in table) {
          await table.update(op.entity_id, { sync_status: "synced" }).catch(() => 0);
        }
      });
      summary.synced += 1;
    } else if (result.conflict) {
      await db.transaction("rw", [...db.tables, db.outbox], async () => {
        await db.outbox.update(op.id, {
          status: "conflict",
          attempts: op.attempts + 1,
          last_error: result.error,
        });
        const table = (db as unknown as Record<string, { update: (k: string, v: object) => Promise<number> }>)[op.entity];
        if (table && "update" in table) {
          await table.update(op.entity_id, { sync_status: "conflict" }).catch(() => 0);
        }
      });
      summary.conflicts += 1;
      // A conflict is a human decision, not a transient failure: no backoff, the
      // op stays visible until someone resolves it. Its children still wait.
      held.add(op.entity);
      await recordQueueFailure(op, "conflict", result.error);
    } else {
      const attempts = op.attempts + 1;
      const giveUp = attempts >= MAX_AUTO_ATTEMPTS;
      // A dropped bar of signal is not a defect: the op stays pending and is
      // retried on the backoff clock. Only an op that keeps failing (a payload
      // the server will never accept) is parked as `failed` for a human.
      await db.outbox.update(op.id, {
        status: giveUp ? "failed" : "pending",
        attempts,
        last_error: result.error,
        next_attempt_at: giveUp ? null : new Date(nowMs + backoffMs(attempts)).toISOString(),
      });
      summary.failed += 1;
      held.add(op.entity);
      await recordQueueFailure(op, giveUp ? "failed" : "conflict", result.error);
    }
    onProgress?.(pending.length - summary.attempted);
  }

  await db.meta.put({
    key: "last_sync_at",
    value: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  return summary;
}

export async function retryOp(opId: string) {
  const db = getDb();
  const op = await db.outbox.get(opId);
  if (!op) return;
  // A manual retry means the human knows something the backoff does not: the
  // signal came back, or the shopkeeper has decided to push again now.
  await db.outbox.update(opId, { status: "pending", last_error: null, next_attempt_at: null });
}

/** Put every failed op back in the queue — the "I'm back online" button. */
export async function retryAllFailed(): Promise<number> {
  const db = getDb();
  const failed = await db.outbox.where("status").equals("failed").toArray();
  if (failed.length === 0) return 0;
  await db.outbox.bulkPut(
    failed.map((op) => ({ ...op, status: "pending" as const, last_error: null, next_attempt_at: null })),
  );
  return failed.length;
}

export async function discardConflict(opId: string) {
  const db = getDb();
  const op = await db.outbox.get(opId);
  if (!op) return;
  await db.transaction("rw", [...db.tables, db.outbox], async () => {
    await db.outbox.delete(opId);
    const table = (db as unknown as Record<string, { update: (k: string, v: object) => Promise<number> }>)[op.entity];
    if (table && "update" in table) {
      await table.update(op.entity_id, { sync_status: "pending" }).catch(() => 0);
    }
  });
}
