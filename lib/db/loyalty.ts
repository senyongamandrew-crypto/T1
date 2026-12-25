"use client";

/**
 * Loyalty points — the write path.
 *
 * The ledger is append-only, and this file is the only thing that writes it.
 * There is deliberately **no** "set the balance" function anywhere: a balance is
 * the sum of the rows, so two phones offline can never disagree about how many
 * points a customer holds. `balance_after` is a convenience for the reader, and
 * the chain is rebuilt from the ledger every time it is written.
 *
 * Three writers:
 *
 *   · the **till** (`completeSale`) — `EARN` on qualified spend and `REDEEM` for
 *     points spent on the bill, in the sale's own transaction;
 *   · a **void** (`voidSale`) — an `ADJUST` that takes back points the customer
 *     did not earn, and gives back points they spent, so a voided bill cannot
 *     leave a customer richer;
 *   · a **manager** — a manual `ADJUST` with a written reason and a PIN, and the
 *     `EXPIRE` sweep when points have outlived the shop's policy.
 *
 * Everything here needs `settings.manage` (rules) or `sale.create` (the sweep
 * looks like reading until it writes) — a cashier cannot conjure points.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import { assertCanWrite } from "@/lib/platform/state";
import {
  DEFAULT_LOYALTY,
  LOYALTY_LIMITS,
  balanceOf,
  expiryFor,
  expiringPoints,
  historyNewestFirst,
  nextBalance,
  redeemPlan,
  sortHistory,
} from "@/lib/loyalty/points";
import type { Approval } from "./staff";
import type { UserRole } from "@/lib/domain";
import type {
  AuditLog,
  Customer,
  LoyaltyConfig,
  LoyaltyEntryType,
  LoyaltyLedger,
  OutboxOp,
} from "@/types/domain";

export type LoyaltyCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class LoyaltyError extends Error {
  constructor(
    public code: "permission" | "invalid" | "missing" | "points",
    message: string,
  ) {
    super(message);
    this.name = "LoyaltyError";
  }
}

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
  ctx: LoyaltyCtx;
  action: AuditLog["action"];
  recordId: string;
  label: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  approval?: Approval | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    actor_id: args.ctx.staff.id,
    actor_name: args.ctx.staff.full_name,
    actor_role: args.ctx.role,
    action: args.action,
    table_name: "loyalty_ledger",
    record_id: args.recordId,
    entity_label: args.label,
    before: args.before,
    after: args.after,
    reason: args.reason,
    device_id: null,
    session_id: null,
    approved_by: args.approval?.approved_by ?? null,
    approved_by_name: args.approval?.approved_by_name ?? null,
    ip: null,
    created_at: nowIso(),
    sync_status: "pending",
  };
}

/* -------------------------------------------------------------------------- */
/* Rules                                                                       */
/* -------------------------------------------------------------------------- */

/** The branch's rules, or null when the shop has never turned the programme on. */
export async function loadLoyaltyConfig(branchId: string): Promise<LoyaltyConfig | null> {
  const row = await getDb()
    .loyalty_config.where("branch_id")
    .equals(branchId)
    .first();
  return row && row.deleted_at === null ? row : null;
}

export type LoyaltyConfigDraft = {
  earn_rate_ugx: number;
  redeem_value_ugx: number;
  min_redeem_points: number;
  expiry_days: number | null;
  excluded_category_ids: string[];
  exclude_wholesale_sales: boolean;
  is_active: boolean;
};

/**
 * Save the branch's rules. The numbers are bounds-checked here, not only in the
 * form: a rules blob restored from an old backup must not make the till compute
 * a million points from one purchase.
 */
export async function saveLoyaltyConfig(args: {
  ctx: LoyaltyCtx;
  draft: LoyaltyConfigDraft;
}): Promise<LoyaltyConfig> {
  assertCanWrite("settings");
  if (!can(args.ctx.role, "settings.manage")) {
    throw new LoyaltyError("permission", "Only the owner can change the loyalty rules.");
  }
  const db = getDb();
  const existing = await loadLoyaltyConfig(args.ctx.branch_id);
  const { draft } = args;

  const int = (value: unknown, min: number, max: number, label: string) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < min || n > max) {
      throw new LoyaltyError("invalid", `${label} must be between ${min} and ${max}.`);
    }
    return n;
  };

  const at = nowIso();
  const row: LoyaltyConfig = {
    id: existing?.id ?? newId("loy"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    earn_rate_ugx: int(draft.earn_rate_ugx, LOYALTY_LIMITS.minEarnRate, LOYALTY_LIMITS.maxEarnRate, "The earning rate"),
    redeem_value_ugx: int(draft.redeem_value_ugx, LOYALTY_LIMITS.minRedeemValue, LOYALTY_LIMITS.maxRedeemValue, "The value of one point"),
    min_redeem_points: int(draft.min_redeem_points, 0, LOYALTY_LIMITS.maxMinPoints, "The minimum to redeem"),
    expiry_days:
      draft.expiry_days === null
        ? null
        : int(draft.expiry_days, 1, LOYALTY_LIMITS.maxExpiryDays, "The expiry"),
    excluded_category_ids: [...new Set(draft.excluded_category_ids.filter(Boolean))],
    exclude_wholesale_sales: Boolean(draft.exclude_wholesale_sales),
    is_active: Boolean(draft.is_active),
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const audit = auditRow({
    ctx: args.ctx,
    action: existing ? "update" : "insert",
    recordId: row.id,
    label: existing
      ? `Loyalty rules changed · ${row.earn_rate_ugx} UGX = 1 pt · 1 pt = ${row.redeem_value_ugx} UGX`
      : `Loyalty programme started · ${row.earn_rate_ugx} UGX = 1 pt`,
    before: existing
      ? {
          earn_rate_ugx: existing.earn_rate_ugx,
          redeem_value_ugx: existing.redeem_value_ugx,
          min_redeem_points: existing.min_redeem_points,
          expiry_days: existing.expiry_days,
          excluded_category_ids: existing.excluded_category_ids,
          exclude_wholesale_sales: existing.exclude_wholesale_sales,
          is_active: existing.is_active,
        }
      : null,
    after: {
      earn_rate_ugx: row.earn_rate_ugx,
      redeem_value_ugx: row.redeem_value_ugx,
      min_redeem_points: row.min_redeem_points,
      expiry_days: row.expiry_days,
      excluded_category_ids: row.excluded_category_ids,
      exclude_wholesale_sales: row.exclude_wholesale_sales,
      is_active: row.is_active,
    },
    reason: "Loyalty rules",
  });

  await db.transaction("rw", [db.loyalty_config, db.audit_logs, db.outbox], async () => {
    await db.loyalty_config.put(row);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(args.ctx.business_id, "loyalty_config", row.id, row),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return row;
}

/** The rules a brand-new shop gets when it turns the programme on. */
export function defaultLoyaltyConfig(): LoyaltyConfigDraft {
  return { ...DEFAULT_LOYALTY, excluded_category_ids: [...DEFAULT_LOYALTY.excluded_category_ids] };
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                       */
/* -------------------------------------------------------------------------- */

export async function loyaltyEntriesFor(customerId: string): Promise<LoyaltyLedger[]> {
  const rows = await getDb().loyalty_ledger.where("customer_id").equals(customerId).toArray();
  return sortHistory(rows.filter((row) => row.deleted_at === null));
}

export async function loyaltyBalance(customerId: string): Promise<number> {
  return nextBalance(await loyaltyEntriesFor(customerId));
}

export async function loyaltyHistory(customerId: string): Promise<LoyaltyLedger[]> {
  return historyNewestFirst(await loyaltyEntriesFor(customerId));
}

/** The card on the customer's profile: balance, what it is worth, and the rows. */
export async function loyaltyProfile(args: {
  customerId: string;
  redeemValueUgx?: number;
}): Promise<{ balance: number; valueUgx: number; entries: LoyaltyLedger[] }> {
  const entries = await loyaltyHistory(args.customerId);
  const balance = balanceOf(entries);
  return {
    balance,
    valueUgx: Math.max(0, balance) * Math.max(0, Math.round(args.redeemValueUgx ?? DEFAULT_LOYALTY.redeem_value_ugx)),
    entries,
  };
}

/* -------------------------------------------------------------------------- */
/* Builders — used by the till and the void path                               */
/* -------------------------------------------------------------------------- */

export type BuildEntryArgs = {
  ctx: LoyaltyCtx;
  customerId: string;
  customerName: string;
  /** The balance the chain ends on after this entry. */
  balanceAfter: number;
  valueUgx: number;
  reason: string | null;
  occurredAt: string;
  saleId?: string | null;
  expiresAt?: string | null;
  approvedBy?: Approval | null;
};

function entryBase(args: BuildEntryArgs, type: LoyaltyEntryType, points: number): LoyaltyLedger {
  return {
    id: newId("loy"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    customer_id: args.customerId,
    customer_name: args.customerName,
    sale_id: args.saleId ?? null,
    type,
    points,
    balance_after: args.balanceAfter,
    value_ugx: Math.round(args.valueUgx),
    reason: args.reason,
    created_by: args.ctx.staff.id,
    created_by_name: args.ctx.staff.full_name,
    approved_by: args.approvedBy?.approved_by ?? null,
    approved_by_name: args.approvedBy?.approved_by_name ?? null,
    occurred_at: args.occurredAt,
    expires_at: args.expiresAt ?? null,
    sync_status: "pending",
    version: 1,
    created_at: args.occurredAt,
    updated_at: args.occurredAt,
    deleted_at: null,
    last_device_id: null,
  };
}

/** Points earned on a bill. `expiresAt` is stamped from the rules at that moment. */
export function buildEarnEntry(args: BuildEntryArgs & { points: number; expiryDays: number | null }): LoyaltyLedger {
  return entryBase(
    { ...args, expiresAt: expiryFor(args.occurredAt, args.expiryDays) },
    "EARN",
    Math.max(0, Math.round(args.points)),
  );
}

/** Points spent on a bill — always negative on the ledger. */
export function buildRedeemEntry(args: BuildEntryArgs & { points: number }): LoyaltyLedger {
  return entryBase(args, "REDEEM", -Math.abs(Math.round(args.points)));
}

/**
 * What a void must write.
 *
 * Two rows at most, and both are `ADJUST` events with the sale's own id:
 *
 *   · the points the bill earned are taken back (they were never really earned),
 *   · the points it spent are handed back (the customer paid money for goods they
 *     no longer have).
 *
 * A ledger with no sale inside it (a manual adjustment, an expiry) is untouched —
 * voiding a sale must not undo a manager's correction.
 */
export function buildVoidEntries(args: {
  ctx: LoyaltyCtx;
  saleId: string;
  receiptNo: string;
  customerId: string;
  customerName: string;
  existing: LoyaltyLedger[];
  at: string;
  reason: string;
}): LoyaltyLedger[] {
  const forSale = args.existing.filter((entry) => entry.sale_id === args.saleId);
  const earned = forSale.filter((entry) => entry.type === "EARN").reduce((sum, entry) => sum + entry.points, 0);
  const spent = forSale.filter((entry) => entry.type === "REDEEM").reduce((sum, entry) => sum + entry.points, 0);
  let chain = nextBalance(args.existing);
  const rows: LoyaltyLedger[] = [];

  const push = (points: number, reason: string) => {
    if (points === 0) return;
    chain = Math.max(0, chain + points);
    rows.push(
      entryBase(
        {
          ctx: args.ctx,
          customerId: args.customerId,
          customerName: args.customerName,
          balanceAfter: chain,
          valueUgx: 0,
          reason,
          occurredAt: args.at,
          saleId: args.saleId,
        },
        "ADJUST",
        points,
      ),
    );
  };

  push(-earned, `${args.reason} · points earned on ${args.receiptNo} taken back`);
  push(-spent, `${args.reason} · points spent on ${args.receiptNo} returned`);
  return rows;
}

/* -------------------------------------------------------------------------- */
/* Manual adjustment and expiry                                                */
/* -------------------------------------------------------------------------- */

/**
 * A manual correction. It is the one path that can move points without a sale,
 * so it needs a written reason and an Owner/Manager PIN — the same bar the shop
 * sets for taking stock off the shelf.
 */
export async function adjustPoints(args: {
  ctx: LoyaltyCtx;
  customer: Pick<Customer, "id" | "name">;
  points: number;
  reason: string;
  approval: Approval;
}): Promise<LoyaltyLedger> {
  assertCanWrite("sale");
  const reason = args.reason.trim();
  if (reason.length < 5) {
    throw new LoyaltyError("invalid", "Write why the points are being corrected.");
  }
  const points = Math.round(args.points);
  if (points === 0 || !Number.isFinite(points)) {
    throw new LoyaltyError("invalid", "A correction adds or removes at least one point.");
  }

  const approval = await assertApproved(args.approval);
  const db = getDb();
  const existing = await loyaltyEntriesFor(args.customer.id);
  const balance = nextBalance(existing);
  if (balance + points < 0) {
    throw new LoyaltyError(
      "points",
      `${args.customer.name} holds ${balance} points — you cannot remove ${Math.abs(points)}.`,
    );
  }

  const at = nowIso();
  const row = entryBase(
    {
      ctx: args.ctx,
      customerId: args.customer.id,
      customerName: args.customer.name,
      balanceAfter: balance + points,
      valueUgx: 0,
      reason,
      occurredAt: at,
      approvedBy: approval,
    },
    "ADJUST",
    points,
  );
  const audit = auditRow({
    ctx: args.ctx,
    action: "approval",
    recordId: row.id,
    label: `Loyalty ${points > 0 ? "+" : ""}${points} · ${args.customer.name} · ${reason}`,
    before: { balance },
    after: { balance: row.balance_after, points },
    reason,
    approval,
  });

  await db.transaction("rw", [db.loyalty_ledger, db.audit_logs, db.outbox], async () => {
    await db.loyalty_ledger.put(row);
    await db.audit_logs.put(audit);
    await db.outbox.bulkAdd([
      outboxRow(args.ctx.business_id, "loyalty_ledger", row.id, row),
      outboxRow(args.ctx.business_id, "audit_logs", audit.id, audit),
    ]);
  });

  return row;
}

const approveLike = async (approval: Approval | null | undefined): Promise<Approval> => {
  // Shared shape with `lib/db/testers.ts`: a PIN, for a sale-side action, from a
  // person who is still on the roster in a role that may approve.
  if (!approval || !approval.approved_by) {
    throw new LoyaltyError("permission", "A points correction needs an Owner or Manager PIN.");
  }
  const person = await getDb().users_roles.get(approval.approved_by);
  if (!person || !person.is_active) {
    throw new LoyaltyError("permission", "The approving manager is not on this shop's team.");
  }
  if (person.role !== "owner" && person.role !== "manager") {
    throw new LoyaltyError("permission", "Only an Owner or Manager can approve a points correction.");
  }
  return approval;
};

async function assertApproved(approval: Approval): Promise<Approval> {
  return approveLike(approval);
}

/**
 * Retire the points that have outlived the shop's policy.
 *
 * It runs when the customer is looked up at the till — the one moment the shop
 * can be sure the phone is open — so no cron job is needed and the balance the
 * cashier reads is the balance that counts. Idempotent: an `EXPIRE` row is a
 * negative entry, so a second run finds nothing left to kill.
 */
export async function sweepExpiredPoints(args: {
  ctx: LoyaltyCtx;
  customer: Pick<Customer, "id" | "name">;
  config: LoyaltyConfig;
  now?: string;
}): Promise<{ expired: number; balance: number }> {
  const at = args.now ?? nowIso();
  const entries = await loyaltyEntriesFor(args.customer.id);
  const dying = expiringPoints(entries, at);
  if (dying <= 0) return { expired: 0, balance: nextBalance(entries) };

  const db = getDb();
  const balance = nextBalance(entries);
  const row = entryBase(
    {
      ctx: args.ctx,
      customerId: args.customer.id,
      customerName: args.customer.name,
      balanceAfter: Math.max(0, balance - dying),
      valueUgx: 0,
      reason: `Expired after ${args.config.expiry_days ?? 0} days`,
      occurredAt: at,
    },
    "EXPIRE",
    -dying,
  );

  await db.transaction("rw", [db.loyalty_ledger, db.outbox], async () => {
    await db.loyalty_ledger.put(row);
    await db.outbox.bulkAdd([outboxRow(args.ctx.business_id, "loyalty_ledger", row.id, row)]);
  });

  return { expired: dying, balance: row.balance_after };
}

/* -------------------------------------------------------------------------- */
/* The counter lookup                                                          */
/* -------------------------------------------------------------------------- */

export type LoyaltyLookup = {
  customer: Customer;
  balance: number;
  valueUgx: number;
  plan: ReturnType<typeof redeemPlan>;
};

/**
 * Phone → customer → points, the lookup the till bar runs.
 *
 * The balance comes from the ledger; the plan is how many of those points this
 * bill can actually absorb. Null means "no customer with that number here" —
 * never an empty customer, because a sale must not create one by accident.
 */
export async function lookupLoyalty(args: {
  businessId: string;
  phone: string;
  billTotal?: number;
  redeemValueUgx?: number;
  /** The branch's floor, so the bar and the checkout agree on what is offered. */
  minRedeemPoints?: number;
}): Promise<LoyaltyLookup | null> {
  const phone = args.phone.replace(/[^\d]/g, "");
  if (phone.length < 9) return null;
  const customer = await getDb()
    .customers.where("[business_id+phone]")
    .equals([args.businessId, phone])
    .first();
  if (!customer || customer.deleted_at !== null) return null;
  const entries = await loyaltyEntriesFor(customer.id);
  const balance = nextBalance(entries);
  const value = Math.max(1, Math.round(args.redeemValueUgx ?? DEFAULT_LOYALTY.redeem_value_ugx));
  return {
    customer,
    balance,
    valueUgx: balance * value,
    plan: redeemPlan({
      balance,
      billTotal: args.billTotal ?? 0,
      config: {
        min_redeem_points: Math.max(0, Math.round(args.minRedeemPoints ?? DEFAULT_LOYALTY.min_redeem_points)),
        redeem_value_ugx: value,
      },
    }),
  };
}
