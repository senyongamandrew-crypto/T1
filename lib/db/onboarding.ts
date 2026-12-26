"use client";

/**
 * Creating a tenant.
 *
 * A signup writes a whole small world in one Dexie transaction: the business,
 * its first branch, the owner's role row, the category's starter catalogue,
 * opening stock, an audit entry and the outbox operations that carry all of it
 * to Postgres. Either the shop exists completely or it does not exist at all —
 * there is no half-onboarded business that "sells" against a missing branch.
 *
 * Every row is stamped with the new business_id, so the shop is isolated from
 * the moment it is created: the same device can hold ten businesses and no
 * query in the app can read across them.
 */
import { getDb, getMeta, setMeta } from "./index";
import { SESSION_META_KEY, type DemoSession } from "./seed";
import { SEED_META_KEY } from "./seed";
import { newId } from "@/lib/utils";
import { PASSWORD_ALGO, hashPassword, passwordHint, passwordProblem } from "@/lib/auth/password";
import { hashPin, saltFor } from "@/lib/auth/pin";
import { cleanOperatorLabel, defaultOperatorLabel } from "@/lib/staff/titles";
import { basePerPackage, baseUnitOf } from "@/lib/inventory/units";
import { profileOf, type Presets, type StarterItem } from "@/lib/onboarding/categories";
import type { BusinessCategory, PlanCode } from "@/lib/domain";
import type { LocaleCode } from "@/locales/languages";
import { priceFor, TIER_SMS_CREDITS } from "@/lib/platform/access";
import type {
  AuditLog,
  Branch,
  Business,
  BusinessSubscription,
  Category,
  OutboxOp,
  Product,
  ProductSellingUnit,
  StockBatch,
  StockLevel,
  StockMovement,
  UserRoleRecord,
} from "@/types/domain";
import { migrateFeatureConfig } from "@/lib/features/config";
import type { FeatureKey } from "@/lib/features/registry";
import type { UserRole } from "@/lib/domain";

const nowIso = () => new Date().toISOString();

/** "kg" → "1 Kg": the label a shopkeeper reads on the starter catalogue. */
function baseUnitLabel(unit: string): string {
  if (unit === "kg") return "1 Kg";
  if (unit === "g") return "1 g";
  if (unit === "litre") return "1 Litre";
  if (unit === "ml") return "1 ml";
  return "Single Piece";
}

export type OnboardingProfile = {
  name: string;
  ownerName: string;
  category: BusinessCategory;
  district: string;
  phone: string;
  tin: string | null;
  logoEmoji: string;
  logoUrl: string | null;
};

export type OnboardingStaff = {
  fullName: string;
  phone: string;
  role: Exclude<UserRole, "owner">;
  /** A passkey (6+ characters), hashed with PBKDF2 at creation. */
  password?: string;
  /** A legacy four-digit PIN, for callers that predate passkeys. */
  pin?: string;
};

export type OnboardingInput = {
  profile: OnboardingProfile;
  branch: { name: string; code?: string };
  locale: LocaleCode;
  collection: { method: "mtn_momo" | "airtel_money"; number: string; merchantCode?: string | null } | null;
  presets: Presets;
  /**
   * The trade and switches chosen in the two-step feature picker. Omitted on a
   * caller that predates it, in which case the session seeds recommendations.
   */
  features?: { categoryId: string; enabledFeatures: FeatureKey[] };
  /** Which catalogue to start with. */
  stock: { mode: "catalog" | "manual" | "skip"; items?: StarterItem[] };
  staff: OnboardingStaff[];
  /** The owner's passkey. Falls back to the demo PIN on legacy callers. */
  ownerPassword?: string;
  /** What this shop calls the person at the counter ("Bartender", "Dispenser"). */
  operatorLabel?: string;
  deviceId: string;
};

export type OnboardingResult = {
  businessId: string;
  branchId: string;
  ownerRoleId: string;
  products: number;
  staff: number;
  session: DemoSession;
};

/** "Main counter" → "MC"… then padded; "Second branch" → "SB". */
export function branchCodeOf(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  if (letters.length >= 3) return letters.slice(0, 3);
  return (name.replace(/[^A-Za-z]/g, "").toUpperCase() + "MAIN").slice(0, 3);
}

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

export async function createBusiness(input: OnboardingInput): Promise<OnboardingResult> {
  const db = getDb();
  const at = nowIso();
  const businessId = newId("biz");
  const branchId = newId("br");
  const ownerId = newId("usr");
  const profile = profileOf(input.profile.category);

  const business: Business = {
    id: businessId,
    name: input.profile.name.trim(),
    legal_name: null,
    tin: input.profile.tin?.trim() || null,
    category: input.profile.category,
    operator_label: cleanOperatorLabel(input.operatorLabel ?? null) ?? defaultOperatorLabel({
      category: input.profile.category,
      tradeId: input.features?.categoryId ?? null,
    }),
    currency: "UGX",
    timezone: "Africa/Kampala",
    district: input.profile.district.trim(),
    address: null,
    phone: input.profile.phone.trim() || null,
    email: null,
    owner_user_id: ownerId,
    logo_emoji: input.profile.logoEmoji || profile.emoji,
    logo_url: input.profile.logoUrl,
    efris_enabled: Boolean(input.profile.tin),
    efris_device_id: null,
    closing_time: "20:00",
    // Every new shop starts on a 30-day Growth trial.
    plan: "growth",
    plan_status: "trial",
    trial_ends_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    settings: {
      locale: input.locale,
      receipt_footer: "",
      collection: input.collection ?? undefined,
      presets: input.presets,
      // The picker's answer, normalised once at creation so the first screen
      // already knows which panels to show (no lazy seed on the first boot).
      ...(input.features
        ? {
            featureConfig: migrateFeatureConfig(
              {
                categoryId: input.features.categoryId,
                enabledFeatures: input.features.enabledFeatures,
                updatedAt: at,
              },
              input.features.categoryId,
              at,
            ).config,
          }
        : {}),
      onboarding_complete: true,
    },
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };

  /**
   * The shop's billing row, created with the shop.
   *
   * The server does this with a trigger; offline, the phone must do it or the
   * guardrail would meet a tenant it knows nothing about. It is a 30-day
   * pro_shop trial, which is exactly what `businesses.plan` already says.
   */
  const subscription: BusinessSubscription = {
    id: newId("sub"),
    business_id: businessId,
    plan_tier: "pro_shop",
    status: "trialing",
    billing_cycle: "monthly",
    trial_ends_at: business.trial_ends_at,
    current_period_start: at,
    current_period_end: business.trial_ends_at,
    amount_ugx: priceFor("pro_shop", "monthly"),
    balance_ugx: 0,
    sms_credits_balance: TIER_SMS_CREDITS.pro_shop,
    sms_credits_reset_at: business.trial_ends_at,
    onboarded_by_agent_code: null,
    suspended_at: null,
    suspended_reason: null,
    last_payment_at: null,
    created_at: at,
    updated_at: at,
  };

  const branch: Branch = {
    id: branchId,
    business_id: businessId,
    name: input.branch.name.trim() || "Main Branch",
    code: (input.branch.code?.trim() || branchCodeOf(input.branch.name)).toUpperCase().slice(0, 4),
    address: null,
    district: input.profile.district.trim() || null,
    phone: input.profile.phone.trim() || null,
    is_default: true,
    opens_at: "07:30",
    closes_at: "20:00",
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };

  /**
   * The stored secret for one person.
   *
   * A passkey is hashed with PBKDF2 and salted at random here, at creation, so
   * the plaintext never reaches IndexedDB even for the owner's own row. A legacy
   * four-digit PIN from an older caller is hashed the old way and flagged for
   * replacement on first sign-in.
   */
  const secretFor = async (
    id: string,
    password: string | undefined,
    legacyPin: string | undefined,
  ): Promise<{
    pin_hash: string;
    pin_salt: string;
    pin_iterations: number;
    pin_algo: string;
    pin_hint: string;
  }> => {
    if (password && password.trim().length > 0) {
      if (passwordProblem(password)) {
        throw new Error(passwordProblem(password) === "short"
          ? "A passkey is at least 6 characters."
          : "That passkey is too easy to guess.");
      }
      const hashed = await hashPassword(password);
      return {
        pin_hash: hashed.hash,
        pin_salt: hashed.salt,
        pin_iterations: hashed.iterations,
        pin_algo: PASSWORD_ALGO,
        pin_hint: passwordHint(password),
      };
    }
    const pin = (legacyPin ?? "0000").replace(/\D/g, "").padStart(4, "0").slice(-4);
    const legacy = hashPin(pin, saltFor(id));
    return {
      pin_hash: legacy.hash,
      pin_salt: legacy.salt,
      pin_iterations: legacy.iterations,
      pin_algo: "sha256-chain-v1",
      pin_hint: pin.slice(-2),
    };
  };

  const staffRow = (args: {
    id: string;
    name: string;
    phone: string;
    role: UserRole;
    secret: {
      pin_hash: string;
      pin_salt: string;
      pin_iterations: number;
      pin_algo: string;
      pin_hint: string;
    };
    branch: string | null;
  }): UserRoleRecord => ({
    id: args.id,
    business_id: businessId,
    branch_id: args.branch,
    user_id: newId("user"),
    full_name: args.name.trim(),
    phone: args.phone.trim(),
    role: args.role,
    pin_hash: args.secret.pin_hash,
    pin_salt: args.secret.pin_salt,
    pin_iterations: args.secret.pin_iterations,
    pin_algo: args.secret.pin_algo,
    pin_hint: args.secret.pin_hint,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    pin_updated_at: at,
    is_active: true,
    locale: input.locale,
    last_seen_at: null,
    sync_status: "pending",
    version: 1,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    last_device_id: input.deviceId,
  });

  const owner = staffRow({
    id: ownerId,
    name: input.profile.ownerName || input.profile.name,
    phone: input.profile.phone,
    role: "owner",
    secret: await secretFor(ownerId, input.ownerPassword, undefined),
    branch: null,
  });

  const staffRows: UserRoleRecord[] = [];
  for (const s of input.staff) {
    const id = newId("usr");
    staffRows.push(
      staffRow({
        id,
        name: s.fullName,
        phone: s.phone,
        role: s.role,
        secret: await secretFor(id, s.password, s.pin),
        branch: s.role === "cashier" ? branchId : null,
      }),
    );
  }

  // Starter catalogue: one category per distinct product category, so the stock
  // screen groups the way a shopkeeper expects from the first day.
  const items = input.stock.mode === "catalog" ? (input.stock.items ?? profile.starter) : [];
  const categoryIds = new Map<string, string>();
  const categories: Category[] = [];
  for (const item of items) {
    if (categoryIds.has(item.category)) continue;
    const id = newId("cat");
    categoryIds.set(item.category, id);
    categories.push({
      id,
      business_id: businessId,
      name: item.category,
      name_lg: null,
      emoji: null,
      color: null,
      sort_order: categories.length,
      sync_status: "synced",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: input.deviceId,
    });
  }

  const products: Product[] = [];
  const levels: StockLevel[] = [];
  const movements: StockMovement[] = [];
  const units: ProductSellingUnit[] = [];
  const batches: StockBatch[] = [];

  items.forEach((item, index) => {
    const id = newId("prd");
    const packs = item.service ? 0 : (item.qty ?? 0);
    // A starter item is counted in its own pack, and the shelf is kept in base
    // units from the very first row: 20 kg of sugar is 20 000 g, not "20".
    const packMultiplier = basePerPackage(item.unit);
    const qty = packs * packMultiplier;
    products.push({
      id,
      business_id: businessId,
      sku: `SKU-${String(index + 1).padStart(3, "0")}`,
      barcode: null,
      name: item.name,
      name_lg: null,
      category_id: categoryIds.get(item.category) ?? null,
      supplier_id: null,
      unit: item.unit,
      base_unit: baseUnitOf(item.unit),
      cost_price: item.cost,
      sell_price: item.sell,
      wholesale_price: null,
      tax_rate: item.vat === "exempt" ? 0 : 18,
      vat_class: item.vat ?? "standard",
      // Work, not stock: a service opens with no shelf row, so the till can sell
      // it before the shop has bought a single consumable.
      track_stock: !item.service,
      reorder_level: item.service ? 0 : Math.max(2, Math.round(packs / 5)) * packMultiplier,
      expiry_tracked: input.presets.expiry && item.unit !== "pcs" ? input.presets.expiry : input.presets.expiry,
      emoji: item.emoji,
      is_active: true,
      sync_status: "pending",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      last_device_id: input.deviceId,
    });
    if (qty > 0) {
      levels.push({
        id: newId("lvl"),
        business_id: businessId,
        branch_id: branchId,
        product_id: id,
        quantity: qty,
        reorder_level: Math.max(2, Math.round(packs / 5)) * packMultiplier,
        avg_cost: Math.round(item.cost / packMultiplier),
        avg_cost_per_base_unit: Math.round((item.cost / packMultiplier) * 10_000) / 10_000,
        updated_at: at,
        sync_status: "pending",
      });
      // The opening count needs a batch behind it. Without one the shelf says
      // "20 kg of sugar" while the batch ledger says nothing, and the first sale
      // of that sugar cannot name what it took — which is how a shop that had
      // just finished setup met "no batch explains 1 base unit" at the counter.
      const openingBatch: StockBatch = {
        id: newId("bat"),
        business_id: businessId,
        branch_id: branchId,
        product_id: id,
        supplier_id: null,
        batch_number: "OPENING",
        expiry_date: null,
        buying_cost_per_base_unit: Math.round((item.cost / packMultiplier) * 10_000) / 10_000,
        initial_base_qty: qty,
        remaining_base_qty: qty,
        received_at: at.slice(0, 10),
        note: "Starter catalogue · opening count",
        sync_status: "pending",
        version: 1,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        last_device_id: input.deviceId,
      };
      batches.push(openingBatch);
      movements.push({
        id: newId("mov"),
        business_id: businessId,
        branch_id: branchId,
        product_id: id,
        movement_type: "opening_balance",
        quantity: qty,
        unit_cost: Math.round((item.cost / packMultiplier) * 10_000) / 10_000,
        batch_id: openingBatch.id,
        quantity_after: qty,
        reference_type: "manual",
        reference_id: null,
        reason: "onboarding",
        note: "Starter catalogue",
        created_by: ownerId,
        created_by_name: owner.full_name,
        occurred_at: at,
        device_id: input.deviceId,
        sync_status: "pending",
        version: 1,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        last_device_id: input.deviceId,
      });
    }
  });

  const audit: AuditLog = {
    id: newId("aud"),
    business_id: businessId,
    branch_id: branchId,
    actor_id: ownerId,
    actor_name: owner.full_name,
    actor_role: "owner",
    action: "insert",
    table_name: "businesses",
    record_id: businessId,
    entity_label: `Business onboarded · ${business.name}`,
    before: null,
    after: {
      name: business.name,
      category: business.category,
      district: business.district,
      products: products.length,
      staff: staffRows.length + 1,
      plan: business.plan,
    },
    reason: "self-service onboarding",
    device_id: input.deviceId,
    ip: null,
    created_at: at,
    sync_status: "pending",
  };

  const session: DemoSession = {
    business_id: businessId,
    branch_id: branchId,
    user_role_id: ownerId,
    role: "owner",
    device_id: input.deviceId,
    view_as_role: "owner",
  };

  await db.transaction(
    "rw",
    [
      db.businesses,
      db.branches,
      db.users_roles,
      db.categories,
      db.products,
      db.product_units,
      db.category_templates,
      db.stock_levels,
      db.stock_batches,
      db.stock_movements,
      db.audit_logs,
      db.outbox,
      db.meta,
      db.devices,
      db.business_subscriptions,
    ],
    async () => {
      await db.businesses.add(business);
      await db.branches.add(branch);
      await db.users_roles.add(owner);
      if (staffRows.length) await db.users_roles.bulkAdd(staffRows);
      if (categories.length) await db.categories.bulkAdd(categories);
      if (products.length) await db.products.bulkAdd(products);
      if (units.length) await db.product_units.bulkAdd(units);
      if (levels.length) await db.stock_levels.bulkAdd(levels);
      if (batches.length) await db.stock_batches.bulkAdd(batches);
      if (movements.length) await db.stock_movements.bulkAdd(movements);
      await db.audit_logs.add(audit);
      await db.business_subscriptions.add(subscription);

      const ops: OutboxOp[] = [
        outboxRow(businessId, "businesses", businessId, business),
        outboxRow(businessId, "branches", branchId, branch),
        outboxRow(businessId, "users_roles", ownerId, owner),
        ...staffRows.map((s) => outboxRow(businessId, "users_roles", s.id, s)),
        ...categories.map((c) => outboxRow(businessId, "categories", c.id, c)),
        ...products.map((p) => outboxRow(businessId, "products", p.id, p)),
        ...units.map((u) => outboxRow(businessId, "product_units", u.id, u)),
        ...levels.map((l) => outboxRow(businessId, "stock_levels", l.id, l)),
        ...batches.map((b) => outboxRow(businessId, "stock_batches", b.id, b)),
        ...movements.map((m) => outboxRow(businessId, "stock_movements", m.id, m)),
        outboxRow(businessId, "audit_logs", audit.id, audit),
        outboxRow(businessId, "business_subscriptions", subscription.id, subscription),
      ];
      await db.outbox.bulkAdd(ops);

      await db.devices.put({
        id: input.deviceId,
        business_id: businessId,
        device_name: "This phone",
        platform: "web",
        app_version: "1.0.0",
        last_seen_at: at,
        sync_status: "pending",
      } as never);

      await setMeta(SESSION_META_KEY, session);
      // The device now holds a real tenant; keep the seed marker so a reload
      // does not re-seed over the top of it.
      const seeded = (await getMeta<number>(SEED_META_KEY)) ?? 0;
      if (seeded === 0) await setMeta(SEED_META_KEY, seeded);
    },
  );

  return {
    businessId,
    branchId,
    ownerRoleId: ownerId,
    products: products.length,
    staff: staffRows.length,
    session,
  };
}

/** True when this device has never been through the wizard and has no shop. */
export async function needsOnboarding(): Promise<boolean> {
  const db = getDb();
  const count = await db.businesses.count();
  return count === 0;
}

/** Every business this device knows about, newest first. */
export async function listBusinesses(): Promise<Business[]> {
  const db = getDb();
  const rows = await db.businesses.toArray();
  return rows
    .filter((b) => !b.deleted_at)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

/** Branch count for a business, used to enforce the plan's branch limit. */
export async function branchCount(businessId: string): Promise<number> {
  const db = getDb();
  const rows = await db.branches.where("business_id").equals(businessId).toArray();
  return rows.filter((b) => !b.deleted_at).length;
}
