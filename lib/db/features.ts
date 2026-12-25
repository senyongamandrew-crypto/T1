"use client";

/**
 * Feature switch writes.
 *
 * The config lives on the business row (`settings.featureConfig`), which is the
 * shop's existing offline home for "how this business is set up" — next to the
 * module add-ons it replaces. Nothing new is indexed, nothing is duplicated in a
 * second table, and every device that syncs the business row gets the same
 * switchboard.
 *
 * Two writers, with deliberately different weight:
 *
 *   · `ensureFeatureConfig()` — the migration. It runs on every session load and
 *     does nothing at all once a config exists. When a shop has a category and no
 *     config yet, it seeds the trade's recommendations, locally, without an audit
 *     row and without an outbox op: a default derived from the category is not an
 *     owner decision, and every device derives the same one.
 *   · `setFeatureEnabled()` — an owner decision. It writes the business row, the
 *     audit row and an outbox op in one transaction, so switching a feature off on
 *     the counter phone reaches the back office.
 *
 * What neither writer does is touch stock, tickets, batches or sales. Switching a
 * feature off is a UI decision: `settings.featureConfig.enabledFeatures` is the
 * only field that changes, and there is no delete call in this file.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import {
  isFeatureEnabled,
  migrateFeatureConfig,
  setFeature,
  type ShopFeatureConfig,
} from "@/lib/features/config";
import { FEATURES, sanitiseFeatures, type FeatureKey } from "@/lib/features/registry";
import type { AuditLog, Business, OutboxOp, UserRoleRecord } from "@/types/domain";

const nowIso = () => new Date().toISOString();

function outboxRow(business_id: string, payload: unknown): OutboxOp {
  return {
    id: newId("op"),
    business_id,
    entity: "businesses",
    entity_id: business_id,
    op: "upsert",
    payload,
    status: "pending",
    attempts: 0,
    last_error: null,
    created_at: nowIso(),
    synced_at: null,
  };
}

function auditRow(args: {
  business: Business;
  actor: UserRoleRecord;
  before: FeatureKey[];
  after: FeatureKey[];
  label: string;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.business.id,
    branch_id: null,
    actor_id: args.actor.id,
    actor_name: args.actor.full_name,
    actor_role: args.actor.role,
    action: "update",
    table_name: "businesses",
    record_id: args.business.id,
    entity_label: args.label,
    before: { enabledFeatures: args.before },
    after: { enabledFeatures: args.after },
    reason: null,
    device_id: args.actor.last_device_id ?? null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

/**
 * The config a business is running right now, migrated in memory.
 *
 * Read-only, so a screen can ask without writing; `ensureFeatureConfig` is the
 * version that persists the result.
 */
export function readFeatureConfig(business: Business | null | undefined): ShopFeatureConfig {
  return migrateFeatureConfig(business?.settings?.featureConfig, business?.category ?? "").config;
}

/**
 * Make sure the shop's config exists, and persist it if this load is the one that
 * created it.
 *
 * Idempotent: the second call is a single property read and a `false`. Returns
 * the business as it now stands, so the caller can put it straight into state.
 */
export async function ensureFeatureConfig(business: Business): Promise<Business> {
  const { config, migrated } = migrateFeatureConfig(
    business.settings?.featureConfig,
    business.category,
  );
  if (!migrated) return business;

  const next: Business = {
    ...business,
    settings: { ...business.settings, featureConfig: config },
    // The row keeps its place in the activity order: this was not an edit.
    updated_at: business.updated_at,
  };

  // Local only — a seed derived from the category needs no audit and no queue.
  const db = getDb();
  await db.transaction("rw", [db.businesses], async () => {
    await db.businesses.put(next);
  });
  return next;
}

/**
 * Switch one feature on or off.
 *
 * Refuses to move when the plan does not entitle the feature (turning on) — the
 * caller gets the business back unchanged — and refuses to write when nothing
 * changed, so a double tap costs nothing. Disabling is always allowed, and it
 * writes exactly one field: `enabledFeatures`.
 */
export async function setFeatureEnabled(args: {
  business: Business;
  key: FeatureKey;
  enabled: boolean;
  actor?: UserRoleRecord | null;
  /** Pinned in tests; defaults to now. */
  now?: string;
}): Promise<Business> {
  assertCanWrite("settings");

  const { config } = migrateFeatureConfig(
    args.business.settings?.featureConfig,
    args.business.category,
    args.now,
  );
  const nextConfig = setFeature(config, args.key, args.enabled, args.now);
  if (nextConfig.enabledFeatures.length === config.enabledFeatures.length &&
      nextConfig.enabledFeatures.every((key, index) => key === config.enabledFeatures[index])) {
    return args.business;
  }

  const next: Business = {
    ...args.business,
    settings: { ...args.business.settings, featureConfig: nextConfig },
    updated_at: nextConfig.updatedAt,
  };

  const db = getDb();
  await db.transaction("rw", [db.businesses, db.audit_logs, db.outbox], async () => {
    await db.businesses.put(next);
    if (args.actor) {
      await db.audit_logs.add(
        auditRow({
          business: args.business,
          actor: args.actor,
          before: config.enabledFeatures,
          after: nextConfig.enabledFeatures,
          label: `Features · ${FEATURES[args.key].label} ${args.enabled ? "on" : "off"}`,
        }),
      );
    }
    await db.outbox.add(outboxRow(next.id, next));
  });

  return next;
}

/**
 * Save a whole selection at once — what the two-step picker confirms.
 *
 * One write for the trade and its switches, because they belong together: a shop
 * that becomes a pharmacy and a shop that merely ticks expiry are different
 * questions, and half of an answer is worse than none. The category is written
 * to the config even when the legacy module shape (see `Business.category`) only
 * understands a coarser trade — the feature system carries all twenty-one.
 *
 * An empty list is stored as an empty list: "nothing on" is a decision the owner
 * is allowed to make, and the migration must not undo it on the next boot.
 */
export async function saveFeatureSelection(args: {
  business: Business;
  categoryId: string;
  enabledFeatures: readonly FeatureKey[];
  actor?: UserRoleRecord | null;
  now?: string;
}): Promise<Business> {
  assertCanWrite("settings");

  const stamp = args.now ?? nowIso();
  const { config } = migrateFeatureConfig(
    args.business.settings?.featureConfig,
    args.business.category,
    stamp,
  );
  const enabledFeatures = sanitiseFeatures([...args.enabledFeatures]);

  const nextConfig: ShopFeatureConfig = {
    categoryId: args.categoryId,
    enabledFeatures,
    ...(config.entitledFeatures ? { entitledFeatures: [...config.entitledFeatures] } : {}),
    updatedAt: stamp,
  };

  const unchanged =
    config.categoryId === nextConfig.categoryId &&
    config.enabledFeatures.length === enabledFeatures.length &&
    config.enabledFeatures.every((key, index) => key === enabledFeatures[index]);
  if (unchanged) return args.business;

  const next: Business = {
    ...args.business,
    settings: { ...args.business.settings, featureConfig: nextConfig },
    updated_at: stamp,
  };

  const db = getDb();
  await db.transaction("rw", [db.businesses, db.audit_logs, db.outbox], async () => {
    await db.businesses.put(next);
    if (args.actor) {
      await db.audit_logs.add(
        auditRow({
          business: args.business,
          actor: args.actor,
          before: config.enabledFeatures,
          after: enabledFeatures,
          label: `Features · ${nextConfig.categoryId} · ${enabledFeatures.length} active`,
        }),
      );
    }
    await db.outbox.add(outboxRow(next.id, next));
  });

  return next;
}

/**
 * Replace the plan's allow-list — what the Hub Control Panel pushes down.
 *
 * Not an owner action and not an audit event: this is the platform saying what
 * the subscription covers. It can only ever hide features; nothing is removed
 * from `enabledFeatures`, so paying an invoice makes the switch usable again
 * without anyone re-ticking it. Passing `undefined` clears the gate.
 */
export async function setEntitledFeatures(args: {
  business: Business;
  entitled: FeatureKey[] | undefined;
  now?: string;
}): Promise<Business> {
  const { config } = migrateFeatureConfig(
    args.business.settings?.featureConfig,
    args.business.category,
    args.now,
  );
  const stamp = args.now ?? nowIso();
  const entitled = args.entitled
    ? args.entitled.filter((key) => typeof key === "string")
    : undefined;

  const nextConfig: ShopFeatureConfig = {
    ...config,
    ...(entitled ? { entitledFeatures: entitled } : { entitledFeatures: undefined }),
    updatedAt: stamp,
  };
  // `undefined` rather than a key holding undefined, so a cleared gate reads as
  // "omitted means everything", not as a stored empty allow-list.
  if (!entitled) delete nextConfig.entitledFeatures;

  const next: Business = {
    ...args.business,
    settings: { ...args.business.settings, featureConfig: nextConfig },
    updated_at: stamp,
  };

  const db = getDb();
  await db.transaction("rw", [db.businesses, db.outbox], async () => {
    await db.businesses.put(next);
    await db.outbox.add(outboxRow(next.id, next));
  });

  return next;
}

/** Convenience for a caller that only has the business: is this feature usable? */
export function featureOn(business: Business | null | undefined, key: FeatureKey): boolean {
  return isFeatureEnabled(readFeatureConfig(business), key);
}
