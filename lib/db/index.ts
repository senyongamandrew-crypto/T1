"use client";

import Dexie, { type Table } from "dexie";
import type {
  AuditLog,
  Branch,
  Business,
  Category,
  CrateDeposit,
  CreditEntry,
  Customer,
  Device,
  EfrisRecord,
  EscrowTransaction,
  Expense,
  MetaRow,
  MomoMessage,
  OutboxOp,
  Payment,
  CategoryTemplate,
  Product,
  ProductSellingUnit,
  PurchaseOrder,
  Sale,
  SaleItem,
  Shift,
  StockBatch,
  LoyaltyConfig,
  LoyaltyLedger,
  CoreDepositRule,
  CoreLedgerEntry,
  BayJob,
  BayTariff,
  FuelTank,
  MeteredService,
  OrderSlip,
  OrderSlipItem,
  OrderStation,
  PumpNozzle,
  PumpShiftReading,
  Recipe,
  RecipeIngredient,
  ServiceBay,
  StaffCommission,
  TableTab,
  TableTabLine,
  TimedSession,
  TradeInTicket,
  WarrantyPolicy,
  WarrantyRecord,
  ShelfLocation,
  StockLevel,
  TesterRecord,
  StockMovement,
  Supplier,
  TaxObligation,
  UserRoleRecord,
  BusinessSubscription,
  PlatformConfig,
  SubscriptionPayment,
  SystemHealthLog,
  ServiceTicket,
  FloatShift,
  StaffSession,
  SupplierInvoice,
  TaxPosting,
  TaxRule,
  MarketingSettings,
  PublicMenu,
  QrStation,
  RewardRedemption,
  SmsCampaign,
  SmsMessage,
} from "@/types/domain";
import {
  DB_NAME,
  SCHEMA_VERSION,
  STORES,
  STORES_V5,
  STORES_V6,
  STORES_V7,
  STORES_V8,
  STORES_V9,
  STORES_V10,
  STORES_V11,
  STORES_V12,
  STORES_V13,
  STORES_V14,
  STORES_V15,
  STORES_V16,
  STORES_V17,
  STORES_V18,
  STORES_V19,
  STORES_V20,
  STORES_V21,
} from "./schema";
import { currentWorkspace, databaseNameFor } from "./workspace";

export class HaxDatabase extends Dexie {
  businesses!: Table<Business, string>;
  branches!: Table<Branch, string>;
  users_roles!: Table<UserRoleRecord, string>;
  categories!: Table<Category, string>;
  products!: Table<Product, string>;
  product_units!: Table<ProductSellingUnit, string>;
  category_templates!: Table<CategoryTemplate, string>;
  stock_levels!: Table<StockLevel, string>;
  stock_batches!: Table<StockBatch, string>;
  stock_movements!: Table<StockMovement, string>;
  sales!: Table<Sale, string>;
  sale_items!: Table<SaleItem, string>;
  /** v13: the empties the shop is holding money against. */
  crate_deposits!: Table<CrateDeposit, string>;
  /** v14: sealed stock opened as a tester, and how it ended. */
  testers!: Table<TesterRecord, string>;
  /** v15: the shelves, aisles and bins stock actually lives in. */
  shelf_locations!: Table<ShelfLocation, string>;
  /** v16: the loyalty rules (one per branch) and the append-only points ledger. */
  loyalty_config!: Table<LoyaltyConfig, string>;
  loyalty_ledger!: Table<LoyaltyLedger, string>;
  /** v17: warranty policies, the record per serial, and trade-in tickets. */
  warranty_policies!: Table<WarrantyPolicy, string>;
  warranty_records!: Table<WarrantyRecord, string>;
  trade_ins!: Table<TradeInTicket, string>;
  core_deposit_rules!: Table<CoreDepositRule, string>;
  core_ledger_entries!: Table<CoreLedgerEntry, string>;
  metered_services!: Table<MeteredService, string>;
  timed_sessions!: Table<TimedSession, string>;
  /** v20: the pass (stations, tabs, slips) and the recipe book. */
  order_stations!: Table<OrderStation, string>;
  table_tabs!: Table<TableTab, string>;
  table_tab_lines!: Table<TableTabLine, string>;
  order_slips!: Table<OrderSlip, string>;
  order_slip_items!: Table<OrderSlipItem, string>;
  recipes!: Table<Recipe, string>;
  recipe_ingredients!: Table<RecipeIngredient, string>;
  /** v20: the forecourt and the pumps. */
  service_bays!: Table<ServiceBay, string>;
  bay_tariffs!: Table<BayTariff, string>;
  bay_jobs!: Table<BayJob, string>;
  fuel_tanks!: Table<FuelTank, string>;
  pump_nozzles!: Table<PumpNozzle, string>;
  pump_shift_readings!: Table<PumpShiftReading, string>;
  staff_commissions!: Table<StaffCommission, string>;
  payments!: Table<Payment, string>;
  customers!: Table<Customer, string>;
  /** v21: the marketing module — codes, rewards, blasts, the published menu. */
  qr_stations!: Table<QrStation, string>;
  reward_redemptions!: Table<RewardRedemption, string>;
  sms_campaigns!: Table<SmsCampaign, string>;
  sms_messages!: Table<SmsMessage, string>;
  public_menus!: Table<PublicMenu, string>;
  customers_credit_ledger!: Table<CreditEntry, string>;
  expenses!: Table<Expense, string>;
  momo_parsed_messages!: Table<MomoMessage, string>;
  efris_tax_records!: Table<EfrisRecord, string>;
  escrow_transactions!: Table<EscrowTransaction, string>;
  audit_logs!: Table<AuditLog, string>;
  devices!: Table<Device, string>;
  suppliers!: Table<Supplier, string>;
  purchase_orders!: Table<PurchaseOrder, string>;
  tax_obligations!: Table<TaxObligation, string>;
  shifts!: Table<Shift, string>;
  /** v9: jobs and floats — see schema.ts. */
  service_tickets!: Table<ServiceTicket, string>;
  float_shifts!: Table<FloatShift, string>;
  /** v10: what the shop owes suppliers. */
  supplier_invoices!: Table<SupplierInvoice, string>;
  tax_rules!: Table<TaxRule, string>;
  tax_postings!: Table<TaxPosting, string>;
  staff_sessions!: Table<StaffSession, string>;
  outbox!: Table<OutboxOp, string>;
  /** Server-owned platform mirrors (0010_platform.sql). */
  platform_config!: Table<PlatformConfig, string>;
  business_subscriptions!: Table<BusinessSubscription, string>;
  subscription_payments!: Table<SubscriptionPayment, string>;
  system_health_logs!: Table<SystemHealthLog, string>;
  meta!: Table<MetaRow, string>;

  /**
   * `name` defaults to the shop's database. The sandbox workspace
   * (`lib/db/workspace.ts`) passes its own name, so nothing it writes can touch
   * the shop's tables.
   */
  constructor(name: string = DB_NAME) {
    super(name);
    this.version(5).stores(STORES_V5);
    this.version(6)
      .stores(STORES_V6)
      .upgrade(async (tx) => {
        // v5 → v6: `product_batches` becomes `stock_batches` with base-unit
        // quantities and a four-decimal per-base-unit cost. Existing rows keep
        // their numbers (a v5 quantity was already counted in the product's
        // own package) and gain the new bookkeeping fields.
        const legacy = tx.table("product_batches");
        const rows = (await legacy.toArray()) as Record<string, unknown>[];
        if (rows.length && tx.db.tables.some((t) => t.name === "stock_batches")) {
          await tx
            .table("stock_batches")
            .bulkPut(
              rows.map((row) => ({
                ...row,
                supplier_id: (row.supplier_id as string | null) ?? null,
                batch_number: (row.batch_number as string | null) ?? (row.batch_no as string | null) ?? null,
                buying_cost_per_base_unit: Number(row.buying_cost_per_base_unit ?? row.cost_price ?? 0),
                initial_base_qty: Number(row.initial_base_qty ?? row.quantity ?? 0),
                remaining_base_qty: Number(row.remaining_base_qty ?? row.quantity ?? 0),
                note: (row.note as string | null) ?? null,
                sync_status: (row.sync_status as string | null) ?? "synced",
                version: Number(row.version ?? 1),
                updated_at: (row.updated_at as string | null) ?? (row.created_at as string | null) ?? new Date().toISOString(),
                deleted_at: (row.deleted_at as string | null) ?? null,
                last_device_id: (row.last_device_id as string | null) ?? null,
              })),
            );
        }
      });
    // v7 drops the copied-out store. Deleting it here (rather than in v6)
    // keeps the rows readable while the copy above is still running.
    this.version(7).stores(STORES_V7);
    // v8 is additive: four platform mirrors, no existing store touched, so an
    // upgrade cannot lose a shop's rows.
    this.version(8).stores(STORES_V8);
    // v9 is additive in the same way: two new stores for the service shapes.
    // No upgrade function, because there is nothing to transform — a shop that
    // never uses them simply has two empty tables.
    this.version(9).stores(STORES_V9);
    // v10 is additive: supplier invoices (the shop's payables). Again no
    // upgrade function — a shop that pays cash on delivery simply never writes
    // a row.
    this.version(10).stores(STORES_V10);
    // v11 is additive: the tax pair. No upgrade function. Existing sales keep
    // the tax they were charged (sale_items already carry the snapshot columns),
    // and a shop that never opens the tax tab simply has two empty tables — the
    // engine falls back to standard 18% inclusive when no rule matches.
    this.version(11).stores(STORES_V11);
    // v12 is additive too: the staff session log. A shop that never enables the
    // shared-device PIN lock still writes one session per sign-in, because the
    // audit trail and the shift both point at it.
    this.version(12).stores(STORES_V12);
    // v13 is additive: refundable empties. A shop that never takes a deposit
    // simply never writes here; a shop that turns the switch off keeps every
    // held row refundable, because turning a feature off is a UI act.
    this.version(13).stores(STORES_V13);
    // v14 is additive: tester / opened stock. The rows are the explanation for
    // stock that left the shelf without a sale, so they are never deleted —
    // a closed tester keeps its cost, its opener and its closing note.
    this.version(14).stores(STORES_V14);
    // v15 is additive: shelf / aisle locations. The products table only gains
    // optional columns (`shelf_location_id`, the two shelf counts and the refill
    // point), so a phone upgrading here keeps every row it had and simply gains
    // a store to point them at.
    this.version(15).stores(STORES_V15);
    // v16 is additive: loyalty rules and the points ledger. A shop that never
    // turns the programme on has two empty tables; a shop that turns it off
    // keeps every point it ever wrote, because switching a feature off is a UI
    // act and a balance is a promise to a customer.
    this.version(16).stores(STORES_V16);
    // v17 is additive: warranty policies, the record per serial, and trade-ins.
    // A shop that sells nothing with a serial has three empty tables; a shop
    // that stops offering warranties keeps every promise it already made.
    this.version(17).stores(STORES_V17);
    // v18 is additive: the refundable core on an old part, and the rows that
    // chase it. A shop that never sells a core has two empty tables.
    this.version(18).stores(STORES_V18);
    // v19 is additive too: per-page price lists and timed sessions. A shop that
    // sells neither has two empty tables, and switching the feature off never
    // touches a stored price list or a minute already billed.
    this.version(19).stores(STORES_V19);
    // v20 is additive: the kitchen pass, the recipe book, the service bays and
    // the fuel pumps. A shop that runs none of them has thirteen empty tables,
    // and switching one off never touches a slip, a recipe, a bay or a meter.
    this.version(20).stores(STORES_V20);
    // v21 is additive: QR stations, welcome rewards, SMS campaigns and messages,
    // and the published menu snapshot. A shop on the free plan never writes a
    // row; a shop that drops back to it keeps every code it already issued,
    // because a reward a customer was promised is not the plan's to withdraw.
    this.version(21).stores(STORES_V21);
  }
}

let _db: HaxDatabase | null = null;

/** Lazy singleton — safe during SSR where indexedDB does not exist. */
export function getDb(): HaxDatabase {
  if (typeof window === "undefined") {
    throw new Error("getDb() is client-only. Guard with a mounted check.");
  }
  // Resolved once, when the singleton is built: the tab's workspace decides which
  // database is opened. Entering the sandbox reloads the page for this reason.
  if (!_db) _db = new HaxDatabase(databaseNameFor(currentWorkspace()));
  return _db;
}

export function hasIndexedDb(): boolean {
  return typeof window !== "undefined" && "indexedDB" in window;
}

/** Read a meta value (seed version, last pull cursor…). */
export async function getMeta<T = unknown>(key: string): Promise<T | undefined> {
  const row = await getDb().meta.get(key);
  return row?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown) {
  await getDb().meta.put({ key, value, updated_at: new Date().toISOString() });
}

export * from "./schema";
