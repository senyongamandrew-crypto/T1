-- 0012 · categories beyond the first seven, and the two shapes they needed
--
-- The client grew a category registry (lib/categories/registry.ts): four new
-- shapes — salon, workshop, mobile-money agent, and a hybrid that picks its own
-- modules — plus nine feature modules that decide what the counter shows.
--
-- Modules themselves are *not* a table. They live in `businesses.settings →
-- addons` because they are a display decision, not an entity: a shop that turns
-- off "grading" keeps every graded row it ever wrote. Two things do need real
-- tables, because they are records with money and promises attached:
--
--   · service_tickets — a job the shop is holding (a phone, a braid, a photo);
--   · float_shifts    — an agent's float, from the opening count to the cashing up.
--
-- Everything here is additive. An existing row keeps its category, and a shop
-- that never uses the new shapes simply has two empty tables.

/* ------------------------------------------------------------- 1 · categories */

alter type business_category add value if not exists 'salon';
alter type business_category add value if not exists 'workshop';
alter type business_category add value if not exists 'momo_agent';
alter type business_category add value if not exists 'hybrid';

/* --------------------------------------------------------- 2 · service tickets */

create table if not exists service_tickets (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references businesses (id) on delete cascade,
  branch_id           uuid not null references branches (id) on delete cascade,
  -- Shop-facing reference (T-0001), unique per branch so two counters can never
  -- hand out the same number.
  ticket_no           text not null,
  customer_name       text not null check (char_length(trim(customer_name)) >= 2),
  customer_phone      text,
  service_name        text not null check (char_length(trim(service_name)) >= 2),
  description         text,
  -- What was handed over. Null for pure work; a repair without it is unclaimable.
  item_description    text,
  assigned_to         text,
  stage               text not null default 'queued'
                      check (stage in ('queued', 'in_progress', 'waiting_parts', 'ready', 'collected', 'cancelled')),
  estimated_total     bigint not null default 0 check (estimated_total >= 0),
  -- Recorded, never taken: the till is the only place money moves, so this field
  -- has to agree with a payment row rather than replace it.
  deposit_paid        bigint not null default 0
                      check (deposit_paid >= 0 and deposit_paid <= estimated_total),

  due_at              timestamptz,
  opened_at           timestamptz not null default now(),
  closed_at           timestamptz,
  opened_by           uuid not null references users_roles (id),
  opened_by_name      text not null,
  note                text,
  -- A ticket that is finished has a closing time, and one that is not has none.
  constraint closed_means_stamped check ((stage in ('collected', 'cancelled')) = (closed_at is not null)),
  constraint ticket_no_per_branch unique (branch_id, ticket_no),
  -- Sync block, identical to every other mirrored table (see 0008_tenancy.sql).
  sync_status         sync_status not null default 'pending',
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  last_device_id      uuid
);

comment on table service_tickets is
  'A job the shop is holding: a braid, a repair, a photo. Stages advance; cancelled is a stage, not a delete.';

create index if not exists service_tickets_branch_opened_idx on service_tickets (branch_id, opened_at desc);
create index if not exists service_tickets_business_stage_idx
  on service_tickets (business_id, stage) where deleted_at is null;

alter table service_tickets enable row level security;

-- Same tenancy rule as the rest of the shop tables: a row is visible only inside
-- the tenant it belongs to, folded through `public.is_member`. Role-level
-- narrowing (a cashier cannot rewrite a manager's ticket) is done in the client
-- guard and in `fn_whoami_*` RPCs, exactly as it is for sales.
create policy service_tickets_tenant_read on service_tickets
  for select using (public.is_member(business_id));

create policy service_tickets_tenant_write on service_tickets
  for insert with check (public.is_member(business_id));

create policy service_tickets_tenant_update on service_tickets
  for update using (public.is_member(business_id));

/* ------------------------------------------------------------ 3 · float shifts */

create table if not exists float_shifts (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references businesses (id) on delete cascade,
  branch_id           uuid not null references branches (id) on delete cascade,
  status              text not null default 'open' check (status in ('open', 'closed')),
  opening_float       bigint not null default 0 check (opening_float >= 0),
  commissions         bigint not null default 0 check (commissions >= 0),
  withdrawals         bigint not null default 0 check (withdrawals >= 0),
  -- Null until the hand-over count happens; then the variance is recorded, not
  -- smoothed: closing_count − (opening_float + commissions − withdrawals).
  closing_count       bigint check (closing_count >= 0),
  variance            bigint,
  opened_by           uuid not null references users_roles (id),
  opened_by_name      text not null,
  opened_at           timestamptz not null default now(),
  closed_by           uuid references users_roles (id),
  closed_by_name      text,
  closed_at           timestamptz,
  note                text,
  constraint float_closed_means_counted check (
    (status = 'closed') = (closing_count is not null and closed_at is not null and variance is not null)
  ),
  sync_status         sync_status not null default 'pending',
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  last_device_id      uuid
);

comment on table float_shifts is
  'An agent''s float: opening count, commissions, cash pushed out, and the counted hand-over with its variance.';

create index if not exists float_shifts_branch_opened_idx on float_shifts (branch_id, opened_at desc);

-- One open shift per branch. A partial unique index is the only way to say
-- "at most one" in Postgres without a trigger.
create unique index if not exists float_shifts_one_open_per_branch
  on float_shifts (branch_id) where status = 'open' and deleted_at is null;

alter table float_shifts enable row level security;

create policy float_shifts_tenant_read on float_shifts
  for select using (public.is_member(business_id));

create policy float_shifts_tenant_write on float_shifts
  for insert with check (public.is_member(business_id));

create policy float_shifts_tenant_update on float_shifts
  for update using (public.is_member(business_id));

/* ------------------------------------------------------- 4 · settings contract */

comment on column businesses.settings is
  'Category modules live here under "addons": a display decision, not an entity. '
  'Unknown ids are ignored by the client (lib/categories/modules.ts → sanitiseModules), '
  'so an older build opening a newer blob shows fewer panels rather than failing.';
