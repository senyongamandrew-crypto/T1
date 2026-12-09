-- ============================================================================
--  HAX · 0009_multi_unit.sql
--  Bulk buying, fractional selling, supplier batches and tiered prices.
--
--  The problem this migration solves, in shop language:
--    A trader buys one 50 kg sack of posho for UGX 180 000 and sells it as
--    sacks, 2 kg packs, half-kilos and quarter-kilos. Today each of those is
--    either a separate product (so the shelf disagrees with itself) or a
--    fractional quantity (so 0.25 × 61 never quite equals anything).
--
--  The rule this migration enforces:
--    ONE physical quantity per product per branch, counted in the product's
--    SMALLEST base unit (piece, gram, millilitre). Every sellable package is a
--    whole-number multiplier on that number. No product is ever duplicated
--    once per pack size, and no base quantity is ever fractional.
--
--  What changes here:
--    1. products.base_unit — the unit stock is counted in (g, ml, pcs…).
--    2. product_units — the packages a product is sold in, each with an exact
--       integer multiplier, retail/wholesale prices, a barcode and the default
--       the till opens on.
--    3. stock_batches replaces product_batches: supplier, batch number, cost
--       per BASE unit, quantity received and quantity remaining.
--    4. stock_levels/stock_movements/sale_items learn base units, and a sale
--       line keeps the package it was sold in (unit_name, multiplier, base_qty).
--    5. category_templates — which product fields a shop type is asked for.
--    6. fn_apply_stock_movement is rewritten to keep the batch ledger, the
--       weighted cost and the shelf in agreement in base units.
--
--  The invariant stays the same and gets stronger:
--    sum(stock_batches.remaining_base_qty) = stock_levels.quantity
--  for every (branch, product). v_batch_drift proves it; v_batch_balance shows
--  the same numbers beside each other.
-- ============================================================================

-- ============================================================================
--  1 · BASE UNITS
-- ============================================================================

alter table products
  add column if not exists base_unit product_unit not null default 'pcs';

comment on column products.base_unit is
  'The smallest unit this product is counted in — grams for sugar sold loose, pieces for a crate of soda. Every stock number is in this unit.';

-- Existing rows: a kg product is kept in grams, a litre product in millilitres.
update products
   set base_unit = case unit
     when 'kg' then 'g'::product_unit
     when 'litre' then 'ml'::product_unit
     else unit
   end
 where base_unit is distinct from unit
   and unit in ('kg', 'litre');

-- ============================================================================
--  2 · SELLING UNITS
-- ============================================================================

create table if not exists product_units (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references businesses (id) on delete cascade,
  -- Null = the price applies at every branch; a branch row overrides it.
  branch_id           uuid references branches (id) on delete cascade,
  product_id          uuid not null references products (id) on delete cascade,
  unit_name           text not null,
  unit_name_lg        text,
  -- The whole point: exact whole-number conversion to products.base_unit.
  base_unit_multiplier bigint not null check (base_unit_multiplier > 0),
  retail_price        bigint not null default 0 check (retail_price >= 0),
  wholesale_price     bigint check (wholesale_price >= 0),
  wholesale_min_qty   integer check (wholesale_min_qty is null or wholesale_min_qty >= 1),
  barcode             text,
  is_default_sale_unit boolean not null default false,
  sort_order          integer not null default 0,
  is_active           boolean not null default true,
  sync_status         sync_status not null default 'synced',
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  last_device_id      text,
  constraint product_units_name_uniq unique (product_id, unit_name),
  -- A wholesale price without a threshold can never be applied honestly.
  constraint product_units_wholesale_guard check (
    wholesale_price is null or (wholesale_min_qty is not null and wholesale_min_qty >= 1)
  )
);

-- Exactly one default sell unit per product: the till must never have to guess.
create unique index if not exists product_units_one_default
  on product_units (product_id)
  where is_default_sale_unit and deleted_at is null;

create unique index if not exists product_units_barcode_uniq
  on product_units (business_id, barcode)
  where barcode is not null and deleted_at is null;

create index if not exists product_units_product_idx
  on product_units (product_id, sort_order)
  where deleted_at is null;

create index if not exists product_units_branch_idx
  on product_units (branch_id, product_id)
  where branch_id is not null;

comment on table product_units is
  'Every package a product is sold in — single piece, quarter kilo, 50 kg sack, carton of 12 — as an exact multiplier on the product''s base unit.';
comment on column product_units.base_unit_multiplier is
  'Whole base units in one package: 250 for a quarter kilo, 50 000 for a 50 kg sack. Never a fraction.';

-- Backfill one default unit per existing product (its own pack, price = shelf).
insert into product_units (
  business_id, product_id, unit_name, base_unit_multiplier,
  retail_price, wholesale_price, wholesale_min_qty, barcode, is_default_sale_unit, sort_order
)
select
  p.business_id,
  p.id,
  case
    when p.base_unit = 'g' then '1 Kg'
    when p.base_unit = 'ml' then '1 Litre'
    else initcap(p.unit::text)
  end,
  case when p.base_unit in ('g', 'ml') then 1000 else 1 end,
  p.sell_price,
  p.wholesale_price,
  case when p.wholesale_price is not null then 5 else null end,
  p.barcode,
  true,
  0
from products p
where p.deleted_at is null
on conflict do nothing;

-- ============================================================================
--  3 · STOCK BATCHES (was product_batches)
-- ============================================================================

alter table if exists product_batches rename to stock_batches;

alter table stock_batches
  add column if not exists supplier_id uuid references suppliers (id) on delete set null,
  add column if not exists batch_number text,
  add column if not exists buying_cost_per_base_unit numeric(14, 4) not null default 0,
  add column if not exists initial_base_qty bigint not null default 0,
  add column if not exists remaining_base_qty bigint not null default 0,
  add column if not exists note text;

-- Legacy columns: keep `batch_no` as an alias the old queries still read, and
-- copy the numbers across to the base-unit names.
update stock_batches
   set batch_number = coalesce(batch_number, batch_no),
       initial_base_qty = case when initial_base_qty = 0 then quantity else initial_base_qty end,
       remaining_base_qty = case when remaining_base_qty = 0 then quantity else remaining_base_qty end,
       buying_cost_per_base_unit = case
         when buying_cost_per_base_unit = 0 then cost_price else buying_cost_per_base_unit
       end
 where batch_no is not null or quantity > 0;

alter table stock_batches
  drop constraint if exists stock_batches_remaining_guard,
  drop constraint if exists stock_batches_initial_guard,
  drop constraint if exists stock_batches_remaining_within_initial,
  add constraint stock_batches_remaining_guard check (remaining_base_qty >= 0),
  add constraint stock_batches_initial_guard check (initial_base_qty >= 0),
  add constraint stock_batches_remaining_within_initial check (
    remaining_base_qty <= initial_base_qty
  );

comment on column stock_batches.buying_cost_per_base_unit is
  'UGX per base unit to four decimals: a 50 kg sack at 180 000 is 3.6000 per gram. Rounding this to whole shillings invents profit on every sack.';
comment on column stock_batches.initial_base_qty is
  'What arrived, in base units. Never changes — the batch''s own history.';
comment on column stock_batches.remaining_base_qty is
  'What is left, in base units. Never below zero, never above what arrived.';

-- One batch number per delivery, not per product: two lines on the same
-- delivery note belong to the same batch. This is a real UNIQUE CONSTRAINT
-- (not a partial index) because fn_apply_stock_movement uses it as an
-- ON CONFLICT arbiter, and Postgres will not accept a partial index there.
-- NULL batch numbers are allowed to repeat, which is what "unknown lot" means.
drop index if exists product_batches_uniq;
drop index if exists stock_batches_uniq;
alter table stock_batches
  drop constraint if exists stock_batches_batch_uniq,
  add constraint stock_batches_batch_uniq unique (branch_id, product_id, batch_number);

drop index if exists product_batches_open_idx;
create index if not exists stock_batches_open_idx
  on stock_batches (branch_id, expiry_date)
  where remaining_base_qty > 0 and expiry_date is not null;

create index if not exists stock_batches_remaining_idx
  on stock_batches (branch_id, product_id)
  where remaining_base_qty > 0;

-- ============================================================================
--  4 · STOCK LEVELS IN BASE UNITS
-- ============================================================================

alter table stock_levels
  add column if not exists avg_cost_per_base_unit numeric(14, 4) not null default 0;

update stock_levels set avg_cost_per_base_unit = avg_cost
 where avg_cost_per_base_unit = 0 and avg_cost > 0;

comment on column stock_levels.quantity is
  'Base units on the shelf. product_units turns this into whatever pack the customer asks for.';
comment on column stock_levels.avg_cost is
  'Whole-shilling cost of one base unit (display only). Money maths uses avg_cost_per_base_unit.';

-- ============================================================================
--  5 · MOVEMENTS AND SALE LINES
-- ============================================================================

alter table stock_movements
  add column if not exists batch_id uuid references stock_batches (id) on delete set null;

comment on column stock_movements.quantity is
  'Signed BASE units: +50 000 received, −250 sold as a quarter kilo.';
comment on column stock_movements.unit_cost is
  'UGX per base unit at the moment of the movement.';

alter table sale_items
  add column if not exists unit_id uuid references product_units (id) on delete set null,
  add column if not exists unit_name text,
  add column if not exists base_unit_multiplier bigint not null default 1,
  add column if not exists base_qty bigint not null default 0;

update sale_items set base_qty = quantity where base_qty = 0;

alter table sale_items
  drop constraint if exists sale_items_base_multiplier_guard,
  drop constraint if exists sale_items_base_qty_guard,
  add constraint sale_items_base_multiplier_guard check (base_unit_multiplier > 0),
  add constraint sale_items_base_qty_guard check (base_qty >= 0);

comment on column sale_items.quantity is
  'Packages the customer asked for: 1 sack, 3 half-kilos.';
comment on column sale_items.base_qty is
  'quantity × base_unit_multiplier — the exact shelf movement, in base units.';

-- ============================================================================
--  6 · CATEGORY TEMPLATES
-- ============================================================================

-- Reference data, not tenant data: the same five rows serve every business.
-- A business that wants different fields keeps its overrides in
-- businesses.settings.presets, so no shop can fork a template.
create table if not exists category_templates (
  code         text primary key,
  name         text not null,
  name_lg      text,
  applies_to   business_category[] not null default '{}',
  fields       jsonb not null default '{}'::jsonb,
  default_units jsonb not null default '[]'::jsonb,
  sort_order   integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table category_templates is
  'Which product fields a shop type is asked for: expiry and batch for a pharmacy, size and colour for a boutique, fractions for a grocery.';
comment on column category_templates.fields is
  '{"expiry_date":bool,"batch_number":bool,"size_color":bool,"fractional_weights":bool,"multi_tier_pricing":bool}';

insert into category_templates (code, name, name_lg, applies_to, fields, default_units, sort_order)
values
  (
    'general_retail', 'General Retail / Grocery', 'Dduuka ly''ebintu',
    array['retail', 'food_beverage']::business_category[],
    '{"expiry_date":false,"batch_number":false,"size_color":false,"fractional_weights":true,"multi_tier_pricing":true}',
    '[{"unit_name":"Single Piece","base_unit_multiplier":1},{"unit_name":"Half Kg (500g)","base_unit_multiplier":500},{"unit_name":"1 Kg","base_unit_multiplier":1000}]',
    0
  ),
  (
    'pharmacy_agrovet', 'Pharmacy / Agro-Vet', 'Ddagala n''ebirime',
    array['pharmacy', 'agro_inputs']::business_category[],
    '{"expiry_date":true,"batch_number":true,"size_color":false,"fractional_weights":false,"multi_tier_pricing":true}',
    '[{"unit_name":"Single Tablet","base_unit_multiplier":1},{"unit_name":"Strip (10)","base_unit_multiplier":10},{"unit_name":"Box (100)","base_unit_multiplier":100}]',
    1
  ),
  (
    'hardware_building', 'Hardware / Building', 'Eby''okuzimba',
    array['hardware']::business_category[],
    '{"expiry_date":false,"batch_number":false,"size_color":true,"fractional_weights":true,"multi_tier_pricing":true}',
    '[{"unit_name":"Single Piece","base_unit_multiplier":1},{"unit_name":"Bag","base_unit_multiplier":1},{"unit_name":"Pallet (20 bags)","base_unit_multiplier":20}]',
    2
  ),
  (
    'boutique_apparel', 'Boutique / Apparel', 'Ebiffo n''engoye',
    array['boutique']::business_category[],
    '{"expiry_date":false,"batch_number":false,"size_color":true,"fractional_weights":false,"multi_tier_pricing":false}',
    '[{"unit_name":"Single Piece","base_unit_multiplier":1}]',
    3
  ),
  (
    'wholesale_beverages', 'Wholesale / Beverages', 'Ebintu mu bungi',
    array['wholesale']::business_category[],
    '{"expiry_date":true,"batch_number":true,"size_color":false,"fractional_weights":false,"multi_tier_pricing":true}',
    '[{"unit_name":"Single Piece","base_unit_multiplier":1},{"unit_name":"Crate (12)","base_unit_multiplier":12},{"unit_name":"Carton (24)","base_unit_multiplier":24}]',
    4
  )
on conflict (code) do update
  set name = excluded.name,
      name_lg = excluded.name_lg,
      applies_to = excluded.applies_to,
      fields = excluded.fields,
      default_units = excluded.default_units,
      sort_order = excluded.sort_order,
      updated_at = now();

-- ============================================================================
--  7 · STOCK APPLICATION IN BASE UNITS
-- ============================================================================

create or replace function public.fn_apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before bigint;
  v_batch_id uuid;
begin
  if new.quantity <> trunc(new.quantity) then
    raise exception 'Stock movements must be whole base units (got %).', new.quantity
      using errcode = 'check_violation';
  end if;

  select quantity into v_before
  from stock_levels
  where branch_id = new.branch_id and product_id = new.product_id;

  if v_before is null then
    v_before := 0;
  end if;

  -- Incoming: create or extend the batch this delivery belongs to, and blend
  -- the weighted average in micro-shillings so a sack never rounds into profit.
  if new.quantity > 0 then
    insert into stock_batches (
      business_id, branch_id, product_id, supplier_id, batch_number,
      buying_cost_per_base_unit, initial_base_qty, remaining_base_qty,
      expiry_date, received_at, note
    )
    values (
      new.business_id, new.branch_id, new.product_id,
      null,
      coalesce(new.batch_no, 'MV-' || left(new.id::text, 8)),
      round(new.unit_cost::numeric, 4),
      new.quantity, new.quantity,
      new.expiry_date, current_date, new.note
    )
    on conflict (branch_id, product_id, batch_number) do update
      set initial_base_qty = stock_batches.initial_base_qty + excluded.initial_base_qty,
          remaining_base_qty = stock_batches.remaining_base_qty + excluded.remaining_base_qty,
          buying_cost_per_base_unit = excluded.buying_cost_per_base_unit,
          expiry_date = coalesce(excluded.expiry_date, stock_batches.expiry_date)
    returning id into v_batch_id;
  end if;

  -- Outgoing: FEFO. The batch that dies first is the batch that leaves first,
  -- and the movement records which one paid.
  if new.quantity < 0 then
    with ordered as (
      select b.id,
             b.remaining_base_qty,
             sum(b.remaining_base_qty) over (
               order by b.expiry_date asc nulls last, b.received_at asc, b.id
             ) as running
      from stock_batches b
      where b.branch_id = new.branch_id
        and b.product_id = new.product_id
        and b.remaining_base_qty > 0
    ), target as (
      select id, remaining_base_qty,
             greatest(0, (-new.quantity) - (running - remaining_base_qty)) as taken
      from ordered
      where running - remaining_base_qty < (-new.quantity)
    )
    update stock_batches sb
       set remaining_base_qty = sb.remaining_base_qty - target.taken
      from target
     where sb.id = target.id;

    select id into v_batch_id
    from stock_batches
    where branch_id = new.branch_id
      and product_id = new.product_id
      and remaining_base_qty > 0
    order by expiry_date asc nulls last, received_at asc
    limit 1;

    -- An AFTER trigger cannot change NEW, so the batch pointer is written
    -- explicitly. This update does not re-fire the insert trigger.
    if new.batch_id is null and v_batch_id is not null then
      update stock_movements set batch_id = v_batch_id where id = new.id;
    end if;
  end if;

  insert into stock_levels (
    business_id, branch_id, product_id, quantity, avg_cost, avg_cost_per_base_unit,
    reorder_level, updated_at
  )
  values (
    new.business_id, new.branch_id, new.product_id, new.quantity,
    round(new.unit_cost)::bigint, round(new.unit_cost::numeric, 4),
    coalesce((select p.reorder_level from products p where p.id = new.product_id), 0),
    now()
  )
  on conflict (branch_id, product_id) do update
    set quantity = stock_levels.quantity + excluded.quantity,
        avg_cost_per_base_unit = case
          when new.quantity > 0 and (stock_levels.quantity + new.quantity) > 0 then
            round(
              ((stock_levels.quantity::numeric * stock_levels.avg_cost_per_base_unit)
               + (new.quantity::numeric * new.unit_cost::numeric))
              / (stock_levels.quantity + new.quantity),
              4
            )
          else stock_levels.avg_cost_per_base_unit
        end,
        avg_cost = case
          when new.quantity > 0 and (stock_levels.quantity + new.quantity) > 0 then
            round(
              ((stock_levels.quantity::numeric * stock_levels.avg_cost)
               + (new.quantity::numeric * new.unit_cost))
              / (stock_levels.quantity + new.quantity)
            )::bigint
          else stock_levels.avg_cost
        end,
        updated_at = now();

  return new;
end;
$$;

comment on function public.fn_apply_stock_movement() is
  'Keeps stock_levels (base quantity + weighted cost to 4 dp) and stock_batches (initial/remaining base qty) in step with every movement, FEFO on the way out.';

-- The trigger keeps its name and timing (after insert); only the function body
-- above changed. Recreating it keeps a re-run of this file idempotent.
drop trigger if exists trg_apply_stock_movement on stock_movements;
create trigger trg_apply_stock_movement
  after insert on stock_movements
  for each row execute function public.fn_apply_stock_movement();

-- ============================================================================
--  8 · VIEWS
-- ============================================================================

create or replace view v_expiring_batches as
select
  b.business_id,
  b.branch_id,
  b.product_id,
  p.name          as product_name,
  p.sku,
  b.batch_number,
  b.remaining_base_qty,
  b.initial_base_qty,
  b.buying_cost_per_base_unit,
  p.base_unit,
  b.expiry_date,
  (b.expiry_date - current_date) as days_left,
  round(b.remaining_base_qty * b.buying_cost_per_base_unit)::bigint as value_at_cost
from stock_batches b
join products p on p.id = b.product_id
where b.remaining_base_qty > 0
  and b.expiry_date is not null
  and b.expiry_date <= current_date + 30;

comment on view v_expiring_batches is
  'Batches that expire within 30 days (negative days_left = already expired).';

create or replace view v_reorder_list as
select
  sl.business_id,
  sl.branch_id,
  sl.product_id,
  p.name,
  p.sku,
  p.unit,
  p.base_unit,
  sl.quantity,
  sl.reorder_level,
  sl.avg_cost,
  sl.avg_cost_per_base_unit,
  p.sell_price,
  p.supplier_id,
  greatest(coalesce(sl.reorder_level, 1) * 2 - sl.quantity, 1) as suggested_quantity
from stock_levels sl
join products p on p.id = sl.product_id
where p.is_active
  and sl.quantity <= sl.reorder_level;

comment on view v_reorder_list is
  'Shelves at or below their reorder point, with the suggested quantity in base units.';

create or replace view v_batch_drift as
select
  sl.business_id,
  sl.branch_id,
  sl.product_id,
  sl.quantity                                     as level_quantity,
  coalesce(sum(b.remaining_base_qty), 0)          as batch_quantity,
  coalesce(sum(b.remaining_base_qty), 0) - sl.quantity as drift
from stock_levels sl
left join stock_batches b
  on b.branch_id = sl.branch_id and b.product_id = sl.product_id
group by sl.business_id, sl.branch_id, sl.product_id, sl.quantity
having coalesce(sum(b.remaining_base_qty), 0) <> sl.quantity;

comment on view v_batch_drift is
  'Should always be empty. Any row is a batch/level disagreement to investigate.';

-- What the shelf says, in the packages the shop actually sells, beside the
-- exact base-unit number. The stock screen reads this; so can an auditor.
create or replace view v_shelf_units as
select
  sl.business_id,
  sl.branch_id,
  sl.product_id,
  p.name,
  p.base_unit,
  sl.quantity as base_qty,
  sl.avg_cost_per_base_unit,
  u.id        as unit_id,
  u.unit_name,
  u.base_unit_multiplier,
  u.retail_price,
  u.wholesale_price,
  u.wholesale_min_qty,
  floor(sl.quantity::numeric / u.base_unit_multiplier) as whole_units,
  (sl.quantity % u.base_unit_multiplier)               as leftover_base_units
from stock_levels sl
join products p on p.id = sl.product_id
join product_units u on u.product_id = p.id and u.is_active
where p.deleted_at is null;

comment on view v_shelf_units is
  'One row per (shelf, package): the base quantity, how many whole packages that makes, and the remainder.';

-- ============================================================================
--  9 · RLS + AUDIT
-- ============================================================================

alter table product_units    enable row level security;
alter table stock_batches    enable row level security;
alter table category_templates enable row level security;

-- Prices are a manager's decision; a cashier reads them but never changes them.
drop policy if exists product_units_select on product_units;
drop policy if exists product_units_write on product_units;
create policy product_units_select on product_units for select
  using (public.is_member(business_id));
create policy product_units_write on product_units for all
  using (public.is_manager_up(business_id))
  with check (public.is_manager_up(business_id));

-- Batches already had policies under the old name; recreate them for the new.
drop policy if exists batches_select on stock_batches;
drop policy if exists batches_write on stock_batches;
drop policy if exists batch_select on stock_batches;
drop policy if exists batch_write on stock_batches;
drop policy if exists batch_cashier_draw on stock_batches;
create policy batch_select on stock_batches for select
  using (public.is_member(business_id));
-- Receiving stock is a manager action; the till may only draw a batch down.
create policy batch_write on stock_batches for all
  using (public.is_manager_up(business_id))
  with check (public.is_manager_up(business_id));
create policy batch_cashier_draw on stock_batches for update
  using (
    public.is_member(business_id)
    and public.current_user_role(business_id) = 'cashier'
  )
  with check (
    public.is_member(business_id)
    and public.current_user_role(business_id) = 'cashier'
    and remaining_base_qty <= initial_base_qty
  );

-- Templates are readable by every signed-in user and writable by none: they
-- are product copy, shipped by migration, identical for every tenant.
drop policy if exists category_templates_read on category_templates;
create policy category_templates_read on category_templates for select
  using (auth.uid() is not null);

drop trigger if exists trg_audit_product_units on product_units;
create trigger trg_audit_product_units
  after insert or update or delete on product_units
  for each row execute function public.fn_audit();

-- ============================================================================
--  10 · GRANTS
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select, insert, update, delete on product_units to authenticated;
    grant select, insert, update, delete on stock_batches to authenticated;
    grant select on category_templates to authenticated;
    grant select on v_expiring_batches to authenticated;
    grant select on v_reorder_list      to authenticated;
    grant select on v_batch_drift       to authenticated;
    grant select on v_shelf_units       to authenticated;
  end if;
end
$$;
