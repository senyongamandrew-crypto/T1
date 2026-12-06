"use client";

import Dexie, { type Table } from "dexie";
import type {
  AuditLog,
  Branch,
  Business,
  Category,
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
  Product,
  ProductBatch,
  PurchaseOrder,
  Sale,
  SaleItem,
  Shift,
  StockLevel,
  StockMovement,
  Supplier,
  TaxObligation,
  UserRoleRecord,
} from "@/types/domain";
import { DB_NAME, SCHEMA_VERSION, STORES } from "./schema";

export class HaxDatabase extends Dexie {
  businesses!: Table<Business, string>;
  branches!: Table<Branch, string>;
  users_roles!: Table<UserRoleRecord, string>;
  categories!: Table<Category, string>;
  products!: Table<Product, string>;
  stock_levels!: Table<StockLevel, string>;
  product_batches!: Table<ProductBatch, string>;
  stock_movements!: Table<StockMovement, string>;
  sales!: Table<Sale, string>;
  sale_items!: Table<SaleItem, string>;
  payments!: Table<Payment, string>;
  customers!: Table<Customer, string>;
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
  outbox!: Table<OutboxOp, string>;
  meta!: Table<MetaRow, string>;

  constructor() {
    super(DB_NAME);
    this.version(SCHEMA_VERSION).stores(STORES);
  }
}

let _db: HaxDatabase | null = null;

/** Lazy singleton — safe during SSR where indexedDB does not exist. */
export function getDb(): HaxDatabase {
  if (typeof window === "undefined") {
    throw new Error("getDb() is client-only. Guard with a mounted check.");
  }
  if (!_db) _db = new HaxDatabase();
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
