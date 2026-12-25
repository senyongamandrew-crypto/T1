-- 0022 · Metered services: a page and a minute.
--
-- A photocopy is not one price. It is a quantity break, a modifier, a floor and
-- a rounding step. The cyber café half of the counter sells time instead: a rate
-- per minute against a machine somebody is sitting at.
--
-- Two tables carry that, and one snapshot column on the bill:
--
--   metered_services  the price list: rate, breaks, floor, rounding, uplifts,
--                     and the raw stock a job eats
--   timed_sessions    one person at one machine: start, pause, accumulated
--                     pauses, the frozen price, and the receipt that paid it
--   (sale_items)      the sentence that explains a metered line on a receipt
--
-- Additive: two enums, two tables, one nullable column. Nothing existing moves.

/* ------------------------------------------------------------------ 1 · enums */

do $$
begin
  if not exists (select 1 from pg_type where typname = 'metered_billing_mode') then
    create type metered_billing_mode as enum ('PER_UNIT_TIERED', 'PER_MINUTE');
  end if;
  if not exists (select 1 from pg_type where typname = 'timed_session_status') then
    create type timed_session_status as enum ('RUNNING', 'PAUSED', 'STOPPED_UNPAID', 'PAID');
  end if;
end $$;

/* --------------------------------------------------------- 2 · the price list */

create table if not exists metered_services (
  id               text primary key,
  business_id      uuid not null references businesses (id) on delete cascade,
  branch_id        uuid not null references branches (id) on delete restrict,
  -- The till product the job sells as. A service: `track_stock` is false, so a
  -- page never asks a shelf a question it cannot answer.
  product_id       text not null references products (id) on delete restrict,
  name             text not null check (length(trim(name)) between 1 and 60),
  billing_mode     metered_billing_mode not null default 'PER_UNIT_TIERED',
  -- Whole shillings. A page above a million is a typo; the app caps it lower.
  base_rate_ugx    integer not null default 0 check (base_rate_ugx between 0 and 1000000),
  -- The shop will not start the machine for less than this.
  min_charge_ugx   integer not null default 0 check (min_charge_ugx between 0 and 5000000),
  -- Rounded up to a coin the shop actually has: 1, 50, 100, 200, 500 or 1 000.
  rounding_step    integer not null default 1
                   check (rounding_step in (1, 50, 100, 200, 500, 1000)),
  -- [{ "min_qty": 20, "unit_rate_ugx": 170 }] — highest reachable break wins.
  tiers            jsonb not null default '[]'::jsonb,
  -- Percent added for colour, and again for A3. 0–500 keeps a page sane.
  colour_uplift_pct integer not null default 0 check (colour_uplift_pct between 0 and 500),
  a3_uplift_pct     integer not null default 0 check (a3_uplift_pct between 0 and 500),
  -- The cyber café half: what a minute costs. Zero on a page-only list.
  rate_per_minute_ugx integer not null default 0
                      check (rate_per_minute_ugx between 0 and 500000),
  -- [{ "product_id": "prd_a4_ream", "qty_per_unit": 1 }] — per sheet, not per side.
  consumable_links jsonb not null default '[]'::jsonb,
  -- Retiring a list is this flag, never a delete: past bills keep their price.
  is_active        boolean not null default true,
  sync_status      sync_status not null default 'pending',
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  last_device_id   text,
  -- A per-minute list without a rate cannot bill a minute.
  constraint metered_minutes_need_a_rate check (
    billing_mode <> 'PER_MINUTE' or rate_per_minute_ugx > 0
  ),
  -- The break ladder is a list of rungs, not a paragraph.
  constraint metered_tiers_is_array check (jsonb_typeof(tiers) = 'array'),
  constraint metered_consumables_is_array check (jsonb_typeof(consumable_links) = 'array')
);

comment on table metered_services is
  'One price list per branch and till product: rate, quantity breaks, floor, '
  'rounding step, colour/A3 uplifts, a per-minute rate, and the raw stock a job '
  'consumes per sheet. Retired with is_active, never deleted.';

-- One live price list per till product at a branch: two would make the
-- calculator a coin toss about which rate applies.
create unique index if not exists metered_services_one_per_product
  on metered_services (branch_id, product_id)
  where deleted_at is null;

create index if not exists metered_services_branch_mode_idx
  on metered_services (branch_id, billing_mode)
  where deleted_at is null and is_active;

alter table metered_services enable row level security;

create policy metered_services_tenant_read on metered_services
  for select using (public.is_member(business_id));
create policy metered_services_tenant_insert on metered_services
  for insert with check (public.is_member(business_id));
create policy metered_services_tenant_update on metered_services
  for update using (public.is_member(business_id));

/* ------------------------------------------------------------- 3 · the clock */

create table if not exists timed_sessions (
  id               text primary key,
  business_id      uuid not null references businesses (id) on delete cascade,
  branch_id        uuid not null references branches (id) on delete restrict,
  -- The price list used. Kept even if it is later retired, so a report can say
  -- which list a minute was sold under.
  service_id       text references metered_services (id) on delete set null,
  service_name     text not null,
  station_name     text not null check (length(trim(station_name)) between 1 and 24),
  customer_name    text,
  -- Elapsed time is derived from these three, never stored as a counter: a phone
  -- that loses power mid-session must not lose or invent a minute.
  started_at       timestamptz not null,
  paused_at        timestamptz,
  total_paused_sec integer not null default 0 check (total_paused_sec >= 0),
  -- Frozen when the session starts, so a price list edited mid-hour cannot
  -- change what this customer was quoted.
  rate_per_minute_ugx integer not null check (rate_per_minute_ugx between 0 and 500000),
  min_charge_ugx   integer not null default 0 check (min_charge_ugx between 0 and 5000000),
  rounding_step    integer not null default 1 check (rounding_step between 1 and 1000),
  status           timed_session_status not null default 'RUNNING',
  -- Written once at stop (or zero for a write-off). The bill must agree with it.
  total_ugx        integer not null default 0 check (total_ugx between 0 and 10000000),
  stopped_at       timestamptz,
  -- The receipt that settled it, when one did. A write-off leaves it null.
  sale_id          text references sales (id) on delete set null,
  started_by       text,
  started_by_name  text,
  note             text,
  sync_status      sync_status not null default 'pending',
  version          integer not null default 1,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  deleted_at       timestamptz,
  last_device_id   text,
  -- A pause is a moment, a running clock has no pause on it.
  constraint timed_sessions_paused_has_moment check (
    status <> 'PAUSED' or paused_at is not null
  ),
  -- Nothing is "stopped" without the moment it stopped.
  constraint timed_sessions_stopped_has_moment check (
    status in ('RUNNING', 'PAUSED') or stopped_at is not null
  ),
  -- A running session never carries a stop time.
  constraint timed_sessions_running_has_no_stop check (
    status not in ('RUNNING', 'PAUSED') or stopped_at is null
  )
);

comment on table timed_sessions is
  'One person at one machine, billed by the minute. Elapsed time is computed '
  'from started_at, paused_at and total_paused_sec; total_ugx is frozen at stop '
  'and the sale that settles it is named by sale_id.';

-- The board reads live sessions per branch; the till reads the ones waiting.
create index if not exists timed_sessions_branch_status_idx
  on timed_sessions (branch_id, status) where deleted_at is null;
create index if not exists timed_sessions_sale_idx
  on timed_sessions (sale_id) where sale_id is not null;

-- One live session per station, enforced by the database as well as the app:
-- two people cannot be billed for the same PC in the same minute.
create unique index if not exists timed_sessions_one_live_per_station
  on timed_sessions (branch_id, lower(station_name))
  where deleted_at is null and status in ('RUNNING', 'PAUSED');

alter table timed_sessions enable row level security;

create policy timed_sessions_tenant_read on timed_sessions
  for select using (public.is_member(business_id));
create policy timed_sessions_tenant_insert on timed_sessions
  for insert with check (public.is_member(business_id));
create policy timed_sessions_tenant_update on timed_sessions
  for update using (public.is_member(business_id));

/* --------------------------------------------- 4 · what the receipt explains */

-- "24 pages · 12 sheets · colour · A4 · double-sided" — the sentence that makes
-- a price the customer cannot count off a shelf readable. Null on goods.
alter table sale_items
  add column if not exists metered_note text
  check (metered_note is null or length(metered_note) <= 120);

comment on column sale_items.metered_note is
  'What a metered job was, printed under the line so the receipt explains its '
  'own price. Null on every line that is just goods.';

-- Nothing to backfill: no earlier line was metered, so null is the truth.
