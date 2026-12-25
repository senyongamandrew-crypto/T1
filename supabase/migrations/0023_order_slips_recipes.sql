-- 0023 · The pass: table tabs, fired slips, and the recipe book.
--
-- A restaurant's order is one record with two clocks: what the table ordered
-- (the tab) and what the kitchen was told (the slip). The delta between them is
-- `sent_qty` on the line, and it is the reason a second round of drinks does not
-- re-print the steak that is already on the grill.
--
-- Seven tables, additive:
--
--   order_stations     Kitchen, Grill, Bar — where a slip goes
--   table_tabs         "Table 4", open until the bill settles
--   table_tab_lines    the running order, with sent_qty / void_qty
--   order_slips        one fire to one station, numbered per branch
--   order_slip_items   what is on that slip, in courses
--   recipes            a menu item, its yield, and what a run cost when written
--   recipe_ingredients the raw materials, their units and their waste allowance
--
-- Nothing existing moves: no column is rewritten, no row is backfilled.

/* ------------------------------------------------------------------ 1 · enums */

do $$
begin
  if not exists (select 1 from pg_type where typname = 'table_tab_status') then
    create type table_tab_status as enum ('OPEN', 'CLOSED');
  end if;
  if not exists (select 1 from pg_type where typname = 'order_course') then
    create type order_course as enum ('STARTER', 'MAIN', 'DRINK');
  end if;
  if not exists (select 1 from pg_type where typname = 'order_slip_status') then
    create type order_slip_status as enum ('PENDING', 'PREPARING', 'READY', 'SERVED', 'VOIDED');
  end if;
end $$;

/* --------------------------------------------------------------- 2 · stations */

create table if not exists order_stations (
  id             text primary key,
  business_id    uuid not null references businesses (id) on delete cascade,
  branch_id      uuid not null references branches (id) on delete restrict,
  name           text not null check (length(trim(name)) between 2 and 24),
  -- A network queue name, an IP, or "front desk". Null = screen only.
  printer_target text check (printer_target is null or length(printer_target) <= 120),
  sort_order     integer not null default 0,
  -- Retiring a station is this flag: old slips keep the name they were printed
  -- with, and their foreign key stays valid.
  is_active      boolean not null default true,
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text
);

create unique index if not exists order_stations_branch_name
  on order_stations (branch_id, lower(trim(name)))
  where deleted_at is null;

/* -------------------------------------------------------------- 3 · the table */

create table if not exists table_tabs (
  id             text primary key,
  business_id    uuid not null references businesses (id) on delete cascade,
  branch_id      uuid not null references branches (id) on delete restrict,
  code           text not null check (length(trim(code)) between 2 and 24),
  seats          integer not null default 2 check (seats between 1 and 40),
  status         table_tab_status not null default 'OPEN',
  opened_by      text not null,
  opened_by_name text not null,
  opened_at      timestamptz not null default now(),
  closed_at      timestamptz,
  -- The bill that settled it. Null while the table is still eating.
  sale_id        text references sales (id) on delete set null,
  note           text check (note is null or length(note) <= 160),
  sync_status    sync_status not null default 'pending',
  version        integer not null default 1,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  last_device_id text,
  check ((status = 'CLOSED') = (closed_at is not null))
);

-- One open table with a given name per branch: "Table 4" cannot be two places.
create unique index if not exists table_tabs_one_open_per_code
  on table_tabs (branch_id, lower(trim(code)))
  where deleted_at is null and status = 'OPEN';

create index if not exists table_tabs_branch_status
  on table_tabs (branch_id, status, opened_at);

create table if not exists table_tab_lines (
  id            text primary key,
  business_id   uuid not null references businesses (id) on delete cascade,
  branch_id     uuid not null references branches (id) on delete restrict,
  tab_id        text not null references table_tabs (id) on delete cascade,
  product_id    text not null references products (id) on delete restrict,
  product_name  text not null,
  -- Frozen when rung: a price change tomorrow cannot rewrite tonight's tab.
  unit_price    integer not null check (unit_price >= 0),
  qty           integer not null check (qty between 1 and 99),
  modifiers     jsonb not null default '[]'::jsonb,
  course        order_course not null default 'MAIN',
  station_id    text references order_stations (id) on delete set null,
  -- The delta, kept on the line: fired so far, and voided after firing.
  sent_qty      integer not null default 0 check (sent_qty >= 0),
  void_qty      integer not null default 0 check (void_qty >= 0),
  note          text check (note is null or length(note) <= 120),
  sync_status   sync_status not null default 'pending',
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  last_device_id text,
  -- A line cannot have been fired more times than it was ordered, and a void can
  -- only take what was fired. The app checks first; this is the wall.
  check (void_qty <= sent_qty),
  check (sent_qty <= qty),
  check (void_qty <= qty)
);

create index if not exists table_tab_lines_tab on table_tab_lines (tab_id);
create index if not exists table_tab_lines_tab_station on table_tab_lines (tab_id, station_id);

/* --------------------------------------------------------------- 4 · the fire */

create table if not exists order_slips (
  id           text primary key,
  business_id  uuid not null references businesses (id) on delete cascade,
  branch_id    uuid not null references branches (id) on delete restrict,
  tab_id       text not null references table_tabs (id) on delete cascade,
  -- "0007" — sequential per branch, zero-padded, shouted across the pass.
  order_number text not null check (order_number ~ '^[0-9]{4,}$'),
  station_id   text not null references order_stations (id) on delete restrict,
  -- Frozen: renaming a station tomorrow must not relabel today's ticket.
  station_name text not null,
  status       order_slip_status not null default 'PENDING',
  sent_by      text not null,
  sent_by_name text not null,
  sent_at      timestamptz not null default now(),
  ready_at     timestamptz,
  served_at    timestamptz,
  tab_code     text not null,
  notes        text check (notes is null or length(notes) <= 160),
  sync_status  sync_status not null default 'pending',
  version      integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  last_device_id text,
  -- The stages are a ladder, and their timestamps have to agree with it.
  check (ready_at is null or status in ('READY', 'SERVED')),
  check (served_at is null or status = 'SERVED')
);

create unique index if not exists order_slips_branch_number
  on order_slips (branch_id, order_number)
  where deleted_at is null;

create index if not exists order_slips_branch_status
  on order_slips (branch_id, status, sent_at);
create index if not exists order_slips_station_status
  on order_slips (station_id, status, sent_at);
create index if not exists order_slips_tab on order_slips (tab_id);

create table if not exists order_slip_items (
  id           text primary key,
  business_id  uuid not null references businesses (id) on delete cascade,
  branch_id    uuid not null references branches (id) on delete restrict,
  slip_id      text not null references order_slips (id) on delete cascade,
  -- The tab line it came from, so a void can point back at the order.
  tab_line_id  text not null references table_tab_lines (id) on delete cascade,
  product_id   text not null references products (id) on delete restrict,
  product_name text not null,
  qty          integer not null check (qty between 1 and 99),
  modifiers    jsonb not null default '[]'::jsonb,
  course       order_course not null default 'MAIN',
  -- Only a voided slip carries this, and it is the reason kept for the record.
  void_reason  text check (void_reason is null or length(trim(void_reason)) >= 5),
  sync_status  sync_status not null default 'pending',
  version      integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  last_device_id text
);

create index if not exists order_slip_items_slip on order_slip_items (slip_id);
create index if not exists order_slip_items_line on order_slip_items (tab_line_id);

/* --------------------------------------------------------------- 5 · recipes */

create table if not exists recipes (
  id                      text primary key,
  business_id             uuid not null references businesses (id) on delete cascade,
  branch_id               uuid not null references branches (id) on delete restrict,
  -- The menu item the recipe produces — a dish, not a raw material.
  output_product_id       text not null references products (id) on delete restrict,
  output_name             text not null,
  yield_qty               integer not null check (yield_qty between 1 and 500),
  yield_unit              text not null check (length(trim(yield_unit)) between 1 and 12),
  -- What one run cost when the recipe was written: the baseline drift is read
  -- against, never a second opinion on today's price.
  prep_cost_estimate_ugx  integer not null default 0 check (prep_cost_estimate_ugx >= 0),
  is_active               boolean not null default true,
  note                    text check (note is null or length(note) <= 240),
  sync_status             sync_status not null default 'pending',
  version                 integer not null default 1,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  deleted_at              timestamptz,
  last_device_id          text
);

-- One live recipe per menu item per branch: two would deduct twice.
create unique index if not exists recipes_one_per_product
  on recipes (branch_id, output_product_id)
  where deleted_at is null and is_active;

create table if not exists recipe_ingredients (
  id                text primary key,
  business_id       uuid not null references businesses (id) on delete cascade,
  branch_id         uuid not null references branches (id) on delete restrict,
  recipe_id         text not null references recipes (id) on delete cascade,
  raw_product_id    text not null references products (id) on delete restrict,
  raw_product_name  text not null,
  -- The cook's own unit: 0.250 kg, 150 ml, 2 pcs. Four decimals, because a
  -- quarter of a teaspoon is still a number.
  qty_required      numeric(12, 4) not null check (qty_required > 0),
  unit              text not null check (length(trim(unit)) between 1 and 12),
  -- What one of those units is worth in the raw product's base unit.
  unit_multiplier   numeric(12, 4) not null check (unit_multiplier > 0),
  waste_factor_pct  numeric(5, 2) not null default 0
                    check (waste_factor_pct between 0 and 50),
  sync_status       sync_status not null default 'pending',
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  last_device_id    text
);

-- "A dish cannot be made of itself" is enforced in the app, not here: a check
-- constraint may not read another table. The unique raw index below is the
-- database's own guard against the same material twice.

create unique index if not exists recipe_ingredients_unique_raw
  on recipe_ingredients (recipe_id, raw_product_id)
  where deleted_at is null;

create index if not exists recipe_ingredients_raw on recipe_ingredients (raw_product_id);

/* ---------------------------------------------------------------- 6 · tenancy */

alter table order_stations enable row level security;
alter table table_tabs enable row level security;
alter table table_tab_lines enable row level security;
alter table order_slips enable row level security;
alter table order_slip_items enable row level security;
alter table recipes enable row level security;
alter table recipe_ingredients enable row level security;

create policy order_stations_tenant_read on order_stations
  for select using (public.is_member(business_id));
create policy order_stations_tenant_write on order_stations
  for insert with check (public.is_member(business_id));
create policy order_stations_tenant_update on order_stations
  for update using (public.is_member(business_id));

create policy table_tabs_tenant_read on table_tabs
  for select using (public.is_member(business_id));
create policy table_tabs_tenant_write on table_tabs
  for insert with check (public.is_member(business_id));
create policy table_tabs_tenant_update on table_tabs
  for update using (public.is_member(business_id));

create policy table_tab_lines_tenant_read on table_tab_lines
  for select using (public.is_member(business_id));
create policy table_tab_lines_tenant_write on table_tab_lines
  for insert with check (public.is_member(business_id));
create policy table_tab_lines_tenant_update on table_tab_lines
  for update using (public.is_member(business_id));

create policy order_slips_tenant_read on order_slips
  for select using (public.is_member(business_id));
create policy order_slips_tenant_write on order_slips
  for insert with check (public.is_member(business_id));
create policy order_slips_tenant_update on order_slips
  for update using (public.is_member(business_id));

create policy order_slip_items_tenant_read on order_slip_items
  for select using (public.is_member(business_id));
create policy order_slip_items_tenant_write on order_slip_items
  for insert with check (public.is_member(business_id));

create policy recipes_tenant_read on recipes
  for select using (public.is_member(business_id));
create policy recipes_tenant_write on recipes
  for insert with check (public.is_member(business_id));
create policy recipes_tenant_update on recipes
  for update using (public.is_member(business_id));

create policy recipe_ingredients_tenant_read on recipe_ingredients
  for select using (public.is_member(business_id));
create policy recipe_ingredients_tenant_write on recipe_ingredients
  for insert with check (public.is_member(business_id));

comment on column table_tab_lines.sent_qty is
  'How many of this line the stations already have. The delta a fire sends is '
  'qty - void_qty - sent_qty, so a second round never re-prints a cooked plate.';

comment on column order_slips.order_number is
  'Sequential per branch and zero-padded: the runner calls the number, not the '
  'table, when the pass is loud.';

comment on column recipe_ingredients.waste_factor_pct is
  'Trimming and spillage, added before the yield is divided: 0.250 kg of beef at '
  '10% takes 0.275 kg off the shelf per portion.';
