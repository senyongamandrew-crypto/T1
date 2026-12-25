-- 0017 · Refundable empties (crate deposits) and per-condition serving prices.
--
-- Two promises meet in this migration.
--
--   1. A depot sells the same bottle warm, cold or at the bar. Those are three
--      *prices* for one shelf count, so they live in one jsonb column on the
--      product — never three products, never three stock levels. The local
--      engine is `lib/pos/serving.ts`.
--   2. A crate or a cylinder comes back. The money taken for it is not revenue,
--      it is a liability, so it is kept out of `subtotal` and refunded from a
--      ledger that survives the shift that took it (`lib/pos/deposits.ts`).
--
-- Additive: no existing column is dropped, no existing row is rewritten.

/* ------------------------------------- 1 · a price per serving condition */

-- [{ condition, price_ugx, surcharge_ugx, is_active }], with condition one of
-- WARM_TAKEAWAY / CHILLED_COUNTER / DINE_IN_BAR. Every price is per ONE base
-- piece, which is what keeps all three conditions drawing on the same stock.
alter table products
  add column if not exists serving_prices jsonb not null default '[]'::jsonb;

comment on column products.serving_prices is
  'Warm / chilled / bar prices, each per base piece. A price list, not a second '
  'product: one stock count serves every condition (lib/pos/serving.ts).';

-- The refundable empty deposit, UGX per base piece. Zero means nothing returns.
alter table products
  add column if not exists deposit_ugx integer not null default 0
    check (deposit_ugx >= 0);

comment on column products.deposit_ugx is
  'Returnable-empty deposit per piece, in whole UGX. Charged on warm takeaway '
  'lines only when the drink is priced by condition (crate_deposits feature).';

/* --------------------------------------------- 2 · money that is not ours */

-- Of `total`, how much is a refundable empty rather than a sale. Nullable for
-- every row written before this migration: "no deposit recorded", which reads
-- the same as zero.
alter table sales
  add column if not exists deposit_total integer;

comment on column sales.deposit_total is
  'Refundable empties included in total. Excluded from subtotal and from revenue '
  'reports; the matching rows live in crate_deposits.';

-- The old check said the bill was goods minus discount. It still is, plus the
-- empties the customer carried away.
alter table sales drop constraint if exists sales_total_math;
alter table sales
  add constraint sales_total_math
  check (total = subtotal - discount_total + coalesce(deposit_total, 0));

/* ------------------------------------------------- 3 · the empties ledger */

create table if not exists crate_deposits (
  id              text primary key,
  business_id     uuid not null references businesses (id) on delete cascade,
  branch_id       uuid not null references branches (id) on delete restrict,
  sale_id         text not null references sales (id) on delete cascade,
  receipt_no      text not null,
  customer_id     uuid references customers (id) on delete set null,
  customer_name   text,
  product_id      text not null references products (id) on delete restrict,
  product_name    text not null,
  quantity        integer not null check (quantity > 0),
  unit_deposit    integer not null check (unit_deposit >= 0),
  amount_ugx      integer not null check (amount_ugx >= 0),
  status          text not null default 'held' check (status in ('held', 'refunded')),
  held_at         timestamptz not null default now(),
  refunded_at     timestamptz,
  refunded_by     text,
  note            text,
  sync_status     sync_status not null default 'pending',
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  last_device_id  text,
  -- A refunded deposit must say when and by whom: that is the receipt the
  -- customer was handed back.
  constraint crate_deposits_refund_is_dated check (
    status <> 'refunded' or (refunded_at is not null and refunded_by is not null)
  ),
  constraint crate_deposits_amount_math check (amount_ugx = unit_deposit * quantity)
);

comment on table crate_deposits is
  'Refundable empties the shop is holding money against. Status turns refunded, '
  'never deleted, so "what do we owe in crates?" stays answerable.';

create index if not exists crate_deposits_branch_status_idx
  on crate_deposits (branch_id, status) where deleted_at is null;
create index if not exists crate_deposits_sale_idx on crate_deposits (sale_id);
create index if not exists crate_deposits_customer_idx
  on crate_deposits (customer_id, status) where customer_id is not null;

alter table crate_deposits enable row level security;

create policy crate_deposits_tenant_read on crate_deposits
  for select using (public.is_member(business_id));
create policy crate_deposits_tenant_insert on crate_deposits
  for insert with check (public.is_member(business_id));
create policy crate_deposits_tenant_update on crate_deposits
  for update using (public.is_member(business_id));
