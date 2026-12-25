-- 0020 · Warranty registration and trade-ins: the phone the shop sold with a
-- promise on it, and the phone the shop buys back.
--
-- Two halves of one loop. A warranty record is a dated promise that follows a
-- *serial*, not a product: the same model sold twice has two different promises,
-- and a swap has to move the promise from the dead phone's IMEI to the new one.
-- A trade-in ticket is the reverse trade: the customer's old device becomes stock
-- at an appraised cost, and its value becomes a tender on the next bill.
--
-- Additive: three enums, three tables, and two snapshot columns.

/* ------------------------------------------------------------------ 1 · enums */

do $$
begin
  if not exists (select 1 from pg_type where typname = 'product_condition') then
    create type product_condition as enum ('new', 'used_a', 'used_b', 'used_c', 'defective');
  end if;
  if not exists (select 1 from pg_type where typname = 'warranty_status') then
    create type warranty_status as enum ('ACTIVE', 'CLAIMED', 'EXPIRED', 'VOIDED');
  end if;
  if not exists (select 1 from pg_type where typname = 'trade_in_status') then
    create type trade_in_status as enum ('QUOTED', 'ACCEPTED', 'RESTOCKED', 'REJECTED');
  end if;
end $$;

-- A trade-in settles part of a bill without moving cash, so it is a tender in its
-- own right — the drawer must never count it, and the MoMo reconciler must never
-- look for a message that does not exist.
alter type payment_method add value if not exists 'trade_in';

/* ------------------------------------------------------- 2 · the policy table */

create table if not exists warranty_policies (
  id              text primary key,
  business_id     uuid not null references businesses (id) on delete cascade,
  branch_id       uuid not null references branches (id) on delete cascade,
  name            text not null check (length(trim(name)) > 0),
  -- Days from the sale date. 365 = one year, 90 = three months.
  duration_days   integer not null check (duration_days > 0 and duration_days <= 3650),
  -- What is promised, in the owner's words: "Screen and battery, not water damage."
  coverage_terms  text,
  is_active       boolean not null default true,
  sync_status     sync_status not null default 'pending',
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  last_device_id  text
);

comment on table warranty_policies is
  'Per-branch warranty terms a product can point at. A switched-off policy stops '
  'new promises without erasing the ones already made.';

-- Two live policies with one name would make the product form a coin toss.
create unique index if not exists warranty_policies_one_name_per_branch
  on warranty_policies (branch_id, lower(name))
  where deleted_at is null;

alter table warranty_policies enable row level security;

create policy warranty_policies_tenant_read on warranty_policies
  for select using (public.is_member(business_id));
create policy warranty_policies_tenant_insert on warranty_policies
  for insert with check (public.is_member(business_id));
create policy warranty_policies_tenant_update on warranty_policies
  for update using (public.is_member(business_id));

/* ------------------------------------------------------ 3 · the record table */

create table if not exists warranty_records (
  id                    text primary key,
  business_id           uuid not null references businesses (id) on delete cascade,
  branch_id             uuid not null references branches (id) on delete restrict,
  -- The IMEI or serial the promise follows. Unique per business while live.
  serial_imei           text not null check (length(serial_imei) >= 6),
  product_id            text references products (id) on delete set null,
  product_name          text not null,
  sale_id               text references sales (id) on delete set null,
  receipt_no            text,
  customer_id           text references customers (id) on delete set null,
  customer_name         text,
  customer_phone        text,
  policy_id             text references warranty_policies (id) on delete set null,
  -- Frozen at issue: editing the policy tomorrow must not shorten a promise
  -- already in a customer's hand.
  policy_name           text not null,
  start_date            timestamptz not null,
  end_date              timestamptz not null,
  status                warranty_status not null default 'ACTIVE',
  -- [{ id, date, issue_reported, resolution, replacement_imei, staff_id, ... }]
  claim_history         jsonb not null default '[]'::jsonb,
  -- Swap linking: the IMEI that replaced this one, and the record this one
  -- replaced. Both are nullable — most phones are never swapped.
  replaced_by_imei      text,
  replacement_of_imei   text,
  -- The defective unit created in the Defective / RMA bin on a REPLACED claim.
  defective_product_id  text references products (id) on delete set null,
  voided_at             timestamptz,
  sync_status           sync_status not null default 'pending',
  version               integer not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  last_device_id        text,
  constraint warranty_end_after_start check (end_date >= start_date),
  -- A voided record has a date; a live one does not.
  constraint warranty_voided_has_date check (
    (status = 'VOIDED' and voided_at is not null)
    or (status <> 'VOIDED' and voided_at is null)
  )
);

comment on table warranty_records is
  'One promise per serialised unit sold. The claim history is append-only JSON, '
  'and a REPLACED claim links the old IMEI to its successor.';

-- One live promise per serial in a business. A voided or deleted record frees
-- the IMEI again, which is what lets a returned phone be resold honestly.
create unique index if not exists warranty_records_one_live_per_serial
  on warranty_records (business_id, serial_imei)
  where deleted_at is null and status <> 'VOIDED';

create index if not exists warranty_records_serial_idx
  on warranty_records (business_id, serial_imei) where deleted_at is null;
create index if not exists warranty_records_branch_idx
  on warranty_records (branch_id, end_date) where deleted_at is null;
create index if not exists warranty_records_sale_idx
  on warranty_records (sale_id) where sale_id is not null;
create index if not exists warranty_records_customer_idx
  on warranty_records (customer_id) where customer_id is not null;

alter table warranty_records enable row level security;

create policy warranty_records_tenant_read on warranty_records
  for select using (public.is_member(business_id));
create policy warranty_records_tenant_insert on warranty_records
  for insert with check (public.is_member(business_id));
-- A claim, a swap and a void are updates; none of them create a second promise.
create policy warranty_records_tenant_update on warranty_records
  for update using (public.is_member(business_id));

/* -------------------------------------------------------- 4 · the ticket table */

create table if not exists trade_ins (
  id                  text primary key,
  business_id         uuid not null references businesses (id) on delete cascade,
  branch_id           uuid not null references branches (id) on delete restrict,
  ticket_no           text not null,
  customer_id         text references customers (id) on delete set null,
  customer_name       text not null,
  customer_phone      text,
  device_model        text not null check (length(trim(device_model)) > 0),
  -- The device's own IMEI. Unique among live, non-rejected tickets per business.
  imei                text not null check (length(imei) >= 6),
  storage             text,
  battery_health_pct  integer check (battery_health_pct is null or (battery_health_pct between 0 and 100)),
  cosmetic_grade      text not null check (cosmetic_grade in ('A', 'B', 'C')),
  -- [{ defect, deduction_ugx }] — only what the inspector ticked.
  fault_checklist     jsonb not null default '[]'::jsonb,
  base_value_ugx      integer not null check (base_value_ugx >= 0),
  appraised_value_ugx integer not null check (appraised_value_ugx >= 0),
  approved_by         text,
  approved_by_name    text,
  linked_sale_id      text references sales (id) on delete set null,
  -- The Used / Grade [A|B|C] product this device became when it was accepted.
  intake_product_id   text references products (id) on delete set null,
  status              trade_in_status not null default 'QUOTED',
  note                text,
  resolved_at         timestamptz,
  sync_status         sync_status not null default 'pending',
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  last_device_id      text,
  -- The customer may not be paid more than the shop appraised, ever.
  constraint trade_ins_value_capped check (appraised_value_ugx <= base_value_ugx),
  -- Accepting is a signed act: a device in stock at a price nobody approved is
  -- the one thing an owner cannot reconcile later.
  constraint trade_ins_accepted_approved check (
    status = 'QUOTED' or status = 'REJECTED'
    or (approved_by is not null and approved_by_name is not null)
  ),
  constraint trade_ins_restocked_has_sale check (
    status <> 'RESTOCKED' or linked_sale_id is not null
  ),
  constraint trade_ins_restocked_has_intake check (
    status <> 'RESTOCKED' or intake_product_id is not null
  )
);

comment on table trade_ins is
  'One device offered to the shop: what was inspected, what it was worth, who '
  'approved taking it, and the sale its credit paid for.';

create unique index if not exists trade_ins_ticket_no_per_branch
  on trade_ins (branch_id, ticket_no) where deleted_at is null;
-- The same IMEI may be quoted, refused, and later taken — but never twice at once.
create unique index if not exists trade_ins_one_open_per_imei
  on trade_ins (business_id, imei)
  where deleted_at is null and status <> 'REJECTED';
create index if not exists trade_ins_branch_idx
  on trade_ins (branch_id, status, created_at) where deleted_at is null;
create index if not exists trade_ins_sale_idx
  on trade_ins (linked_sale_id) where linked_sale_id is not null;

alter table trade_ins enable row level security;

create policy trade_ins_tenant_read on trade_ins
  for select using (public.is_member(business_id));
create policy trade_ins_tenant_insert on trade_ins
  for insert with check (public.is_member(business_id));
create policy trade_ins_tenant_update on trade_ins
  for update using (public.is_member(business_id));

/* ------------------------------------------ 5 · what a product and line carry */

alter table products
  add column if not exists condition          product_condition not null default 'new',
  add column if not exists warranty_policy_id text references warranty_policies (id) on delete set null;

comment on column products.condition is
  'new, or the used grade a trade-in produced. Drives the shelf label and COGS.';
comment on column products.warranty_policy_id is
  'When set, every sale of this product must carry one serial per unit and '
  'issues a warranty record at checkout.';

-- The serial that left the shelf on this line, when the product is serialised.
alter table sale_items
  add column if not exists serial_no text;

comment on column sale_items.serial_no is
  'IMEI/serial(s) on the line — one per unit sold, separated by " · ". The '
  'warranty_records table is the lookup; this is the receipt snapshot.';

/* ------------------------------------------------ 6 · the trade-in intake unit */

-- Nothing to backfill: existing products are new, and existing lines carry no
-- serial. A warranty record only ever comes from a sale that asked for one.
