/**
 * Demo data builder. Pure functions: given a "now", it returns every row that
 * the app needs, so the same shop can be rebuilt deterministically in tests.
 *
 * The story it tells:
 *   - A Kikuubo general trader, 3 branches, 4 staff, 30 products.
 *   - 30 days of trading with a believable mix of cash / MoMo / ebanja.
 *   - Wandegeya branch opened 10 days ago (so branch comparison has a story).
 *   - A handful of today's rows are still "pending" / "conflict" to exercise
 *     the offline sync badge.
 */
import { hashPin, saltFor } from "@/lib/auth/pin";
import { PASSWORD_ALGO } from "@/lib/auth/password";
import { buildMenuPayload } from "@/lib/marketing/menu";
import { rewardExpiry } from "@/lib/marketing/rewards";
import type {
  AuditLog,
  PublicMenu,
  QrStation,
  RewardRedemption,
  SmsCampaign,
  SmsMessage, Branch, StaffSession, Business, Category, CreditEntry, Customer, Device,
  EfrisRecord, EscrowTransaction, Expense, MomoMessage, OutboxOp, Payment,
  Product, ProductSellingUnit, PurchaseOrder, Sale, SaleItem, Shift,
  StockBatch, StockLevel, StockMovement, Supplier, TaxObligation, TaxPosting,
  CategoryTemplate, UserRoleRecord, BusinessSubscription, PlatformConfig,
  SubscriptionPayment, SystemHealthLog,
} from "@/types/domain";
import type { PaymentMethod, UserRole } from "@/lib/domain";
import { BUSINESS, BRANCHES, BUSINESS_ID, CATEGORIES, CUSTOMERS, EXEMPT_SKUS, EXPENSES, EXPIRY_PLAN, PRODUCTS, STAFF, SUPPLIERS } from "./catalog";
import { baseUnitForSeed, defaultSeedUnit, toProductUnitRows } from "./units";
import { CATEGORY_TEMPLATES } from "./templates";
import { cashPaidFromDrawer } from "@/lib/shifts";

/* -------------------------------------------------------------------------- */
/* helpers                                                                     */
/* -------------------------------------------------------------------------- */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20251206);
const rint = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
const chance = (p: number) => rand() < p;
const roundTo = (n: number, step: number) => Math.round(n / step) * step;
/** Cost per base unit is money to four decimals — 4.3000, never 4.3 float fuzz. */
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

function weightedPick<T extends { weight: number }>(items: T[]): T {
  const total = items.reduce((s, i) => s + i.weight, 0);
  let r = rand() * total;
  for (const item of items) {
    r -= item.weight;
    if (r <= 0) return item;
  }
  return items[items.length - 1];
}

const at = (base: Date, daysAgo: number, hour: number, minute = 0) => {
  const d = new Date(base);
  d.setDate(d.getDate() - daysAgo);
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60) + minute;
  d.setHours(h, m, rint(0, 59), 0);
  return d;
};

const iso = (d: Date) => d.toISOString();
/** ISO date only (YYYY-MM-DD) — expiry is a calendar fact, not a timestamp. */
const dayOnly = (d: Date) => d.toISOString().slice(0, 10);

function syncCols(atIso: string, opts: { pending?: boolean; conflict?: boolean } = {}) {
  return {
    sync_status: opts.conflict ? "conflict" as const : opts.pending ? "pending" as const : "synced" as const,
    version: 1,
    created_at: atIso,
    updated_at: atIso,
    deleted_at: null,
    last_device_id: "dev_techo_kkb",
  };
}

export const DEVICE_IDS = {
  main: "dev_techo_kkb",
  manager: "dev_samsung_nkw",
  web: "dev_web_desktop",
};

/* -------------------------------------------------------------------------- */
/* build                                                                       */
/* -------------------------------------------------------------------------- */

export type SeedBundle = {
  businesses: Business[];
  branches: Branch[];
  users_roles: UserRoleRecord[];
  categories: Category[];
  products: Product[];
  product_units: ProductSellingUnit[];
  category_templates: CategoryTemplate[];
  stock_levels: StockLevel[];
  stock_batches: StockBatch[];
  stock_movements: StockMovement[];
  sales: Sale[];
  sale_items: SaleItem[];
  payments: Payment[];
  customers: Customer[];
  customers_credit_ledger: CreditEntry[];
  expenses: Expense[];
  momo_parsed_messages: MomoMessage[];
  efris_tax_records: EfrisRecord[];
  escrow_transactions: EscrowTransaction[];
  audit_logs: AuditLog[];
  devices: Device[];
  tax_obligations: TaxObligation[];
  tax_postings: TaxPosting[];
  shifts: Shift[];
  staff_sessions: StaffSession[];
  suppliers: Supplier[];
  purchase_orders: PurchaseOrder[];
  outbox: OutboxOp[];
  /* Platform mirrors — small, and they must exist for the guard to have an
     opinion on a fresh device. */
  platform_config: PlatformConfig[];
  business_subscriptions: BusinessSubscription[];
  subscription_payments: SubscriptionPayment[];
  system_health_logs: SystemHealthLog[];
  /* v21 — the marketing module's demo data. */
  qr_stations: QrStation[];
  reward_redemptions: RewardRedemption[];
  sms_campaigns: SmsCampaign[];
  sms_messages: SmsMessage[];
  public_menus: PublicMenu[];
};

type StaffRef = { id: string; name: string; phone: string };

const STAFF_BY_ROLE: Record<UserRole, StaffRef> = {
  owner: { id: "usr_owner", name: "Ssemakula Andrew", phone: "+256772401882" },
  manager: { id: "usr_manager", name: "Namuli Patricia", phone: "+256700233109" },
  cashier: { id: "usr_cashier_brian", name: "Okello Brian", phone: "+256782661004" },
  stock_clerk: { id: "usr_stock_abel", name: "Kato Abel", phone: "+256701884566" },
  auditor: { id: "usr_auditor_sarah", name: "Were Sarah", phone: "+256774200118" },
};

const CASHIER_BY_BRANCH: Record<string, StaffRef> = {
  br_kikuubo: { id: "usr_cashier_brian", name: "Okello Brian", phone: "+256782661004" },
  br_nakawa: { id: "usr_cashier_joan", name: "Nakimuli Joan", phone: "+256759118730" },
  br_wandegeya: { id: "usr_manager", name: "Namuli Patricia", phone: "+256700233109" },
};

export function buildSeed(now: Date = new Date()): SeedBundle {
  /* ---------------------------------------------------------------- tenancy */
  const business: Business = {
    ...BUSINESS,
    settings: {
      low_stock_alerts: true,
      receipt_footer: "Thank you — Webale nyo! Goods sold are not returnable after 7 days.",
      vat_registered: true,
      vat_rate: 18,
      // The shop's default UI language; each staff row can override it.
      locale: "en",
      default_reorder_window_days: 7,
      // The marketing add-on, on: the demo shop is on Growth, and a visitor
      // should land in a working module rather than a paywall.
      marketing: {
        enabled: true,
        slug: "sample-shop",
        reward_label: "a free 500ml soda on your next visit",
        reward_expiry_days: 7,
        sms_sender_id: "HAX",
        sms_credits_balance: 480,
        quiet_hours: { start: 21, end: 7 },
        auto_publish: true,
      },
    },
    created_at: iso(at(now, 420, 9)),
    updated_at: iso(at(now, 1, 18)),
    deleted_at: null,
  };

  const branches: Branch[] = BRANCHES.map((b) => ({
    ...b,
    business_id: BUSINESS_ID,
    created_at: iso(at(now, b.id === "br_wandegeya" ? 10 : 400, 9)),
    updated_at: iso(at(now, 2, 12)),
    deleted_at: null,
  }));

  const users_roles: UserRoleRecord[] = STAFF.map((s, i) => {
    // The seeded secret is hashed exactly the way a real one is — salted per
    // staff row, iterated — so the demo never contains a plaintext or a fake
    // hash. The owner ships a real PBKDF2 passkey; the rest keep a legacy PIN so
    // the "replace this" path can be seen on a genuine old row.
    const { pin, passkey, ...rest } = s;
    const hashed = passkey
      ? { hash: passkey.hash, salt: passkey.salt, iterations: passkey.iterations }
      : hashPin(pin, saltFor(s.id));
    return {
      ...rest,
      business_id: BUSINESS_ID,
      user_id: s.id,
      pin_hash: hashed.hash,
      pin_salt: hashed.salt,
      pin_iterations: hashed.iterations,
      pin_algo: passkey ? PASSWORD_ALGO : "sha256-chain-v1",
      pin_updated_at: iso(at(now, 300, 9)),
      pin_hint: pin.slice(-2),
      failed_pin_attempts: 0,
      pin_locked_until: null,
      permission_overrides: null,
      // Everyone starts on the language the shop defaulted to.
      locale: "en",
      last_seen_at: iso(at(now, 0, 8 + i)),
      ...syncCols(iso(at(now, 300, 9))),
    };
  });

  /**
   * Today's sessions: the two cashiers each opened the counter, the stock clerk
   * took a delivery, and the manager is still signed in on the main device. One
   * audit trail, one drawer, one name — which is the whole point of the table.
   */
  const staff_sessions: StaffSession[] = [
    {
      id: "sess_owner_today",
      business_id: BUSINESS_ID,
      branch_id: "br_kikuubo",
      staff_id: "usr_owner",
      staff_name: "Ssemakula Andrew",
      role: "owner",
      device_id: DEVICE_IDS.main,
      started_by: "pin",
      started_at: iso(at(now, 0, 8)),
      // Still signed in: the owner opened the shop on the main phone and is on
      // the counter now, so the demo boots as the owner rather than as whoever
      // held it last.
      ended_at: null,
      ended_reason: null,
      approved_by: null,
      note: null,
      ...syncCols(iso(at(now, 0, 8))),
    },
    {
      id: "sess_manager_today",
      business_id: BUSINESS_ID,
      branch_id: "br_kikuubo",
      staff_id: "usr_manager",
      staff_name: "Namuli Patricia",
      role: "manager",
      device_id: DEVICE_IDS.main,
      started_by: "pin",
      started_at: iso(at(now, 0, 8.1)),
      ended_at: iso(at(now, 0, 10.5)),
      ended_reason: "switched",
      approved_by: null,
      note: "Covered the counter while the owner sorted the supplier",
      ...syncCols(iso(at(now, 0, 10.5))),
    },
    {
      id: "sess_cashier_today",
      business_id: BUSINESS_ID,
      branch_id: "br_kikuubo",
      staff_id: "usr_cashier_brian",
      staff_name: "Okello Brian",
      role: "cashier",
      device_id: DEVICE_IDS.manager,
      started_by: "pin",
      started_at: iso(at(now, 0, 8.2)),
      ended_at: iso(at(now, 0, 13.4)),
      ended_reason: "signed_out",
      approved_by: null,
      note: "Handed the phone to the stock clerk for the cement delivery",
      ...syncCols(iso(at(now, 0, 13.4))),
    },
    {
      id: "sess_stock_today",
      business_id: BUSINESS_ID,
      branch_id: "br_kikuubo",
      staff_id: "usr_stock_abel",
      staff_name: "Kato Abel",
      role: "stock_clerk",
      device_id: DEVICE_IDS.manager,
      started_by: "pin",
      started_at: iso(at(now, 0, 13.4)),
      ended_at: null,
      ended_reason: null,
      approved_by: null,
      note: "Receiving the morning cement delivery",
      ...syncCols(iso(at(now, 0, 13.4))),
    },
  ];

  const categories: Category[] = CATEGORIES.map((c, i) => ({
    ...c,
    business_id: BUSINESS_ID,
    sort_order: i,
    ...syncCols(iso(at(now, 400, 8))),
  }));

  const products: Product[] = PRODUCTS.map((p) => ({
    id: p.id,
    business_id: BUSINESS_ID,
    sku: p.sku,
    barcode: p.barcode,
    name: p.name,
    name_lg: p.name_lg,
    category_id: p.category_id,
    supplier_id: p.supplier_id,
    unit: p.unit,
    base_unit: baseUnitForSeed(p),
    cost_price: p.cost_price,
    sell_price: p.sell_price,
    wholesale_price: p.wholesale_price,
    tax_rate: p.tax_rate,
    vat_class: p.vat_class ?? (EXEMPT_SKUS.has(p.sku) ? "exempt" : "standard"),
    track_stock: true,
    reorder_level: p.reorder_level,
    expiry_tracked: p.expiry_tracked,
    emoji: p.emoji,
    is_active: true,
    // The QR menu's own copy. A few lines, because "Sugar 1kg" is a shelf label
    // and a menu needs a sentence — and one item stays off the public menu so the
    // "Show on QR menu" switch has a visible example of both states.
    show_on_qr_menu: !MENU_HIDDEN.has(p.id),
    menu_description: MENU_COPY[p.id] ?? null,
    ...syncCols(iso(at(now, 380, 9))),
  }));

  const customers: Customer[] = CUSTOMERS.map((c, i) => ({
    ...c,
    business_id: BUSINESS_ID,
    // The CRM columns the marketing module reads. Two of the seven are QR leads
    // who opted in, one has stopped, and the rest are till customers — which is
    // exactly what a shop's list looks like after a month with the module on.
    email: CRM_PROFILES[c.id]?.email ?? null,
    dob_month_day: CRM_PROFILES[c.id]?.dob ?? null,
    source: CRM_PROFILES[c.id]?.source ?? "TILL_CREDIT",
    sms_opt_in: CRM_PROFILES[c.id]?.opt_in ?? true,
    opt_out_at: CRM_PROFILES[c.id]?.opt_out ? iso(at(now, 9, 16)) : null,
    visit_count: CRM_PROFILES[c.id]?.visits ?? 2,
    total_spent: CRM_PROFILES[c.id]?.spent ?? 0,
    tags: CRM_PROFILES[c.id]?.tags ?? ["Regular"],
    last_activity_at: iso(at(now, 24 - i, 12)),
    ...syncCols(iso(at(now, 200 - i * 7, 10))),
  }));

  /* ------------------------------------------------------------------ sales */
  const sales: Sale[] = [];
  const saleItems: SaleItem[] = [];
  /** One row per class/rate per sale — the ledger the tax report reads. */
  const taxPostings: TaxPosting[] = [];
  const payments: Payment[] = [];
  const creditEntries: CreditEntry[] = [];
  const receiptCounters: Record<string, number> = { KKB: 118, NKW: 46, WDG: 3 };
  const branchByCode: Record<string, Branch> = Object.fromEntries(branches.map((b) => [b.code, b]));

  type PendingCredit = { saleId: string; customerId: string; amount: number; at: Date; dueDate: string; branchId: string; customerName: string };
  const pendingCredits: PendingCredit[] = [];

  const saleVolume: { branch: Branch; perDay: [number, number]; windowDays: number }[] = [
    { branch: branchByCode.KKB, perDay: [14, 19], windowDays: 30 },
    { branch: branchByCode.NKW, perDay: [7, 10], windowDays: 30 },
    { branch: branchByCode.WDG, perDay: [3, 5], windowDays: 10 },
  ];

  const openHour = 7.5;
  const closeHour = 20;
  const nowHour = now.getHours() + now.getMinutes() / 60;

  for (let daysAgo = 29; daysAgo >= 0; daysAgo--) {
    for (const { branch, perDay, windowDays } of saleVolume) {
      if (daysAgo > windowDays) continue;

      let count = rint(perDay[0], perDay[1]);
      // Sunday in Kikuubo is a thin day.
      const dow = new Date(at(now, daysAgo, 12)).getDay();
      if (dow === 0) count = Math.max(3, Math.round(count * 0.6));
      if (daysAgo === 0) count = Math.max(4, Math.round(count * 0.8));

      for (let s = 0; s < count; s++) {
        // Peak hours: 10:00–13:00 and 16:00–19:00
        let hour: number;
        if (chance(0.62)) hour = rint(10, 13) + rand();
        else hour = rint(16, 19) + rand();
        if (daysAgo === 0) {
          const start = Math.max(openHour, nowHour - 6);
          const end = Math.max(start + 0.25, Math.min(nowHour, closeHour));
          hour = start + rand() * (end - start);
        } else {
          hour = Math.min(closeHour - 0.2, Math.max(openHour + 0.2, hour));
        }

        const saleAt = at(now, daysAgo, hour);
        const code = branch.code;
        receiptCounters[code] += 1;
        const seq = receiptCounters[code];
        const receiptNo = `${code}-${String(seq).padStart(4, "0")}`;

        const isManager = chance(0.18);
        const staff = isManager
          ? (chance(0.35) ? STAFF_BY_ROLE.owner : STAFF_BY_ROLE.manager)
          : CASHIER_BY_BRANCH[branch.id];

        // basket
        const lineCount = weightedPick([
          { weight: 42, n: 1 }, { weight: 32, n: 2 }, { weight: 18, n: 3 }, { weight: 8, n: 4 },
        ]).n;
        const chosen = new Map<string, number>();
        for (let l = 0; l < lineCount; l++) {
          const p = weightedPick(PRODUCTS.filter((x) => x.stock > 0 || (chance(0.02))));
          const qty = p.cost_price > 25000 ? rint(1, 2) : p.cost_price > 8000 ? rint(1, 3) : rint(1, 5);
          chosen.set(p.id, (chosen.get(p.id) ?? 0) + qty);
        }

        const saleId = `sale_${code.toLowerCase()}_${String(seq).padStart(4, "0")}`;
        let subtotal = 0;
        let costTotal = 0;
        let taxTotal = 0;
        // Tax aggregated per class/rate for this sale, exactly as the till does
        // it: one ledger row per rate, never one per sachet.
        const taxBuckets = new Map<string, { tax_class: "standard" | "zero_rated" | "exempt"; rate: number; net: number; tax: number; gross: number }>();

        for (const [productId, qty] of chosen) {
          const p = PRODUCTS.find((x) => x.id === productId)!;
          const discount = chance(0.1) && isManager ? roundTo(rint(300, 2500), 100) : 0;
          const lineTotal = p.sell_price * qty - discount;
          const lineCost = p.cost_price * qty;
          subtotal += lineTotal;
          costTotal += lineCost;
          // The same class the product row carries (see the catalogue build above):
          // an exempt SKU must not be booked as a standard-rated 0% sale.
          const lineClass = (p.vat_class ?? (EXEMPT_SKUS.has(p.sku) ? "exempt" : "standard")) as
            | "standard"
            | "zero_rated"
            | "exempt";
          const lineTax = lineClass === "standard" ? Math.round((lineTotal * p.tax_rate) / (100 + p.tax_rate)) : 0;
          const lineRate = lineClass === "standard" ? p.tax_rate : 0;
          taxTotal += lineTax;
          const bucketKey = `${lineClass}|${lineRate}`;
          const bucket = taxBuckets.get(bucketKey) ?? { tax_class: lineClass, rate: lineRate, net: 0, tax: 0, gross: 0 };
          bucket.net += lineTotal - lineTax;
          bucket.tax += lineTax;
          bucket.gross += lineTotal;
          taxBuckets.set(bucketKey, bucket);
          const itemAt = iso(saleAt);
          saleItems.push({
            id: `si_${saleId}_${p.id}`,
            sale_id: saleId,
            business_id: BUSINESS_ID,
            product_id: p.id,
            product_name: p.name,
            quantity: qty,
            unit_id: `pu_${p.id}_${defaultSeedUnit(p).multiplier}`,
            unit_name: defaultSeedUnit(p).name,
            base_unit_multiplier: defaultSeedUnit(p).multiplier,
            base_qty: qty * defaultSeedUnit(p).multiplier,
            unit_price: p.sell_price,
            unit_cost: p.cost_price / defaultSeedUnit(p).multiplier,
            discount,
            line_total: lineTotal,
            is_voided: false,
            // The snapshot a receipt prints and a return is computed from.
            tax_class: lineClass,
            tax_rate: lineRate,
            tax_basis: "inclusive" as const,
            tax_amount: lineTax,
            net_amount: lineTotal - lineTax,
            tax_rule_id: null,
            ...syncCols(itemAt),
          });
        }

        // The demo's tax ledger: same arithmetic as the till writes, so the
        // report the owner opens on day one reconciles with the receipts behind it.
        for (const bucket of taxBuckets.values()) {
          taxPostings.push({
            id: `txp_${saleId}_${bucket.tax_class}_${bucket.rate}`,
            business_id: BUSINESS_ID,
            branch_id: branch.id,
            posted_at: iso(saleAt),
            period: iso(saleAt).slice(0, 7),
            source_type: "sale",
            source_id: saleId,
            direction: "output",
            tax_class: bucket.tax_class,
            rate: bucket.rate,
            basis: "inclusive",
            net: bucket.net,
            tax: bucket.tax,
            gross: bucket.gross,
            rule_id: null,
            note: null,
            ...syncCols(iso(saleAt)),
          });
        }

        // payment mix
        const methodRoll = rand();
        let method: PaymentMethod;
        if (methodRoll < 0.57) method = "cash";
        else if (methodRoll < 0.75) method = "mtn_momo";
        else if (methodRoll < 0.84) method = "airtel_money";
        else if (methodRoll < 0.87) method = "escrow";
        else method = "credit";

        let customer: { id: string; name: string; phone: string } | null = null;
        if (method === "credit" || method === "escrow" || chance(0.12)) {
          customer = weightedPick([
            { weight: 9, ...CUSTOMERS[0] }, { weight: 2, ...CUSTOMERS[1] },
            { weight: 6, ...CUSTOMERS[2] }, { weight: 11, ...CUSTOMERS[3] },
            { weight: 3, ...CUSTOMERS[4] }, { weight: 1, ...CUSTOMERS[5] },
            { weight: 4, ...CUSTOMERS[6] },
          ]);
        }

        const total = subtotal;
        let amountPaid = total;
        let status: Sale["status"] = "completed";
        let paymentStatus: Sale["payment_status"] = "paid";
        let balanceDue = 0;

        if (method === "credit") {
          // 30% of credit sales get a cash deposit
          const deposit = chance(0.3) ? roundTo(total * (0.2 + rand() * 0.4), 500) : 0;
          amountPaid = Math.min(deposit, total);
          balanceDue = total - amountPaid;
          paymentStatus = amountPaid > 0 ? "partial" : "unpaid";
          pendingCredits.push({
            saleId, customerId: customer!.id, amount: balanceDue,
            at: saleAt, dueDate: iso(new Date(saleAt.getTime() + 14 * 86400000)),
            branchId: branch.id, customerName: customer!.name,
          });
          if (amountPaid > 0) {
            payments.push({
              id: `pay_${saleId}_dep`,
              business_id: BUSINESS_ID, branch_id: branch.id, sale_id: saleId,
              customer_id: customer!.id, expense_id: null, direction: "in",
              method: "cash", amount: amountPaid, reference: "cash deposit",
              provider_tx_id: null, momo_sender_name: null, momo_sender_phone: null,
              received_by: staff.id, received_by_name: staff.name,
              paid_at: iso(saleAt), reconciled: true, momo_message_id: null,
              escrow_id: null, note: "Deposit on ebanja sale",
              ...syncCols(iso(saleAt)),
            });
          }
        } else if (method === "cash" || method === "mtn_momo" || method === "airtel_money") {
          const txRef = method === "cash"
            ? "cash"
            : `${method === "mtn_momo" ? "MP" : "AT"}${rint(100000000, 999999999)}`;
          payments.push({
            id: `pay_${saleId}`,
            business_id: BUSINESS_ID, branch_id: branch.id, sale_id: saleId,
            customer_id: customer?.id ?? null, expense_id: null, direction: "in",
            method, amount: total, reference: txRef,
            provider_tx_id: method === "cash" ? null : txRef,
            momo_sender_name: method === "cash" ? null : (customer?.name ?? staff.name.toUpperCase()),
            momo_sender_phone: method === "cash" ? null : (customer?.phone ?? staff.phone),
            received_by: staff.id, received_by_name: staff.name,
            paid_at: iso(saleAt), reconciled: method === "cash" ? true : chance(0.86),
            momo_message_id: null, escrow_id: null, note: null,
            ...syncCols(iso(saleAt)),
          });
        } else {
          // escrow: buyer paid Hax, funds held until delivery
          amountPaid = 0; balanceDue = 0; paymentStatus = "paid";
        }

        const isToday = daysAgo === 0;
        const isMainCounter = branch.id === "br_kikuubo";
        const pending = isToday && (isMainCounter ? s >= count - 3 : s === 0);
        const conflict = isToday && isMainCounter && s === count - 2;

        sales.push({
          id: saleId,
          business_id: BUSINESS_ID,
          branch_id: branch.id,
          receipt_no: receiptNo,
          customer_id: customer?.id ?? null,
          customer_name: customer?.name ?? null,
          served_by: staff.id,
          served_by_name: staff.name,
          channel: weightedPick([
            { weight: 78, v: "walk_in" as const }, { weight: 10, v: "whatsapp" as const },
            { weight: 5, v: "phone_call" as const }, { weight: 5, v: "delivery" as const },
            { weight: 2, v: "market_day" as const },
          ]).v,
          status,
          subtotal: total,
          discount_total: 0,
          tax_total: taxTotal,
          total,
          amount_paid: amountPaid,
          balance_due: balanceDue,
          payment_status: paymentStatus,
          cost_total: costTotal,
          note: null,
          sale_at: iso(saleAt),
          voided_at: null,
          voided_by: null,
          void_reason: null,
          device_id: branch.id === "br_kikuubo" ? DEVICE_IDS.main : DEVICE_IDS.manager,
          client_uuid: `cu_${saleId}`,
          ...syncCols(iso(saleAt), { pending, conflict }),
        });
      }
    }
  }

  /* --------------------------------------------------- voids & parked sales */
  // Voids are historical (yesterday and earlier) so today's dashboard stays whole.
  const voidTargets = sales
    .filter((s) => s.status === "completed" && new Date(s.sale_at).toDateString() !== now.toDateString())
    .slice(-4);
  for (const [idx, sale] of voidTargets.entries()) {
    const when = new Date(new Date(sale.sale_at).getTime() + 45 * 60000);
    sale.status = "voided";
    sale.voided_at = iso(when);
    sale.voided_by = "Namuli Patricia";
    sale.void_reason = idx === 0 ? "Customer changed mind before leaving" : "Wrong price keyed at counter";
    sale.updated_at = iso(when);
    sale.sync_status = "synced";

    // A void reverses the tax it posted, the same way a refund does at the till:
    // the same rows, the sign flipped, so the period nets out.
    for (const posting of taxPostings.filter((row) => row.source_id === sale.id)) {
      taxPostings.push({
        ...posting,
        id: `${posting.id}_void`,
        posted_at: iso(when),
        period: iso(when).slice(0, 7),
        source_type: "refund",
        net: -posting.net,
        tax: -posting.tax,
        gross: -posting.gross,
        note: sale.void_reason,
        ...syncCols(iso(when)),
      });
    }
  }

  // Two held (parked) sales from this morning
  for (let i = 0; i < 2; i++) {
    const src = sales[sales.length - 1 - i * 3];
    sales.push({
      ...src,
      id: `sale_park_${i + 1}`,
      receipt_no: `HOLD-${i + 1}`,
      status: "parked",
      note: i === 0 ? "Waiting for customer to bring balance" : "Customer went to M-Pesa agent",
      sale_at: iso(at(now, 0, Math.max(8, nowHour - 1.5))),
      amount_paid: 0,
      payment_status: "unpaid",
      voided_at: null,
      voided_by: null,
      void_reason: null,
      sync_status: "synced",
      version: 1,
    });
  }

  /* ------------------------------------------------------- credit ledger */
  const scheduledRepayDays = [22, 15, 8, 2];
  const SLOW_PAYERS = new Set(["cus_ssempala", "cus_mukasa"]);
  const byCustomer = new Map<string, PendingCredit[]>();
  for (const c of pendingCredits) {
    if (!byCustomer.has(c.customerId)) byCustomer.set(c.customerId, []);
    byCustomer.get(c.customerId)!.push(c);
  }

  // Seeded legacy balances so the ageing report has real overdue debt.
  const legacy: Record<string, { daysAgo: number; amount: number; branch: string; note: string }[]> = {
    cus_ssempala: [{ daysAgo: 44, amount: 165000, branch: "br_kikuubo", note: "Cement on credit — site at Ttula" }],
    cus_mukasa: [{ daysAgo: 33, amount: 118000, branch: "br_nakawa", note: "Iron sheets for school repair" }],
    cus_kato: [{ daysAgo: 22, amount: 260000, branch: "br_kikuubo", note: "Restaurant weekly stock" }],
    cus_nakato: [{ daysAgo: 27, amount: 140000, branch: "br_kikuubo", note: "Sugar & posho for the food stall" }],
  };

  for (const customer of customers) {
    const events: { at: Date; kind: "credit_sale" | "repayment"; amount: number; saleId?: string; branchId: string; note: string; dueDate?: string }[] = [];

    for (const l of legacy[customer.id] ?? []) {
      events.push({
        at: at(now, l.daysAgo, 11), kind: "credit_sale", amount: l.amount,
        branchId: l.branch, note: l.note,
        dueDate: iso(new Date(at(now, l.daysAgo, 11).getTime() + 14 * 86400000)),
      });
    }
    for (const c of byCustomer.get(customer.id) ?? []) {
      events.push({ at: c.at, kind: "credit_sale", amount: c.amount, saleId: c.saleId, branchId: c.branchId, note: "Ebanja at counter", dueDate: c.dueDate });
    }
    // Two customers stopped paying — this is the ageing report's reason to exist.
    const isSlowPayer = SLOW_PAYERS.has(customer.id);
    if (!isSlowPayer) {
      for (const d of scheduledRepayDays) {
        events.push({ at: at(now, d, 17, 30), kind: "repayment", amount: 0, branchId: "br_kikuubo", note: "Repayment received" });
      }
    }
    events.sort((a, b) => a.at.getTime() - b.at.getTime());

    let balance = 0;
    for (const e of events) {
      let amount = e.amount;
      if (e.kind === "repayment") {
        if (balance <= 0) continue;
        if (balance < 25000) continue;
        // A paying customer clears 80–90% of the balance each settlement.
        amount = -Math.max(1000, roundTo(balance * (0.8 + rand() * 0.1), 1000));
        amount = Math.max(amount, -balance);
      }
      balance += amount;
      const entry: CreditEntry = {
        id: `cr_${customer.id}_${creditEntries.length}`,
        business_id: BUSINESS_ID,
        branch_id: e.branchId,
        customer_id: customer.id,
        customer_name: customer.name,
        entry_type: e.kind,
        amount,
        balance_after: balance,
        sale_id: e.saleId ?? null,
        payment_id: null,
        due_date: e.kind === "credit_sale" ? (e.dueDate ?? null) : null,
        note: e.note,
        recorded_by: "usr_manager",
        recorded_by_name: "Namuli Patricia",
        occurred_at: iso(e.at),
        ...syncCols(iso(e.at)),
      };
      creditEntries.push(entry);
    }
    customer.last_activity_at = iso(events.at(-1)?.at ?? at(now, 20, 12));
  }
  // Newest customers with zero activity
  for (const c of customers) {
    if (!c.last_activity_at) c.last_activity_at = iso(at(now, 6, 12));
  }

  /* -------------------------------------------------------------- expenses */
  const expenses: Expense[] = EXPENSES.map((e, i) => {
    const when = at(now, e.days_ago, 9 + (i % 8));
    return {
      id: `exp_${i + 1}`,
      business_id: BUSINESS_ID,
      branch_id: e.category === "rent" || e.category === "licensing" ? "br_kikuubo" : (i % 3 === 0 ? "br_nakawa" : "br_kikuubo"),
      category: e.category,
      description: e.description,
      amount: e.amount,
      payment_method: e.method,
      paid_to: e.paid_to,
      spent_by: i % 4 === 0 ? "usr_manager" : "usr_owner",
      spent_by_name: i % 4 === 0 ? "Namuli Patricia" : "Ssemakula Andrew",
      spent_at: iso(when),
      receipt_ref: `RCPT-${1000 + i}`,
      is_recurring: e.recurring,
      ...syncCols(iso(when)),
    };
  });

  /* ------------------------------------------------------- stock movements */
  const stockLevels: StockLevel[] = [];
  const stockBatches: StockBatch[] = [];
  const stockMovements: StockMovement[] = [];
  const productUnits: ProductSellingUnit[] = [];

  for (const p of PRODUCTS) {
    productUnits.push(
      ...toProductUnitRows(p, BUSINESS_ID, {
        created_at: iso(at(now, 380, 9)),
        updated_at: iso(at(now, 380, 9)),
      }),
    );
  }

  for (const branch of branches) {
    // Nakawa and Wandegeya hold roughly a third of main-shop stock
    const scale = branch.id === "br_kikuubo" ? 1 : branch.id === "br_nakawa" ? 0.58 : 0.4;
    const reorderScale = branch.id === "br_kikuubo" ? 1 : branch.id === "br_nakawa" ? 0.6 : 0.4;
    for (const p of PRODUCTS) {
      const packs = branch.id === "br_kikuubo" ? p.stock : Math.round(p.stock * scale);
      const unit = defaultSeedUnit(p);
      // Shelf counts live in base units: 61 packs of 2 kg posho is 122 000 g,
      // which is the only number the till and the batch ledger ever touch.
      const qty = packs * unit.multiplier;
      const costPerBase = p.cost_price / unit.multiplier;
      stockLevels.push({
        id: `sl_${branch.id}_${p.id}`,
        business_id: BUSINESS_ID, branch_id: branch.id, product_id: p.id,
        quantity: qty,
        reorder_level: Math.max(1, Math.round(p.reorder_level * reorderScale * unit.multiplier)),
        avg_cost: Math.round(costPerBase),
        avg_cost_per_base_unit: round4(costPerBase),
        updated_at: iso(at(now, 0, Math.min(19, nowHour))),
        sync_status: "synced",
      });

      // Every shelf quantity is explained by a batch. Food and medicine carry
      // a real expiry date; hardware carries none.
      if (qty > 0) {
        const expiryDays = p.expiry_tracked ? EXPIRY_PLAN[p.id] : undefined;
        const receivedAt = at(now, rint(8, 24), 8);
        stockBatches.push({
          id: `bat_${branch.id}_${p.id}`,
          business_id: BUSINESS_ID,
          branch_id: branch.id,
          product_id: p.id,
          supplier_id: p.supplier_id,
          batch_number: `B-${String(1000 + (branch.id.length + p.sku.length) * 7).slice(0, 4)}`,
          expiry_date: expiryDays !== undefined ? dayOnly(at(now, -expiryDays, 9)) : null,
          buying_cost_per_base_unit: round4(costPerBase),
          initial_base_qty: qty,
          remaining_base_qty: qty,
          received_at: dayOnly(receivedAt),
          note: "Opening shelf count",
          ...syncCols(iso(receivedAt)),
        });
      }
    }
  }

  // Seven days of movements for the main branch (one more than the six shifts
  // below, so every closed shift has a complete movement history), walked
  // backwards so the final quantity_after equals the curated on-hand number.
  const recentSales = sales
    .filter((s) => s.branch_id === "br_kikuubo" && s.status === "completed")
    .filter((s) => now.getTime() - new Date(s.sale_at).getTime() < 7 * 86400000)
    .sort((a, b) => new Date(a.sale_at).getTime() - new Date(b.sale_at).getTime());

  const unitsByProduct = new Map<string, number>();
  for (const sale of recentSales) {
    for (const item of saleItems.filter((i) => i.sale_id === sale.id)) {
      // Movements are always in base units — a 2 kg pack is 2 000 of them.
      unitsByProduct.set(
        item.product_id,
        (unitsByProduct.get(item.product_id) ?? 0) + item.base_qty,
      );
    }
  }

  let mvIdx = 0;
  for (const p of PRODUCTS) {
    const mult = defaultSeedUnit(p).multiplier;
    const sold = unitsByProduct.get(p.id) ?? 0;
    const restockPacks = chance(0.5) ? rint(10, 40) : 0;
    const restock = restockPacks * mult;
    let running = p.stock * mult - restock + sold;

    const events: { at: Date; qty: number; type: StockMovement["movement_type"]; note: string; ref?: string; refType?: StockMovement["reference_type"] }[] = [];
    if (restock > 0) {
      events.push({ at: at(now, rint(2, 5), 8), qty: restock, type: "purchase_in", note: "Restock delivered", ref: `GRN-${rint(2000, 2999)}`, refType: "purchase" });
    }
    for (const sale of recentSales) {
      const items = saleItems.filter((i) => i.sale_id === sale.id && i.product_id === p.id);
      for (const item of items) {
        events.push({ at: new Date(sale.sale_at), qty: -item.base_qty, type: "sale_out", note: `Sale ${sale.receipt_no}`, ref: sale.id, refType: "sale" });
      }
    }
    if (p.id === "prd_pvc_pipe_half") {
      events.push({ at: at(now, 3, 16), qty: 0, type: "adjustment", note: "Stock count: 6 pipes missing after lorry offload", refType: "manual" });
    }
    if (p.id === "prd_cough_syrup") {
      events.push({ at: at(now, 4, 18), qty: -1 * mult, type: "expiry_writeoff", note: "Batch 4471 expired — written off", refType: "manual" });
    }
    events.sort((a, b) => a.at.getTime() - b.at.getTime());

    for (const e of events) {
      running += e.qty;
      mvIdx += 1;
      stockMovements.push({
        id: `mv_${String(mvIdx).padStart(5, "0")}`,
        business_id: BUSINESS_ID,
        branch_id: "br_kikuubo",
        product_id: p.id,
        movement_type: e.type,
        quantity: e.qty,
        unit_cost: round4(p.cost_price / mult),
        batch_id: null,
        quantity_after: running,
        reference_type: e.refType ?? null,
        reference_id: e.ref ?? null,
        reason: e.type === "adjustment" ? "Stock count variance" : e.type === "expiry_writeoff" ? "Expired stock" : null,
        note: e.note,
        created_by: "usr_manager",
        created_by_name: "Namuli Patricia",
        occurred_at: iso(e.at),
        device_id: DEVICE_IDS.manager,
        ...syncCols(iso(e.at)),
      });
    }
  }

  /* ---------------------------------------------------------------- EFRIS */
  const efris: EfrisRecord[] = [];
  // The demo opens on the main branch, so its EFRIS queue must not be empty:
  // fiscalise today's main-branch receipts first, then pad from other branches.
  const todayAll = sales.filter((s) => s.status === "completed" && new Date(s.sale_at).toDateString() === now.toDateString());
  const todayMain = todayAll.filter((s) => s.branch_id === BRANCHES[0].id);
  const others = todayAll.filter((s) => s.branch_id !== BRANCHES[0].id);
  const todaySales = [...todayMain.slice(-5), ...others].slice(0, 7);
  todaySales.forEach((sale, i) => {
    const pending = i >= 4;
    const rejected = i === 3;
    efris.push({
      id: `efris_${sale.id}`,
      business_id: BUSINESS_ID,
      branch_id: sale.branch_id,
      sale_id: sale.id,
      invoice_no: pending ? null : `EFRIS-${now.getFullYear()}-${String(40001 + i)}`,
      fiscal_code: pending ? null : `F${rint(100000, 999999)}${rint(10, 99)}`,
      taxable_amount: sale.total - sale.tax_total,
      vat_amount: sale.tax_total,
      total: sale.total,
      status: rejected ? "rejected" : pending ? "pending" : "accepted",
      qr_payload: pending ? null : `URA|${sale.receipt_no}|${sale.total}`,
      submitted_at: pending ? null : iso(new Date(new Date(sale.sale_at).getTime() + 120000)),
      accepted_at: pending || rejected ? null : iso(new Date(new Date(sale.sale_at).getTime() + 240000)),
      rejection_reason: rejected ? "TIN on invoice does not match registered device" : null,
      retry_count: rejected ? 2 : 0,
      ...syncCols(sale.sale_at, { pending }),
    });
  });

  /* ----------------------------------------------------------------- MoMo */
  const momoMessages: MomoMessage[] = [];
  const momoPayments = payments
    .filter((p) => p.method !== "cash" && p.method !== "credit" && new Date(p.paid_at).getTime() > now.getTime() - 3 * 86400000)
    .slice(0, 6);

  momoPayments.forEach((pay, i) => {
    const provider = pay.method === "mtn_momo" ? "mtn" : "airtel";
    const atTime = new Date(pay.paid_at);
    const msgId = `momo_msg_${i + 1}`;
    const name = (pay.momo_sender_name ?? "CUSTOMER").toUpperCase();
    const phone = (pay.momo_sender_phone ?? "0772000000").replace(/^\+?256/, "0");
    const raw = provider === "mtn"
      ? `Y'ello. You have received UGX ${pay.amount.toLocaleString("en-US")} from ${name} ${phone.replace(/^0/, "256")}. Ref: ${pay.reference}. Your new balance is UGX ${rint(180000, 2400000).toLocaleString("en-US")}.`
      : `Airtel Money: You have received UGX ${pay.amount.toLocaleString("en-US")} from ${phone} ${name}. TID ${pay.reference}. Balance UGX ${rint(90000, 900000).toLocaleString("en-US")}.`;
    momoMessages.push({
      id: msgId,
      business_id: BUSINESS_ID,
      provider,
      source: "sms",
      raw_text: raw,
      amount: pay.amount,
      fee: provider === "mtn" ? roundTo(pay.amount * 0.01, 100) : 0,
      balance_after: rint(180000, 2400000),
      transaction_id: pay.reference,
      sender_name: name,
      sender_phone: phone,
      direction: "in",
      confidence: 0.97,
      status: "matched",
      matched_payment_id: pay.id,
      message_at: iso(atTime),
      parsed_at: iso(new Date(atTime.getTime() + 4000)),
      ...syncCols(iso(atTime)),
    });
    pay.momo_message_id = msgId;
    pay.reconciled = true;
  });

  const unmatched = [
    {
      provider: "mtn" as const,
      raw: "Y'ello. You have received UGX 45,000 from NAKATO SARAH 256772345678. Ref: MP882134905. Your new balance is UGX 1,254,300.",
      amount: 45000, name: "NAKATO SARAH", phone: "0772345678", ref: "MP882134905", conf: 0.96,
      status: "parsed" as const, hoursAgo: 3,
    },
    {
      provider: "airtel" as const,
      raw: "Airtel Money: You have received UGX 30,000 from 0759887665 AISHA NABIRYE. TID 7734100221. Balance UGX 486,000.",
      amount: 30000, name: "AISHA NABIRYE", phone: "0759887665", ref: "7734100221", conf: 0.94,
      status: "parsed" as const, hoursAgo: 5,
    },
    {
      provider: "mtn" as const,
      raw: "You have received UGX 120,000 from Ssemakula Andrew 256772401882. Ref: MP771002344. Balance UGX 3,120,400.",
      amount: 120000, name: "SSEMAKULA ANDREW", phone: "0772401882", ref: "MP771002344", conf: 0.91,
      status: "needs_review" as const, hoursAgo: 9,
    },
    {
      provider: "airtel" as const,
      raw: "Airtel Money: UGX 18,500 received from 0703445990. TID 7733990012. Balance UGX 512,000.",
      amount: 18500, name: null, phone: "0703445990", ref: "7733990012", conf: 0.72,
      status: "needs_review" as const, hoursAgo: 26,
    },
  ];

  unmatched.forEach((m, i) => {
    const when = new Date(now.getTime() - m.hoursAgo * 3600000);
    momoMessages.push({
      id: `momo_unmatched_${i + 1}`,
      business_id: BUSINESS_ID,
      provider: m.provider,
      source: "sms",
      raw_text: m.raw,
      amount: m.amount,
      fee: 0,
      balance_after: null,
      transaction_id: m.ref,
      sender_name: m.name,
      sender_phone: m.phone,
      direction: "in",
      confidence: m.conf,
      status: m.status,
      matched_payment_id: null,
      message_at: iso(when),
      parsed_at: iso(new Date(when.getTime() + 5000)),
      ...syncCols(iso(when), { pending: i === 0 }),
    });
  });

  /* --------------------------------------------------------------- escrow */
  const escrow: EscrowTransaction[] = [
    {
      id: "esc_1", business_id: BUSINESS_ID, branch_id: "br_kikuubo",
      sale_id: sales[sales.length - 6]?.id ?? null,
      buyer_name: "Nabweteme Diana", buyer_phone: "0776112233",
      amount: 210000, fee: 4200, status: "held",
      courier: "Boda — Kato (Wandegeya stage)", delivery_note: "Deliver 6 bags Hima cement to Kikoni. Ask for Mama Diana.",
      order_ref: "HX-4K7Q2", release_code_hash: "7323a28791c5c164cc9276c4c3d5ea0b3a2e00728697aa8adb1909d829befc5c", pin_attempts: 0, confirmed_by: null,
      release_code_hint: "••41", held_at: iso(new Date(now.getTime() - 4 * 3600000)),
      released_at: null, refunded_at: null, dispute_reason: null,
      ...syncCols(iso(new Date(now.getTime() - 4 * 3600000))),
    },
    {
      id: "esc_2", business_id: BUSINESS_ID, branch_id: "br_nakawa",
      sale_id: null,
      buyer_name: "Tumusiime Allan", buyer_phone: "0788456123",
      amount: 320000, fee: 6400, status: "held",
      courier: "G4S Uganda",
      delivery_note: "Iron sheets for a school in Kireka. Buyer pays on delivery inspection.",
      order_ref: "HX-9M1TD", release_code_hash: "189b9043fc5fabb4b4e29955ae4e6deaada8e3d0caa52d2418b401c3cbaeb6d8", pin_attempts: 0, confirmed_by: null,
      release_code_hint: "••07", held_at: iso(new Date(now.getTime() - 26 * 3600000)),
      released_at: null, refunded_at: null, dispute_reason: null,
      ...syncCols(iso(new Date(now.getTime() - 26 * 3600000))),
    },
    {
      id: "esc_3", business_id: BUSINESS_ID, branch_id: "br_kikuubo",
      sale_id: null,
      buyer_name: "Kirabo Sandra", buyer_phone: "0700223344",
      amount: 96000, fee: 1900, status: "released",
      courier: "Boda — Sula", delivery_note: "3 crates soda delivered to Bakuli bar.",
      order_ref: "HX-2P8WN", release_code_hash: "b8e72b1ca35c139866eb6ba1f4e2d45629e6c5bf76035bc5203f24a0252d0df2", pin_attempts: 0, confirmed_by: null,
      release_code_hint: "••88", held_at: iso(new Date(now.getTime() - 52 * 3600000)),
      released_at: iso(new Date(now.getTime() - 44 * 3600000)), refunded_at: null, dispute_reason: null,
      ...syncCols(iso(new Date(now.getTime() - 52 * 3600000))),
    },
    {
      id: "esc_4", business_id: BUSINESS_ID, branch_id: "br_wandegeya",
      sale_id: null,
      buyer_name: "Ochieng Peter", buyer_phone: "0759001122",
      amount: 150000, fee: 3000, status: "disputed",
      courier: "Boda — Musa", delivery_note: "Paint delivered short: buyer says 2 tins missing.",
      order_ref: "HX-6R2VK", release_code_hash: "c41563892d8a27d7dec1f454a81de509fdd8b9a88edb77a8fedabac657ac7ebe", pin_attempts: 0, confirmed_by: null,
      release_code_hint: "••63", held_at: iso(new Date(now.getTime() - 70 * 3600000)),
      released_at: null, refunded_at: null,
      dispute_reason: "Buyer reports 2 of 4 paint tins missing in the delivery.",
      ...syncCols(iso(new Date(now.getTime() - 70 * 3600000))),
    },
  ];

  /* ------------------------------------------- make today's rails realistic */
  // A demo where "Airtel Money" reads UGX 0 looks broken. Guarantee that both
  // mobile-money rails took at least one payment at the counter today, by
  // re-railing a later payment rather than inventing money.
  const todayKikuubo = payments.filter(
    (p) =>
      p.branch_id === "br_kikuubo" &&
      p.direction === "in" &&
      new Date(p.paid_at).toDateString() === now.toDateString(),
  );
  for (const rail of ["mtn_momo", "airtel_money"] as const) {
    if (todayKikuubo.some((p) => p.method === rail)) continue;
    const donor =
      todayKikuubo.filter((p) => p.method === "cash").at(-1) ??
      todayKikuubo.filter((p) => p.method === "mtn_momo").at(-1);
    if (!donor) continue;
    const prefix = rail === "mtn_momo" ? "MP" : "AT";
    const tx = `${prefix}${rint(100000000, 999999999)}`;
    donor.method = rail;
    donor.reference = tx;
    donor.provider_tx_id = tx;
    donor.reconciled = true;
    donor.momo_sender_name = donor.momo_sender_name ?? "WALK-IN CUSTOMER";
    donor.momo_sender_phone = donor.momo_sender_phone ?? "0772000111";
  }

  /* --------------------------------------------------------------- shifts */
  // Six closed cash-ups plus the shift that is open right now. Two of the
  // closed shifts are short/over by more than the noise threshold, which is
  // exactly what the theft-alert widget is for.
  const shifts: Shift[] = [];
  const kikuubo = "br_kikuubo";
  const CASHIER = CASHIER_BY_BRANCH[kikuubo];

  const shiftWindow = (from: Date, to: Date) => ({
    payments: payments.filter(
      (p) => p.branch_id === kikuubo && new Date(p.paid_at) >= from && new Date(p.paid_at) <= to,
    ),
    expenses: expenses.filter(
      (e) =>
        e.branch_id === kikuubo &&
        e.payment_method === "cash" &&
        new Date(e.spent_at) >= from &&
        new Date(e.spent_at) <= to,
    ),
  });

  const SHIFT_VARIANCE: Record<number, { amount: number; reason: string | null }> = {
    1: { amount: -45_000, reason: "Cash count short after evening rush. 3 receipts unaccounted for." },
    3: { amount: 12_000, reason: "Over by 12,000 — customer change not collected, corrected next shift." },
    5: { amount: -3_000, reason: null },
  };

  for (const daysAgo of [6, 5, 4, 3, 2, 1]) {
    const openedAt = at(now, daysAgo, 8, 30);
    const closedAt = at(now, daysAgo, 19, 15);
    const win = shiftWindow(openedAt, closedAt);
    const cashIn = win.payments
      .filter((p) => p.method === "cash" && p.direction === "in")
      .reduce((sum, p) => sum + p.amount, 0);
    const cashOut = cashPaidFromDrawer(expenses, kikuubo, openedAt.getTime(), closedAt.getTime());
    const mtn = win.payments
      .filter((p) => p.method === "mtn_momo" && p.direction === "in")
      .reduce((sum, p) => sum + p.amount, 0);
    const airtel = win.payments
      .filter((p) => p.method === "airtel_money" && p.direction === "in")
      .reduce((sum, p) => sum + p.amount, 0);
    const openingFloat = 100_000;
    const expectedCash = openingFloat + cashIn - cashOut;
    const variance = SHIFT_VARIANCE[daysAgo]?.amount ?? 0;

    shifts.push({
      id: `shift_kikuubo_${daysAgo}`,
      business_id: BUSINESS_ID,
      branch_id: kikuubo,
      opened_by: CASHIER.id,
      opened_by_name: CASHIER.name,
      opened_at: iso(openedAt),
      closed_by: "usr_manager",
      closed_by_name: "Namuli Patricia",
      closed_at: iso(closedAt),
      opening_float: openingFloat,
      expected_cash: expectedCash,
      expected_mtn: mtn,
      expected_airtel: airtel,
      counted_cash: expectedCash + variance,
      counted_mtn: mtn,
      counted_airtel: airtel,
      cash_variance: variance,
      momo_variance: 0,
      variance_reason: SHIFT_VARIANCE[daysAgo]?.reason ?? null,
      status: Math.abs(variance) >= 5_000 ? "flagged" : "closed",
      closed_by_role: "manager",
      note: null,
      ...syncCols(iso(closedAt)),
    });
  }

  // Today's shift is still open; the drawer has not been counted yet. It opens
  // just before the first payment of the day, so the cash-up and the day's
  // cashflow cards agree with each other.
  const firstTodayPayment = payments
    .filter((p) => p.branch_id === kikuubo && new Date(p.paid_at).toDateString() === now.toDateString())
    .map((p) => new Date(p.paid_at).getTime())
    .sort((a, b) => a - b)[0];
  const todayOpen = firstTodayPayment
    ? new Date(firstTodayPayment - 10 * 60000)
    : at(now, 0, 8, 30);
  const todayWin = shiftWindow(todayOpen, now);
  const todayCashIn = todayWin.payments
    .filter((p) => p.method === "cash" && p.direction === "in")
    .reduce((sum, p) => sum + p.amount, 0);
  const todayCashOut = cashPaidFromDrawer(expenses, kikuubo, todayOpen.getTime(), now.getTime());
  shifts.push({
    id: "shift_kikuubo_open",
    business_id: BUSINESS_ID,
    branch_id: kikuubo,
    opened_by: CASHIER.id,
    opened_by_name: CASHIER.name,
    opened_at: iso(todayOpen),
    closed_by: null,
    closed_by_name: null,
    closed_at: null,
    opening_float: 100_000,
    expected_cash: 100_000 + todayCashIn - todayCashOut,
    expected_mtn: todayWin.payments
      .filter((p) => p.method === "mtn_momo" && p.direction === "in")
      .reduce((sum, p) => sum + p.amount, 0),
    expected_airtel: todayWin.payments
      .filter((p) => p.method === "airtel_money" && p.direction === "in")
      .reduce((sum, p) => sum + p.amount, 0),
    counted_cash: null,
    counted_mtn: null,
    counted_airtel: null,
    cash_variance: 0,
    momo_variance: 0,
    variance_reason: null,
    status: "open",
    closed_by_role: null,
    note: "Opened by Okello Brian at the counter",
    ...syncCols(iso(todayOpen), { pending: true }),
  });

  /* ------------------------------------------------------------- audit log */
  const audit: AuditLog[] = [];
  let auditIdx = 0;
  const pushAudit = (a: Partial<AuditLog> & { action: AuditLog["action"]; at: Date; table_name: string; record_id: string; reason?: string }) => {
    auditIdx += 1;
    audit.push({
      id: `aud_${String(auditIdx).padStart(4, "0")}`,
      business_id: BUSINESS_ID,
      branch_id: a.branch_id ?? "br_kikuubo",
      actor_id: a.actor_id ?? "usr_manager",
      actor_name: a.actor_name ?? "Namuli Patricia",
      actor_role: a.actor_role ?? "manager",
      action: a.action,
      table_name: a.table_name,
      record_id: a.record_id,
      entity_label: a.entity_label ?? null,
      before: a.before ?? null,
      after: a.after ?? null,
      reason: a.reason ?? null,
      device_id: DEVICE_IDS.manager,
      ip: "196.43.150.22",
      created_at: iso(a.at),
      sync_status: "synced",
    });
  };

  for (const [i, sale] of voidTargets.entries()) {
    pushAudit({
      action: "void", table_name: "sales", record_id: sale.id,
      entity_label: `Receipt ${sale.receipt_no} · UGX ${sale.total.toLocaleString()}`,
      at: new Date(sale.voided_at!), reason: sale.void_reason!,
      before: { status: "completed", total: sale.total },
      after: { status: "voided" },
    });
    if (i === 0) {
      pushAudit({
        action: "permission_denied", table_name: "sales", record_id: sale.id,
        entity_label: "Cashier Okello Brian tried to void a sale",
        at: new Date(new Date(sale.sale_at).getTime() + 20 * 60000),
        actor_id: "usr_cashier_brian", actor_name: "Okello Brian", actor_role: "cashier",
        reason: "role cashier lacks sale.void",
      });
    }
  }

  pushAudit({
    action: "price_change", table_name: "products", record_id: "prd_cement_hima_50kg",
    entity_label: "Hima Cement 50kg", at: at(now, 4, 16),
    before: { sell_price: 34000 }, after: { sell_price: 35000 },
    reason: "Depot price increased by UGX 1,500 per bag",
  });
  pushAudit({
    action: "stock_adjustment", table_name: "stock_movements", record_id: "stock:prd_pvc_pipe_half",
    entity_label: 'PVC Pipe 1/2" — 6 units missing',
    at: at(now, 3, 16), reason: "Physical count variance after lorry offload",
    before: { quantity: 6 }, after: { quantity: 0 },
  });
  pushAudit({
    action: "delete", table_name: "products", record_id: "prd_wheelbarrow",
    entity_label: "Attempted delete of Wheelbarrow", at: at(now, 2, 11),
    actor_id: "usr_cashier_brian", actor_name: "Okello Brian", actor_role: "cashier",
    reason: "role cashier lacks product.delete",
  });
  pushAudit({
    action: "login", table_name: "users_roles", record_id: "usr_owner",
    entity_label: "Owner signed in on Tecno Spark 8C", at: at(now, 0, 7.4),
    actor_id: "usr_owner", actor_name: "Ssemakula Andrew", actor_role: "owner",
  });
  for (const shift of shifts.filter((s) => s.status === "flagged")) {
    pushAudit({
      action: "cash_variance",
      table_name: "shifts",
      record_id: shift.id,
      entity_label: `Shift ${new Date(shift.closed_at!).toLocaleDateString("en-GB")} · Kikuubo · ${
        shift.cash_variance < 0 ? "short" : "over"
      } UGX ${Math.abs(shift.cash_variance).toLocaleString()}`,
      at: new Date(shift.closed_at!),
      actor_id: "usr_manager",
      actor_name: "Namuli Patricia",
      actor_role: "manager",
      reason: shift.variance_reason ?? undefined,
      before: { expected_cash: shift.expected_cash, counted_cash: shift.counted_cash },
      after: { cash_variance: shift.cash_variance, status: "flagged" },
    });
  }
  pushAudit({
    action: "shift_close", table_name: "shifts", record_id: "shift_kikuubo_1",
    entity_label: "Cash-up closed · Kikuubo · 19:15",
    at: at(now, 1, 19, 15),
  });

  pushAudit({
    action: "refund", table_name: "payments", record_id: "pay_refund_1",
    entity_label: "Refund UGX 35,000 · broken padlocks returned",
    at: at(now, 6, 15), reason: "Faulty goods returned with receipt",
  });

  /* -------------------------------------------------------------- devices */
  const devices: Device[] = [
    {
      id: DEVICE_IDS.main, business_id: BUSINESS_ID, branch_id: "br_kikuubo",
      name: "Tecno Spark 8C (counter)", platform: "android", app_version: "1.0.0",
      last_seen_at: iso(now), last_sync_at: iso(new Date(now.getTime() - 4 * 60000)),
    },
    {
      id: DEVICE_IDS.manager, business_id: BUSINESS_ID, branch_id: "br_nakawa",
      name: "Samsung A14 (Patricia)", platform: "android", app_version: "1.0.0",
      last_seen_at: iso(new Date(now.getTime() - 38 * 60000)),
      last_sync_at: iso(new Date(now.getTime() - 41 * 60000)),
    },
    {
      id: DEVICE_IDS.web, business_id: BUSINESS_ID, branch_id: null,
      name: "Office laptop (Chrome)", platform: "web", app_version: "1.0.0",
      last_seen_at: iso(new Date(now.getTime() - 5 * 3600000)),
      last_sync_at: iso(new Date(now.getTime() - 5 * 3600000)),
    },
  ];

  /* ----------------------------------------------------- tax obligations */
  const taxObligations: TaxObligation[] = [
    {
      id: "tax_vat_q4", business_id: BUSINESS_ID, kind: "vat",
      label: "VAT return — Q4 2025", period: "Oct–Dec 2025",
      amount_due: efris.filter((e) => e.status === "accepted").reduce((s, e) => s + e.vat_amount, 0) + 412000,
      due_date: iso(new Date(now.getTime() + 15 * 86400000)), status: "upcoming",
    },
    {
      id: "tax_presumptive", business_id: BUSINESS_ID, kind: "presumptive",
      label: "Presumptive tax — Dec 2025", period: "December 2025",
      amount_due: 120000, due_date: iso(new Date(now.getTime() + 4 * 86400000)), status: "due",
    },
    {
      id: "tax_kcca", business_id: BUSINESS_ID, kind: "local_levy",
      label: "KCCA trading licence 2026", period: "Jan–Dec 2026",
      amount_due: 125000, due_date: iso(new Date(now.getTime() + 26 * 86400000)), status: "upcoming",
    },
    {
      id: "tax_paye", business_id: BUSINESS_ID, kind: "withholding",
      label: "PAYE — November payroll", period: "November 2025",
      amount_due: 68000, due_date: iso(new Date(now.getTime() - 6 * 86400000)), status: "overdue",
    },
  ];

  /* ---------------------------------------------------------------- outbox */
  const pendingSales = sales.filter((s) => s.sync_status === "pending").slice(0, 3);
  const conflictSale = sales.find((s) => s.sync_status === "conflict");
  const outbox: OutboxOp[] = [];
  pendingSales.forEach((s, i) => {
    outbox.push({
      id: `op_${1 + i}`, business_id: BUSINESS_ID, entity: "sales", entity_id: s.id,
      op: "upsert", payload: { receipt_no: s.receipt_no, total: s.total },
      status: "pending", attempts: 0, last_error: null,
      created_at: iso(new Date(now.getTime() - (3 - i) * 60000)), synced_at: null,
    });
  });
  if (conflictSale) {
    // Starts queued. The first sync attempt will come back as a version
    // conflict, which is exactly the state the sync drawer is built for.
    outbox.push({
      id: "op_conflict", business_id: BUSINESS_ID, entity: "sales", entity_id: conflictSale.id,
      op: "upsert", payload: { receipt_no: conflictSale.receipt_no, total: conflictSale.total },
      status: "pending", attempts: 2, last_error: null,
      created_at: iso(new Date(now.getTime() - 12 * 60000)), synced_at: null,
    });
  }

  /* --------------------------------------------------------------- suppliers */
  const suppliers: Supplier[] = SUPPLIERS.map((sup, i) => ({
    id: sup.id,
    business_id: BUSINESS_ID,
    name: sup.name,
    contact_name: sup.contact,
    phone: sup.phone,
    district: sup.district,
    terms: sup.terms,
    lead_days: sup.lead_days,
    is_active: true,
    notes: null,
    ...syncCols(iso(at(now, 300 - i * 3, 9)), { pending: false }),
  }));

  const supplierById = new Map(suppliers.map((sup) => [sup.id, sup]));
  const poItems = (ids: string[], qty: (p: (typeof PRODUCTS)[number]) => number) =>
    ids
      .map((id) => PRODUCTS.find((p) => p.id === id)!)
      .map((p) => ({
        product_id: p.id,
        name: p.name,
        sku: p.sku,
        unit: p.unit,
        quantity: qty(p),
        unit_cost: p.cost_price,
      }));

  // Two orders sit in the purchase book: one already sent to Situku on Monday
  // and one draft the owner was still building when the shop got busy.
  const poSituku = supplierById.get("sup_situku")!;
  const poHima = supplierById.get("sup_hima")!;
  const po1Items = poItems(
    ["prd_ironsheet_g28", "prd_padlock_50mm", "prd_pvc_pipe_half", "prd_wheelbarrow"],
    (p) => p.reorder_level * 2,
  );
  const po2Items = poItems(["prd_cement_hima_50kg"], (p) => p.reorder_level * 2);

  const purchaseOrders: PurchaseOrder[] = [
    {
      id: "po_0001", business_id: BUSINESS_ID, branch_id: "br_kikuubo",
      supplier_id: poSituku.id, supplier_name: poSituku.name, po_no: "PO-0001",
      status: "sent", channel: "whatsapp", items: po1Items,
      item_count: po1Items.length,
      total: po1Items.reduce((s, i) => s + i.quantity * i.unit_cost, 0),
      message: "[message archived at send time]", note: "Deliver to Kikuubo shop before Friday",
      created_by: "usr_owner", created_by_name: STAFF_BY_ROLE.owner.name,
      sent_at: iso(at(now, 3, 11)), received_at: null,
      created_at: iso(at(now, 3, 10, 40)), updated_at: iso(at(now, 3, 11)),
    },
    {
      id: "po_0002", business_id: BUSINESS_ID, branch_id: "br_kikuubo",
      supplier_id: poHima.id, supplier_name: poHima.name, po_no: "PO-0002",
      status: "draft", channel: "manual", items: po2Items,
      item_count: po2Items.length,
      total: po2Items.reduce((s, i) => s + i.quantity * i.unit_cost, 0),
      message: "[draft — not sent]", note: null,
      created_by: "usr_owner", created_by_name: STAFF_BY_ROLE.owner.name,
      sent_at: null, received_at: null,
      created_at: iso(at(now, 1, 17, 20)), updated_at: iso(at(now, 1, 17, 20)),
    },
  ];

  /* ---------------------------------------------------------- platform side */
  // The sample shop is a paying pro_shop tenant, mid-period, with SMS credits
  // left and a field agent on record. Maintenance is OFF and the minimum version
  // is below this build, so the guardrail never interferes with the demo — the
  // rules themselves are exercised by tests/platform.test.ts, not by a trick row.
  const platformConfig: PlatformConfig = {
    id: "platform",
    maintenance_mode: false,
    maintenance_message: null,
    maintenance_ends_at: null,
    min_supported_app_version: "0.1.0",
    announcement_banner: null,
    support_phone: null,
    updated_by: null,
    updated_at: iso(at(now, 0, 6)),
  };

  const subscription: BusinessSubscription = {
    id: "sub_kampala_central",
    business_id: BUSINESS_ID,
    plan_tier: "pro_shop",
    status: "active",
    billing_cycle: "monthly",
    trial_ends_at: null,
    current_period_start: iso(at(now, 12, 0)),
    current_period_end: iso(at(now, -18, 0)),
    amount_ugx: 49_000,
    balance_ugx: 0,
    sms_credits_balance: 214,
    sms_credits_reset_at: iso(at(now, -18, 0)),
    onboarded_by_agent_code: "AGT-KLA-014",
    suspended_at: null,
    suspended_reason: null,
    last_payment_at: iso(at(now, 12, 14, 6)),
    created_at: iso(at(now, 380, 9)),
    updated_at: iso(at(now, 12, 14, 6)),
  };

  // Two renewals already paid: the billing history a shop can point at when a
  // deduction is questioned.
  const subscriptionPayments: SubscriptionPayment[] = [
    {
      id: "subpay_0002", business_id: BUSINESS_ID, subscription_id: subscription.id,
      amount_ugx: 49_000, method: "mtn_momo", status: "confirmed",
      payer_phone: "+256772401882", provider_tx_id: "MP241206.1412.A88213",
      period_start: iso(at(now, 12, 0)), period_end: iso(at(now, -18, 0)),
      requested_by: "usr_owner", confirmed_by: null, confirmed_at: iso(at(now, 12, 14, 6)),
      failure_reason: null, note: "Renewal confirmed by platform",
      created_at: iso(at(now, 12, 14, 2)), updated_at: iso(at(now, 12, 14, 6)),
    },
    {
      id: "subpay_0001", business_id: BUSINESS_ID, subscription_id: subscription.id,
      amount_ugx: 49_000, method: "airtel_money", status: "confirmed",
      payer_phone: "+256772401882", provider_tx_id: "AM241106.0901.B11742",
      period_start: iso(at(now, 42, 0)), period_end: iso(at(now, 12, 0)),
      requested_by: "usr_owner", confirmed_by: null, confirmed_at: iso(at(now, 42, 9, 4)),
      failure_reason: null, note: null,
      created_at: iso(at(now, 42, 9, 1)), updated_at: iso(at(now, 42, 9, 4)),
    },
  ];

  // One conflict the shop reported and the platform closed, one still open —
  // exactly the state a support desk expects a live shop to be in.
  const healthLogs: SystemHealthLog[] = [
    {
      log_id: "health_0001", business_id: BUSINESS_ID, device_id: DEVICE_IDS.main,
      app_version: "0.1.0", severity: "warning",
      error_summary: "Offline sync conflict: stock was already deducted for sale 0007",
      error_detail: { entity: "stock_movements", op: "op_conflict", retryable: false },
      resolved_at: iso(at(now, 2, 11)), resolved_by: null,
      resolution_note: "Stock recounted at the counter; conflict discarded.",
      created_at: iso(at(now, 3, 16)),
    },
    {
      log_id: "health_0002", business_id: BUSINESS_ID, device_id: DEVICE_IDS.manager,
      app_version: "0.1.0", severity: "warning",
      error_summary: "MoMo webhook not received: transaction MP241206.1633.C55012",
      error_detail: { provider: "mtn_momo", transaction_id: "MP241206.1633.C55012" },
      resolved_at: null, resolved_by: null, resolution_note: null,
      created_at: iso(at(now, 1, 9)),
    },
  ];


  /* ---------------------------------------------------------------- marketing */

  /**
   * The marketing module's demo data.
   *
   * One counter code and two tables — the smallest set that makes the "which
   * station did this come from?" question answerable. Scan counts are seeded so a
   * freshly opened module shows that the codes have been used rather than a row
   * of zeroes.
   */
  const qr_stations: QrStation[] = [
    { name: "Counter", kind: "counter", code: "counter", scans: 34 },
    { name: "Table 1", kind: "table", code: "table-1", scans: 21 },
    { name: "Table 2", kind: "table", code: "table-2", scans: 12 },
  ].map((station, index) => ({
    id: `qr_${station.code}`,
    business_id: BUSINESS_ID,
    branch_id: "br_kikuubo",
    name: station.name,
    kind: station.kind as QrStation["kind"],
    code: station.code,
    is_active: true,
    scan_count: station.scans,
    ...syncCols(iso(at(now, 21 - index, 9))),
  }));

  const rewardIssuedAt = iso(at(now, 3, 11));
  const rewardRedeemedAt = iso(at(now, 2, 15));

  const reward_redemptions: RewardRedemption[] = [
    {
      id: "rwd_demo_active",
      business_id: BUSINESS_ID,
      branch_id: "br_kikuubo",
      customer_id: "cus_nakato",
      customer_name: "Nakato Sarah",
      code: "HAX4K9",
      reward_label: "a free 500ml soda on your next visit",
      status: "ACTIVE",
      issued_at: rewardIssuedAt,
      expires_at: rewardExpiry(rewardIssuedAt, 7),
      redeemed_at: null,
      redeemed_by: null,
      redeemed_by_name: null,
      shift_id: null,
      station_code: "table-1",
      ...syncCols(rewardIssuedAt),
    },
    {
      id: "rwd_demo_used",
      business_id: BUSINESS_ID,
      branch_id: "br_kikuubo",
      customer_id: "cus_mukasa",
      customer_name: "Mukasa John",
      code: "HAXR2T",
      reward_label: "a free 500ml soda on your next visit",
      status: "REDEEMED",
      issued_at: iso(at(now, 6, 10)),
      expires_at: rewardExpiry(iso(at(now, 6, 10)), 7),
      redeemed_at: rewardRedeemedAt,
      redeemed_by: "usr_cashier_brian",
      redeemed_by_name: "Okello Brian",
      shift_id: shifts[0]?.id ?? null,
      station_code: "counter",
      ...syncCols(rewardRedeemedAt),
    },
  ];

  const sms_campaigns: SmsCampaign[] = [
    {
      id: "cmp_demo_weekly",
      business_id: BUSINESS_ID,
      name: "Weekly special",
      template: "weekly",
      body: "[Name], this week at [Business]: [Offer]. Valid until [Date].",
      audience: "all_opted_in",
      status: "SENT",
      scheduled_at: null,
      sent_at: iso(at(now, 5, 10)),
      recipients: 4,
      segments: 1,
      credits: 4,
      blocked_reason: null,
      created_by: "usr_owner",
      created_by_name: "Ssemakula Andrew",
      ...syncCols(iso(at(now, 5, 10))),
    },
    {
      id: "cmp_demo_slow",
      business_id: BUSINESS_ID,
      name: "Slow hour — 4 PM buy 1 get 1 free",
      template: "slow_hour",
      body: "Quiet today? From 4 PM to 7 PM, enjoy [Offer] at [Business]. Come through — we saved you a seat.",
      audience: "regulars",
      status: "DRAFT",
      scheduled_at: null,
      sent_at: null,
      recipients: 3,
      segments: 1,
      credits: 3,
      blocked_reason: null,
      created_by: "usr_owner",
      created_by_name: "Ssemakula Andrew",
      ...syncCols(iso(at(now, 1, 9))),
    },
  ];

  const sms_messages: SmsMessage[] = ["cus_nakato", "cus_aisha", "cus_kato"].map((customerId, index) => {
    const customer = customers.find((row) => row.id === customerId);
    const sentAt = iso(at(now, 5, 10 + index * 0.01));
    return {
      id: `sms_demo_${index + 1}`,
      business_id: BUSINESS_ID,
      campaign_id: "cmp_demo_weekly",
      customer_id: customerId,
      phone: customer?.phone ?? "",
      body: "This week at Sample Shop: a free 500ml soda on your next visit. Reply STOP to opt out.",
      status: "SENT" as const,
      provider: "demo",
      provider_ref: `demo-seed-${index + 1}`,
      error: null,
      sent_at: sentAt,
      ...syncCols(sentAt),
    };
  });

  /**
   * The published menu, built by the same function the shop's "Publish" button
   * calls — so the demo payload cannot drift from the code that produces a real
   * one, and a price edited in the catalogue shows the difference tomorrow.
   */
  const menuBusiness: Business = { ...business, settings: { ...business.settings } };
  const public_menus: PublicMenu[] = [
    {
      id: `menu_${BUSINESS_ID}`,
      business_id: BUSINESS_ID,
      slug: "sample-shop",
      payload: buildMenuPayload({
        business: menuBusiness,
        branch: branches[0],
        products,
        levels: stockLevels,
        categories,
        stations: qr_stations,
        now,
      }),
      published_at: iso(at(now, 0, 8)),
      published_by: "usr_owner",
      item_count: products.filter((product) => product.show_on_qr_menu !== false).length,
      ...syncCols(iso(at(now, 0, 8))),
    },
  ];

  return {
    businesses: [business], branches, users_roles, categories, products,
    product_units: productUnits, category_templates: CATEGORY_TEMPLATES,
    stock_levels: stockLevels, stock_batches: stockBatches, stock_movements: stockMovements,
    sales, sale_items: saleItems, payments, customers,
    customers_credit_ledger: creditEntries, expenses,
    momo_parsed_messages: momoMessages, efris_tax_records: efris,
    escrow_transactions: escrow, audit_logs: audit, devices,
    tax_obligations: taxObligations, tax_postings: taxPostings, shifts,
    staff_sessions, outbox,
    suppliers, purchase_orders: purchaseOrders,
    platform_config: [platformConfig],
    business_subscriptions: [subscription],
    subscription_payments: subscriptionPayments,
    system_health_logs: healthLogs,
    qr_stations,
    reward_redemptions,
    sms_campaigns,
    sms_messages,
    public_menus,
  };
}

export { SUPPLIERS };

/* ------------------------------------------------------ marketing demo data */

/**
 * Menu copy for a handful of lines. The rest keep their shelf name, which is what
 * a duka menu mostly looks like — one sentence for the thing the shop wants to
 * sell, nothing for the salt.
 */
const MENU_COPY: Record<string, string> = {
  prd_soda_coke_500ml: "Chilled, straight from the chiller. Ask for a cold one.",
  prd_soda_sprite_500ml: "Cold Sprite, 500ml returnable bottle.",
  prd_water_rwenzori_500ml: "Sealed Rwenzori mineral water.",
  prd_milk_fresh_500ml: "Fresh dairy, delivered this morning.",
  prd_bread_top_400g: "Baked today. Sliced on request.",
  prd_blueband_250g: "Margarine, 250g tub.",
};

/** One line kept off the public menu, so the toggle has both states to show. */
const MENU_HIDDEN = new Set(["prd_cement_nyati_50kg"]);

/**
 * What each seeded customer looks like to the CRM.
 *
 * Deliberately uneven: two QR leads, one customer who texted STOP, a birthday
 * inside the next week (so `birthday_week` is not an empty screen on a fresh
 * install), and a mix of visit counts so the audience presets differ from each
 * other on the day the demo is opened.
 */
const CRM_PROFILES: Record<
  string,
  {
    email?: string | null;
    dob?: string | null;
    source?: "QR_SCAN" | "TILL_CREDIT" | "MANUAL_ENTRY";
    opt_in?: boolean;
    opt_out?: boolean;
    visits?: number;
    spent?: number;
    tags?: string[];
  }
> = {
  cus_nakato: {
    email: "sarah.nakato@example.com",
    dob: "12-09",
    source: "QR_SCAN",
    opt_in: true,
    visits: 6,
    spent: 486_000,
    tags: ["Regular", "VIP"],
  },
  cus_aisha: {
    email: "aisha.nabirye@example.com",
    dob: "03-14",
    source: "TILL_CREDIT",
    opt_in: true,
    visits: 9,
    spent: 1_240_000,
    tags: ["Regular", "VIP", "Credit Customer"],
  },
  cus_mukasa: {
    source: "TILL_CREDIT",
    opt_in: true,
    visits: 3,
    spent: 210_000,
    tags: ["Regular", "Credit Customer"],
  },
  cus_namusoke: {
    dob: "07-22",
    source: "TILL_CREDIT",
    opt_in: true,
    visits: 2,
    spent: 96_000,
    tags: ["First-Timer"],
  },
  cus_ssempala: {
    source: "TILL_CREDIT",
    opt_in: false,
    opt_out: true,
    visits: 4,
    spent: 158_000,
    tags: ["Regular", "Credit Customer"],
  },
  cus_kato: {
    source: "TILL_CREDIT",
    opt_in: true,
    visits: 5,
    spent: 720_000,
    tags: ["Regular", "Credit Customer"],
  },
};
