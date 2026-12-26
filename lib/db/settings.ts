"use client";

/**
 * Business settings writes.
 *
 * Every one of these is a tenant-scoped mutation: it touches only rows whose
 * business_id is the active business, stamps the audit trail, and queues an
 * outbox op so the change reaches Postgres on the next sync. The settings page
 * is the only place a shop's identity is edited, so it is also the only place
 * these functions are called from.
 */
import { getDb } from "./index";
import { cleanOperatorLabel, defaultOperatorLabel } from "@/lib/staff/titles";
import { newId } from "@/lib/utils";
import { assertCanWrite } from "@/lib/platform/state";
import { normalizePhone } from "@/lib/format";
import { hashPin, saltFor } from "@/lib/auth/pin";
import { BUSINESS_CATEGORIES, PLAN_META, type BusinessCategory, type UserRole } from "@/lib/domain";
import { presetsFromModules, profileOf, resolveModules } from "@/lib/categories/registry";
import type { AuditLog, Branch, Business, Device, OutboxOp, UserRoleRecord } from "@/types/domain";

const nowIso = () => new Date().toISOString();

function outboxRow(business_id: string, entity: string, entity_id: string, payload: unknown): OutboxOp {
  return {
    id: newId("op"),
    business_id,
    entity,
    entity_id,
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
  business_id: string;
  branch_id: string | null;
  actor: UserRoleRecord;
  action: AuditLog["action"];
  table_name: string;
  record_id: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.business_id,
    branch_id: args.branch_id,
    actor_id: args.actor.id,
    actor_name: args.actor.full_name,
    actor_role: args.actor.role,
    action: args.action,
    table_name: args.table_name,
    record_id: args.record_id,
    entity_label: args.label,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: null,
    device_id: args.actor.last_device_id ?? null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

export type BusinessPatch = Partial<
  Pick<
    Business,
    | "name"
    | "legal_name"
    | "tin"
    | "phone"
    | "email"
    | "district"
    | "address"
    | "logo_emoji"
    | "logo_url"
    | "category"
    | "closing_time"
    | "operator_label"
    | "settings"
  >
>;

/** Edit the shop's own details. Owner only (enforced by the caller's guard). */
export async function updateBusiness(args: {
  business: Business;
  patch: BusinessPatch;
  actor: UserRoleRecord;
}): Promise<Business> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("settings");
  const db = getDb();
  const at = nowIso();
  const next: Business = {
    ...args.business,
    ...args.patch,
    settings: { ...args.business.settings, ...(args.patch.settings ?? {}) },
    // An explicit phone (including an empty one) is normalised; omitting the
    // field leaves the stored number untouched.
    // The word for the counter is normalised like every other stored label:
    // trimmed, one space between words, never blank (falling back to the
    // category's own suggestion).
    operator_label:
      args.patch.operator_label === undefined
        ? args.business.operator_label ?? null
        : cleanOperatorLabel(args.patch.operator_label) ??
          defaultOperatorLabel({
            category: args.business.category,
            tradeId: (args.business.settings?.featureConfig as { categoryId?: string } | undefined)
              ?.categoryId ?? null,
          }),
    phone:
      args.patch.phone === undefined
        ? args.business.phone
        : args.patch.phone
          ? normalizePhone(args.patch.phone) || null
          : null,
    updated_at: at,
  };

  await db.transaction("rw", [db.businesses, db.audit_logs, db.outbox], async () => {
    await db.businesses.put(next);
    await db.audit_logs.add(
      auditRow({
        business_id: next.id,
        branch_id: null,
        actor: args.actor,
        action: "update",
        table_name: "businesses",
        record_id: next.id,
        label: `Business profile · ${next.name}`,
        before: {
          name: args.business.name,
          phone: args.business.phone,
          tin: args.business.tin,
          operator_label: args.business.operator_label ?? null,
        },
        after: {
          name: next.name,
          phone: next.phone,
          tin: next.tin,
          operator_label: next.operator_label ?? null,
        },
      }),
    );
    await db.outbox.add(outboxRow(next.id, "businesses", next.id, next));
  });

  return next;
}

/**
 * Change what shape of business this is: its category, and the modules it runs.
 *
 * One call, not two, because the two halves have to agree. The category decides
 * what is *allowed*; the modules decide what is *shown*; and the four legacy
 * presets are re-derived from the result so the product form, the intake screen
 * and the batch planner never read a stale answer.
 *
 * Essentials are re-derived rather than trusted from the input: a workshop that
 * is switched to "retail" keeps its service tickets until the caller says
 * otherwise, and a category can never end up missing the module it needs.
 */
export async function setBusinessShape(args: {
  business: Business;
  actor: UserRoleRecord;
  category?: BusinessCategory;
  addons?: string[];
}): Promise<Business> {
  assertCanWrite("settings");
  const category = args.category ?? args.business.category;
  if (!BUSINESS_CATEGORIES.includes(category)) {
    throw new SettingsError("invalid", "settings.category");
  }

  const profile = profileOf(category);
  const requested = args.addons ?? (args.business.settings.addons as string[] | undefined) ?? [];
  const modules = resolveModules(category, { addons: requested });
  // Stored without the essentials: they belong to the category, not the owner's
  // choice, so switching back to a service category must not double them up.
  const addons = modules.filter((id) => !profile.essentials.includes(id));
  const presets = presetsFromModules(modules);

  const db = getDb();
  const at = nowIso();
  const next: Business = {
    ...args.business,
    category,
    settings: { ...args.business.settings, addons, presets },
    updated_at: at,
  };

  await db.transaction("rw", [db.businesses, db.audit_logs, db.outbox], async () => {
    await db.businesses.put(next);
    await db.audit_logs.add(
      auditRow({
        business_id: next.id,
        branch_id: null,
        actor: args.actor,
        action: "update",
        table_name: "businesses",
        record_id: next.id,
        label: `Business shape · ${category} · ${modules.length} module${modules.length === 1 ? "" : "s"}`,
        before: { category: args.business.category, presets: args.business.settings.presets ?? null },
        after: { category, addons, presets },
      }),
    );
    await db.outbox.add(outboxRow(next.id, "businesses", next.id, next));
  });

  return next;
}

/** Receipt footer — its own call because it is edited far more often. */
export async function setReceiptFooter(args: {
  business: Business;
  footer: string;
  actor: UserRoleRecord;
}): Promise<Business> {
  return updateBusiness({
    business: args.business,
    actor: args.actor,
    patch: { settings: { ...args.business.settings, receipt_footer: args.footer } },
  });
}

/**
 * Counter security: the two switches a shop sets once and forgets.
 *
 * Both are *optional* by design. A kiosk with one person behind it has no reason
 * to lock itself out; a busy counter with six hands on one phone has every
 * reason. The cap on a cashier's discount is money, not security, so it lives
 * here too, next to the device switch it usually travels with.
 */
export async function setCounterSecurity(args: {
  business: Business;
  actor: UserRoleRecord;
  shared_device?: boolean;
  discount_limit?: number;
  require_void_approval?: boolean;
}): Promise<Business> {
  const patch: Business["settings"] = { ...args.business.settings };
  if (args.shared_device !== undefined) patch.shared_device = args.shared_device;
  if (args.discount_limit !== undefined) {
    if (!Number.isFinite(args.discount_limit) || args.discount_limit < 0) {
      throw new SettingsError("invalid", "discount limit must be zero or more");
    }
    patch.discount_limit = Math.round(args.discount_limit);
  }
  if (args.require_void_approval !== undefined) {
    patch.require_void_approval = args.require_void_approval;
  }
  return updateBusiness({ business: args.business, actor: args.actor, patch: { settings: patch } });
}

export type NewBranch = {
  name: string;
  code?: string;
  address?: string;
  district?: string;
  phone?: string;
  opens_at?: string;
  closes_at?: string;
};

export class SettingsError extends Error {
  constructor(
    public code: "plan_limit" | "duplicate_code" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "SettingsError";
  }
}

/** Adds a branch, refusing to exceed the plan's branch allowance. */
export async function addBranch(args: {
  business: Business;
  branch: NewBranch;
  actor: UserRoleRecord;
}): Promise<Branch> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("settings");
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("settings");
  const db = getDb();
  const existing = (await db.branches.where("business_id").equals(args.business.id).toArray()).filter(
    (b) => !b.deleted_at,
  );
  const limit = PLAN_META[args.business.plan].branchLimit;
  if (limit !== null && existing.length >= limit) {
    throw new SettingsError("plan_limit", `plan allows ${limit} branches`);
  }

  const code = (args.branch.code?.trim() || args.branch.name.slice(0, 3))
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4);
  if (!code) throw new SettingsError("invalid", "branch code required");
  if (existing.some((b) => b.code === code)) {
    throw new SettingsError("duplicate_code", `code ${code} already used`);
  }

  const at = nowIso();
  const branch: Branch = {
    id: newId("br"),
    business_id: args.business.id,
    name: args.branch.name.trim(),
    code,
    address: args.branch.address?.trim() || null,
    district: args.branch.district?.trim() || args.business.district,
    phone: args.branch.phone ? normalizePhone(args.branch.phone) : args.business.phone,
    is_default: existing.length === 0,
    opens_at: args.branch.opens_at ?? "07:30",
    closes_at: args.branch.closes_at ?? args.business.closing_time ?? "20:00",
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };

  await db.transaction("rw", [db.branches, db.audit_logs, db.outbox], async () => {
    await db.branches.add(branch);
    await db.audit_logs.add(
      auditRow({
        business_id: args.business.id,
        branch_id: branch.id,
        actor: args.actor,
        action: "insert",
        table_name: "branches",
        record_id: branch.id,
        label: `Branch added · ${branch.name}`,
        after: { name: branch.name, code: branch.code },
      }),
    );
    await db.outbox.add(outboxRow(args.business.id, "branches", branch.id, branch));
  });

  return branch;
}

export type NewStaff = {
  fullName: string;
  phone: string;
  role: Exclude<UserRole, "owner">;
  pin: string;
  branchId: string | null;
};

/**
 * Adds a manager, cashier, stock clerk or auditor.
 *
 * The PIN arrives in clear from the form and leaves as a salted, iterated hash —
 * only its last two digits are kept readable, so the owner can say "your PIN
 * ends in 21" without the app ever being able to print the PIN itself.
 */
export async function addStaff(args: {
  business: Business;
  staff: NewStaff;
  actor: UserRoleRecord;
}): Promise<UserRoleRecord> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("settings");
  const db = getDb();
  const phone = normalizePhone(args.staff.phone);
  if (phone.length !== 12) throw new SettingsError("invalid", "phone");
  if (!/^\d{4}$/.test(args.staff.pin)) throw new SettingsError("invalid", "pin");

  const existing = await db.users_roles.where("business_id").equals(args.business.id).toArray();
  if (existing.some((u) => u.phone === phone && !u.deleted_at)) {
    throw new SettingsError("invalid", "phone already on the team");
  }

  const at = nowIso();
  const id = newId("usr");
  const hashed = hashPin(args.staff.pin, saltFor(id));
  const row: UserRoleRecord = {
    id,
    business_id: args.business.id,
    branch_id: args.staff.branchId ?? null,
    user_id: newId("user"),
    full_name: args.staff.fullName.trim(),
    phone,
    role: args.staff.role,
    pin_hash: hashed.hash,
    pin_salt: hashed.salt,
    pin_iterations: hashed.iterations,
    pin_updated_at: at,
    pin_hint: args.staff.pin.slice(-2),
    failed_pin_attempts: 0,
    pin_locked_until: null,
    permission_overrides: null,
    is_active: true,
    locale: args.business.settings.locale ?? null,
    last_seen_at: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: args.actor.last_device_id ?? null,
  };

  await db.transaction("rw", [db.users_roles, db.audit_logs, db.outbox], async () => {
    await db.users_roles.add(row);
    await db.audit_logs.add(
      auditRow({
        business_id: args.business.id,
        branch_id: row.branch_id,
        actor: args.actor,
        action: "staff_change",
        table_name: "users_roles",
        record_id: row.id,
        label: `Staff added · ${row.full_name} (${row.role})`,
        after: { full_name: row.full_name, role: row.role, phone: row.phone },
      }),
    );
    await db.outbox.add(outboxRow(args.business.id, "users_roles", row.id, row));
  });

  return row;
}

/**
 * Forget a phone.
 *
 * A lost, stolen or replaced handset must stop being trusted. The device row is
 * removed so it no longer reads as "synced", the audit log keeps the record of
 * who removed it and when, and the delete rides the outbox like every other
 * settings write. A device cannot revoke itself — that would lock the shop out
 * of its own counter — so the caller passes the id it is running on.
 */
export async function revokeDevice(args: {
  business: Business;
  deviceId: string;
  /** The device the person is holding; the one that must stay. */
  currentDeviceId: string | null;
  actor: UserRoleRecord;
}): Promise<Device | null> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("settings");
  const db = getDb();
  if (!args.deviceId || args.deviceId === args.currentDeviceId) return null;
  const row = await db.devices.get(args.deviceId);
  if (!row || row.business_id !== args.business.id) return null;

  const audit = auditRow({
    business_id: args.business.id,
    branch_id: row.branch_id,
    actor: args.actor,
    action: "delete",
    table_name: "devices",
    record_id: row.id,
    label: `Device removed · ${row.name} (${row.platform})`,
    before: { name: row.name, platform: row.platform, last_seen_at: row.last_seen_at },
    after: null,
  });
  const op = outboxRow(args.business.id, "devices", row.id, { id: row.id, deleted_at: nowIso() });
  op.op = "delete";

  await db.transaction("rw", [db.devices, db.audit_logs, db.outbox], async () => {
    await db.devices.delete(row.id);
    await db.audit_logs.add(audit);
    await db.outbox.add(op);
  });

  return row;
}

/** Deactivate / reactivate a PIN. Owners cannot deactivate themselves. */
export async function setStaffActive(args: {
  business: Business;
  staffId: string;
  active: boolean;
  actor: UserRoleRecord;
}): Promise<UserRoleRecord | null> {
  // Platform guardrail (subscription / maintenance). Throws before any write.
  assertCanWrite("settings");
  const db = getDb();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.business_id !== args.business.id) return null;
  if (row.role === "owner" && !args.active) return null;

  const next: UserRoleRecord = {
    ...row,
    is_active: args.active,
    updated_at: nowIso(),
    sync_status: "pending",
    version: row.version + 1,
  };

  await db.transaction("rw", [db.users_roles, db.audit_logs, db.outbox], async () => {
    await db.users_roles.put(next);
    await db.audit_logs.add(
      auditRow({
        business_id: args.business.id,
        branch_id: next.branch_id,
        actor: args.actor,
        action: "update",
        table_name: "users_roles",
        record_id: next.id,
        label: `${args.active ? "Staff activated" : "Staff deactivated"} · ${next.full_name}`,
        before: { is_active: row.is_active },
        after: { is_active: next.is_active },
      }),
    );
    await db.outbox.add(outboxRow(args.business.id, "users_roles", next.id, next));
  });

  return next;
}
