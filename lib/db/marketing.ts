"use client";

/**
 * The marketing module's write path.
 *
 * Everything that leaves a trace a customer can hold — a printed code, a sent
 * SMS, a published price — is written here, and nowhere else:
 *
 *   · **publishing** copies the live catalogue into `public_menus`, so a phone
 *     with no IndexedDB and no session still reads one row and sees today's
 *     prices. Publishing is also how a price change reaches a customer: the
 *     till calls `publishMenu` after a price edit when `auto_publish` is on.
 *   · **claiming** is the only place a `Customer` is created from a QR scan and
 *     the only place a welcome code is minted. One phone, one code, ever —
 *     enforced by the normalised `+256` key, not by the browser tab.
 *   · **redeeming** is the till's half, and it does not trust the screen: the
 *     status, the clock and the business are re-checked inside the transaction,
 *     so a code cannot be spent twice by two phones at once.
 *   · **sending** walks an audience, spends the wallet, and writes one
 *     `SmsMessage` per handset so a failure is a row, not a number in a report.
 *
 * The module is plan- and role-gated on read (`marketingAccess`), but every write
 * re-checks the role here: a hidden button is a courtesy, not a control.
 */

import { getDb } from "./index";
import { newId } from "@/lib/utils";
import { can } from "@/lib/rbac";
import { assertCanWrite } from "@/lib/platform/state";
import { normalizePhone } from "@/lib/format";
import { marketingAccess, marketingSettingsOf, planAllowsMarketing, type MarketingAccess } from "@/lib/marketing/gate";
import { normaliseLead, tagsFor, toE164, type LeadDraft } from "@/lib/marketing/lead";
import {
  effectiveStatus,
  formatRewardCode,
  generateRewardCode,
  normaliseRewardCode,
  rewardExpiry,
  rewardUsability,
} from "@/lib/marketing/rewards";
import {
  audienceMembers,
  campaignCost,
  inQuietHours,
  renderTemplate,
  withStopInstruction,
} from "@/lib/marketing/sms";
import { buildMenuPayload } from "@/lib/marketing/menu";
import { nextStationCode, RESERVED_CODES } from "@/lib/marketing/stations";
import { cleanSenderId, smsProviderFor } from "@/lib/marketing/sms-provider";
import type { UserRole } from "@/lib/domain";
import type {
  AuditLog,
  Business,
  Customer,
  MarketingSettings,
  OutboxOp,
  PublicMenu,
  QrStation,
  QrStationKind,
  RewardRedemption,
  SmsAudience,
  SmsCampaign,
  SmsMessage,
} from "@/types/domain";

export type MarketingCtx = {
  business_id: string;
  branch_id: string | null;
  staff: { id: string; full_name: string };
  role: UserRole;
};

export type MarketingErrorCode =
  | "permission"
  | "plan"
  | "off"
  | "invalid"
  | "duplicate"
  | "credits"
  | "quiet"
  | "audience"
  | "missing";

export class MarketingError extends Error {
  constructor(
    public code: MarketingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "MarketingError";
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
  business_id: string;
  branch_id: string | null;
  actor: { id: string; full_name: string };
  role: UserRole;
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
    actor_role: args.role,
    action: args.action,
    table_name: args.table_name,
    record_id: args.record_id,
    entity_label: args.label,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: null,
    device_id: null,
    ip: null,
    created_at: nowIso(),
    synced_at: null,
    sync_status: "pending",
  } as AuditLog;
}

/** Owner and manager only — the same rule the nav uses, checked again on write. */
function assertMarketing(ctx: MarketingCtx) {
  if (ctx.role !== "owner" && ctx.role !== "manager") {
    throw new MarketingError("permission", "Only an owner or manager can run marketing.");
  }
  assertCanWrite("settings");
}

/** The gate as the *screen* sees it — plan, role and the switch, in one call. */
export async function marketingAccessFor(
  business: Business | null | undefined,
  role: UserRole | null | undefined,
): Promise<MarketingAccess> {
  if (!business) return { allowed: false, reason: "role" };
  const access = marketingAccess({ business, role });
  if (!access.allowed) return access;
  // `marketing.manage` is the permission the nav and the route gate both read;
  // a manager with it revoked by the owner falls back to the plan message.
  if (role && !can(role, "marketing.manage")) return { allowed: false, reason: "role" };
  return access;
}

/* ---------------------------------------------------------------- settings */

export async function saveMarketingSettings(
  ctx: MarketingCtx,
  patch: Partial<MarketingSettings>,
): Promise<MarketingSettings> {
  assertMarketing(ctx);
  const db = getDb();
  const business = await db.businesses.get(ctx.business_id);
  if (!business) throw new MarketingError("missing", "Business not found.");

  const current = marketingSettingsOf(business);
  const next: MarketingSettings = {
    ...business.settings?.marketing,
    ...patch,
    // Normalise the two fields that go on a handset or a printed card.
    slug: patch.slug !== undefined ? nextSlug(patch.slug, current.slug) : current.slug,
    sms_sender_id: patch.sms_sender_id !== undefined ? cleanSenderId(patch.sms_sender_id) : current.sms_sender_id,
  };

  const updated: Business = {
    ...business,
    settings: { ...business.settings, marketing: next },
    updated_at: nowIso(),
  };

  await db.transaction("rw", db.businesses, db.outbox, db.audit_logs, async () => {
    await db.businesses.put(updated);
    await db.outbox.put(outboxRow(ctx.business_id, "businesses", business.id, { settings: updated.settings }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "update",
        table_name: "businesses",
        record_id: business.id,
        label: business.name,
        before: { marketing: business.settings?.marketing ?? null },
        after: { marketing: next },
      }),
    );
  });

  return next;
}

/** A slug must be usable in a URL and unique enough to be guessed at random. */
function nextSlug(input: string, fallback: string): string {
  const raw = String(input ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return raw || fallback;
}

/** How many credits are left, straight from the business row. */
export async function creditBalanceOf(business_id: string): Promise<number> {
  const business = await getDb().businesses.get(business_id);
  return marketingSettingsOf(business).sms_credits_balance;
}

/**
 * Add credits — the placeholder behind the MoMo top-up.
 *
 * A real build posts to the aggregator and reconciles a callback; this one
 * records the purchase against the wallet and the ledger trail immediately, so
 * the campaign builder's "est. credits vs balance" arithmetic is exercised
 * end-to-end in the demo.
 */
export async function topUpCredits(ctx: MarketingCtx, credits: number, reference: string): Promise<number> {
  assertMarketing(ctx);
  const amount = Math.round(credits);
  if (!Number.isFinite(amount) || amount <= 0) throw new MarketingError("invalid", "Enter how many credits to buy.");
  const db = getDb();
  const business = await db.businesses.get(ctx.business_id);
  if (!business) throw new MarketingError("missing", "Business not found.");
  const settings = marketingSettingsOf(business);
  const next: MarketingSettings = { ...business.settings?.marketing, sms_credits_balance: settings.sms_credits_balance + amount };
  const updated: Business = { ...business, settings: { ...business.settings, marketing: next }, updated_at: nowIso() };
  await db.transaction("rw", db.businesses, db.outbox, db.audit_logs, async () => {
    await db.businesses.put(updated);
    await db.outbox.put(outboxRow(ctx.business_id, "businesses", business.id, { settings: updated.settings }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "update",
        table_name: "businesses",
        record_id: business.id,
        label: `SMS top-up ${amount}`,
        before: { balance: settings.sms_credits_balance },
        after: { balance: settings.sms_credits_balance + amount, reference },
      }),
    );
  });
  return settings.sms_credits_balance + amount;
}

/* ------------------------------------------------------------------ menu */

/**
 * Publish what is true now.
 *
 * One row per business (the `public_menus` store is keyed by a stable id derived
 * from the business, so republishing overwrites rather than accumulates). The
 * payload is built from the catalogue and the shelf, not from a form, so the
 * menu can never advertise something the shop does not have.
 */
export async function publishMenu(ctx: MarketingCtx, opts: { silent?: boolean } = {}): Promise<PublicMenu> {
  if (!opts.silent) assertMarketing(ctx);
  const db = getDb();
  const business = await db.businesses.get(ctx.business_id);
  if (!business) throw new MarketingError("missing", "Business not found.");

  const branch = ctx.branch_id ? ((await db.branches.get(ctx.branch_id)) ?? null) : null;
  const [products, levels, categories, stations] = await Promise.all([
    db.products.where("business_id").equals(ctx.business_id).toArray(),
    db.stock_levels.where("business_id").equals(ctx.business_id).toArray(),
    db.categories.where("business_id").equals(ctx.business_id).toArray(),
    db.qr_stations.where("business_id").equals(ctx.business_id).toArray(),
  ]);

  const payload = buildMenuPayload({
    business,
    branch,
    products,
    levels,
    categories,
    stations: stations.filter((row) => row.deleted_at === null),
  });

  const existing = await db.public_menus.where("business_id").equals(ctx.business_id).first();
  const row: PublicMenu = {
    id: existing?.id ?? `menu_${ctx.business_id}`,
    business_id: ctx.business_id,
    slug: payload.slug,
    payload,
    published_at: payload.published_at,
    published_by: ctx.staff.id,
    item_count: payload.items.length,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? nowIso(),
    updated_at: nowIso(),
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", db.public_menus, db.outbox, db.audit_logs, async () => {
    await db.public_menus.put(row);
    await db.outbox.put(outboxRow(ctx.business_id, "public_menus", row.id, { slug: row.slug, published_at: row.published_at }));
    if (!opts.silent) {
      await db.audit_logs.put(
        auditRow({
          business_id: ctx.business_id,
          branch_id: ctx.branch_id,
          actor: ctx.staff,
          role: ctx.role,
          action: "menu_published",
          table_name: "public_menus",
          record_id: row.id,
          label: `${payload.business_name} menu (${payload.items.length} items)`,
          after: { items: payload.items.length, slug: payload.slug },
        }),
      );
    }
  });

  return row;
}

/**
 * Called by the catalogue when a price, a name or a shelf moves.
 *
 * Deliberately silent and deliberately forgiving: if the module is off, or the
 * plan does not include it, publishing is a no-op. A price change must never fail
 * because a marketing add-on is missing.
 */
export async function republishIfAuto(
  ctx: Pick<MarketingCtx, "business_id" | "branch_id" | "staff" | "role">,
): Promise<boolean> {
  try {
    const business = await getDb().businesses.get(ctx.business_id);
    const access = await marketingAccessFor(business, ctx.role);
    if (!access.allowed) return false;
    if (!marketingSettingsOf(business).auto_publish) return false;
    const existing = await getDb().public_menus.where("business_id").equals(ctx.business_id).first();
    // A shop that has never published has no public page to keep in step.
    if (!existing) return false;
    await publishMenu(ctx, { silent: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Is this product on the public menu?
 *
 * The switch lives beside the menu settings rather than in the product sheet,
 * because "what the customer sees" is one decision about a whole list, not a
 * detail of one product's cost price. Absent reads as visible — see `Product`.
 */
export async function setMenuVisibility(ctx: MarketingCtx, product_id: string, visible: boolean): Promise<void> {
  assertMarketing(ctx);
  const db = getDb();
  const product = await db.products.get(product_id);
  if (!product || product.business_id !== ctx.business_id) throw new MarketingError("missing", "Product not found.");
  await db.transaction("rw", db.products, db.outbox, async () => {
    await db.products.put({ ...product, show_on_qr_menu: visible, updated_at: nowIso(), sync_status: "pending" });
    await db.outbox.put(outboxRow(ctx.business_id, "products", product.id, { show_on_qr_menu: visible }));
  });
  // The published page is a snapshot, so hiding a line has to rewrite it — this
  // is an explicit decision by the owner, so it does not wait for `auto_publish`.
  const existing = await db.public_menus.where("business_id").equals(ctx.business_id).first();
  if (existing) await publishMenu(ctx, { silent: true }).catch(() => undefined);
}

/* --------------------------------------------------------------- stations */

export async function createStation(
  ctx: MarketingCtx,
  input: { name: string; kind: QrStationKind },
): Promise<QrStation> {
  assertMarketing(ctx);
  const db = getDb();
  const branch_id = ctx.branch_id ?? (await db.branches.where("business_id").equals(ctx.business_id).first())?.id;
  if (!branch_id) throw new MarketingError("missing", "Create a branch first.");
  const name = input.name.replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > 40) throw new MarketingError("invalid", "Give the station a short name.");

  const rows = await db.qr_stations.where("business_id").equals(ctx.business_id).toArray();
  const code = nextStationCode(name, [...rows.map((row) => ({ code: row.code })), ...RESERVED_CODES.map((code) => ({ code }))]);

  const station: QrStation = {
    id: newId("qr"),
    business_id: ctx.business_id,
    branch_id,
    name,
    kind: input.kind,
    code,
    is_active: true,
    scan_count: 0,
    sync_status: "pending",
    version: 1,
    created_at: nowIso(),
    updated_at: nowIso(),
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", db.qr_stations, db.outbox, db.audit_logs, async () => {
    await db.qr_stations.put(station);
    await db.outbox.put(outboxRow(ctx.business_id, "qr_stations", station.id, { code, name }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "insert",
        table_name: "qr_stations",
        record_id: station.id,
        label: `${name} (${code})`,
      }),
    );
  });
  return station;
}

export async function setStationActive(ctx: MarketingCtx, station_id: string, active: boolean): Promise<void> {
  assertMarketing(ctx);
  const db = getDb();
  const row = await db.qr_stations.get(station_id);
  if (!row || row.business_id !== ctx.business_id) throw new MarketingError("missing", "Station not found.");
  await db.transaction("rw", db.qr_stations, db.outbox, db.audit_logs, async () => {
    await db.qr_stations.put({ ...row, is_active: active, updated_at: nowIso(), sync_status: "pending" });
    await db.outbox.put(outboxRow(ctx.business_id, "qr_stations", row.id, { is_active: active }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id: row.branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "update",
        table_name: "qr_stations",
        record_id: row.id,
        label: `${row.name} ${active ? "enabled" : "paused"}`,
      }),
    );
  });
}

/**
 * Count a scan. Called by the public page — **no auth, no role**, because the
 * person holding the phone is a customer. It only ever increments its own row's
 * counter and never returns customer data.
 */
export async function recordScan(business_id: string, code: string | null): Promise<void> {
  if (!code) return;
  const db = getDb();
  const rows = await db.qr_stations.where("business_id").equals(business_id).toArray();
  const row = rows.find((item) => item.code === code);
  if (!row) return;
  await db.qr_stations.put({ ...row, scan_count: row.scan_count + 1, updated_at: nowIso() });
}

/* ---------------------------------------------------------------- rewards */

/** The public page's context: a business and a branch, no staff member. */
export type PublicCtx = { business_id: string; branch_id: string | null };

/**
 * May a *customer* claim here?
 *
 * The role gate is deliberately absent: the person holding the phone is not staff
 * and holds no permission. What still applies is the shop's side of the bargain —
 * the plan that pays for the module and the switch that reveals it.
 */
export function publicClaimOpen(business: Business | null | undefined): boolean {
  if (!business) return false;
  if (business.plan_status === "cancelled") return false;
  return planAllowsMarketing(business.plan) && marketingSettingsOf(business).enabled;
}

export type ClaimResult =
  | { ok: true; customer: Customer; reward: RewardRedemption; returning: boolean; sms: "sent" | "failed" | "skipped" }
  | { ok: false; problem: "name" | "phone" | "email" | "dob" | "duplicate" | "permission" | "plan" | "off" | "missing" };

/**
 * Claim the welcome reward.
 *
 * The dedupe is by `+256` phone, and it is the **customer row** that decides, not
 * a cookie: a returning visitor sees their existing code if it is unspent, and a
 * fresh "already claimed" card if it is not. Never a second code, never a second
 * welcome.
 */
export async function claimWelcomeReward(
  ctx: PublicCtx,
  input: { draft: LeadDraft; stationCode?: string | null },
): Promise<ClaimResult> {
  const db = getDb();
  const business = await db.businesses.get(ctx.business_id);
  if (!business) return { ok: false, problem: "missing" };
  if (!publicClaimOpen(business)) {
    return { ok: false, problem: marketingSettingsOf(business).enabled ? "plan" : "off" };
  }

  const normalised = normaliseLead(input.draft);
  if (!normalised.ok) return { ok: false, problem: normalised.problem };
  const lead = normalised.lead;
  const settings = marketingSettingsOf(business);
  const now = new Date();
  const phone = lead.phoneNormalized; // "+256…" — the same key `customers.phone` holds

  const existing = await db.customers.where("business_id").equals(ctx.business_id).toArray();
  const match = existing.find((row) => row.deleted_at === null && row.phone === phone);

  let customer: Customer;
  let returning = false;

  if (match) {
    returning = true;
    customer = {
      ...match,
      // A returning lead may fill in a gap, never overwrite a name they chose.
      email: match.email ?? lead.email,
      dob_month_day: match.dob_month_day ?? lead.dobMonthDay,
      source: match.source ?? "QR_SCAN",
      sms_opt_in: match.sms_opt_in || lead.optIn,
      visit_count: match.visit_count ?? 1,
      tags: tagsFor({ visits: match.visit_count ?? 1, source: match.source ?? "QR_SCAN", creditBalance: match.credit_limit }),
      updated_at: nowIso(),
      sync_status: "pending",
    };
  } else {
    customer = {
      id: newId("cus"),
      business_id: ctx.business_id,
      name: lead.fullName,
      phone,
      email: lead.email,
      dob_month_day: lead.dobMonthDay,
      source: "QR_SCAN",
      sms_opt_in: lead.optIn,
      opt_out_at: null,
      visit_count: 1,
      total_spent: 0,
      tags: tagsFor({ visits: 1, source: "QR_SCAN" }),
      location: null,
      credit_limit: 0,
      trust_score: 50,
      notes: null,
      last_activity_at: nowIso(),
      sync_status: "pending",
      version: 1,
      created_at: nowIso(),
      updated_at: nowIso(),
      deleted_at: null,
      last_device_id: null,
    };
  }

  // One welcome reward per phone, and a spent or dead code is not a reason to
  // issue another — the customer is told when it was issued, not given a new one.
  const theirs = await db.reward_redemptions.where("customer_id").equals(customer.id).toArray();
  const live = theirs.find((row) => effectiveStatus(row, now) === "ACTIVE");
  if (live) return { ok: true, customer, reward: live, returning: true, sms: "skipped" };
  if (theirs.length > 0) return { ok: false, problem: "duplicate" };

  const issued_at = now.toISOString();
  const reward: RewardRedemption = {
    id: newId("rwd"),
    business_id: ctx.business_id,
    branch_id: ctx.branch_id ?? "",
    customer_id: customer.id,
    customer_name: customer.name,
    code: await uniqueCode(ctx.business_id),
    reward_label: settings.reward_label,
    status: "ACTIVE",
    issued_at,
    expires_at: rewardExpiry(issued_at, settings.reward_expiry_days),
    redeemed_at: null,
    redeemed_by: null,
    redeemed_by_name: null,
    shift_id: null,
    station_code: input.stationCode ?? null,
    sync_status: "pending",
    version: 1,
    created_at: issued_at,
    updated_at: issued_at,
    deleted_at: null,
    last_device_id: null,
  };

  // No `audit_logs` row: the person claiming is a customer, not a member of
  // staff, and the audit trail is a record of what people with authority did.
  // The claim is fully recorded by the two rows written here — the customer and
  // the reward with its issue time, station and expiry.
  await db.transaction("rw", db.customers, db.reward_redemptions, db.sms_messages, db.outbox, async () => {
    await db.customers.put(customer);
    await db.reward_redemptions.put(reward);
    await db.outbox.put(outboxRow(ctx.business_id, "customers", customer.id, { phone, name: customer.name }));
    await db.outbox.put(outboxRow(ctx.business_id, "reward_redemptions", reward.id, { code: reward.code, expires_at: reward.expires_at }));
  });

  // The confirmation text is transactional, so quiet hours do not hold it back.
  let sms: "sent" | "failed" | "skipped" = "skipped";
  if (customer.sms_opt_in) {
    sms = await sendWelcomeSms(customer, reward, business, settings.sms_sender_id);
  }
  return { ok: true, customer, reward, returning, sms };
}

/** Mint a code that no other reward in this business already holds. */
async function uniqueCode(business_id: string): Promise<string> {
  const db = getDb();
  const rows = await db.reward_redemptions.where("business_id").equals(business_id).toArray();
  const used = new Set(rows.map((row) => row.code));
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const code = generateRewardCode();
    if (!used.has(code)) return code;
  }
  throw new MarketingError("invalid", "Could not mint a unique code — try again.");
}

/** The welcome text, written to `sms_messages` whether it left or not. */
async function sendWelcomeSms(
  customer: Customer,
  reward: RewardRedemption,
  business: Business,
  senderId: string,
): Promise<"sent" | "failed"> {
  const body = withStopInstruction(
    `Hi ${customer.name.split(/\s+/)[0]}, welcome to ${business.name}! Show code ${formatRewardCode(reward.code)} for ${reward.reward_label}. Expires ${new Date(reward.expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}.`,
  );
  const db = getDb();
  const provider = smsProviderFor("demo");
  const result = await provider.send({ to: customer.phone, body, senderId });
  const message: SmsMessage = {
    id: newId("sms"),
    business_id: customer.business_id,
    campaign_id: null,
    customer_id: customer.id,
    phone: customer.phone,
    body,
    status: result.ok ? "SENT" : "FAILED",
    provider: provider.name,
    provider_ref: result.ok ? result.providerRef : null,
    error: result.ok ? null : result.error,
    sent_at: result.ok ? nowIso() : null,
    sync_status: "pending",
    version: 1,
    created_at: nowIso(),
    updated_at: nowIso(),
    deleted_at: null,
    last_device_id: null,
  };
  await db.sms_messages.put(message);
  return result.ok ? "sent" : "failed";
}

/**
 * Spend a code at the till.
 *
 * Called from the POS screen with the active shift's id. It re-reads the row
 * inside a transaction so two tills cannot both win, and it refuses a code that
 * belongs to another shop.
 */
export async function redeemReward(
  ctx: MarketingCtx & { shift_id: string | null },
  rawCode: string,
): Promise<RewardRedemption> {
  const code = normaliseRewardCode(rawCode);
  if (!code) throw new MarketingError("invalid", "That is not a reward code.");
  const db = getDb();

  return db.transaction("rw", db.reward_redemptions, db.customers, db.outbox, db.audit_logs, async () => {
    const rows = await db.reward_redemptions.where("business_id").equals(ctx.business_id).toArray();
    const row = rows.find((item) => item.code === code);
    if (!row) throw new MarketingError("missing", "No such code in this shop.");
    const usable = rewardUsability(row, { businessId: ctx.business_id });
    if (!usable.ok) {
      throw new MarketingError(
        usable.reason === "used" ? "duplicate" : "invalid",
        usable.reason === "used" ? "That code has already been used." : "That code has expired.",
      );
    }

    const redeemed: RewardRedemption = {
      ...row,
      status: "REDEEMED",
      redeemed_at: nowIso(),
      redeemed_by: ctx.staff.id,
      redeemed_by_name: ctx.staff.full_name,
      shift_id: ctx.shift_id ?? row.shift_id,
      updated_at: nowIso(),
      sync_status: "pending",
      version: row.version + 1,
    };
    await db.reward_redemptions.put(redeemed);

    const customer = await db.customers.get(row.customer_id);
    if (customer) {
      const visits = (customer.visit_count ?? 1) + 1;
      await db.customers.put({
        ...customer,
        visit_count: visits,
        last_activity_at: nowIso(),
        tags: tagsFor({ visits, source: customer.source ?? null, creditBalance: customer.credit_limit }),
        updated_at: nowIso(),
        sync_status: "pending",
      });
    }

    await db.outbox.put(outboxRow(ctx.business_id, "reward_redemptions", row.id, { status: "REDEEMED" }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "reward_redeemed",
        table_name: "reward_redemptions",
        record_id: row.id,
        label: `${formatRewardCode(row.code)} · ${row.customer_name}`,
        before: { status: row.status },
        after: { status: "REDEEMED", shift_id: redeemed.shift_id, redeemed_by: ctx.staff.id },
      }),
    );
    return redeemed;
  });
}

/** The sweep: mark codes whose window has closed. Safe to run any time. */
export async function expireStaleRewards(business_id: string): Promise<number> {
  const db = getDb();
  const now = new Date();
  const rows = await db.reward_redemptions.where("business_id").equals(business_id).toArray();
  const stale = rows.filter((row) => effectiveStatus(row, now) === "EXPIRED" && row.status !== "EXPIRED");
  if (!stale.length) return 0;
  await db.reward_redemptions.bulkPut(
    stale.map((row) => ({ ...row, status: "EXPIRED" as const, updated_at: nowIso(), sync_status: "pending" as const })),
  );
  return stale.length;
}

/* --------------------------------------------------------------- campaigns */

export type CampaignPreview = {
  recipients: number;
  segments: number;
  credits: number;
  balance: number;
  /** False when the wallet cannot pay for it. */
  affordable: boolean;
  quiet: boolean;
  body: string;
};

/**
 * What a campaign *would* do — the same arithmetic the send uses.
 *
 * Deliberately pure enough to be called on every keystroke: it reads the
 * customer list once and never writes.
 */
export async function previewCampaign(args: {
  business_id: string;
  audience: SmsAudience;
  body: string;
  now?: Date;
}): Promise<CampaignPreview> {
  const db = getDb();
  const business = await db.businesses.get(args.business_id);
  const settings = marketingSettingsOf(business);
  const customers = await db.customers.where("business_id").equals(args.business_id).toArray();
  const now = args.now ?? new Date();
  const members = audienceMembers(
    customers.filter((row) => row.deleted_at === null),
    args.audience,
    now,
  );
  const { segments, credits } = campaignCost(members.length, args.body);
  return {
    recipients: members.length,
    segments,
    credits,
    balance: settings.sms_credits_balance,
    affordable: credits <= settings.sms_credits_balance,
    quiet: inQuietHours(now, settings.quiet_hours),
    body: args.body,
  };
}

export async function saveCampaign(
  ctx: MarketingCtx,
  input: {
    id?: string;
    name: string;
    body: string;
    audience: SmsAudience;
    template: string;
    scheduled_at?: string | null;
  },
): Promise<SmsCampaign> {
  assertMarketing(ctx);
  const db = getDb();
  const name = input.name.trim();
  if (name.length < 3) throw new MarketingError("invalid", "Give the campaign a name.");
  if (!input.body.trim()) throw new MarketingError("invalid", "Write the message first.");

  const existing = input.id ? await db.sms_campaigns.get(input.id) : undefined;
  const preview = await previewCampaign({ business_id: ctx.business_id, audience: input.audience, body: input.body });
  const row: SmsCampaign = {
    id: existing?.id ?? newId("cmp"),
    business_id: ctx.business_id,
    name,
    template: input.template,
    body: input.body,
    audience: input.audience,
    status: input.scheduled_at ? "SCHEDULED" : "DRAFT",
    scheduled_at: input.scheduled_at ?? null,
    sent_at: existing?.sent_at ?? null,
    recipients: preview.recipients,
    segments: preview.segments,
    credits: preview.credits,
    blocked_reason: null,
    created_by: ctx.staff.id,
    created_by_name: ctx.staff.full_name,
    sync_status: "pending",
    version: (existing?.version ?? 0) + 1,
    created_at: existing?.created_at ?? nowIso(),
    updated_at: nowIso(),
    deleted_at: null,
    last_device_id: null,
  };

  await db.transaction("rw", db.sms_campaigns, db.outbox, async () => {
    await db.sms_campaigns.put(row);
    await db.outbox.put(outboxRow(ctx.business_id, "sms_campaigns", row.id, { status: row.status }));
  });
  return row;
}

/**
 * Send a campaign.
 *
 * The guardrails are in this order — audience, quiet hours, wallet — because that
 * is the order in which a mistake is cheap to catch. A blocked send is still
 * written to the campaign row with its reason, so "why did nothing go out?" has
 * an answer on the screen.
 */
export async function sendCampaign(ctx: MarketingCtx, campaign_id: string, opts: { force?: boolean } = {}): Promise<SmsCampaign> {
  assertMarketing(ctx);
  const db = getDb();
  const campaign = await db.sms_campaigns.get(campaign_id);
  if (!campaign || campaign.business_id !== ctx.business_id) throw new MarketingError("missing", "Campaign not found.");
  if (campaign.status === "SENT") throw new MarketingError("duplicate", "That campaign has already been sent.");

  const business = await db.businesses.get(ctx.business_id);
  if (!business) throw new MarketingError("missing", "Business not found.");
  const settings = marketingSettingsOf(business);
  const now = new Date();

  const customers = (await db.customers.where("business_id").equals(ctx.business_id).toArray()).filter(
    (row) => row.deleted_at === null,
  );
  const members = audienceMembers(customers, campaign.audience, now);
  const body = withStopInstruction(campaign.body);
  const { segments, credits } = campaignCost(members.length, body);

  const block = async (reason: string, status: SmsCampaign["status"]): Promise<SmsCampaign> => {
    const blocked: SmsCampaign = {
      ...campaign,
      status,
      recipients: members.length,
      segments,
      credits,
      blocked_reason: reason,
      updated_at: nowIso(),
      sync_status: "pending",
      version: campaign.version + 1,
    };
    await db.sms_campaigns.put(blocked);
    await db.outbox.put(outboxRow(ctx.business_id, "sms_campaigns", blocked.id, { status }));
    return blocked;
  };

  if (members.length === 0) return block("Nobody in this audience is opted in.", "BLOCKED");
  if (inQuietHours(now, settings.quiet_hours) && !opts.force) {
    return block("Quiet hours — schedule it for the morning instead.", "SCHEDULED");
  }
  if (credits > settings.sms_credits_balance) {
    return block(`Needs ${credits} credits, wallet holds ${settings.sms_credits_balance}.`, "BLOCKED");
  }

  const provider = smsProviderFor("demo");
  const messages: SmsMessage[] = [];
  for (const customer of members) {
    const text = withStopInstruction(
      renderTemplate(body, {
        name: customer.name,
        business: business.name,
        offer: settings.reward_label,
        date: new Date(now.getTime() + 7 * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      }),
    );
    const result = await provider.send({ to: customer.phone, body: text, senderId: settings.sms_sender_id });
    messages.push({
      id: newId("sms"),
      business_id: ctx.business_id,
      campaign_id: campaign.id,
      customer_id: customer.id,
      phone: customer.phone,
      body: text,
      status: result.ok ? "SENT" : "FAILED",
      provider: provider.name,
      provider_ref: result.ok ? result.providerRef : null,
      error: result.ok ? null : result.error,
      sent_at: result.ok ? nowIso() : null,
      sync_status: "pending",
      version: 1,
      created_at: nowIso(),
      updated_at: nowIso(),
      deleted_at: null,
      last_device_id: null,
    });
  }

  const sent: SmsCampaign = {
    ...campaign,
    status: "SENT",
    body,
    sent_at: nowIso(),
    recipients: messages.length,
    segments,
    credits,
    blocked_reason: null,
    updated_at: nowIso(),
    sync_status: "pending",
    version: campaign.version + 1,
  };

  await db.transaction("rw", db.sms_messages, db.sms_campaigns, db.businesses, db.outbox, db.audit_logs, async () => {
    await db.sms_messages.bulkPut(messages);
    await db.sms_campaigns.put(sent);
    const next: Business = {
      ...business,
      settings: {
        ...business.settings,
        marketing: { ...business.settings?.marketing, sms_credits_balance: settings.sms_credits_balance - credits },
      },
      updated_at: nowIso(),
    };
    await db.businesses.put(next);
    await db.outbox.put(outboxRow(ctx.business_id, "sms_campaigns", sent.id, { status: "SENT" }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "campaign_sent",
        table_name: "sms_campaigns",
        record_id: sent.id,
        label: `${sent.name} → ${sent.recipients}`,
        after: { recipients: sent.recipients, credits, segments },
      }),
    );
  });
  return sent;
}

/* --------------------------------------------------------------- opt-outs */

/**
 * Honour a STOP.
 *
 * Manual (the owner taps "stop messaging") and inbound (the aggregator's webhook
 * posts the number) share this path, so the exclusion is one column and every
 * future audience reads it.
 */
export async function optOutCustomer(
  ctx: Pick<MarketingCtx, "business_id" | "branch_id" | "staff" | "role">,
  customer_id: string,
  reason: "stop" | "manual" = "manual",
): Promise<void> {
  const db = getDb();
  const customer = await db.customers.get(customer_id);
  if (!customer || customer.business_id !== ctx.business_id) throw new MarketingError("missing", "Customer not found.");
  await db.transaction("rw", db.customers, db.outbox, db.audit_logs, async () => {
    await db.customers.put({
      ...customer,
      sms_opt_in: false,
      opt_out_at: nowIso(),
      updated_at: nowIso(),
      sync_status: "pending",
    });
    await db.outbox.put(outboxRow(ctx.business_id, "customers", customer.id, { sms_opt_in: false }));
    await db.audit_logs.put(
      auditRow({
        business_id: ctx.business_id,
        branch_id: ctx.branch_id,
        actor: ctx.staff,
        role: ctx.role,
        action: "sms_opt_out",
        table_name: "customers",
        record_id: customer.id,
        label: `${customer.name} (${reason})`,
      }),
    );
  });
}

/** The webhook's entry point: a number said STOP, whoever's phone it was. */
export async function optOutByPhone(business_id: string, phone: string): Promise<boolean> {
  const db = getDb();
  const key = toE164(phone) || `+${normalizePhone(phone)}`;
  const rows = await db.customers.where("business_id").equals(business_id).toArray();
  const match = rows.find((row) => row.phone === key);
  if (!match) return false;
  await db.customers.put({ ...match, sms_opt_in: false, opt_out_at: nowIso(), updated_at: nowIso(), sync_status: "pending" });
  return true;
}

/** Re-opt a customer in, with their word on it (a counter conversation). */
export async function optInCustomer(ctx: MarketingCtx, customer_id: string): Promise<void> {
  assertMarketing(ctx);
  const db = getDb();
  const customer = await db.customers.get(customer_id);
  if (!customer || customer.business_id !== ctx.business_id) throw new MarketingError("missing", "Customer not found.");
  await db.customers.put({
    ...customer,
    sms_opt_in: true,
    opt_out_at: null,
    updated_at: nowIso(),
    sync_status: "pending",
  });
}
