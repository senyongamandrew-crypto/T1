-- 0018 · Shelf / aisle locations, and the four columns they need on products.
--
-- A supermarket with four thousand lines cannot answer "do we have it?" by
-- walking the aisles during a queue. A hardware shop cannot tell a new attendant
-- which rack the 4-inch nails are on. Neither problem is a stock count: the units
-- are already in the shop. What is missing is a *place* with a code the shelf
-- edge, the phone and the printed label all spell the same way.
--
-- So a location is a row (`A3-M2`, zone "Cold Drinks"), and the product carries
-- how much of it sits on the shop floor versus the store room. Moving stock
-- between the two changes neither the branch's quantity nor its value: it is
-- placement, and it is logged as placement.
--
-- Additive: one table and four nullable product columns. Nothing is rewritten.

/* ------------------------------------------------------- 1 · the shelf rows */

create table if not exists shelf_locations (
  id            text primary key,
  business_id   uuid not null references businesses (id) on delete cascade,
  branch_id     uuid not null references branches (id) on delete restrict,
  -- The sign over the aisle: "Cold Drinks", "Household".
  zone          text not null check (length(trim(zone)) > 0),
  -- The aisle as this shop numbers it: "3", "A", "Produce".
  aisle         text not null check (length(trim(aisle)) > 0),
  -- The level on the rack: "M2", "Top", "1.2m". Optional.
  rack_level    text,
  -- What the shelf edge, the badge and the talker print: "A3-M2".
  bin_code      text not null check (bin_code ~ '^[A-Z0-9][A-Z0-9-]{0,11}$'),
  label         text,
  -- Off = archived. The row and every assignment stay: a bin that moves is a
  -- rename, not a deletion.
  is_active     boolean not null default true,
  sync_status   sync_status not null default 'pending',
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  last_device_id text
);

comment on table shelf_locations is
  'Where stock physically lives at a branch: a zone, an aisle, a level and the '
  'short code printed on the shelf edge. A place, never a quantity.';

-- One live code per branch. Two shelves answering to A3-M2 means the badge
-- sends the shop to the wrong bay.
create unique index if not exists shelf_locations_code_per_branch
  on shelf_locations (branch_id, bin_code)
  where deleted_at is null;

create index if not exists shelf_locations_branch_active_idx
  on shelf_locations (branch_id, is_active) where deleted_at is null;

alter table shelf_locations enable row level security;

create policy shelf_locations_tenant_read on shelf_locations
  for select using (public.is_member(business_id));
create policy shelf_locations_tenant_insert on shelf_locations
  for insert with check (public.is_member(business_id));
create policy shelf_locations_tenant_update on shelf_locations
  for update using (public.is_member(business_id));

-- No delete policy: archiving is an UPDATE on is_active. A shelf that held stock
-- is part of the audit trail of where that stock went.

/* ------------------------------------------- 2 · the product's side of it */

alter table products
  add column if not exists shelf_location_id text references shelf_locations (id) on delete set null,
  -- Base units on the shop floor, and the remainder in the store room.
  add column if not exists qty_on_shelf     integer,
  add column if not exists qty_in_store     integer,
  -- The refill point: at or below this shelf count the stock screen says
  -- "move stock from Store to <bin>". Placement advice, never a movement.
  add column if not exists shelf_min_qty    integer;

-- Nullable on purpose. A shop that does not split its stock has no split, and
-- "we have not counted the shelf" must not read as zero.
alter table products
  add constraint products_shelf_counts_non_negative check (
    (qty_on_shelf is null or qty_on_shelf >= 0)
    and (qty_in_store is null or qty_in_store >= 0)
    and (shelf_min_qty is null or shelf_min_qty >= 0)
  );

-- The split only means something once a refill point exists.
alter table products
  add constraint products_shelf_min_needs_count check (
    shelf_min_qty is null or qty_on_shelf is not null
  );

create index if not exists products_shelf_location_idx
  on products (shelf_location_id) where shelf_location_id is not null;

/* ------------------------------------------------------------ 3 · the rule */

-- `products.qty_on_shelf + products.qty_in_store = stock_levels.quantity` is
-- maintained by the client: the shelf count is clamped to what the branch holds,
-- the store number is the remainder, and no stock movement is written. The check
-- that matters is local, in `setShelfPlan` (`lib/db/shelves.ts`), where both
-- numbers are written together in one transaction.
