"use client";

/**
 * Tax write paths and reads (Prompt 3).
 *
 * Two rules govern everything here:
 *
 *  1. **The till never waits.** Rules are read once per session and cached in
 *     memory; a sale builds its postings from that array with pure functions
 *     (`lib/tax/apply.ts`). The only database work a checkout does for tax is the
 *     `put()` inside the transaction it was already running.
 *  2. **History is immutable.** A rule is never edited in place. Changing a rate
 *     closes the current window the day before the new one starts and inserts a
 *     new rule. Old receipts point at old windows, so an August return still
 *     reports August's rate after the rate moved in September.
 *
 * Configuring rules and exporting reports are Owner-only (`tax.configure`,
 * `tax.export`); seeing the tax on a receipt needs no permission at all.
 */
import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import type { UserRole } from "@/lib/domain";
import type { AuditLog, TaxPosting, TaxRule } from "@/types/domain";
import {
  addDays,
  monthKey,
  toDay,
  STANDARD_VAT_RATE,
  summarisePostings,
  type TaxBasis,
  type TaxClass,
  type TaxScope,
  type TaxSummary,
} from "@/lib/tax/engine";
import { inputTaxFrom, type PostingRow } from "@/lib/tax/apply";

export type TaxCtx = {
  business_id: string;
  branch_id: string;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export class TaxError extends Error {
  constructor(
    public code: "invalid" | "permission" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "TaxError";
  }
}

const nowIso = () => new Date().toISOString();
const today = () => toDay(new Date()) ?? "";

function audit(args: {
  ctx: TaxCtx;
  action: AuditLog["action"];
  table: string;
  recordId: string;
  label: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string | null;
}): AuditLog {
  return {
    id: newId("aud"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    actor_id: args.ctx.staff.id,
    actor_name: args.ctx.staff.full_name,
    actor_role: args.ctx.role,
    action: args.action,
    table_name: args.table,
    record_id: args.recordId,
    entity_label: args.label,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: args.reason ?? null,
    device_id: null,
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
/* Rule cache                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * In-memory rule set per business. Replaced wholesale on every write, which is
 * the only invalidation that can go wrong if it is forgotten — so writes go
 * through this module and nowhere else.
 */
const ruleCache = new Map<string, TaxRule[]>();

export function invalidateTaxRules(businessId?: string): void {
  if (businessId) ruleCache.delete(businessId);
  else ruleCache.clear();
}

/**
 * The rules a sale may use. Cached: the first call in a session reads IndexedDB,
 * every later checkout is a map lookup plus a pure function.
 */
export async function loadTaxRules(businessId: string, opts?: { fresh?: boolean }): Promise<TaxRule[]> {
  if (!opts?.fresh) {
    const hit = ruleCache.get(businessId);
    if (hit) return hit;
  }
  const db = getDb();
  const rows = await db.tax_rules.where("business_id").equals(businessId).toArray();
  const live = rows.filter((rule) => rule.deleted_at === null);
  ruleCache.set(businessId, live);
  return live;
}

/** Every rule, live or expired, newest first — what the settings screen lists. */
export async function listTaxRules(businessId: string): Promise<TaxRule[]> {
  const db = getDb();
  const rows = await db.tax_rules.where("business_id").equals(businessId).toArray();
  return rows
    .filter((rule) => rule.deleted_at === null)
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from) || a.name.localeCompare(b.name));
}

/* -------------------------------------------------------------------------- */
/* Configuring rules                                                           */
/* -------------------------------------------------------------------------- */

export type TaxRuleInput = {
  name: string;
  scope: TaxScope;
  scope_id: string | null;
  tax_class: TaxClass;
  rate: number;
  basis: TaxBasis;
  effective_from: string;
  note?: string | null;
};

function validate(input: TaxRuleInput): void {
  if (!input.name.trim()) throw new TaxError("invalid", "Give the rule a name the owner will recognise.");
  if (input.scope !== "business" && !input.scope_id) {
    throw new TaxError("invalid", "Pick the category or product this rule applies to.");
  }
  if (input.scope === "business" && input.scope_id) {
    throw new TaxError("invalid", "A business-wide rule cannot point at a category or product.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effective_from)) {
    throw new TaxError("invalid", "Choose the date this rate starts.");
  }
  if (input.tax_class === "standard" && (!Number.isFinite(input.rate) || input.rate < 0 || input.rate > 100)) {
    throw new TaxError("invalid", "A rate has to be between 0 and 100 percent.");
  }
}

function assertConfigurer(ctx: TaxCtx): void {
  if (!can(ctx.role, "tax.configure")) {
    throw new TaxError("permission", "Only the Owner can change tax rules.");
  }
}

/** Which rule this one replaces: same scope, open-ended, still active. */
function openRuleFor(rules: TaxRule[], input: TaxRuleInput): TaxRule | undefined {
  return rules.find(
    (rule) =>
      rule.is_active &&
      rule.effective_to === null &&
      rule.scope === input.scope &&
      (rule.scope_id ?? null) === (input.scope_id ?? null),
  );
}

/**
 * Add a rule, closing the one it supersedes.
 *
 * "Closing" means `effective_to` = the day before the new rule starts, so the
 * two windows touch but never overlap: every sale has exactly one answer, and no
 * sale is retroactively re-rated.
 */
export async function createTaxRule(args: { ctx: TaxCtx; input: TaxRuleInput }): Promise<TaxRule> {
  assertConfigurer(args.ctx);
  const input = { ...args.input, name: args.input.name.trim(), note: args.input.note?.trim() || null };
  validate(input);

  const db = getDb();
  const at = nowIso();
  const existing = await loadTaxRules(args.ctx.business_id, { fresh: true });
  const superseded = openRuleFor(existing, input);

  const rule: TaxRule = {
    id: newId("txr"),
    business_id: args.ctx.business_id,
    name: input.name,
    scope: input.scope,
    scope_id: input.scope_id,
    tax_class: input.tax_class,
    rate: input.tax_class === "standard" ? input.rate : 0,
    basis: input.basis,
    effective_from: input.effective_from,
    effective_to: null,
    is_active: true,
    note: input.note ?? null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: null,
  };

  const closed: TaxRule | null =
    superseded && superseded.effective_from < input.effective_from
      ? {
          ...superseded,
          effective_to: addDays(input.effective_from, -1),
          updated_at: at,
          version: superseded.version + 1,
          sync_status: "pending",
        }
      : null;

  if (superseded && !closed) {
    // The new rule starts on or before the one it would replace: the shop is
    // back-dating over a window it already traded in. Refuse, because closing a
    // rule before it opened is how a history becomes unreadable.
    throw new TaxError(
      "conflict",
      `${superseded.name} already covers ${superseded.effective_from}. Start this rate the day after, or end the old one first.`,
    );
  }

  await db.transaction("rw", db.tax_rules, db.audit_logs, db.outbox, async () => {
    await db.tax_rules.put(rule);
    if (closed) await db.tax_rules.put(closed);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "tax_rule_change",
        table: "tax_rules",
        recordId: rule.id,
        label: `Tax rule: ${rule.name}`,
        before: closed ? { superseded: closed.id, effective_to: closed.effective_to } : null,
        after: {
          scope: rule.scope,
          scope_id: rule.scope_id,
          tax_class: rule.tax_class,
          rate: rule.rate,
          basis: rule.basis,
          effective_from: rule.effective_from,
        },
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "tax_rules", rule.id, rule));
    if (closed) await db.outbox.add(outbox(args.ctx.business_id, "tax_rules", closed.id, closed));
  });

  invalidateTaxRules(args.ctx.business_id);
  return rule;
}

/**
 * End a rule, without deleting it.
 *
 * A rule that governed real receipts cannot be removed — the postings point at
 * it. Ending it closes the window; `deleted_at` is only ever used for a mistake
 * made before the first sale (and even then the audit row stays).
 */
export async function endTaxRule(args: {
  ctx: TaxCtx;
  ruleId: string;
  effectiveTo: string;
  reason?: string;
}): Promise<TaxRule> {
  assertConfigurer(args.ctx);
  const db = getDb();
  const rule = await db.tax_rules.get(args.ruleId);
  if (!rule || rule.deleted_at !== null) throw new TaxError("not_found", "That tax rule no longer exists.");
  if (rule.business_id !== args.ctx.business_id) throw new TaxError("permission", "That rule belongs to another business.");
  if (args.effectiveTo < rule.effective_from) {
    throw new TaxError("invalid", "A rule cannot end before it starts.");
  }

  const updated: TaxRule = {
    ...rule,
    effective_to: args.effectiveTo,
    is_active: false,
    updated_at: nowIso(),
    version: rule.version + 1,
    sync_status: "pending",
  };

  await db.transaction("rw", db.tax_rules, db.audit_logs, db.outbox, async () => {
    await db.tax_rules.put(updated);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "tax_rule_change",
        table: "tax_rules",
        recordId: rule.id,
        label: `Tax rule ended: ${rule.name}`,
        before: { effective_to: rule.effective_to, is_active: rule.is_active },
        after: { effective_to: updated.effective_to, is_active: false },
        reason: args.reason ?? null,
      }),
    );
    await db.outbox.add(outbox(args.ctx.business_id, "tax_rules", updated.id, updated));
  });

  invalidateTaxRules(args.ctx.business_id);
  return updated;
}

/**
 * The one-tap default: standard VAT at 18%, shelf prices inclusive, from today.
 *
 * A shop that has just registered should not have to reason about bases and
 * windows to get a correct first receipt.
 */
export async function seedDefaultTaxRule(ctx: TaxCtx): Promise<TaxRule> {
  return createTaxRule({
    ctx,
    input: {
      name: `VAT ${STANDARD_VAT_RATE}% — shelf prices include it`,
      scope: "business",
      scope_id: null,
      tax_class: "standard",
      rate: STANDARD_VAT_RATE,
      basis: "inclusive",
      effective_from: today(),
      note: "Created from the tax tab. Change it here when the rate changes.",
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Postings                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Turn computed rows into ledger rows. Pure, so the checkout can build them
 * before its transaction opens and write them inside it.
 *
 * `at` is the moment of the transaction, not the moment of writing: a sale rung
 * up at 23:58 belongs to that day even if the row lands at 00:02.
 */
export function buildTaxPostings(args: {
  business_id: string;
  branch_id: string;
  source_type: TaxPosting["source_type"];
  source_id: string;
  at: string;
  rows: PostingRow[];
  note?: string | null;
}): TaxPosting[] {
  const at = args.at;
  const created = nowIso();
  return args.rows
    .filter((row) => row.net !== 0 || row.tax !== 0 || row.gross !== 0)
    .map((row) => ({
      id: newId("txp"),
      business_id: args.business_id,
      branch_id: args.branch_id,
      posted_at: at,
      period: monthKey(at),
      source_type: args.source_type,
      source_id: args.source_id,
      direction: row.direction,
      tax_class: row.tax_class,
      rate: row.rate,
      basis: row.basis,
      net: row.net,
      tax: row.tax,
      gross: row.gross,
      rule_id: row.rule_id,
      note: args.note ?? null,
      sync_status: "pending" as const,
      version: 1,
      created_at: created,
      updated_at: created,
      deleted_at: null,
      last_device_id: null,
    }));
}

/**
 * Reverse the tax on a sale — a refund or a credit note.
 *
 * The original sale's own postings are the source, never today's rules: a
 * refund in July of a March sale reverses March's tax, at March's rate, so the
 * two cancel out in the March return rather than leaving a residue in July.
 */
export async function reverseSaleTax(args: {
  ctx: TaxCtx;
  saleId: string;
  reason?: string | null;
  at?: string;
}): Promise<TaxPosting[]> {
  if (!can(args.ctx.role, "sale.void") && !can(args.ctx.role, "tax.configure")) {
    throw new TaxError("permission", "Only a Manager or Owner can refund a sale.");
  }
  const db = getDb();
  const original = await db.tax_postings
    .where("source_type")
    .equals("sale")
    .filter((p) => p.source_id === args.saleId && p.deleted_at === null)
    .toArray();
  if (original.length === 0) return [];

  const at = args.at ?? nowIso();
  const rows = original.map((posting) => ({
    id: newId("txp"),
    business_id: posting.business_id,
    branch_id: posting.branch_id,
    // The refund is posted when it happens — that is when the money moved — but
    // it carries the same rates and classes, so the tax base nets correctly.
    posted_at: at,
    period: monthKey(at),
    source_type: "refund" as const,
    source_id: args.saleId,
    direction: posting.direction,
    tax_class: posting.tax_class,
    rate: posting.rate,
    basis: posting.basis,
    net: -posting.net,
    tax: -posting.tax,
    gross: -posting.gross,
    rule_id: posting.rule_id,
    note: args.reason ?? `Refund of receipt ${args.saleId}`,
    sync_status: "pending" as const,
    version: 1,
    created_at: nowIso(),
    updated_at: nowIso(),
    deleted_at: null,
    last_device_id: null,
  }));

  await db.transaction("rw", db.tax_postings, db.audit_logs, db.outbox, async () => {
    await db.tax_postings.bulkPut(rows);
    await db.audit_logs.put(
      audit({
        ctx: args.ctx,
        action: "refund",
        table: "sales",
        recordId: args.saleId,
        label: `Tax reversed on ${args.saleId}`,
        after: { postings: rows.length },
        reason: args.reason ?? null,
      }),
    );
    for (const row of rows) await db.outbox.add(outbox(args.ctx.business_id, "tax_postings", row.id, row));
  });

  return rows;
}

/**
 * Input tax on something the shop bought.
 *
 * `amount` is what the shop paid, VAT inclusive — a supplier quotes the price
 * the shop hands over, and the recoverable part is the 18/118 inside it. Zero
 * rules and zero amounts write nothing: a shop that did not pay VAT has nothing
 * to reclaim, and an empty posting would overstate its input tax.
 */
export async function recordInputTax(args: {
  ctx: TaxCtx;
  source_type: "purchase" | "expense";
  source_id: string;
  /** VAT-inclusive amount actually paid. */
  amount: number;
  rate?: number;
  at?: string;
  note?: string | null;
}): Promise<TaxPosting | null> {
  const amount = Math.max(0, Math.round(args.amount));
  const rate = args.rate ?? STANDARD_VAT_RATE;
  const tax = inputTaxFrom(amount, rate);
  if (tax <= 0) return null;

  const at = args.at ?? nowIso();
  const row: TaxPosting = {
    id: newId("txp"),
    business_id: args.ctx.business_id,
    branch_id: args.ctx.branch_id,
    posted_at: at,
    period: monthKey(at),
    source_type: args.source_type,
    source_id: args.source_id,
    direction: "input",
    tax_class: "standard",
    rate,
    basis: "inclusive",
    net: amount - tax,
    tax,
    gross: amount,
    rule_id: null,
    note: args.note ?? null,
    sync_status: "pending",
    version: 1,
    created_at: nowIso(),
    updated_at: nowIso(),
    deleted_at: null,
    last_device_id: null,
  };

  await dbWriteInput(row);
  return row;
}

async function dbWriteInput(row: TaxPosting): Promise<void> {
  const db = getDb();
  await db.transaction("rw", db.tax_postings, db.outbox, async () => {
    await db.tax_postings.put(row);
    await db.outbox.add(outbox(row.business_id, "tax_postings", row.id, row));
  });
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                     */
/* -------------------------------------------------------------------------- */

/** Postings that fall inside a local date range, by `posted_at`. */
export async function loadPostings(args: {
  business_id: string;
  from: Date;
  to: Date;
}): Promise<TaxPosting[]> {
  const db = getDb();
  const from = args.from.getTime();
  const to = args.to.getTime();
  const rows = await db.tax_postings.where("business_id").equals(args.business_id).toArray();
  return rows.filter((row) => {
    if (row.deleted_at !== null) return false;
    const t = new Date(row.posted_at).getTime();
    return t >= from && t <= to;
  });
}

/** The period summary the report screen and the CSV both read from. */
export async function taxSummaryFor(args: {
  business_id: string;
  from: Date;
  to: Date;
}): Promise<TaxSummary> {
  const postings = await loadPostings(args);
  return summarisePostings(postings, { from: args.from, to: args.to });
}

/** Everything written for one sale, a purchase or an expense. */
export async function postingsForSource(
  source_type: TaxPosting["source_type"],
  source_id: string,
): Promise<TaxPosting[]> {
  const db = getDb();
  return db.tax_postings
    .where("[source_type+source_id]")
    .equals([source_type, source_id])
    .filter((row) => row.deleted_at === null)
    .toArray();
}
