-- 0024 · The forecourt: service bays and pump meters.
--
-- Two engines that share a yard. The bay sells work by the vehicle's size and
-- pays the people who did it; the pump sells litres and reconciles them against a
-- tank and a dipstick. Both are records, not switches, and both keep the money
-- they froze at the moment they froze it.
--
-- Seven tables, additive:
--
--   service_bays       Green / Amber / Red, derived from the job it holds
--   bay_tariffs        one service, four prices — boda, sedan, SUV, truck
--   bay_jobs           one vehicle, its services, its bay fee, its split
--   staff_commissions  what one person is owed for one job, at the shilling
--   fuel_tanks         capacity, book litres, the last dipstick
--   pump_nozzles       the code on the pump and the last closing meter
--   pump_shift_readings one attendant, one nozzle, one sign-off
--
-- Nothing existing moves.

/* ------------------------------------------------------------------ 1 · enums */

do $$
begin
  if not exists (select 1 from pg_type where typname = 'bay_type') then
    create type bay_type as enum ('WASH', 'OIL_CHANGE', 'MECHANIC');
  end if;
  if not exists (select 1 from pg_type where typname = 'bay_status') then
    create type bay_status as enum ('FREE', 'OCCUPIED', 'CLEANING');
  end if;
  if not exists (select 1 from pg_type where typname = 'vehicle_type') then
    create type vehicle_type as enum ('BODA', 'SEDAN', 'SUV', 'TRUCK');
  end if;
  if not exists (select 1 from pg_type where typname = 'bay_job_status') then
    create type bay_job_status as enum ('OPEN', 'READY_TO_PAY', 'PAID');
  end if;
  if not exists (select 1 from pg_type where typname = 'staff_commission_status') then
    create type staff_commission_status as enum ('pending', 'paid');
  end if;
  if not exists (select 1 from pg_type where typname = 'commission_source') then
    create type commission_source as enum ('bay_job', 'service_ticket', 'sale');
  end if;
end $$;

/* ------------------------------------------------------------------ 2 · bays */

create table if not exists service_bays (
  id                text primary key,
  business_id       uuid not null references businesses (id) on delete cascade,
  branch_id         uuid not null references branches (id) on delete restrict,
  name              text not null check (length(trim(name)) between 2 and 20),
  bay_type          bay_type not null default 'WASH',
  -- Derived from the open job at every render; kept here so a report can read it
  -- without walking the jobs, and repaired by the app on close.
  status            bay_status not null default 'FREE',
  -- A service ticket, when the shop runs them too. Deliberately no foreign key:
  -- the ticket table is keyed by uuid while the app's ids are text, and a bay
  -- must not fail to load because a ticket was archived on the other side.
  active_ticket_id  text,
  assigned_staff_ids jsonb not null default '[]'::jsonb,
  sort_order        integer not null default 0,
  is_active         boolean not null default true,
  sync_status       sync_status not null default 'pending',
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  last_device_id    text
);

create unique index if not exists service_bays_branch_name
  on service_bays (branch_id, lower(trim(name)))
  where deleted_at is null;

create index if not exists service_bays_branch_status
  on service_bays (branch_id, status);

create table if not exists bay_tariffs (
  id            text primary key,
  business_id   uuid not null references businesses (id) on delete cascade,
  branch_id     uuid not null references branches (id) on delete restrict,
  product_id    text not null references products (id) on delete restrict,
  product_name  text not null,
  -- { "BODA": 5000, "SEDAN": 10000, "SUV": 15000, "TRUCK": 25000 }
  prices        jsonb not null default '{}'::jsonb,
  is_active     boolean not null default true,
  sync_status   sync_status not null default 'pending',
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  last_device_id text
);

create unique index if not exists bay_tariffs_branch_product
  on bay_tariffs (branch_id, product_id)
  where deleted_at is null;

/* ------------------------------------------------------------- 3 · the jobs */

create table if not exists bay_jobs (
  id             text primary key,
  business_id    uuid not null references businesses (id) on delete cascade,
  branch_id      uuid not null references branches (id) on delete restrict,
  bay_id         text not null references service_bays (id) on delete restrict,
  bay_name       text not null,
  vehicle_plate  text not null check (length(trim(vehicle_plate)) between 3 and 12),
  vehicle_type   vehicle_type not null default 'SEDAN',
  -- Priced by size at the gate: [{ product_id, product_name, price_ugx }]
  services       jsonb not null default '[]'::jsonb,
  started_at     timestamptz not null default now(),
  completed_at   timestamptz,
  bay_fee_ugx    integer not null default 0 check (bay_fee_ugx between 0 and 5000000),
  -- [{ staff_id, staff_name, pct }] — whole percent, and it must total 100.
  commission_split jsonb not null default '[]'::jsonb,
  status         bay_job_status not null default 'OPEN',
  sale_id        text references sales (id) on delete set null,
  customer_name  text check (customer_name is null or length(customer_name) <= 80),
  note           text check (note is null or length(note) <= 160),
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text,
  check (status <> 'OPEN' or completed_at is null)
);

-- One live vehicle per bay: the board's amber means exactly one job.
create unique index if not exists bay_jobs_one_live_per_bay
  on bay_jobs (bay_id)
  where deleted_at is null and status in ('OPEN', 'READY_TO_PAY');

create index if not exists bay_jobs_branch_status on bay_jobs (branch_id, status, started_at);
create index if not exists bay_jobs_sale on bay_jobs (sale_id);

/* ------------------------------------------------------------- 4 · the pay */

create table if not exists staff_commissions (
  id            text primary key,
  business_id   uuid not null references businesses (id) on delete cascade,
  branch_id     uuid not null references branches (id) on delete restrict,
  staff_id      text not null,
  staff_name    text not null,
  source        commission_source not null default 'bay_job',
  source_id     text not null,
  job_label     text not null,
  -- The job's value the share was taken from, and the share itself, frozen.
  base_ugx      integer not null check (base_ugx >= 0),
  pct           integer not null check (pct between 0 and 100),
  amount_ugx    integer not null check (amount_ugx >= 0),
  status        staff_commission_status not null default 'pending',
  paid_at       timestamptz,
  paid_by       text,
  paid_by_name  text,
  sync_status   sync_status not null default 'pending',
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  last_device_id text,
  check ((status = 'paid') = (paid_at is not null))
);

create index if not exists staff_commissions_branch_status
  on staff_commissions (branch_id, status, created_at);
create index if not exists staff_commissions_staff_status
  on staff_commissions (staff_id, status);
create index if not exists staff_commissions_source on staff_commissions (source_id);

/* --------------------------------------------------------------- 5 · the fuel */

create table if not exists fuel_tanks (
  id                      text primary key,
  business_id             uuid not null references businesses (id) on delete cascade,
  branch_id               uuid not null references branches (id) on delete restrict,
  name                    text not null check (length(trim(name)) between 2 and 40),
  product_id              text not null references products (id) on delete restrict,
  product_name            text not null,
  capacity_litres         numeric(12, 3) not null check (capacity_litres > 0),
  -- The book value: what the meters say is left. The dipstick is the witness.
  current_litres          numeric(12, 3) not null default 0 check (current_litres >= 0),
  dipstick_last_reading   numeric(12, 3) check (dipstick_last_reading >= 0),
  dipstick_at             timestamptz,
  low_level_alert_litres  numeric(12, 3) not null default 0 check (low_level_alert_litres >= 0),
  is_active               boolean not null default true,
  sync_status             sync_status not null default 'pending',
  version                 integer not null default 1,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  deleted_at              timestamptz,
  last_device_id          text,
  check (current_litres <= capacity_litres),
  check (low_level_alert_litres < capacity_litres),
  check ((dipstick_last_reading is null) = (dipstick_at is null))
);

create unique index if not exists fuel_tanks_branch_name
  on fuel_tanks (branch_id, lower(trim(name)))
  where deleted_at is null;

create table if not exists pump_nozzles (
  id                 text primary key,
  business_id        uuid not null references businesses (id) on delete cascade,
  branch_id          uuid not null references branches (id) on delete restrict,
  tank_id            text not null references fuel_tanks (id) on delete restrict,
  nozzle_code        text not null check (length(trim(nozzle_code)) between 1 and 12),
  -- Two decimals: 12 345.75 litres is a normal reading. The next shift opens here.
  last_closing_meter numeric(12, 3) not null default 0 check (last_closing_meter >= 0),
  is_active          boolean not null default true,
  sync_status        sync_status not null default 'pending',
  version            integer not null default 1,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  last_device_id     text
);

create unique index if not exists pump_nozzles_branch_code
  on pump_nozzles (branch_id, lower(trim(nozzle_code)))
  where deleted_at is null;

create table if not exists pump_shift_readings (
  id                    text primary key,
  business_id           uuid not null references businesses (id) on delete cascade,
  branch_id             uuid not null references branches (id) on delete restrict,
  nozzle_id             text not null references pump_nozzles (id) on delete restrict,
  nozzle_code           text not null,
  shift_id              text not null,
  attendant_id          text not null,
  attendant_name        text not null,
  opening_meter         numeric(12, 3) not null check (opening_meter >= 0),
  closing_meter         numeric(12, 3) not null check (closing_meter >= opening_meter),
  test_litres_returned  numeric(12, 3) not null default 0 check (test_litres_returned >= 0),
  -- closing - opening - testLitresReturned
  litres_sold           numeric(12, 3) not null check (litres_sold >= 0),
  unit_price_ugx        integer not null check (unit_price_ugx > 0),
  expected_cash_ugx     integer not null check (expected_cash_ugx >= 0),
  actual_cash_ugx       integer not null check (actual_cash_ugx >= 0),
  -- handed in minus expected: negative is short, and is allowed to exist.
  variance_ugx          integer not null default 0,
  -- The stick against the tank's own arithmetic, in litres.
  variance_litres       numeric(12, 3) not null default 0,
  solved_by             text,
  solved_by_name        text,
  solved_at             timestamptz,
  note                  text check (note is null or length(note) <= 160),
  sync_status           sync_status not null default 'pending',
  version               integer not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  last_device_id        text,
  check (test_litres_returned <= closing_meter - opening_meter)
);

create index if not exists pump_shift_readings_branch_shift
  on pump_shift_readings (branch_id, shift_id, created_at);
create index if not exists pump_shift_readings_nozzle
  on pump_shift_readings (nozzle_id, created_at);

/* One signed-off reading per nozzle per shift: the same meter is not sold twice. */
create unique index if not exists pump_shift_readings_one_per_shift
  on pump_shift_readings (nozzle_id, shift_id)
  where deleted_at is null;

/* ---------------------------------------------------------------- 6 · tenancy */

alter table service_bays enable row level security;
alter table bay_tariffs enable row level security;
alter table bay_jobs enable row level security;
alter table staff_commissions enable row level security;
alter table fuel_tanks enable row level security;
alter table pump_nozzles enable row level security;
alter table pump_shift_readings enable row level security;

create policy service_bays_tenant_read on service_bays
  for select using (public.is_member(business_id));
create policy service_bays_tenant_write on service_bays
  for insert with check (public.is_member(business_id));
create policy service_bays_tenant_update on service_bays
  for update using (public.is_member(business_id));

create policy bay_tariffs_tenant_read on bay_tariffs
  for select using (public.is_member(business_id));
create policy bay_tariffs_tenant_write on bay_tariffs
  for insert with check (public.is_member(business_id));
create policy bay_tariffs_tenant_update on bay_tariffs
  for update using (public.is_member(business_id));

create policy bay_jobs_tenant_read on bay_jobs
  for select using (public.is_member(business_id));
create policy bay_jobs_tenant_write on bay_jobs
  for insert with check (public.is_member(business_id));
create policy bay_jobs_tenant_update on bay_jobs
  for update using (public.is_member(business_id));

create policy staff_commissions_tenant_read on staff_commissions
  for select using (public.is_member(business_id));
create policy staff_commissions_tenant_write on staff_commissions
  for insert with check (public.is_member(business_id));
create policy staff_commissions_tenant_update on staff_commissions
  for update using (public.is_member(business_id));

create policy fuel_tanks_tenant_read on fuel_tanks
  for select using (public.is_member(business_id));
create policy fuel_tanks_tenant_write on fuel_tanks
  for insert with check (public.is_member(business_id));
create policy fuel_tanks_tenant_update on fuel_tanks
  for update using (public.is_member(business_id));

create policy pump_nozzles_tenant_read on pump_nozzles
  for select using (public.is_member(business_id));
create policy pump_nozzles_tenant_write on pump_nozzles
  for insert with check (public.is_member(business_id));
create policy pump_nozzles_tenant_update on pump_nozzles
  for update using (public.is_member(business_id));

create policy pump_shift_readings_tenant_read on pump_shift_readings
  for select using (public.is_member(business_id));
create policy pump_shift_readings_tenant_write on pump_shift_readings
  for insert with check (public.is_member(business_id));

comment on table bay_tariffs is
  'The list that ends the argument at the gate: one service, four vehicle sizes. '
  'A vehicle is booked in by its size and the price is resolved, never asked.';

comment on column bay_jobs.commission_split is
  'Whole percent per person, must total exactly 100 before the job closes. The '
  'engine refuses anything else, and the shillings land in staff_commissions.';

comment on column pump_shift_readings.opening_meter is
  'Filled from the nozzle''s last_closing_meter. Typing a different one needs a '
  'manager''s PIN, because it moves the boundary between two attendants'' takings.';

comment on column fuel_tanks.dipstick_last_reading is
  'The physical truth, recorded beside the book value rather than over it: the '
  'gap between the two is the only independent check a station has.';
