-- ============================================================================
--  HAX · 0001_init.sql
--  Core schema for an offline-first, multi-tenant business OS.
--
--  Design rules (read before changing anything):
--   1. Every money column is BIGINT in whole UGX shillings. No floats, ever.
--   2. Every mutable row carries the sync block:
--        sync_status | version | created_at | updated_at | deleted_at | last_device_id
--      so a phone that has been offline for a week can be reconciled.
--   3. Financial rows (sales, sale_items, payments, stock_movements,
--      credit ledger, audit_logs) are APPEND-ONLY. Corrections are new rows.
--   4. Quantities live in stock_levels (derived) + stock_movements (truth).
--   5. Tenant isolation is enforced with RLS in 0002_rls.sql, not in the app.
--
--  Target: PostgreSQL 15+ / Supabase compatible.
-- ============================================================================

create extension if not exists "pgcrypto";
create extension if not exists "pg_trgm";

-- Supabase provides auth.users + auth.uid(). These stubs let the schema run
-- on a plain local Postgres for development and CI.
create schema if not exists auth;

do $$
begin
  if to_regclass('auth.users') is null then
    create table auth.users (
      id uuid primary key default gen_random_uuid(),
      email text unique,
      phone text,
      created_at timestamptz not null default now()
    );
  end if;

  if not exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'auth' and p.proname = 'uid'
  ) then
    create function auth.uid() returns uuid
    language sql stable
    as $fn$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $fn$;
  end if;
end
$$;

-- ============================================================================
--  ENUMERATED DOMAIN VOCABULARY  (mirrored in lib/domain.ts)
-- ============================================================================

create type user_role            as enum ('owner', 'manager', 'cashier');
create type business_type        as enum ('retail_shop', 'wholesaler', 'pharmacy', 'hardware', 'social_commerce', 'restaurant', 'mixed');
create type product_unit         as enum ('pcs', 'kg', 'g', 'litre', 'ml', 'box', 'crate', 'pack', 'tablet', 'roll', 'bag');

create type sync_status          as enum ('pending', 'synced', 'conflict');
create type sale_status          as enum ('completed', 'parked', 'voided', 'refunded');
create type sale_channel         as enum ('walk_in', 'whatsapp', 'phone_call', 'delivery', 'market_day');
create type payment_status       as enum ('paid', 'partial', 'unpaid');
create type payment_method       as enum ('cash', 'mtn_momo', 'airtel_money', 'credit', 'escrow');
create type payment_direction    as enum ('in', 'out');

create type stock_movement_type  as enum ('opening_balance', 'purchase_in', 'sale_out', 'return_in', 'adjustment', 'damage', 'expiry_writeoff', 'transfer_in', 'transfer_out');
create type reference_type       as enum ('sale', 'purchase', 'transfer', 'manual', 'return');

create type credit_entry_type    as enum ('credit_sale', 'repayment', 'adjustment', 'writeoff');
create type expense_category     as enum ('stock_purchase', 'rent', 'utilities', 'transport', 'salaries', 'airtime_data', 'licensing', 'tax', 'security', 'other');

create type momo_provider        as enum ('mtn', 'airtel');
create type momo_message_status  as enum ('parsed', 'needs_review', 'matched', 'ignored');
create type momo_source          as enum ('sms', 'notification', 'manual', 'csv_import');

create type efris_status         as enum ('pending', 'submitted', 'accepted', 'rejected', 'not_required');
create type escrow_status        as enum ('held', 'released', 'refunded', 'disputed', 'expired');
create type tax_kind             as enum ('vat', 'income', 'presumptive', 'local_levy', 'withholding');
create type tax_status           as enum ('upcoming', 'due', 'paid', 'overdue');
create type audit_action         as enum ('insert', 'update', 'delete', 'void', 'refund', 'login', 'logout', 'sync_conflict', 'permission_denied', 'price_change', 'stock_adjustment');
create type outbox_status        as enum ('pending', 'applied', 'conflict', 'rejected');

-- ============================================================================
--  TENANCY  ·  businesses → branches → memberships
-- ============================================================================

create table businesses (
  id              uuid primary key default gen_random_uuid(),
  name            text        not null check (length(trim(name)) between 2 and 120),
  legal_name      text,
  tin             text        check (tin ~ '^[0-9]{10}$'),          -- Uganda TIN
  business_type   business_type not null default 'retail_shop',
  currency        char(3)     not null default 'UGX',
  timezone        text        not null default 'Africa/Kampala',
  district        text        not null,
  address         text,
  phone           text,
  email           text,
  owner_user_id   uuid        not null references auth.users (id) on delete restrict,
  logo_emoji      text        not null default '🏪',
  efris_enabled   boolean     not null default false,
  efris_device_id text,
  closing_time    time,
  settings        jsonb       not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);

create table branches (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid        not null references businesses (id) on delete cascade,
  name        text        not null,
  code        text        not null check (code ~ '^[A-Z0-9]{2,6}$'),
  address     text,
  district    text,
  phone       text,
  is_default  boolean     not null default false,
  opens_at    time,
  closes_at   time,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  constraint branches_business_code_key unique (business_id, code)
);

-- Only one default branch per business.
create unique index branches_one_default
  on branches (business_id) where is_default and deleted_at is null;

create table users_roles (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses (id) on delete cascade,
  -- NULL = access to every branch (owner / manager)
  branch_id      uuid references branches (id) on delete set null,
  user_id        uuid not null references auth.users (id) on delete cascade,
  full_name      text not null,
  phone          text not null,
  role           user_role not null default 'cashier',
  pin_hash       text,
  is_active      boolean not null default true,
  invited_by     uuid references auth.users (id),
  last_seen_at   timestamptz,
  sync_status    sync_status not null default 'synced',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text,
  constraint users_roles_business_user_key unique (business_id, user_id)
);

create index users_roles_user_idx on users_roles (user_id) where deleted_at is null;

-- ============================================================================
--  CATALOGUE
-- ============================================================================

create table categories (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses (id) on delete cascade,
  name        text not null,
  name_lg     text,
  emoji       text,
  color       text,
  sort_order  integer not null default 0,
  sync_status sync_status not null default 'synced',
  version     integer not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  last_device_id text
);

create table suppliers (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses (id) on delete cascade,
  name         text not null,
  contact_name text,
  phone        text,
  district     text,
  notes        text,
  sync_status  sync_status not null default 'synced',
  version      integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  last_device_id text
);

create table products (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses (id) on delete cascade,
  sku            text not null,
  barcode        text,
  name           text not null,
  name_lg        text,
  category_id    uuid references categories (id) on delete set null,
  supplier_id    uuid references suppliers (id) on delete set null,
  unit           product_unit not null default 'pcs',
  -- Whole UGX shillings. cost_price is Owner/Manager-only (see 0002).
  cost_price     bigint not null default 0 check (cost_price >= 0),
  sell_price     bigint not null default 0 check (sell_price >= 0),
  wholesale_price bigint check (wholesale_price >= 0),
  tax_rate       numeric(5,2) not null default 0 check (tax_rate between 0 and 50),
  track_stock    boolean not null default true,
  -- Default reorder point; each branch can override in stock_levels.
  reorder_level  integer not null default 0 check (reorder_level >= 0),
  expiry_tracked boolean not null default false,
  emoji          text,
  image_url      text,
  is_active      boolean not null default true,
  created_by     uuid references users_roles (id),
  sync_status    sync_status not null default 'synced',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text,
  constraint products_business_sku_key unique (business_id, sku),
  constraint products_margin_sane check (sell_price = 0 or cost_price <= sell_price * 10)
);

create unique index products_business_barcode_key
  on products (business_id, barcode)
  where barcode is not null and deleted_at is null;

create index products_business_active_idx on products (business_id, is_active) where deleted_at is null;
create index products_name_trgm_idx on products using gin (name gin_trgm_ops);

create table product_batches (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses (id) on delete cascade,
  branch_id   uuid not null references branches (id) on delete cascade,
  product_id  uuid not null references products (id) on delete cascade,
  batch_no    text,
  quantity    integer not null default 0 check (quantity >= 0),
  cost_price  bigint  not null default 0,
  expiry_date date,
  received_at date not null default current_date,
  created_at  timestamptz not null default now()
);

create index product_batches_expiry_idx on product_batches (branch_id, expiry_date)
  where expiry_date is not null;

-- ============================================================================
--  STOCK  ·  levels are derived, movements are the truth
-- ============================================================================

create table stock_levels (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references businesses (id) on delete cascade,
  branch_id     uuid not null references branches (id) on delete cascade,
  product_id    uuid not null references products (id) on delete cascade,
  quantity      integer not null default 0,
  -- Branch-specific reorder point; falls back to products.reorder_level.
  reorder_level integer not null default 0 check (reorder_level >= 0),
  avg_cost      bigint not null default 0 check (avg_cost >= 0),
  updated_at    timestamptz not null default now(),
  sync_status   sync_status not null default 'pending',
  constraint stock_levels_branch_product_key unique (branch_id, product_id)
);

create index stock_levels_low_idx
  on stock_levels (branch_id, product_id)
  where quantity <= reorder_level;

create table stock_movements (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses (id) on delete cascade,
  branch_id      uuid not null references branches (id) on delete cascade,
  product_id     uuid not null references products (id) on delete restrict,
  movement_type  stock_movement_type not null,
  -- Signed: +50 received, -2 sold. Transfers use two mirrored rows.
  quantity       integer not null check (quantity <> 0),
  unit_cost      bigint not null default 0 check (unit_cost >= 0),
  quantity_after integer not null default 0,
  reference_type reference_type,
  reference_id   uuid,
  reason         text,
  note           text,
  created_by     uuid references users_roles (id),
  created_by_name text,
  occurred_at    timestamptz not null default now(),
  device_id      text,
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text,
  -- Direction guard: these movement types must move stock the right way.
  constraint stock_movements_direction check (
    (movement_type in ('purchase_in', 'return_in', 'transfer_in', 'opening_balance') and quantity > 0)
    or (movement_type in ('sale_out', 'damage', 'expiry_writeoff', 'transfer_out') and quantity < 0)
    or movement_type = 'adjustment'
  )
);

create index stock_movements_branch_time_idx on stock_movements (branch_id, occurred_at desc);
create index stock_movements_product_idx on stock_movements (product_id, occurred_at desc);
create index stock_movements_sync_idx on stock_movements (sync_status, updated_at) where sync_status <> 'synced';

-- ============================================================================
--  CUSTOMERS & EBANJA
-- ============================================================================

create table customers (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references businesses (id) on delete cascade,
  name            text not null,
  phone           text not null,
  location        text,
  credit_limit    bigint not null default 0 check (credit_limit >= 0),
  -- 0–100 repayment-behaviour score, recomputed nightly.
  trust_score     smallint not null default 50 check (trust_score between 0 and 100),
  notes           text,
  last_activity_at timestamptz,
  sync_status     sync_status not null default 'synced',
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  last_device_id  text,
  constraint customers_business_phone_key unique (business_id, phone)
);

create table customers_credit_ledger (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses (id) on delete cascade,
  branch_id      uuid not null references branches (id) on delete cascade,
  customer_id    uuid not null references customers (id) on delete restrict,
  customer_name  text not null,
  entry_type     credit_entry_type not null,
  -- Signed: +100000 increases debt, -40000 reduces it. Never zero.
  amount         bigint not null check (amount <> 0),
  balance_after  bigint not null check (balance_after >= 0),
  sale_id        uuid,
  payment_id     uuid,
  due_date       date,
  note           text,
  recorded_by    uuid references users_roles (id),
  recorded_by_name text,
  occurred_at    timestamptz not null default now(),
  device_id      text,
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text,
  constraint credit_entry_sign check (
    (entry_type = 'credit_sale' and amount > 0)
    or (entry_type = 'repayment' and amount < 0)
    or entry_type in ('adjustment', 'writeoff')
  )
);

create index credit_ledger_customer_idx on customers_credit_ledger (customer_id, occurred_at desc);
create index credit_ledger_due_idx on customers_credit_ledger (business_id, due_date)
  where entry_type = 'credit_sale';

-- ============================================================================
--  SALES  ·  append-only, idempotent per device
-- ============================================================================

create table document_sequences (
  business_id uuid not null references businesses (id) on delete cascade,
  branch_id   uuid not null references branches (id) on delete cascade,
  doc_type    text not null default 'receipt',
  next_value  integer not null default 1,
  primary key (branch_id, doc_type)
);

create table sales (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references businesses (id) on delete cascade,
  branch_id       uuid not null references branches (id) on delete restrict,
  receipt_no      text not null,
  customer_id     uuid references customers (id) on delete set null,
  customer_name   text,
  served_by       uuid references users_roles (id),
  served_by_name  text,
  channel         sale_channel not null default 'walk_in',
  status          sale_status not null default 'completed',
  subtotal        bigint not null default 0 check (subtotal >= 0),
  discount_total  bigint not null default 0 check (discount_total >= 0),
  tax_total       bigint not null default 0 check (tax_total >= 0),
  total           bigint not null default 0 check (total >= 0),
  amount_paid     bigint not null default 0 check (amount_paid >= 0),
  balance_due     bigint not null default 0 check (balance_due >= 0),
  payment_status  payment_status not null default 'paid',
  cost_total      bigint not null default 0 check (cost_total >= 0),
  note            text,
  sale_at         timestamptz not null default now(),
  voided_at       timestamptz,
  voided_by       text,
  void_reason     text,
  device_id       text,
  -- Idempotency: two retries from the same phone must not double-charge.
  client_uuid     text not null,
  sync_status     sync_status not null default 'pending',
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  last_device_id  text,
  constraint sales_receipt_key unique (business_id, receipt_no),
  constraint sales_client_uuid_key unique (client_uuid),
  constraint sales_total_math check (total = subtotal - discount_total),
  constraint sales_void_needs_reason check (
    status <> 'voided' or (voided_at is not null and void_reason is not null)
  )
);

create index sales_branch_time_idx on sales (branch_id, sale_at desc) where deleted_at is null;
create index sales_business_status_idx on sales (business_id, status, sale_at desc);
create index sales_customer_idx on sales (customer_id) where customer_id is not null;
create index sales_sync_idx on sales (sync_status, updated_at) where sync_status <> 'synced';

create table sale_items (
  id             uuid primary key default gen_random_uuid(),
  sale_id        uuid not null references sales (id) on delete cascade,
  business_id    uuid not null references businesses (id) on delete cascade,
  product_id     uuid not null references products (id) on delete restrict,
  -- Snapshots: a later price change must never rewrite history.
  product_name   text not null,
  quantity       integer not null check (quantity > 0),
  unit_price     bigint not null check (unit_price >= 0),
  unit_cost      bigint not null check (unit_cost >= 0),
  discount       bigint not null default 0 check (discount >= 0),
  line_total     bigint not null check (line_total >= 0),
  is_voided      boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  last_device_id text,
  constraint sale_items_total_math check (line_total = quantity * unit_price - discount)
);

create index sale_items_sale_idx on sale_items (sale_id);
create index sale_items_product_idx on sale_items (product_id);

-- ============================================================================
--  PAYMENTS  ·  every shilling that moves, whatever the rail
-- ============================================================================

create table payments (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references businesses (id) on delete cascade,
  branch_id        uuid not null references branches (id) on delete cascade,
  sale_id          uuid references sales (id) on delete set null,
  customer_id      uuid references customers (id) on delete set null,
  expense_id       uuid,
  direction        payment_direction not null default 'in',
  method           payment_method not null,
  amount           bigint not null check (amount > 0),
  reference        text,
  provider_tx_id   text,
  momo_sender_name text,
  momo_sender_phone text,
  received_by      uuid references users_roles (id),
  received_by_name text,
  paid_at          timestamptz not null default now(),
  reconciled       boolean not null default false,
  momo_message_id  uuid,
  escrow_id        uuid,
  note             text,
  sync_status      sync_status not null default 'pending',
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  last_device_id   text,
  -- A mobile-money payment must carry the rail's transaction id.
  constraint payments_momo_needs_tx check (
    method not in ('mtn_momo', 'airtel_money') or provider_tx_id is not null
  )
);

create unique index payments_provider_tx_key
  on payments (business_id, provider_tx_id)
  where provider_tx_id is not null;
create index payments_branch_time_idx on payments (branch_id, paid_at desc);
create index payments_sale_idx on payments (sale_id) where sale_id is not null;

-- ============================================================================
--  EXPENSES
-- ============================================================================

create table expenses (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references businesses (id) on delete cascade,
  branch_id      uuid not null references branches (id) on delete cascade,
  category       expense_category not null,
  description    text not null,
  amount         bigint not null check (amount > 0),
  payment_method payment_method not null default 'cash',
  paid_to        text,
  supplier_id    uuid references suppliers (id) on delete set null,
  spent_by       uuid references users_roles (id),
  spent_by_name  text,
  spent_at       timestamptz not null default now(),
  receipt_ref    text,
  receipt_url    text,
  is_recurring   boolean not null default false,
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text
);

create index expenses_branch_time_idx on expenses (branch_id, spent_at desc);

-- ============================================================================
--  MOBILE MONEY RECONCILIATION
-- ============================================================================

create table momo_parsed_messages (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references businesses (id) on delete cascade,
  provider           momo_provider not null,
  source             momo_source not null default 'sms',
  raw_text           text not null,
  amount             bigint check (amount is null or amount > 0),
  fee                bigint check (fee is null or fee >= 0),
  balance_after      bigint,
  transaction_id     text,
  sender_name        text,
  sender_phone       text,
  direction          payment_direction not null default 'in',
  -- Parser confidence 0–1. Below 0.75 the row is forced to needs_review.
  confidence         numeric(3,2) not null default 0 check (confidence between 0 and 1),
  status             momo_message_status not null default 'parsed',
  matched_payment_id uuid references payments (id) on delete set null,
  message_at         timestamptz not null,
  parsed_at          timestamptz not null default now(),
  sync_status        sync_status not null default 'pending',
  version            integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  last_device_id     text,
  constraint momo_review_threshold check (confidence >= 0.75 or status in ('needs_review', 'ignored'))
);

create unique index momo_tx_key
  on momo_parsed_messages (business_id, transaction_id)
  where transaction_id is not null;
create index momo_status_idx on momo_parsed_messages (business_id, status, message_at desc);

-- ============================================================================
--  EFRIS (URA e-invoicing)
-- ============================================================================

create table efris_tax_records (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references businesses (id) on delete cascade,
  branch_id        uuid not null references branches (id) on delete cascade,
  sale_id          uuid not null references sales (id) on delete cascade,
  invoice_no       text,
  fiscal_code      text,
  device_id        text,
  taxable_amount   bigint not null default 0,
  vat_amount       bigint not null default 0,
  total            bigint not null default 0,
  status           efris_status not null default 'pending',
  qr_payload       text,
  payload          jsonb,
  submitted_at     timestamptz,
  accepted_at      timestamptz,
  rejection_reason text,
  retry_count      integer not null default 0,
  sync_status      sync_status not null default 'pending',
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  last_device_id   text,
  constraint efris_sale_key unique (sale_id),
  constraint efris_accepted_needs_invoice check (
    status <> 'accepted' or (invoice_no is not null and accepted_at is not null)
  )
);

create index efris_pending_idx on efris_tax_records (business_id, status) where status in ('pending', 'rejected');

create table tax_obligations (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses (id) on delete cascade,
  kind        tax_kind not null,
  label       text not null,
  period      text not null,
  amount_due  bigint not null default 0 check (amount_due >= 0),
  due_date    date not null,
  status      tax_status not null default 'upcoming',
  paid_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index tax_obligations_due_idx on tax_obligations (business_id, due_date) where status <> 'paid';

-- ============================================================================
--  ESCROW  ·  social-commerce protection
-- ============================================================================

create table escrow_transactions (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references businesses (id) on delete cascade,
  branch_id          uuid not null references branches (id) on delete cascade,
  sale_id            uuid references sales (id) on delete set null,
  buyer_name         text not null,
  buyer_phone        text not null,
  amount             bigint not null check (amount > 0),
  fee                bigint not null default 0 check (fee >= 0),
  status             escrow_status not null default 'held',
  courier            text,
  delivery_note      text,
  release_code_hash  text,
  held_at            timestamptz not null default now(),
  released_at        timestamptz,
  refunded_at        timestamptz,
  dispute_reason     text,
  sync_status        sync_status not null default 'pending',
  version            integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  last_device_id     text,
  constraint escrow_status_stamps check (
    (status <> 'released' or released_at is not null)
    and (status <> 'refunded' or refunded_at is not null)
  )
);

create index escrow_status_idx on escrow_transactions (business_id, status, held_at desc);

-- ============================================================================
--  AUDIT  ·  immutable, append-only
-- ============================================================================

create table audit_logs (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses (id) on delete cascade,
  branch_id    uuid references branches (id) on delete set null,
  actor_id     uuid,
  actor_name   text not null default 'system',
  actor_role   user_role not null default 'cashier',
  action       audit_action not null,
  table_name   text not null,
  record_id    text not null,
  entity_label text,
  before       jsonb,
  after        jsonb,
  reason       text,
  device_id    text,
  ip           inet,
  created_at   timestamptz not null default now(),
  sync_status  sync_status not null default 'synced'
);

create index audit_business_time_idx on audit_logs (business_id, created_at desc);
create index audit_record_idx on audit_logs (table_name, record_id);
create index audit_actor_idx on audit_logs (actor_id, created_at desc);

-- ============================================================================
--  SYNC PLUMBING
-- ============================================================================

create table devices (
  id           text primary key,
  business_id  uuid not null references businesses (id) on delete cascade,
  branch_id    uuid references branches (id) on delete set null,
  name         text not null,
  platform     text not null default 'android',
  app_version  text,
  last_seen_at timestamptz not null default now(),
  last_sync_at timestamptz,
  created_at   timestamptz not null default now()
);

-- Server-side inbox for idempotent offline replay.
create table sync_operations (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses (id) on delete cascade,
  device_id    text,
  client_op_id text not null,
  entity       text not null,
  entity_id    text not null,
  op           text not null check (op in ('upsert', 'delete')),
  payload      jsonb,
  status       outbox_status not null default 'pending',
  attempts     integer not null default 0,
  last_error   text,
  applied_at   timestamptz,
  created_at   timestamptz not null default now(),
  constraint sync_operations_client_op_key unique (business_id, client_op_id)
);

create index sync_operations_pending_idx on sync_operations (status, created_at) where status = 'pending';

-- ============================================================================
--  FORWARD-DECLARED FOREIGN KEYS
--  (tables referenced across sections, added once both sides exist)
-- ============================================================================

alter table customers_credit_ledger
  add constraint credit_ledger_sale_fk    foreign key (sale_id)    references sales (id) on delete set null,
  add constraint credit_ledger_payment_fk foreign key (payment_id) references payments (id) on delete set null;

alter table payments
  add constraint payments_expense_fk foreign key (expense_id) references expenses (id) on delete set null,
  add constraint payments_momo_fk    foreign key (momo_message_id) references momo_parsed_messages (id) on delete set null,
  add constraint payments_escrow_fk  foreign key (escrow_id) references escrow_transactions (id) on delete set null;

alter table efris_tax_records
  add constraint efris_device_fk foreign key (device_id) references devices (id) on delete set null;

alter table devices
  add constraint devices_branch_fk foreign key (branch_id) references branches (id) on delete set null;
