-- 0014 · tax as a first-class record
--
-- Until now tax existed in three disconnected places: a `tax_rate` column on a
-- product, a VAT split computed for the Growth tab, and the EFRIS submission
-- rows. None of them could answer the two questions a shop actually gets asked:
-- "what did I collect last month?" and "what was the rate on this receipt in
-- March, before I changed it?".
--
-- This migration adds the missing pair:
--
--   · **tax_rules** — the configuration: what class/rate applies to which scope
--     (business, category, product) between which dates. Rules are historical by
--     construction: a change closes the old window and opens a new one, so a
--     sale from March is still governed by March's rule.
--   · **tax_postings** — the ledger: one row per class/rate per transaction,
--     written in the same local transaction as the sale. Output for sales, input
--     for eligible purchases, and the same rows with a negative sign for
--     refunds.
--
-- Plus the snapshot columns on `sale_items`, so a receipt line stores the tax it
-- was actually charged rather than whatever the rule says today.
--
-- Everything is additive. An existing shop has no rules (the client falls back to
-- standard 18% inclusive) and no postings (its old sales simply are not itemised
-- for tax, which is honest: they were never calculated).

-- ============================================================================
--  1 · what the rate was, for what, and when
-- ============================================================================

create table if not exists tax_rules (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references businesses (id) on delete cascade,
  name            text not null,
  -- Where the rule applies. `scope_id` is null for a business-wide default,
  -- a category id for a category rule, a product id for a product exception.
  scope           text not null check (scope in ('business', 'category', 'product')),
  scope_id        uuid,
  -- standard = charge it, zero_rated = 0% but still a taxable supply (it belongs
  -- in the return), exempt = outside the scope of VAT (it does not).
  tax_class       text not null check (tax_class in ('standard', 'zero_rated', 'exempt')),
  rate            numeric(6, 3) not null default 0 check (rate >= 0 and rate <= 100),
  -- inclusive: the shelf price already contains the tax (the Ugandan retail
  -- norm). exclusive: tax is added on top at the till.
  basis           text not null check (basis in ('inclusive', 'exclusive')),
  effective_from  date not null,
  effective_to    date,
  is_active       boolean not null default true,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  sync_status     sync_status not null default 'pending',
  version         integer not null default 1,
  last_device_id  text,
  constraint tax_rules_window check (effective_to is null or effective_to >= effective_from),
  constraint tax_rules_scope_id check (
    (scope = 'business' and scope_id is null) or (scope <> 'business' and scope_id is not null)
  ),
  constraint tax_rules_nonstandard_zero check (tax_class = 'standard' or rate = 0)
);

comment on table tax_rules is
  'Configurable tax profiles. A rule is immutable history: changing a rate closes the '
  'old window (effective_to = day before) and inserts a new one. Resolved '
  'product -> category -> business, latest effective_from first.';

-- One open-ended rule per scope at a time. A closed window may repeat the scope.
create unique index if not exists tax_rules_one_open_per_scope
  on tax_rules (business_id, scope, coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where deleted_at is null and effective_to is null and is_active;

create index if not exists tax_rules_lookup_idx
  on tax_rules (business_id, scope, effective_from) where deleted_at is null;

alter table tax_rules enable row level security;

create policy tax_rules_tenant_read on tax_rules
  for select using (public.is_member(business_id));
create policy tax_rules_tenant_insert on tax_rules
  for insert with check (public.is_member(business_id));
create policy tax_rules_tenant_update on tax_rules
  for update using (public.is_member(business_id));

-- ============================================================================
--  2 · the tax ledger — one row per class/rate per transaction
-- ============================================================================

create table if not exists tax_postings (
  id              uuid primary key default gen_random_uuid(),
  business_id     uuid not null references businesses (id) on delete cascade,
  branch_id       uuid not null references branches (id) on delete cascade,
  posted_at       timestamptz not null,
  -- Local YYYY-MM, denormalised: a period report is an index range, not a scan.
  period          text not null,
  source_type     text not null check (source_type in ('sale', 'refund', 'purchase', 'expense', 'adjustment')),
  source_id       uuid not null,
  -- output = tax the shop collected (a liability). input = tax the shop paid on
  -- eligible purchases (recoverable against that liability).
  direction       text not null check (direction in ('output', 'input')),
  tax_class       text not null check (tax_class in ('standard', 'zero_rated', 'exempt')),
  rate            numeric(6, 3) not null default 0,
  basis           text not null check (basis in ('inclusive', 'exclusive')),
  net             bigint not null,
  tax             bigint not null,
  gross           bigint not null,
  rule_id         uuid references tax_rules (id) on delete set null,
  note            text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  sync_status     sync_status not null default 'pending',
  version         integer not null default 1,
  last_device_id  text,
  -- A refund is the same posting with a flipped sign; net + tax always equals
  -- what moved, on both directions.
  constraint tax_postings_math check (gross = net + tax)
);

comment on table tax_postings is
  'The tax ledger. Written in the same transaction as the sale/purchase it belongs to. '
  'Refunds write negative rows rather than a separate reversal document. Period reports '
  'sum this table by period and direction.';

create index if not exists tax_postings_period_idx
  on tax_postings (business_id, period) where deleted_at is null;
create index if not exists tax_postings_posted_idx
  on tax_postings (business_id, posted_at) where deleted_at is null;
create index if not exists tax_postings_source_idx
  on tax_postings (source_type, source_id);
create unique index if not exists tax_postings_unique_line
  on tax_postings (source_type, source_id, direction, tax_class, rate, basis)
  where deleted_at is null;

alter table tax_postings enable row level security;

create policy tax_postings_tenant_read on tax_postings
  for select using (public.is_member(business_id));
create policy tax_postings_tenant_insert on tax_postings
  for insert with check (public.is_member(business_id));
create policy tax_postings_tenant_update on tax_postings
  for update using (public.is_member(business_id));

-- ============================================================================
--  3 · what a receipt line was actually charged
-- ============================================================================

-- `line_total` stays the gross figure the customer pays, so the existing
-- `sale_items_total_math` constraint keeps holding. `net_amount` is the turnover
-- inside it; `tax_amount` is the tax.
alter table sale_items
  add column if not exists tax_class  text,
  add column if not exists tax_rate   numeric(6, 3),
  add column if not exists tax_basis  text,
  add column if not exists tax_amount bigint,
  add column if not exists net_amount bigint,
  add column if not exists tax_rule_id uuid references tax_rules (id) on delete set null;

alter table sale_items
  drop constraint if exists sale_items_tax_split_math;
alter table sale_items
  add constraint sale_items_tax_split_math check (
    tax_amount is null or net_amount is null or line_total = net_amount + tax_amount
  );

comment on column sale_items.tax_amount is
  'Tax actually charged on this line, snapshotted at sale time. Null on rows written '
  'before 0014 — those were never itemised and are reported as untaxed history, not '
  'back-filled with today''s rate.';
