-- ============================================================================
--  HAX · 0005_inventory.sql
--  Module 2 — inventory control and supplier ordering.
--
--  What changes on the server:
--    1. suppliers gain the fields the order sheet needs (terms, lead time).
--    2. stock_movements can carry a batch number and an expiry date, so a
--       delivery is one row that knows what it was.
--    3. fn_apply_stock_movement learns the weighted average cost — the old
--       version overwrote the average with the newest invoice price, which
--       quietly inflated profit every time a supplier raised his price.
--    4. purchase_orders: the book of what was asked for, from whom, and how.
--    5. Two views: what is expiring, and what needs reordering.
--
--  The invariant that matters: sum(product_batches.quantity) = stock_levels
--  .quantity, for every (branch, product). Both the client and this trigger
--  maintain it, and v_batch_drift lets an operator prove it.
-- ============================================================================

-- ============================================================================
--  1 · SUPPLIERS
-- ============================================================================

alter table suppliers
  add column if not exists terms     text,
  add column if not exists lead_days integer not null default 2
    check (lead_days between 0 and 60),
  add column if not exists is_active boolean not null default true;

comment on column suppliers.terms is
  'Free text as the shop says it: "30 days", "cash on delivery", "half now".';
comment on column suppliers.lead_days is
  'Days between sending a purchase order and the delivery arriving.';

create index if not exists suppliers_business_name_idx
  on suppliers (business_id, name)
  where deleted_at is null;

-- ============================================================================
--  2 · BATCH METADATA ON MOVEMENTS
-- ============================================================================

alter table stock_movements
  add column if not exists batch_no    text,
  add column if not exists expiry_date date;

comment on column stock_movements.expiry_date is
  'For purchase_in: the expiry date of the batch this delivery created.';

-- A batch is identified by its delivery note inside a branch. Replaying the
-- same sync operation must not create a second batch of the same milk.
create unique index if not exists product_batches_uniq
  on product_batches (branch_id, product_id, batch_no)
  where batch_no is not null;

create index if not exists product_batches_open_idx
  on product_batches (branch_id, expiry_date)
  where quantity > 0 and expiry_date is not null;

-- ============================================================================
--  3 · STOCK APPLICATION: weighted average + batches
-- ============================================================================

create or replace function public.fn_apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before integer;
begin
  select quantity into v_before
  from stock_levels
  where branch_id = new.branch_id and product_id = new.product_id;

  if v_before is null then
    v_before := 0;
  end if;

  insert into stock_levels (business_id, branch_id, product_id, quantity, avg_cost, reorder_level, updated_at)
  values (
    new.business_id, new.branch_id, new.product_id, new.quantity, new.unit_cost,
    coalesce((select p.reorder_level from products p where p.id = new.product_id), 0),
    now()
  )
  on conflict (branch_id, product_id) do update
    set quantity = stock_levels.quantity + excluded.quantity,
        -- Weighted average: the shelf keeps costing what it cost, blended with
        -- what the new delivery cost. Rounding to whole shillings because UGX
        -- has no minor unit and a fraction here becomes phantom profit later.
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

  -- A delivery becomes its own batch: its own cost, its own expiry date.
  if new.quantity > 0 then
    insert into product_batches (
      business_id, branch_id, product_id, batch_no, quantity, cost_price,
      expiry_date, received_at
    )
    values (
      new.business_id, new.branch_id, new.product_id,
      coalesce(new.batch_no, 'MV-' || left(new.id::text, 8)),
      new.quantity, new.unit_cost, new.expiry_date, current_date
    )
    on conflict (branch_id, product_id, batch_no) do update
      set quantity   = product_batches.quantity + excluded.quantity,
          cost_price = excluded.cost_price,
          expiry_date = coalesce(excluded.expiry_date, product_batches.expiry_date);
  end if;

  -- Anything leaving the shop eats the oldest batch first (FEFO). Broken and
  -- expired stock is written off from the batch that would have died first,
  -- which is why the write-off reason and the batch agree with each other.
  if new.quantity < 0 then
    with ordered as (
      select b.id,
             b.quantity,
             sum(b.quantity) over (
               order by b.expiry_date asc nulls last, b.received_at asc, b.id
             ) as running
      from product_batches b
      where b.branch_id = new.branch_id
        and b.product_id = new.product_id
        and b.quantity > 0
    )
    update product_batches pb
       set quantity = greatest(0, ordered.quantity - greatest(0, (-new.quantity) - (ordered.running - ordered.quantity)))
      from ordered
     where pb.id = ordered.id
       and ordered.running - ordered.quantity < (-new.quantity);
  end if;

  return new;
end;
$$;

comment on function public.fn_apply_stock_movement() is
  'Keeps stock_levels (quantity + weighted average cost) and product_batches in step with every movement.';

-- ============================================================================
--  4 · PURCHASE ORDERS
-- ============================================================================

create table if not exists purchase_orders (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references businesses (id) on delete cascade,
  branch_id    uuid not null references branches (id) on delete cascade,
  supplier_id  uuid references suppliers (id) on delete set null,
  supplier_name text not null,
  po_no        text not null,
  status       text not null default 'draft'
    check (status in ('draft', 'sent', 'received', 'cancelled')),
  channel      text not null default 'manual'
    check (channel in ('whatsapp', 'ussd', 'sms', 'manual')),
  -- [{ product_id, name, sku, unit, quantity, unit_cost }]
  items        jsonb not null default '[]'::jsonb,
  item_count   integer not null default 0 check (item_count >= 0),
  total        bigint not null default 0 check (total >= 0),
  message      text not null default '',
  note         text,
  created_by   uuid references users_roles (id),
  created_by_name text,
  sent_at      timestamptz,
  received_at  timestamptz,
  sync_status  sync_status not null default 'pending',
  version      integer not null default 1,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  last_device_id text,
  constraint purchase_orders_no_uniq unique (business_id, po_no)
);

create index if not exists purchase_orders_open_idx
  on purchase_orders (business_id, created_at desc)
  where status in ('draft', 'sent');

create index if not exists purchase_orders_supplier_idx
  on purchase_orders (supplier_id, created_at desc);

comment on table purchase_orders is
  'What the shop asked a wholesaler for, how it was sent, and the exact text that went out.';

-- Next PO number for a business: PO-0001, PO-0002 … allocated server-side so
-- two phones ordering at the same minute cannot print the same reference.
create or replace function public.fn_next_po_no(p_business uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next integer;
begin
  select coalesce(max(nullif(regexp_replace(po_no, '\D', '', 'g'), '')::integer), 0) + 1
    into v_next
  from purchase_orders
  where business_id = p_business;

  return 'PO-' || lpad(v_next::text, 4, '0');
end;
$$;

-- ============================================================================
--  5 · VIEWS
-- ============================================================================

create or replace view v_expiring_batches as
select
  b.business_id,
  b.branch_id,
  b.product_id,
  p.name          as product_name,
  p.sku,
  b.batch_no,
  b.quantity,
  b.cost_price,
  b.expiry_date,
  (b.expiry_date - current_date) as days_left,
  (b.quantity * b.cost_price)    as value_at_cost
from product_batches b
join products p on p.id = b.product_id
where b.quantity > 0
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
  sl.quantity,
  sl.reorder_level,
  sl.avg_cost,
  p.sell_price,
  p.supplier_id,
  greatest(coalesce(sl.reorder_level, 1) * 2 - sl.quantity, 1) as suggested_quantity
from stock_levels sl
join products p on p.id = sl.product_id
where p.is_active
  and sl.quantity <= sl.reorder_level;

comment on view v_reorder_list is
  'Shelves at or below their reorder point, with the quantity the order sheet suggests.';

create or replace view v_batch_drift as
select
  sl.business_id,
  sl.branch_id,
  sl.product_id,
  sl.quantity                                     as level_quantity,
  coalesce(sum(b.quantity), 0)                    as batch_quantity,
  coalesce(sum(b.quantity), 0) - sl.quantity      as drift
from stock_levels sl
left join product_batches b
  on b.branch_id = sl.branch_id and b.product_id = sl.product_id
group by sl.business_id, sl.branch_id, sl.product_id, sl.quantity
having coalesce(sum(b.quantity), 0) <> sl.quantity;

comment on view v_batch_drift is
  'Should always be empty. Any row is a batch/level disagreement to investigate.';

-- ============================================================================
--  6 · AUDIT + RLS
-- ============================================================================

create trigger trg_audit_purchase_orders
  after insert or update on purchase_orders
  for each row execute function public.fn_audit();

alter table purchase_orders enable row level security;

create policy purchase_orders_select on purchase_orders for select
  using (public.is_member(business_id));

create policy purchase_orders_write on purchase_orders for all
  using (public.is_manager_up(business_id))
  with check (public.is_manager_up(business_id));

-- The order book is Owner/Manager territory; the Cashier till never needs it.
create policy purchase_orders_no_cashier on purchase_orders as restrictive for insert
  with check (public.current_role() is distinct from 'cashier');

-- ============================================================================
--  7 · GRANTS
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on v_expiring_batches to authenticated;
    grant select on v_reorder_list      to authenticated;
    grant select on v_batch_drift       to authenticated;
    grant execute on function public.fn_next_po_no(uuid) to authenticated;
  end if;
end
$$;
