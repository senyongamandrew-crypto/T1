"use client";

import type { UserRole } from "@/lib/domain";
import { getDb, getMeta, setMeta } from "../index";
import { buildSeed, DEVICE_IDS } from "./build";

/** Bump when the demo dataset changes shape so returning devices re-seed. */
export const SEED_VERSION = 16;

/**
 * Demo mode — **off**.
 *
 * The switch used to wipe this device and restore the sample shop on every load,
 * which is how the build was shown to people. It is off now: the app opens as a
 * shop with nothing in it, and the owner's own name, branch and catalogue are the
 * only data in the product. Nothing is hidden — the sample shop is still one
 * deliberate tap away in onboarding ("explore with sample data").
 *
 * Three things follow from `false`, and all of them matter:
 *
 *   · **A brand-new device opens the setup wizard**, not a fake shop.
 *   · **Nothing is wiped on load.** A shop that keeps books here never loses a
 *     sale to a refresh; the demo tenant is only rebuilt when somebody asks.
 *   · **The demo shop this device already has is retired once** (see
 *     `retireSampleShopOnce`) so the first open after this build is genuinely
 *     empty rather than a leftover Sample Shop from demo mode.
 *
 * Flipping it back to `true` restores the old behaviour for a demo phone; the
 * code paths are kept, because a showroom build is a legitimate thing to want.
 */
export const FRESH_START_ON_LOAD: boolean = false;

/** The sample tenant's id — the only business a wipe is ever allowed to touch. */
export const SAMPLE_BUSINESS_ID = "biz_kampala_central";

/** Set once the demo shop has been removed from this device. */
export const DEMO_RETIRED_KEY = "demo_retired_v1";

export const SESSION_META_KEY = "session";
export const SEED_META_KEY = "seed_version";

export type DemoSession = {
  business_id: string;
  branch_id: string;
  /** The staff record we are "signed in" as for this demo. */
  user_role_id: string;
  role: UserRole;
  device_id: string;
  view_as_role: UserRole;
};

const ROLE_USER: Record<UserRole, string> = {
  owner: "usr_owner",
  manager: "usr_manager",
  cashier: "usr_cashier_brian",
  stock_clerk: "usr_stock_abel",
  auditor: "usr_auditor_sarah",
};

export function defaultSession(role: UserRole = "owner"): DemoSession {
  return {
    business_id: "biz_kampala_central",
    branch_id: role === "cashier" ? "br_kikuubo" : "br_kikuubo",
    user_role_id: ROLE_USER[role],
    role,
    device_id: DEVICE_IDS.main,
    view_as_role: role,
  };
}

/**
 * Boot-time bootstrap.
 *
 * It never invents a business. A device with no tenant is a new signup, so the
 * app sends it to /onboarding and the owner's own name, phone and logo become
 * the only branding in the product. The sample dataset is opt-in (the "explore
 * with sample data" link, or /settings → rebuild) so a demo shop can never
 * masquerade as the user's shop.
 */
let freshStartDone: Promise<{ seeded: boolean }> | null = null;
let freshStartRan = false;

export async function seedIfNeeded(force = false): Promise<{ seeded: boolean }> {
  // Demo mode: one wipe per load, not one per mount. React's StrictMode runs the
  // bootstrap effect twice in development, and two clears racing each other is
  // how a table ends up half-seeded.
  if (FRESH_START_ON_LOAD && !force) {
    if (freshStartRan) return { seeded: false };
    freshStartDone ??= seedDatabase(true)
      .then((result) => {
        freshStartRan = true;
        return result;
      })
      .catch((err) => {
        freshStartDone = null;
        throw err;
      });
    return freshStartDone;
  }

  const existing = await getMeta<number>(SEED_META_KEY);
  if (existing === SEED_VERSION && !force) return { seeded: false };

  if (!force) {
    const shops = await getDb().businesses.toArray();
    if (shops.length === 0) {
      await setMeta(SEED_META_KEY, SEED_VERSION);
      return { seeded: false };
    }
    // A real shop is never overwritten by a schema bump. Only the sample tenant
    // is disposable; everything else is the user's trading history.
    const onlySample = shops.every((b) => b.id === "biz_kampala_central");
    if (!onlySample) {
      await setMeta(SEED_META_KEY, SEED_VERSION);
      return { seeded: false };
    }
  }

  return seedDatabase(force);
}

/**
 * Remove the showroom shop from a device that has nothing else on it.
 *
 * This is the one migration that *deletes* rather than adds, so it is fenced on
 * four sides:
 *
 *   1. it only runs when demo mode is off (a demo phone wants its data back);
 *   2. it only runs once — `demo_retired_v1` is set either way, so a device that
 *      later loads the sample shop on purpose keeps it;
 *   3. it only touches a device whose **every** business is the sample tenant —
 *      a shop with even one business of its own is never wiped;
 *   4. it clears the rows, never the schema, and leaves `meta` alone except for
 *      the session pointer (which named a business that no longer exists) and
 *      the marker itself.
 *
 * Returns true when it actually removed something, which is only ever used by the
 * tests and by the boot sequence's own bookkeeping.
 */
export async function retireSampleShopOnce(): Promise<boolean> {
  // A showroom phone wants its shop back on every load; only a build with demo
  // mode off clears the runway.
  if (FRESH_START_ON_LOAD) return false;
  const db = getDb();
  if (await getMeta<boolean>(DEMO_RETIRED_KEY)) return false;

  const shops = await db.businesses.toArray();
  if (shops.length === 0) {
    await setMeta(DEMO_RETIRED_KEY, true);
    return false;
  }
  if (!shops.every((business) => business.id === SAMPLE_BUSINESS_ID)) {
    // Somebody's real shop is in here: leave every row where it is.
    await setMeta(DEMO_RETIRED_KEY, true);
    return false;
  }

  await db.transaction("rw", db.tables, async () => {
    for (const table of db.tables) {
      if (table.name === "meta") continue;
      await table.clear();
    }
  });
  await db.meta.delete(SESSION_META_KEY);
  await setMeta(DEMO_RETIRED_KEY, true);
  return true;
}

/** Explicit, user-initiated sample data (never runs on its own). */
export async function loadSampleShop(): Promise<{ seeded: boolean }> {
  // Deliberate: the marker stops a later open from "retiring" what was just asked
  // for, and the sample tenant stays until the owner deletes it.
  const result = await seedDatabase(true);
  await setMeta(DEMO_RETIRED_KEY, true);
  return result;
}

export async function seedDatabase(force = false): Promise<{ seeded: boolean }> {
  const db = getDb();
  const bundle = buildSeed(new Date());

  await db.transaction(
    "rw",
    db.tables,
    async () => {
      for (const table of db.tables) {
        if (table.name === "meta" && !force) continue;
        await table.clear();
      }
      await db.businesses.bulkPut(bundle.businesses);
      await db.branches.bulkPut(bundle.branches);
      await db.users_roles.bulkPut(bundle.users_roles);
      await db.categories.bulkPut(bundle.categories);
      await db.products.bulkPut(bundle.products);
      await db.product_units.bulkPut(bundle.product_units);
      await db.category_templates.bulkPut(bundle.category_templates);
      await db.stock_levels.bulkPut(bundle.stock_levels);
      await db.stock_batches.bulkPut(bundle.stock_batches);
      await db.stock_movements.bulkPut(bundle.stock_movements);
      await db.sales.bulkPut(bundle.sales);
      await db.sale_items.bulkPut(bundle.sale_items);
      await db.payments.bulkPut(bundle.payments);
      await db.customers.bulkPut(bundle.customers);
      await db.customers_credit_ledger.bulkPut(bundle.customers_credit_ledger);
      await db.expenses.bulkPut(bundle.expenses);
      await db.momo_parsed_messages.bulkPut(bundle.momo_parsed_messages);
      await db.efris_tax_records.bulkPut(bundle.efris_tax_records);
      await db.escrow_transactions.bulkPut(bundle.escrow_transactions);
      await db.audit_logs.bulkPut(bundle.audit_logs);
      await db.devices.bulkPut(bundle.devices);
      await db.tax_obligations.bulkPut(bundle.tax_obligations);
      await db.tax_postings.bulkPut(bundle.tax_postings);
      await db.staff_sessions.bulkPut(bundle.staff_sessions);
      await db.suppliers.bulkPut(bundle.suppliers);
      await db.purchase_orders.bulkPut(bundle.purchase_orders);
      await db.shifts.bulkPut(bundle.shifts);
      await db.outbox.bulkPut(bundle.outbox);
      await db.platform_config.bulkPut(bundle.platform_config);
      await db.business_subscriptions.bulkPut(bundle.business_subscriptions);
      await db.subscription_payments.bulkPut(bundle.subscription_payments);
      await db.system_health_logs.bulkPut(bundle.system_health_logs);
      // v21 — the marketing module's demo rows, written in the same transaction so
      // a half-seeded shop cannot show a QR code with no menu behind it.
      await db.qr_stations.bulkPut(bundle.qr_stations);
      await db.reward_redemptions.bulkPut(bundle.reward_redemptions);
      await db.sms_campaigns.bulkPut(bundle.sms_campaigns);
      await db.sms_messages.bulkPut(bundle.sms_messages);
      await db.public_menus.bulkPut(bundle.public_menus);
    },
  );

  await setMeta("seeded_at", new Date().toISOString());
  await setMeta(SEED_META_KEY, SEED_VERSION);
  const session = await getMeta<DemoSession>(SESSION_META_KEY);
  if (!session) await setMeta(SESSION_META_KEY, defaultSession("owner"));

  return { seeded: true };
}

/** Wipes everything — used by the "Reset demo data" action in Settings. */
export async function resetDemoData() {
  return seedDatabase(true);
}
