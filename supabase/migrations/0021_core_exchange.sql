-- 0021 · Core exchange: the money a shop holds for an old part, and the part
-- that comes back (or does not).
--
-- A core charge is not a price. The customer pays a deposit on the alternator
-- they are about to replace, the shop owes it back when the old one arrives, and
-- only a manager may keep it once the window has closed. Three tables carry that
-- promise:
--
--   core_deposit_rules   the product's promise: a value, a window, condition notes
--   core_ledger_entries  the money actually held on one bill and its state
--   (payments / stock)   the refund out, and the Scrap / Rebuild unit in
--
-- Additive: one enum, two tables, one snapshot column on sales, and a `scrap`
-- value for the condition a returned core enters under.

/* ------------------------------------------------------------------ 1 · enums */

do $$
begin
  if not exists (select 1 from pg_type where typname = 'core_status') then
    create type core_status as enum ('AWAITING_CORE', 'RETURNED_FULL', 'FORFEITED', 'REFUNDED');
  end if;
end $$;

-- A returned core is stock, but not sellable stock: it enters the Scrap /
-- Rebuild bucket at zero cost and is revalued if a rebuilder buys it.
do $$
begin
  if not exists (
    select 1 from pg_enum e
    join pg_type t on t.oid = e.enumtypid
    where t.typname = 'product_condition' and e.enumlabel = 'scrap'
  ) then
    alter type product_condition add value if not exists 'scrap';
  end if;
end $$;

/* --------------------------------------------------- 2 · the product's promise */

create table if not exists core_deposit_rules (
  id                 text primary key,
  business_id        uuid not null references businesses (id) on delete cascade,
  product_id         text not null references products (id) on delete cascade,
  -- UGX held per unit on top of the shelf price. A liability, never revenue.
  core_value_ugx     integer not null check (core_value_ugx > 0 and core_value_ugx <= 5000000),
  return_window_days integer not null default 30
                     check (return_window_days between 1 and 365),
  condition_notes    text not null default ''
                     check (length(condition_notes) <= 240),
  -- Off stops new bills asking; every deposit already held keeps its window.
  is_active          boolean not null default true,
  sync_status        sync_status not null default 'pending',
  version            integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  last_device_id     text
);

comment on table core_deposit_rules is
  'One live core rule per product: what the shop holds for the old part, how '
  'many days the mechanic has, and what counts as returnable.';

-- One live rule per product. Switching a rule off is an update, not a delete,
-- so a second live row would make the till a coin toss.
create unique index if not exists core_deposit_rules_one_per_product
  on core_deposit_rules (business_id, product_id)
  where deleted_at is null;

alter table core_deposit_rules enable row level security;

create policy core_deposit_rules_tenant_read on core_deposit_rules
  for select using (public.is_member(business_id));
create policy core_deposit_rules_tenant_insert on core_deposit_rules
  for insert with check (public.is_member(business_id));
create policy core_deposit_rules_tenant_update on core_deposit_rules
  for update using (public.is_member(business_id));

/* ------------------------------------------------------ 3 · the money held */

create table if not exists core_ledger_entries (
  id                text primary key,
  business_id       uuid not null references businesses (id) on delete cascade,
  branch_id         uuid not null references branches (id) on delete restrict,
  sale_id           text references sales (id) on delete set null,
  receipt_no        text,
  customer_id       text references customers (id) on delete set null,
  -- Frozen at sale time: the board says who to ring, not who they are today.
  customer_name     text,
  customer_phone    text,
  product_id        text references products (id) on delete set null,
  product_name      text not null,
  -- The part owed, in the shop's words ("Alternator · Toyota Premio 2011").
  core_part_name    text not null check (length(trim(core_part_name)) > 0),
  -- expected_value_ugx = unit_value_ugx * qty_owed, held as one promise.
  expected_value_ugx integer not null check (expected_value_ugx >= 0),
  unit_value_ugx    integer not null check (unit_value_ugx >= 0),
  qty_owed          integer not null check (qty_owed > 0),
  qty_returned      integer not null default 0 check (qty_returned >= 0),
  -- Money already handed back; partial returns add up and the last one takes
  -- the remainder, so a split deposit never loses a shilling.
  refunded_ugx      integer not null default 0 check (refunded_ugx >= 0),
  status            core_status not null default 'AWAITING_CORE',
  -- What a forfeiture recognised as income; zero until a manager keeps it.
  forfeited_ugx     integer not null default 0 check (forfeited_ugx >= 0),
  due_date          timestamptz not null,
  returned_at       timestamptz,
  received_by       text,
  received_by_name  text,
  refund_method     payment_method,
  forfeited_at      timestamptz,
  -- The Owner/Manager whose PIN allowed a forfeiture.
  approved_by       text,
  approved_by_name  text,
  note              text,
  sync_status       sync_status not null default 'pending',
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  last_device_id    text,
  -- A mechanic cannot return more cores than the bill charged for.
  constraint core_entries_qty_capped check (qty_returned <= qty_owed),
  -- The shop can never hand back more than it took.
  constraint core_entries_refund_capped check (refunded_ugx <= expected_value_ugx),
  -- RETURNED_FULL is only honest when every core is back.
  constraint core_entries_returned_complete check (
    status <> 'RETURNED_FULL' or qty_returned = qty_owed
  ),
  -- Keeping a deposit is a signed act: no PIN, no income.
  constraint core_entries_forfeit_approved check (
    status <> 'FORFEITED'
    or (approved_by is not null and approved_by_name is not null and forfeited_at is not null)
  )
);

comment on table core_ledger_entries is
  'One promise to take an old part back and refund what was held for it. A '
  'partial return moves qty_returned and refunded_ugx; the row is settled, '
  'forfeited or refunded, never deleted.';

create index if not exists core_entries_branch_status_idx
  on core_ledger_entries (branch_id, status, due_date) where deleted_at is null;
create index if not exists core_entries_sale_idx
  on core_ledger_entries (sale_id) where sale_id is not null;
create index if not exists core_entries_customer_idx
  on core_ledger_entries (customer_id, status) where customer_id is not null;
-- The overdue sweep the board and the income strip both read.
create index if not exists core_entries_due_idx
  on core_ledger_entries (business_id, due_date)
  where deleted_at is null and status = 'AWAITING_CORE';

alter table core_ledger_entries enable row level security;

create policy core_entries_tenant_read on core_ledger_entries
  for select using (public.is_member(business_id));
create policy core_entries_tenant_insert on core_ledger_entries
  for insert with check (public.is_member(business_id));
create policy core_entries_tenant_update on core_ledger_entries
  for update using (public.is_member(business_id));

/* --------------------------------------------- 4 · what a sale already holds */

-- Of the bill's total, how much is a refundable core rather than revenue. Kept
-- apart from `deposit_total` (empties) because a core is chased on its own clock.
alter table sales
  add column if not exists core_total integer not null default 0
  check (core_total >= 0);

comment on column sales.core_total is
  'Refundable core deposits carried by this bill — a liability, not revenue. '
  'The core_ledger_entries rows are the per-line detail behind this number.';

-- Nothing to backfill: existing sales carried no core, so the default is truth.
