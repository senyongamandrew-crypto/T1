-- ============================================================================
--  HAX · 0008_tenancy.sql
--  Self-service tenants: business categories, plans, and the guarantees that
--  make one Postgres hold many shops safely.
--
--  What changes here (and why):
--   1. `businesses.business_type` (7 generic shop types) becomes `category`
--      (the 7 categories the onboarding wizard offers). The old column is
--      backfilled and dropped so there is exactly one source of truth.
--   2. A business now carries its plan: starter / growth / pro, with a status
--      and a trial end. Limits are enforced by trigger, not by the UI.
--   3. `subscriptions` records plan changes over time (append-only billing
--      history, owner-visible).
--   4. `public.my_businesses()` is the only sanctioned way for a client to
--      list tenants — it returns what RLS already permits and nothing else.
--   5. Every insert path gains the tenant guard: a row's business_id must be a
--      business the caller is an active member of.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1 · VOCABULARY
-- ---------------------------------------------------------------------------

create type business_category as enum (
  'retail', 'pharmacy', 'hardware', 'boutique', 'wholesale', 'agro_inputs', 'food_beverage'
);

create type plan_code   as enum ('starter', 'growth', 'pro');
create type plan_status as enum ('trial', 'active', 'past_due', 'cancelled');

-- ---------------------------------------------------------------------------
--  2 · BUSINESSES: category + plan + branding
-- ---------------------------------------------------------------------------

alter table businesses
  add column category       business_category not null default 'retail',
  add column logo_url       text,
  add column plan           plan_code     not null default 'growth',
  add column plan_status    plan_status   not null default 'trial',
  add column trial_ends_at  timestamptz;

-- Backfill from the legacy enum so existing tenants keep their meaning.
update businesses set category = case business_type
  when 'pharmacy'        then 'pharmacy'::business_category
  when 'hardware'        then 'hardware'::business_category
  when 'wholesaler'      then 'wholesale'::business_category
  when 'restaurant'      then 'food_beverage'::business_category
  when 'social_commerce' then 'boutique'::business_category
  else 'retail'::business_category
end;

alter table businesses drop column business_type;
drop type business_type;

-- New tenants start on a 30-day growth trial; existing ones are grandfathered
-- as active so nobody is locked out by this migration.
update businesses set plan_status = 'active', trial_ends_at = null;
alter table businesses
  alter column plan_status set default 'trial',
  alter column trial_ends_at set default (now() + interval '30 days');

-- A logo can be a URL or an inline data URL; cap it so a phone's IndexedDB and
-- Postgres both stay small.
alter table businesses
  add constraint businesses_logo_url_len check (logo_url is null or length(logo_url) <= 262144);

comment on column businesses.logo_url is
  'Uploaded mark (data URL or CDN URL). Wins over logo_emoji everywhere in the UI so no tenant ever sees another tenant''s branding.';
comment on column businesses.trial_ends_at is
  'End of the growth trial. NULL once the shop is paying or on the free starter plan.';

-- ---------------------------------------------------------------------------
--  3 · PLAN LIMITS (enforced server-side)
-- ---------------------------------------------------------------------------

create or replace function public.plan_branch_limit(p_plan plan_code)
returns integer
language sql
immutable
as $$
  select case p_plan
    when 'starter' then 1
    when 'growth'  then 5
    else null            -- pro is unlimited
  end;
$$;

create or replace function public.enforce_branch_limit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit integer;
  v_used  integer;
begin
  select public.plan_branch_limit(b.plan) into v_limit
  from businesses b
  where b.id = new.business_id;

  if v_limit is null then
    return new;
  end if;

  select count(*) into v_used
  from branches
  where business_id = new.business_id
    and deleted_at is null
    and id <> new.id;

  if v_used >= v_limit then
    raise exception 'plan_limit: % allows % branch(es)', new.business_id, v_limit
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

drop trigger if exists branches_plan_limit on branches;
create trigger branches_plan_limit
  before insert on branches
  for each row execute function public.enforce_branch_limit();

-- ---------------------------------------------------------------------------
--  4 · SUBSCRIPTIONS (append-only history)
-- ---------------------------------------------------------------------------

create table subscriptions (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid        not null references businesses (id) on delete cascade,
  plan               plan_code   not null,
  status             plan_status not null,
  amount_ugx         bigint      not null default 0 check (amount_ugx >= 0),
  starts_at          timestamptz not null default now(),
  current_period_end timestamptz,
  cancelled_at       timestamptz,
  -- Who moved the shop onto this plan (null = self-service checkout).
  created_by         uuid references auth.users (id) on delete set null,
  note               text,
  created_at         timestamptz not null default now()
);

create index subscriptions_business_idx on subscriptions (business_id, starts_at desc);

-- The plan on `businesses` always mirrors the newest subscription row.
create or replace function public.sync_business_plan()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not exists (
    select 1 from subscriptions
    where business_id = new.business_id
      and starts_at > new.starts_at
  ) then
    update businesses
       set plan = new.plan,
           plan_status = new.status,
           trial_ends_at = case when new.status = 'trial' then new.current_period_end else null end,
           updated_at = now()
     where id = new.business_id;
  end if;
  return new;
end;
$$;

drop trigger if exists subscriptions_sync_plan on subscriptions;
create trigger subscriptions_sync_plan
  after insert on subscriptions
  for each row execute function public.sync_business_plan();

-- Billing rows are history: never update, never delete.
create or replace function public.reject_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists subscriptions_immutable on subscriptions;
create trigger subscriptions_immutable
  before update or delete on subscriptions
  for each row execute function public.reject_mutation();

alter table subscriptions enable row level security;

-- Members may see their shop's plan history; only the owner may change it.
create policy subscriptions_select on subscriptions
  for select using (public.is_member(business_id));

create policy subscriptions_insert on subscriptions
  for insert with check (public.is_owner(business_id));

-- ---------------------------------------------------------------------------
--  5 · TENANT DISCOVERY
-- ---------------------------------------------------------------------------

-- The business switcher asks one question: "which shops am I allowed in?".
-- security definer so the answer is complete even before RLS filters rows.
create or replace function public.my_businesses()
returns table (
  id            uuid,
  name          text,
  category      business_category,
  district      text,
  logo_emoji    text,
  logo_url      text,
  phone         text,
  plan          plan_code,
  plan_status   plan_status,
  trial_ends_at timestamptz,
  role          user_role
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select b.id, b.name, b.category, b.district, b.logo_emoji, b.logo_url, b.phone,
         b.plan, b.plan_status, b.trial_ends_at, ur.role
  from businesses b
  join users_roles ur
    on ur.business_id = b.id
   and ur.user_id = auth.uid()
   and ur.is_active
   and ur.deleted_at is null
  where b.deleted_at is null
  order by b.name;
$$;

-- ---------------------------------------------------------------------------
--  6 · ONBOARDING: one transaction, one shop
-- ---------------------------------------------------------------------------

-- Creating a business is the only operation that spans tenant boundaries:
-- the caller is not a member yet. It is therefore a definer function with a
-- fixed shape — name, category, district, owner — and nothing else.
create or replace function public.create_business(
  p_name        text,
  p_category    business_category,
  p_district    text,
  p_owner_name  text,
  p_phone       text,
  p_tin         text default null,
  p_logo_emoji  text default '🏪',
  p_logo_url    text default null,
  p_branch_name text default 'Main shop',
  p_locale      text default 'en',
  p_collection  jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business uuid;
  v_branch   uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = 'insufficient_privilege';
  end if;

  if length(trim(p_name)) < 2 then
    raise exception 'business name too short' using errcode = 'check_violation';
  end if;

  insert into businesses (
    name, category, district, phone, tin, logo_emoji, logo_url,
    owner_user_id, plan, plan_status, trial_ends_at, settings
  ) values (
    trim(p_name), p_category, coalesce(nullif(trim(p_district), ''), 'Kampala'),
    nullif(trim(p_phone), ''), nullif(trim(p_tin), ''), coalesce(p_logo_emoji, '🏪'), p_logo_url,
    auth.uid(), 'growth', 'trial', now() + interval '30 days',
    jsonb_build_object(
      'locale', coalesce(p_locale, 'en'),
      'collection', p_collection,
      'onboarding_complete', true
    )
  )
  returning id into v_business;

  insert into branches (business_id, name, code, district, is_default, opens_at, closes_at)
  values (
    v_business,
    coalesce(nullif(trim(p_branch_name), ''), 'Main shop'),
    upper(left(regexp_replace(coalesce(nullif(trim(p_branch_name), ''), 'MAIN'), '[^A-Za-z0-9]', '', 'g'), 3)),
    coalesce(nullif(trim(p_district), ''), 'Kampala'),
    true, '07:30', '20:00'
  )
  returning id into v_branch;

  insert into users_roles (business_id, branch_id, user_id, full_name, phone, role, is_active)
  values (v_business, null, auth.uid(), coalesce(nullif(trim(p_owner_name), ''), 'Owner'),
          coalesce(nullif(trim(p_phone), ''), ''), 'owner', true);

  insert into subscriptions (business_id, plan, status, amount_ugx, current_period_end, created_by, note)
  values (v_business, 'growth', 'trial', 0, now() + interval '30 days', auth.uid(), 'Self-service signup');

  return v_business;
end;
$$;

revoke all on function public.create_business(
  text, business_category, text, text, text, text, text, text, text, text, jsonb
) from public;
grant execute on function public.create_business(
  text, business_category, text, text, text, text, text, text, text, text, jsonb
) to authenticated;

-- ---------------------------------------------------------------------------
--  7 · TENANT GUARD ON EVERY INSERT
-- ---------------------------------------------------------------------------

-- Defence in depth: even if a policy is dropped by mistake, a row can only be
-- written with a business_id the caller belongs to.
create or replace function public.guard_business_id()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.business_id is null then
    raise exception 'business_id is required on %', tg_table_name using errcode = 'not_null_violation';
  end if;

  if not public.is_member(new.business_id) then
    raise exception 'not a member of business %', new.business_id using errcode = 'insufficient_privilege';
  end if;

  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'branches', 'users_roles', 'categories', 'suppliers', 'products',
    'stock_movements', 'sales', 'sale_items', 'payments', 'customers',
    'customers_credit_ledger', 'expenses', 'escrow_transactions',
    'momo_parsed_messages', 'audit_logs', 'devices'
  ] loop
    -- sale_items / payments may inherit business_id; only guard tables that
    -- actually carry the column.
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = t and column_name = 'business_id'
    ) then
      execute format('drop trigger if exists %I on %I', t || '_tenant_guard', t);
      execute format(
        'create trigger %I before insert on %I for each row execute function public.guard_business_id()',
        t || '_tenant_guard', t
      );
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
--  8 · INVOICE / RECEIPT NUMBERS PER BUSINESS
-- ---------------------------------------------------------------------------

-- Receipt numbers are per-tenant, so two shops can both have receipt #0001.
create or replace function public.assign_receipt_no()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next integer;
begin
  if new.receipt_no is not null and new.receipt_no <> '' then
    return new;
  end if;

  select coalesce(max(nullif(regexp_replace(receipt_no, '\D', '', 'g'), '')::integer), 0) + 1
    into v_next
  from sales
  where business_id = new.business_id;

  new.receipt_no := lpad(v_next::text, 4, '0');
  return new;
end;
$$;

drop trigger if exists sales_receipt_no on sales;
create trigger sales_receipt_no
  before insert on sales
  for each row execute function public.assign_receipt_no();

-- ---------------------------------------------------------------------------
--  9 · INDEXES FOR THE SWITCHER AND SCOPED SCREENS
-- ---------------------------------------------------------------------------

create index if not exists businesses_category_idx on businesses (category) where deleted_at is null;
create index if not exists businesses_plan_idx      on businesses (plan, plan_status) where deleted_at is null;
create index if not exists users_roles_user_idx     on users_roles (user_id, business_id) where deleted_at is null;
create index if not exists branches_business_idx    on branches (business_id) where deleted_at is null;
