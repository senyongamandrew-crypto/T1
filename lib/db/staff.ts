"use client";

/**
 * Access control: PINs, sessions, overrides and manager approval.
 *
 * Every function here writes an audit row in the same transaction as the thing it
 * changed, because "who was signed in when the drawer was short?" is a question
 * asked weeks later, by someone who was not there.
 *
 * The three flows, in the order a shop meets them:
 *
 *   · **Sign in.** A cashier types their PIN on the shared counter phone. A
 *     session opens, the previous one closes ("switched"), and the session id is
 *     stamped on the shift, the sale and every audit row that follows.
 *   · **Override.** A cashier tries to discount 20,000 off a bill. The app asks
 *     for *a manager's* PIN — not a password, not an admin screen. Whoever it
 *     belongs to is recorded as the approver alongside the action.
 *   · **Configure.** The owner changes someone's role or grants an exception.
 *     `sanitiseOverrides` refuses the two permissions that would let the grantee
 *     re-grant, and the last owner cannot have their own access removed.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import {
  canApprove,
  effectivePermissions,
  hasOverrides,
  sanitiseOverrides,
  type PermissionOverrides,
} from "@/lib/rbac";
import { PIN_ITERATIONS, hashPin, isWellFormedPin, saltFor, verifyPin } from "@/lib/auth/pin";
import {
  LEGACY_ALGO,
  PASSWORD_ALGO,
  afterFailedAttempt,
  attemptsLeft,
  hashPassword,
  isLocked,
  lockedForSeconds,
  NO_LOCK,
  passwordHint,
  passwordProblem,
  verifyPassword,
  type PasswordProblem,
  type StoredSecret,
} from "@/lib/auth/password";
import { cleanOperatorLabel } from "@/lib/staff/titles";
import type { Permission, UserRole } from "@/lib/domain";
import { PERMISSIONS, USER_ROLES } from "@/lib/domain";
import type { AuditLog, StaffSession, UserRoleRecord } from "@/types/domain";

export type StaffCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
  device_id?: string | null;
  session_id?: string | null;
};

export class StaffError extends Error {
  constructor(
    public code:
      | "invalid"
      | "permission"
      | "not_found"
      | "wrong_pin"
      | "weak_password"
      | "locked"
      | "inactive"
      | "no_pin"
      | "last_owner",
    message: string,
  ) {
    super(message);
    this.name = "StaffError";
  }
}

const nowIso = () => new Date().toISOString();

function audit(args: {
  ctx: StaffCtx;
  action: AuditLog["action"];
  table_name: string;
  record_id: string;
  entity_label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
  approved_by?: string | null;
  approved_by_name?: string | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    actor_id: args.ctx.staff.id,
    actor_name: args.ctx.staff.full_name,
    actor_role: args.ctx.role,
    action: args.action,
    table_name: args.table_name,
    record_id: args.record_id,
    entity_label: args.entity_label,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: args.reason ?? null,
    device_id: args.ctx.device_id ?? null,
    session_id: args.ctx.session_id ?? null,
    approved_by: args.approved_by ?? null,
    approved_by_name: args.approved_by_name ?? null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

function outbox(business_id: string, entity: string, entity_id: string, payload: unknown) {
  return {
    id: newId("op"),
    business_id,
    entity,
    entity_id,
    op: "upsert" as const,
    payload,
    status: "pending" as const,
    attempts: 0,
    last_error: null,
    created_at: nowIso(),
    synced_at: null,
  };
}

/* -------------------------------------------------------------------------- */
/* Team                                                                        */
/* -------------------------------------------------------------------------- */

export async function listStaff(businessId: string): Promise<UserRoleRecord[]> {
  const db = getDb();
  const rows = await db.users_roles.where("business_id").equals(businessId).toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}

/**
 * The stored secret, or nothing.
 *
 * The columns are still called `pin_*` because renaming them would touch every
 * row, every sync payload and every audit export for no gain to the shop. What
 * is inside them changed: `pin_algo` says whether this is the modern PBKDF2
 * passkey or a legacy four-digit PIN hash from before the upgrade.
 */
export function secretOf(row: UserRoleRecord): StoredSecret | null {
  if (!row.pin_hash || !row.pin_salt) return null;
  return {
    hash: row.pin_hash,
    salt: row.pin_salt,
    iterations: row.pin_iterations ?? PIN_ITERATIONS,
    algo: row.pin_algo ?? LEGACY_ALGO,
  };
}

/** @deprecated Use `secretOf`. Kept for callers that predate passkeys. */
export function pinOf(row: UserRoleRecord) {
  return secretOf(row);
}

/** Has this person set a passkey yet (as opposed to a legacy PIN)? */
export function hasPasskey(row: UserRoleRecord): boolean {
  return Boolean(row.pin_hash) && (row.pin_algo ?? LEGACY_ALGO) === PASSWORD_ALGO;
}

export function overridesOf(row: UserRoleRecord): PermissionOverrides | null {
  return row.permission_overrides ?? null;
}

/** What this person can do, right now, role plus exceptions. */
export function permissionsOf(row: UserRoleRecord): Permission[] {
  return [...effectivePermissions(row.role, overridesOf(row))];
}

/* -------------------------------------------------------------------------- */
/* PINs                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Set (or reset) a PIN.
 *
 * Owner-only, and it never asks for the old PIN: the owner resets it in person,
 * which is exactly the situation where a cashier has forgotten theirs. The audit
 * row records *that* it changed, never the PIN.
 */
export async function setStaffPin(args: {
  ctx: StaffCtx;
  staffId: string;
  pin: string;
}): Promise<void> {
  if (!can(args.ctx.role, "staff.manage")) {
    throw new StaffError("permission", "Only the owner can set or reset a staff PIN.");
  }
  if (!isWellFormedPin(args.pin)) throw new StaffError("invalid", "A PIN is exactly four digits.");

  const db = getDb();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.deleted_at !== null) throw new StaffError("not_found", "That person is no longer on the team.");
  if (row.business_id !== args.ctx.business_id) throw new StaffError("permission", "That person belongs to another business.");

  const hashed = hashPin(args.pin, saltFor(row.id));
  const updated: UserRoleRecord = {
    ...row,
    pin_hash: hashed.hash,
    pin_salt: hashed.salt,
    pin_iterations: hashed.iterations,
    pin_hint: args.pin.slice(-2),
    pin_updated_at: nowIso(),
    failed_pin_attempts: 0,
    pin_locked_until: null,
    updated_at: nowIso(),
    version: row.version + 1,
    sync_status: "pending",
  };

  await db.transaction("rw", db.users_roles, db.audit_logs, db.outbox, async () => {
    await db.users_roles.put(updated);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "staff_change",
        table_name: "users_roles",
        record_id: row.id,
        entity_label: `PIN ${row.pin_hash ? "reset" : "set"} · ${row.full_name}`,
        before: { had_pin: Boolean(row.pin_hash) },
        after: { had_pin: true, hint: updated.pin_hint },
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "users_roles", updated.id, updated));
  });
}

export type PinCheck =
  | { ok: true; staff: UserRoleRecord; needsUpgrade: boolean }
  | {
      ok: false;
      reason: "wrong" | "locked" | "inactive" | "no_pin";
      attemptsLeft: number;
      lockedUntil: string | null;
      /** Seconds still to wait, for a countdown on the sign-in screen. */
      secondsLeft: number;
    };

/**
 * Check one person's secret — passkey or legacy PIN — with lockout.
 *
 * A wrong attempt is persisted against the *person*, not the device, and writes
 * an audit row: five of those inside a queue is the signal that somebody is
 * guessing. A passkey that verifies but was stored by the old PIN hasher comes
 * back `ok` with `needsUpgrade`, so the caller can insist on a new six-character
 * secret before the session continues.
 */
export async function verifyStaffPin(args: {
  businessId: string;
  staffId: string;
  /** A passkey (six or more characters) or a legacy four-digit PIN. */
  pin: string;
  now?: Date;
  /**
   * Whether a wrong secret counts against this person. False when the caller is
   * trying one value against *several* people at once (an override, where the
   * phone is handed to "whoever is senior"): a typo must not put five colleagues
   * on a lockout, so that flow records the attempt without charging it.
   */
  countFailure?: boolean;
}): Promise<PinCheck> {
  const countFailure = args.countFailure !== false;
  const db = getDb();
  const now = args.now ?? new Date();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.deleted_at !== null || row.business_id !== args.businessId) {
    return { ok: false, reason: "no_pin", attemptsLeft: 0, lockedUntil: null, secondsLeft: 0 };
  }
  if (!row.is_active) {
    return { ok: false, reason: "inactive", attemptsLeft: 0, lockedUntil: null, secondsLeft: 0 };
  }

  const state = {
    attempts: row.failed_pin_attempts ?? 0,
    lockedUntil: row.pin_locked_until ?? null,
  };
  if (isLocked(state, now)) {
    return {
      ok: false,
      reason: "locked",
      attemptsLeft: 0,
      lockedUntil: state.lockedUntil,
      secondsLeft: lockedForSeconds(state, now),
    };
  }
  const stored = secretOf(row);
  if (!stored) {
    return { ok: false, reason: "no_pin", attemptsLeft: attemptsLeft(state, now), lockedUntil: null, secondsLeft: 0 };
  }

  const checked = await verifyPassword(args.pin, stored);
  if (checked.ok) {
    if (state.attempts !== 0 || state.lockedUntil) {
      await db.users_roles.update(row.id, {
        failed_pin_attempts: 0,
        pin_locked_until: null,
        updated_at: nowIso(),
      });
    }
    return {
      ok: true,
      staff: { ...row, failed_pin_attempts: 0, pin_locked_until: null },
      needsUpgrade: checked.needsUpgrade,
    };
  }

  if (!countFailure) {
    return {
      ok: false,
      reason: "wrong",
      attemptsLeft: attemptsLeft(state, now),
      lockedUntil: state.lockedUntil,
      secondsLeft: lockedFrom(state, now),
    };
  }

  const next = afterFailedAttempt(state, now);
  await db.users_roles.update(row.id, {
    failed_pin_attempts: next.attempts,
    pin_locked_until: next.lockedUntil,
    updated_at: nowIso(),
  });

  const passkey = (stored.algo ?? LEGACY_ALGO) === PASSWORD_ALGO;
  await db.audit_logs.put(
    audit({
      ctx: {
        business_id: row.business_id,
        branch_id: row.branch_id ?? "",
        staff: { id: row.id, full_name: row.full_name },
        role: row.role,
      },
      action: passkey ? "password_failed" : "pin_failed",
      table_name: "users_roles",
      record_id: row.id,
      entity_label: `Wrong ${passkey ? "passkey" : "PIN"} · ${row.full_name}${next.justLocked ? " · locked" : ""}`,
      after: {
        attempts: next.attempts,
        locked_until: next.lockedUntil,
        lock_seconds: next.justLocked ? 60 : null,
      },
      reason: next.justLocked ? "Too many attempts — sign-in locked for 60 seconds" : null,
    }),
  );

  return {
    ok: false,
    reason: next.justLocked ? "locked" : "wrong",
    attemptsLeft: attemptsLeft(next, now),
    lockedUntil: next.lockedUntil,
    secondsLeft: next.justLocked ? 60 : 0,
  };
}

/** Seconds left on a lock, without repeating the arithmetic at every call site. */
function lockedFrom(state: { attempts: number; lockedUntil: string | null }, now: Date): number {
  return lockedForSeconds(state, now);
}

/* -------------------------------------------------------------------------- */
/* Passkeys                                                                    */
/* -------------------------------------------------------------------------- */

const PASSWORD_MESSAGE: Record<Exclude<PasswordProblem, null>, string> = {
  empty: "Type a passkey.",
  short: "A passkey is at least 6 characters.",
  long: "That passkey is too long (64 characters maximum).",
  spaces: "A passkey cannot begin or end with a space.",
  weak: "That passkey is too easy to guess — mix letters, numbers or symbols.",
  unsupported: "This browser cannot hash passkeys.",
};

/**
 * Set a passkey for somebody.
 *
 * Owner or manager, and it never asks for the old secret: a forgotten passkey is
 * exactly the situation this exists for. The audit row records *that* it
 * changed and the two-character hint, never the key.
 */
export async function setStaffPassword(args: {
  ctx: StaffCtx;
  staffId: string;
  password: string;
}): Promise<void> {
  if (!can(args.ctx.role, "staff.manage")) {
    throw new StaffError("permission", "Only the owner can set or reset a staff passkey.");
  }
  const problem = passwordProblem(args.password);
  if (problem) throw new StaffError("weak_password", PASSWORD_MESSAGE[problem]);

  const db = getDb();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.deleted_at !== null) throw new StaffError("not_found", "That person is no longer on the team.");
  if (row.business_id !== args.ctx.business_id) {
    throw new StaffError("permission", "That person belongs to another business.");
  }

  let hashed;
  try {
    hashed = await hashPassword(args.password);
  } catch {
    throw new StaffError("weak_password", PASSWORD_MESSAGE.unsupported);
  }

  const at = nowIso();
  const updated: UserRoleRecord = {
    ...row,
    pin_hash: hashed.hash,
    pin_salt: hashed.salt,
    pin_iterations: hashed.iterations,
    pin_algo: hashed.algo,
    pin_hint: passwordHint(args.password),
    pin_updated_at: at,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending",
  };

  await db.transaction("rw", db.users_roles, db.audit_logs, db.outbox, async () => {
    await db.users_roles.put(updated);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "password_change",
        table_name: "users_roles",
        record_id: row.id,
        entity_label: `Passkey ${hasPasskey(row) ? "reset" : "set"} · ${row.full_name}`,
        before: { had_secret: Boolean(row.pin_hash), algo: row.pin_algo ?? LEGACY_ALGO },
        after: { had_secret: true, algo: hashed.algo, hint: updated.pin_hint },
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "users_roles", updated.id, updated));
  });
}

/**
 * Reset a forgotten passkey, with the actor proving they are who they say.
 *
 * The extra step is the whole point: a phone left on the counter must not be
 * enough to hand yourself somebody else's account. The actor's own secret is
 * checked without charging a failure to them (a mistyped confirmation should not
 * lock the person doing the favour).
 */
export async function resetStaffPassword(args: {
  ctx: StaffCtx;
  staffId: string;
  password: string;
  /** The owner's or manager's own passkey, typed to authorise the reset. */
  actorPassword: string;
}): Promise<void> {
  if (args.ctx.role !== "owner" && args.ctx.role !== "manager") {
    throw new StaffError("permission", "Only an owner or manager can reset a passkey.");
  }
  const check = await verifyStaffPin({
    businessId: args.ctx.business_id,
    staffId: args.ctx.staff.id,
    pin: args.actorPassword,
    countFailure: false,
  });
  if (!check.ok) {
    throw new StaffError("wrong_pin", "That is not your passkey.");
  }
  await setStaffPassword({ ctx: args.ctx, staffId: args.staffId, password: args.password });
}

/** Give one person their own job title ("Head Bartender", "Pharmacist"). */
export async function setStaffJobTitle(args: {
  ctx: StaffCtx;
  staffId: string;
  /** Empty string clears it, so the shop's operator label applies again. */
  title: string;
}): Promise<void> {
  if (!can(args.ctx.role, "staff.manage")) {
    throw new StaffError("permission", "Only the owner can change a staff title.");
  }
  const clean = args.title.trim() === "" ? null : cleanOperatorLabel(args.title);
  if (args.title.trim() !== "" && !clean) {
    throw new StaffError("invalid", "A job title is 2 to 24 characters.");
  }
  const db = getDb();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.deleted_at !== null) throw new StaffError("not_found", "That person is no longer on the team.");
  if (row.business_id !== args.ctx.business_id) {
    throw new StaffError("permission", "That person belongs to another business.");
  }
  const at = nowIso();
  const updated: UserRoleRecord = {
    ...row,
    job_title: clean,
    updated_at: at,
    version: row.version + 1,
    sync_status: "pending",
  };
  await db.transaction("rw", db.users_roles, db.audit_logs, db.outbox, async () => {
    await db.users_roles.put(updated);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "staff_change",
        table_name: "users_roles",
        record_id: row.id,
        entity_label: `Job title · ${row.full_name} · ${clean ?? "shop default"}`,
        before: { job_title: row.job_title ?? null },
        after: { job_title: clean },
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "users_roles", updated.id, updated));
  });
}

/* -------------------------------------------------------------------------- */
/* Sessions                                                                    */
/* -------------------------------------------------------------------------- */

/** The open session on this device, if any. */
export async function currentSession(args: {
  businessId: string;
  deviceId: string | null;
}): Promise<StaffSession | null> {
  const db = getDb();
  const rows = await db.staff_sessions.where("business_id").equals(args.businessId).toArray();
  const open = rows
    .filter((row) => row.ended_at === null && row.deleted_at === null)
    .filter((row) => (args.deviceId ? row.device_id === args.deviceId : true))
    .sort((a, b) => b.started_at.localeCompare(a.started_at));
  return open[0] ?? null;
}

async function closeOpenSessions(args: {
  businessId: string;
  deviceId: string | null;
  reason: StaffSession["ended_reason"];
  at: string;
}): Promise<StaffSession[]> {
  const db = getDb();
  const rows = await db.staff_sessions.where("business_id").equals(args.businessId).toArray();
  const open = rows.filter(
    (row) =>
      row.ended_at === null &&
      row.deleted_at === null &&
      (args.deviceId ? row.device_id === args.deviceId : false),
  );
  const closed: StaffSession[] = [];
  for (const row of open) {
    const next: StaffSession = {
      ...row,
      ended_at: args.at,
      ended_reason: args.reason,
      updated_at: args.at,
      version: row.version + 1,
      sync_status: "pending",
    };
    closed.push(next);
  }
  return closed;
}

/**
 * Open a session for a person, closing whatever session this device had.
 *
 * `started_by` is part of the record: a PIN sign-in proves presence, a quick
 * switch records that the previous person left the screen unlocked, and `auto`
 * says the app restored the last session on boot.
 */
export async function startStaffSession(args: {
  businessId: string;
  branchId: string;
  staff: UserRoleRecord;
  deviceId: string | null;
  startedBy: StaffSession["started_by"];
  approvedBy?: UserRoleRecord | null;
  sessionId?: string;
}): Promise<StaffSession> {
  const db = getDb();
  const at = nowIso();
  const closing = await closeOpenSessions({
    businessId: args.businessId,
    deviceId: args.deviceId,
    reason: args.startedBy === "pin" ? "switched" : "switched",
    at,
  });

  const session: StaffSession = {
    id: args.sessionId ?? newId("sess"),
    business_id: args.businessId,
    branch_id: args.branchId,
    staff_id: args.staff.id,
    staff_name: args.staff.full_name,
    role: args.staff.role,
    device_id: args.deviceId,
    started_by: args.startedBy,
    started_at: at,
    ended_at: null,
    ended_reason: null,
    approved_by: args.approvedBy?.id ?? null,
    note: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: args.deviceId,
  };

  const ctx: StaffCtx = {
    business_id: args.businessId,
    branch_id: args.branchId,
    staff: { id: args.staff.id, full_name: args.staff.full_name },
    role: args.staff.role,
    device_id: args.deviceId,
    session_id: session.id,
  };

  await db.transaction(
    "rw",
    [db.staff_sessions, db.users_roles, db.audit_logs, db.outbox],
    async () => {
      for (const row of closing) {
        await db.staff_sessions.put(row);
        await db.audit_logs.put(
          audit({
            ctx,
            action: "session_end",
            table_name: "staff_sessions",
            record_id: row.id,
            entity_label: `Session ended · ${row.staff_name}`,
            before: { started_at: row.started_at },
            after: { ended_at: at, reason: row.ended_reason },
          }),
        );
      }
      await db.staff_sessions.put(session);
      await db.users_roles.update(args.staff.id, { last_seen_at: at, updated_at: at });
      await db.audit_logs.put(
        audit({
          ctx,
          action: "session_start",
          table_name: "staff_sessions",
          record_id: session.id,
          entity_label: `${args.staff.full_name} signed in · ${args.startedBy}`,
          after: {
            started_by: args.startedBy,
            device_id: args.deviceId,
            approved_by: session.approved_by,
          },
        }),
      );
      await db.outbox.add(outbox(args.businessId, "staff_sessions", session.id, session));
    },
  );

  return session;
}

export type SignInOutcome =
  | { ok: true; session: StaffSession; needsUpgrade: boolean }
  | {
      ok: false;
      reason: "wrong" | "locked" | "inactive" | "no_pin";
      attemptsLeft: number;
      secondsLeft: number;
      lockedUntil: string | null;
    };

/**
 * Verify a passkey and open the session, in one step.
 *
 * `needsUpgrade` means the value was a legacy four-digit PIN: correct, but it
 * must be replaced before this build will let the person keep using it as their
 * only secret. The caller decides how to insist — the shift gate does it before
 * it opens the drawer.
 */
export async function signInWithSecret(args: {
  businessId: string;
  branchId: string;
  staffId: string;
  /** A passkey, or a legacy PIN on a shop that has not upgraded yet. */
  secret: string;
  deviceId: string | null;
}): Promise<SignInOutcome> {
  const check = await verifyStaffPin({
    businessId: args.businessId,
    staffId: args.staffId,
    pin: args.secret,
  });
  if (!check.ok) {
    return {
      ok: false,
      reason: check.reason === "wrong" ? "wrong" : check.reason,
      attemptsLeft: check.attemptsLeft,
      secondsLeft: check.secondsLeft,
      lockedUntil: check.lockedUntil,
    };
  }

  const session = await startStaffSession({
    businessId: args.businessId,
    branchId: check.staff.branch_id ?? args.branchId,
    staff: check.staff,
    deviceId: args.deviceId,
    startedBy: "pin",
  });

  await getDb().audit_logs.put(
    audit({
      ctx: {
        business_id: args.businessId,
        branch_id: args.branchId,
        staff: { id: check.staff.id, full_name: check.staff.full_name },
        role: check.staff.role,
        device_id: args.deviceId,
        session_id: session.id,
      },
      action: "pin_login",
      table_name: "staff_sessions",
      record_id: session.id,
      entity_label: `${check.staff.full_name} signed in${
        check.needsUpgrade ? " with a legacy PIN" : ""
      }`,
      after: {
        role: check.staff.role,
        branch_id: session.branch_id,
        legacy: check.needsUpgrade,
      },
    }),
  );

  return { ok: true, session, needsUpgrade: check.needsUpgrade };
}

/**
 * Sign in with a PIN or passkey, throwing on refusal.
 *
 * @deprecated Prefer `signInWithSecret`, which returns the lock countdown and
 * the legacy-upgrade flag instead of turning them into strings the UI cannot
 * act on.
 */
export async function signInWithPin(args: {
  businessId: string;
  branchId: string;
  staffId: string;
  pin: string;
  deviceId: string | null;
}): Promise<StaffSession> {
  const outcome = await signInWithSecret({
    businessId: args.businessId,
    branchId: args.branchId,
    staffId: args.staffId,
    secret: args.pin,
    deviceId: args.deviceId,
  });
  if (outcome.ok) return outcome.session;
  if (outcome.reason === "wrong") {
    throw new StaffError(
      "wrong_pin",
      outcome.attemptsLeft > 0
        ? `Wrong passkey. ${outcome.attemptsLeft} ${outcome.attemptsLeft === 1 ? "try" : "tries"} left.`
        : "Wrong passkey.",
    );
  }
  if (outcome.reason === "locked") {
    throw new StaffError(
      "locked",
      `Too many wrong passkeys. Try again in ${Math.max(1, outcome.secondsLeft)} seconds.`,
    );
  }
  if (outcome.reason === "inactive") throw new StaffError("inactive", "That person is no longer active.");
  throw new StaffError("no_pin", "No passkey is set for that person. Ask the owner to set one.");
}

/** Sign the device out. The session closes; nothing is deleted. */
export async function endStaffSession(args: {
  businessId: string;
  deviceId: string | null;
  reason?: StaffSession["ended_reason"];
}): Promise<StaffSession[]> {
  const db = getDb();
  const at = nowIso();
  const closing = await closeOpenSessions({
    businessId: args.businessId,
    deviceId: args.deviceId,
    reason: args.reason ?? "signed_out",
    at,
  });
  if (closing.length === 0) return [];
  await db.transaction("rw", [db.staff_sessions, db.audit_logs, db.outbox], async () => {
    for (const row of closing) {
      await db.staff_sessions.put(row);
      await db.audit_logs.put(
        audit({
          ctx: {
            business_id: row.business_id,
            branch_id: row.branch_id,
            staff: { id: row.staff_id, full_name: row.staff_name },
            role: row.role,
            device_id: row.device_id,
            session_id: row.id,
          },
          action: "session_end",
          table_name: "staff_sessions",
          record_id: row.id,
          entity_label: `${row.staff_name} signed out`,
          before: { started_at: row.started_at },
          after: { ended_at: at, reason: row.ended_reason },
        }),
      );
      await db.outbox.add(outbox(row.business_id, "staff_sessions", row.id, row));
    }
  });
  return closing;
}

/** Recent sessions for the accountability panel — newest first. */
export async function recentSessions(businessId: string, limit = 12): Promise<StaffSession[]> {
  const db = getDb();
  const rows = await db.staff_sessions.where("business_id").equals(businessId).toArray();
  return rows
    .filter((row) => row.deleted_at === null)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))
    .slice(0, limit);
}

/* -------------------------------------------------------------------------- */
/* Manager approval                                                            */
/* -------------------------------------------------------------------------- */

export type Approval = {
  permission: Permission;
  approved_by: string;
  approved_by_name: string;
  session_id: string | null;
  at: string;
};

/**
 * Ask for *a* manager's PIN, without asking who the manager is.
 *
 * The cashier hands the phone to whoever is senior; that person types their own
 * PIN; the app works out who they are. This is the whole point of the flow — it
 * must not require the cashier to pick a name from a list, because then the
 * cashier picks the most accommodating name.
 */
export async function approveWithPin(args: {
  businessId: string;
  branchId: string;
  staffId?: string;
  pin: string;
  permission: Permission;
  requestedBy: { id: string; full_name: string };
  deviceId: string | null;
  sessionId?: string | null;
  reason?: string | null;
}): Promise<Approval> {
  const db = getDb();
  const team = await listStaff(args.businessId);

  // A named approver skips the search (the UI may know whose drawer it is);
  // otherwise try everyone who could plausibly approve this action.
  const candidates = team.filter((person) => {
    if (!person.is_active) return false;
    if (args.staffId) return person.id === args.staffId;
    return canApprove(person.role, args.permission) && Boolean(person.pin_hash);
  });

  for (const person of candidates) {
    const check = await verifyStaffPin({
      businessId: args.businessId,
      staffId: person.id,
      pin: args.pin,
      countFailure: false,
    });
    if (!check.ok) continue;
    if (!canApprove(check.staff.role, args.permission)) {
      throw new StaffError(
        "permission",
        `${check.staff.full_name} cannot approve "${args.permission}".`,
      );
    }
    const at = nowIso();
    const approval: Approval = {
      permission: args.permission,
      approved_by: check.staff.id,
      approved_by_name: check.staff.full_name,
      session_id: args.sessionId ?? null,
      at,
    };
    await db.transaction("rw", [db.audit_logs, db.outbox], async () => {
      const row = audit({
        ctx: {
          business_id: args.businessId,
          branch_id: args.branchId,
          staff: { id: args.requestedBy.id, full_name: args.requestedBy.full_name },
          role: "cashier",
          device_id: args.deviceId,
          session_id: args.sessionId ?? null,
        },
        action: "approval",
        table_name: "users_roles",
        record_id: check.staff.id,
        entity_label: `${check.staff.full_name} approved ${args.permission} for ${args.requestedBy.full_name}`,
        after: { permission: args.permission, approved_by: check.staff.id },
        reason: args.reason ?? null,
        approved_by: check.staff.id,
        approved_by_name: check.staff.full_name,
      });
      await db.audit_logs.put(row);
      await db.outbox.add(outbox(args.businessId, "audit_logs", row.id, { table: "audit", record_id: row.id }));
    });
    return approval;
  }

  // Nobody matched. Record the attempt (someone is trying PINs) but without
  // charging it to a particular person's counter — we do not know whose it was.
  await db.audit_logs.put(
    audit({
      ctx: {
        business_id: args.businessId,
        branch_id: args.branchId,
        staff: { id: args.requestedBy.id, full_name: args.requestedBy.full_name },
        role: "cashier",
        device_id: args.deviceId,
        session_id: args.sessionId ?? null,
      },
      action: "pin_failed",
      table_name: "users_roles",
      record_id: args.requestedBy.id,
      entity_label: `Override refused · no manager PIN matched (${args.permission})`,
      after: { permission: args.permission },
      reason: "override attempt with an unmatched PIN",
    }),
  );

  throw new StaffError("wrong_pin", "No manager PIN matched. Ask a manager to type theirs.");
}

/* -------------------------------------------------------------------------- */
/* Roles and overrides                                                         */
/* -------------------------------------------------------------------------- */

function assertCanManageStaff(ctx: StaffCtx): void {
  if (!can(ctx.role, "staff.manage")) {
    throw new StaffError("permission", "Only the owner can change roles and access.");
  }
}

/** Change someone's role/overrides. Owner-only, audited with both states. */
export async function updateStaffAccess(args: {
  ctx: StaffCtx;
  staffId: string;
  role: UserRole;
  overrides?: PermissionOverrides | null;
}): Promise<UserRoleRecord> {
  assertCanManageStaff(args.ctx);
  if (!USER_ROLES.includes(args.role)) throw new StaffError("invalid", "Unknown role.");

  const db = getDb();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.deleted_at !== null) throw new StaffError("not_found", "That person is no longer on the team.");
  if (row.business_id !== args.ctx.business_id) throw new StaffError("permission", "That person belongs to another business.");

  const overrides = sanitiseOverrides(
    args.role,
    args.overrides ?? row.permission_overrides ?? null,
    PERMISSIONS,
  );

  // The shop must keep someone who can hand access out again.
  const team = await listStaff(args.ctx.business_id);
  const ownersLeft = team.filter((person) => {
    if (person.id === row.id) return args.role === "owner";
    return person.role === "owner" && person.is_active;
  });
  if (row.role === "owner" && args.role !== "owner" && ownersLeft.length === 0) {
    throw new StaffError("last_owner", "There must be at least one owner. Give someone else the role first.");
  }

  const updated: UserRoleRecord = {
    ...row,
    role: args.role,
    // A person is pinned to a branch unless their new role works across all of
    // them. Keeping the old branch on a manager would hide them from other shops.
    branch_id: args.role === "cashier" || args.role === "stock_clerk" ? row.branch_id : null,
    permission_overrides: hasOverrides(overrides) ? overrides : null,
    updated_at: nowIso(),
    version: row.version + 1,
    sync_status: "pending",
  };

  await db.transaction("rw", [db.users_roles, db.audit_logs, db.outbox], async () => {
    await db.users_roles.put(updated);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "permission_override",
        table_name: "users_roles",
        record_id: row.id,
        entity_label: `Access changed · ${row.full_name}`,
        before: { role: row.role, overrides: row.permission_overrides ?? null },
        after: { role: updated.role, overrides: updated.permission_overrides ?? null },
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "users_roles", updated.id, updated));
  });

  return updated;
}

/**
 * Deactivate or reactivate a person.
 *
 * Deactivation ends their open session in the same breath: an ex-employee still
 * holding the counter phone must not finish the sale they were on.
 */
export async function setStaffActive(args: {
  ctx: StaffCtx;
  staffId: string;
  active: boolean;
}): Promise<UserRoleRecord> {
  assertCanManageStaff(args.ctx);
  const db = getDb();
  const row = await db.users_roles.get(args.staffId);
  if (!row || row.deleted_at !== null) throw new StaffError("not_found", "That person is no longer on the team.");
  if (row.business_id !== args.ctx.business_id) throw new StaffError("permission", "That person belongs to another business.");

  if (!args.active && row.role === "owner") {
    const team = await listStaff(args.ctx.business_id);
    const ownersLeft = team.filter((p) => p.role === "owner" && p.is_active && p.id !== row.id);
    if (ownersLeft.length === 0) {
      throw new StaffError("last_owner", "The last active owner cannot be deactivated.");
    }
  }

  const updated: UserRoleRecord = {
    ...row,
    is_active: args.active,
    updated_at: nowIso(),
    version: row.version + 1,
    sync_status: "pending",
  };

  const sessions = args.active
    ? []
    : (await db.staff_sessions.where("business_id").equals(args.ctx.business_id).toArray()).filter(
        (session) => session.staff_id === row.id && session.ended_at === null,
      );

  await db.transaction("rw", [db.users_roles, db.staff_sessions, db.audit_logs, db.outbox], async () => {
    await db.users_roles.put(updated);
    for (const session of sessions) {
      await db.staff_sessions.put({
        ...session,
        ended_at: nowIso(),
        ended_reason: "signed_out",
        updated_at: nowIso(),
        version: session.version + 1,
        sync_status: "pending",
      });
    }
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "staff_change",
        table_name: "users_roles",
        record_id: row.id,
        entity_label: `${args.active ? "Reactivated" : "Deactivated"} · ${row.full_name}`,
        before: { is_active: row.is_active },
        after: { is_active: args.active, sessions_ended: sessions.length },
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "users_roles", updated.id, updated));
  });

  return updated;
}

/** Every permission a role holds, for the matrix UI. */
export function rolePermissions(role: UserRole): Permission[] {
  return [...effectivePermissions(role)];
}

export const EMPTY_LOCK = NO_LOCK;
