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
};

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

export async function drainQueue(
  onProgress?: (remaining: number) => void,
): Promise<DrainSummary> {
  const db = getDb();
  const summary: DrainSummary = { attempted: 0, synced: 0, conflicts: 0, failed: 0 };
  const pending = await db.outbox.where("status").equals("pending").sortBy("created_at");
  onProgress?.(pending.length);

  for (const op of pending) {
    summary.attempted += 1;
    const result = await transport.push(op);
    const now = new Date().toISOString();

    if (result.ok) {
      await db.transaction("rw", [...db.tables, db.outbox], async () => {
        await db.outbox.update(op.id, { status: "synced", synced_at: now, attempts: op.attempts + 1, last_error: null });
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
      await recordQueueFailure(op, "conflict", result.error);
    } else {
      await db.outbox.update(op.id, {
        status: "failed",
        attempts: op.attempts + 1,
        last_error: result.error,
      });
      summary.failed += 1;
      await recordQueueFailure(op, "failed", result.error);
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
  await db.outbox.update(opId, { status: "pending", last_error: null });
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
