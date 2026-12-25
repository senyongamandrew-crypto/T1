-- 0019 · Loyalty points: the rules per branch, and an append-only ledger.
--
-- A supermarket's loyalty promise is money. If two phones offline each "remember"
-- a balance, the customer arrives at the third branch holding points that never
-- existed — or is told the 120 they earned last month are 80. So no table here
-- carries a balance: `loyalty_ledger` is append-only, and the balance is the sum
-- of a customer's rows. `balance_after` is written for the human reading the
-- history, never for the arithmetic.
--
-- Additive: two tables, and two snapshot columns on `sales`.

/* ------------------------------------------------------------- 1 · the rules */

create table if not exists loyalty_config (
  id                      text primary key,
  business_id             uuid not null references businesses (id) on delete cascade,
  branch_id               uuid not null references branches (id) on delete cascade,
  -- Whole UGX a customer must spend to earn one point (1 000 = 1 pt).
  earn_rate_ugx           integer not null default 1000 check (earn_rate_ugx > 0),
  -- What one point is worth when it is spent (1 pt = 50 UGX).
  redeem_value_ugx        integer not null default 50 check (redeem_value_ugx > 0),
  min_redeem_points       integer not null default 50 check (min_redeem_points >= 0),
  -- Days after earning a point dies. Null = never.
  expiry_days             integer check (expiry_days is null or expiry_days > 0),
  -- Categories that earn nothing: airtime, soda, whatever the owner rules out.
  excluded_category_ids   text[] not null default '{}',
  -- A carton sold at a wholesale tier earns nothing when this is on.
  exclude_wholesale_sales boolean not null default true,
  -- Off = the rules are kept but the till stops earning and redeeming.
  is_active               boolean not null default true,
  sync_status             sync_status not null default 'pending',
  version                 integer not null default 1,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  deleted_at              timestamptz,
  last_device_id          text
);

comment on table loyalty_config is
  'One loyalty rule set per branch: the earn rate, what a point is worth, the '
  'redemption minimum, expiry and the categories that earn nothing.';

-- One live rule set per branch. Two rows would be two answers to "what is a
-- point worth?", and the till would pick one by accident.
create unique index if not exists loyalty_config_one_per_branch
  on loyalty_config (branch_id)
  where deleted_at is null;

alter table loyalty_config enable row level security;

create policy loyalty_config_tenant_read on loyalty_config
  for select using (public.is_member(business_id));
create policy loyalty_config_tenant_write on loyalty_config
  for insert with check (public.is_member(business_id));
create policy loyalty_config_tenant_update on loyalty_config
  for update using (public.is_member(business_id));

/* ------------------------------------------------------------ 2 · the ledger */

create table if not exists loyalty_ledger (
  id              text primary key,
  business_id     uuid not null references businesses (id) on delete cascade,
  branch_id       uuid not null references branches (id) on delete restrict,
  customer_id     text not null references customers (id) on delete restrict,
  -- Frozen at write time: a renamed customer must not rewrite history.
  customer_name   text not null,
  sale_id         text references sales (id) on delete set null,
  type            text not null check (type in ('EARN', 'REDEEM', 'ADJUST', 'EXPIRE')),
  -- Signed: earned positive, redeemed/expired negative. A balance is one sum.
  points          integer not null check (points <> 0),
  balance_after   integer not null check (balance_after >= 0),
  -- Whole UGX this entry was worth at the time (the discount given, or the
  -- value earned). Zero on a correction or an expiry.
  value_ugx       integer not null default 0 check (value_ugx >= 0),
  reason          text,
  created_by      text not null,
  created_by_name text not null,
  -- The manager whose PIN allowed a manual ADJUST. Null on every other type.
  approved_by      text,
  approved_by_name text,
  occurred_at     timestamptz not null default now(),
  -- When this batch dies. Stamped from the rules at earn time, so a point
  -- earned under "never expires" stays alive after the policy changes.
  expires_at      timestamptz,
  sync_status     sync_status not null default 'pending',
  version         integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  last_device_id  text,
  -- The sign of the row and its type must agree: a "spend" that adds points is
  -- a bug dressed as data, and the constraint is cheaper than a reconciliation.
  constraint loyalty_signed_by_type check (
    (type = 'EARN' and points > 0)
    or (type in ('REDEEM', 'EXPIRE') and points < 0)
    or type = 'ADJUST'
  ),
  -- A correction without a written reason is an unexplained balance change.
  constraint loyalty_adjust_explained check (
    type <> 'ADJUST' or (reason is not null and length(trim(reason)) >= 5)
  ),
  -- Only a manual correction may be approved-by a manager; everything else is
  -- the till's own arithmetic.
  constraint loyalty_approval_only_on_adjust check (
    approved_by is null or type = 'ADJUST'
  )
);

comment on table loyalty_ledger is
  'Append-only points ledger. The balance is SUM(points) per customer; no row '
  'is ever updated to change a balance. Voiding a sale appends an ADJUST.';

create index if not exists loyalty_ledger_customer_idx
  on loyalty_ledger (customer_id, occurred_at) where deleted_at is null;
create index if not exists loyalty_ledger_branch_idx
  on loyalty_ledger (branch_id, occurred_at) where deleted_at is null;
-- A void reads exactly the rows one bill moved.
create index if not exists loyalty_ledger_sale_idx
  on loyalty_ledger (sale_id) where sale_id is not null;

alter table loyalty_ledger enable row level security;

create policy loyalty_ledger_tenant_read on loyalty_ledger
  for select using (public.is_member(business_id));
create policy loyalty_ledger_tenant_insert on loyalty_ledger
  for insert with check (public.is_member(business_id));

-- No update and no delete policy: an append-only ledger that can be edited is a
-- balance that can drift. A correction is a new ADJUST row.

/* ------------------------------------------- 3 · what the bill charged */

alter table sales
  add column if not exists loyalty_points_redeemed integer,
  add column if not exists loyalty_discount_ugx    integer;

alter table sales
  add constraint sales_loyalty_snapshot check (
    (loyalty_points_redeemed is null or loyalty_points_redeemed >= 0)
    and (loyalty_discount_ugx is null or loyalty_discount_ugx >= 0)
    and (loyalty_discount_ugx is null or loyalty_points_redeemed is not null)
  );
