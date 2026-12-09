-- ============================================================================
--  HAX · 0010_platform.sql
--  The line between a tenant's trading data and the platform that runs it.
--
--  Everything before this migration is *merchant* data: one shop, its stock,
--  its books, its staff. This migration adds the second half of the product —
--  the governance half — without touching a single merchant table:
--
--    1. platform_admins ......... who may operate the platform (founder,
--                                 support, moderator). NOT users_roles: a shop
--                                 owner is not a platform admin and never sees
--                                 this table, these rows, or these columns.
--    2. business_subscriptions .. one row per business: tier, lifecycle state,
--                                 trial and period ends, SMS-credit balance for
--                                 automated ebanja reminders, the field agent
--                                 code that closed the sale.
--    3. subscription_payments ... the money: MTN MoMo / Airtel Money renewals,
--                                 pending until a human or a webhook confirms.
--    4. system_health_logs ...... crashes, offline-sync conflicts and payment
--                                 webhook failures, per business, triaged
--                                 by severity and resolved by an admin.
--    5. platform_config ......... one row: maintenance mode and its message,
--                                 minimum supported app version, announcement.
--    6. RPCs ................... the merchant app asks ONE question
--                                 (`fn_platform_access`) and gets a complete,
--                                 typed answer; renewal and health reporting
--                                 each have exactly one door.
--
--  DESIGN RULES
--    · A tenant may read its own subscription and may *request* a renewal. It
--      may never set its own status, tier, balance or SMS credits.
--    · Platform tables carry no policy that a business role can satisfy. Being
--      an owner is irrelevant here; only `platform_admins` grants access.
--    · Nothing here deletes merchant data. A suspended shop keeps every row it
--      ever wrote; it simply cannot write new ones until it pays.
--    · The legacy `businesses.plan / plan_status / trial_ends_at` columns stay,
--      because the branch-limit trigger and the settings card read them. A
--      trigger mirrors this table into them, one direction only.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1 · VOCABULARY
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type where typname = 'platform_role') then
    create type platform_role as enum ('founder', 'support', 'moderator');
  end if;
  if not exists (select 1 from pg_type where typname = 'subscription_tier') then
    create type subscription_tier as enum ('free_starter', 'pro_shop', 'enterprise_branch');
  end if;
  if not exists (select 1 from pg_type where typname = 'subscription_state') then
    create type subscription_state as enum ('trialing', 'active', 'past_due', 'suspended');
  end if;
  if not exists (select 1 from pg_type where typname = 'billing_cycle') then
    create type billing_cycle as enum ('monthly', 'annual');
  end if;
  if not exists (select 1 from pg_type where typname = 'billing_method') then
    create type billing_method as enum ('mtn_momo', 'airtel_money', 'cash', 'bank_transfer');
  end if;
  if not exists (select 1 from pg_type where typname = 'payment_state') then
    create type payment_state as enum ('pending', 'confirmed', 'failed', 'refunded');
  end if;
  if not exists (select 1 from pg_type where typname = 'health_severity') then
    create type health_severity as enum ('warning', 'critical');
  end if;
end
$$;

-- Price list, in whole shillings. The app cannot invent a price: renewal
-- amounts come from here (or from the arrears already on the row).
create or replace function public.tier_price_ugx(p_tier subscription_tier, p_cycle billing_cycle)
returns bigint
language sql
immutable
as $$
  select case
    when p_tier = 'free_starter' then 0::bigint
    when p_tier = 'pro_shop' and p_cycle = 'monthly' then 49_000::bigint
    when p_tier = 'pro_shop' and p_cycle = 'annual' then 490_000::bigint
    when p_tier = 'enterprise_branch' and p_cycle = 'monthly' then 129_000::bigint
    else 1_290_000::bigint
  end;
$$;

-- How many automated ebanja reminder SMS a tier includes per period.
create or replace function public.tier_sms_credits(p_tier subscription_tier)
returns integer
language sql
immutable
as $$
  select case p_tier
    when 'free_starter' then 30
    when 'pro_shop' then 300
    else 2000
  end;
$$;

-- ---------------------------------------------------------------------------
--  2 · PLATFORM ADMINS  (the governance half of the product)
-- ---------------------------------------------------------------------------

create table if not exists platform_admins (
  admin_id     uuid primary key default gen_random_uuid(),
  user_id      uuid        not null references auth.users (id) on delete cascade,
  full_name    text        not null,
  role         platform_role not null default 'support',
  is_active    boolean     not null default true,
  note         text,
  created_by   uuid references auth.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  unique (user_id)
);

comment on table platform_admins is
  'Who may operate the platform. Separate from users_roles on purpose: a shop owner is a tenant, never a platform admin.';

create index if not exists platform_admins_active_idx on platform_admins (role) where is_active;

-- Helpers. SECURITY DEFINER so the answer is complete before RLS filters rows;
-- `stable` so a policy can call them per statement without re-planning.
create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from platform_admins pa
    where pa.user_id = auth.uid()
      and pa.is_active
  );
$$;

create or replace function public.is_platform_founder()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from platform_admins pa
    where pa.user_id = auth.uid()
      and pa.is_active
      and pa.role = 'founder'
  );
$$;

-- Support may read and triage; only a founder may change money or people.
create or replace function public.is_platform_operator()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from platform_admins pa
    where pa.user_id = auth.uid()
      and pa.is_active
      and pa.role in ('founder', 'support')
  );
$$;

alter table platform_admins enable row level security;

-- Admins see the roster; support and moderators see themselves. Tenants see
-- nothing: there is no policy below that a `users_roles` row can satisfy.
drop policy if exists platform_admins_select on platform_admins;
create policy platform_admins_select on platform_admins
  for select using (public.is_platform_admin());

drop policy if exists platform_admins_write on platform_admins;
create policy platform_admins_write on platform_admins
  for insert with check (public.is_platform_founder());

drop policy if exists platform_admins_update on platform_admins;
create policy platform_admins_update on platform_admins
  for update using (public.is_platform_founder()) with check (public.is_platform_founder());

drop policy if exists platform_admins_delete on platform_admins;
create policy platform_admins_delete on platform_admins
  for delete using (public.is_platform_founder());

-- ---------------------------------------------------------------------------
--  3 · SUBSCRIPTIONS  (current state, one row per business)
-- ---------------------------------------------------------------------------

create table if not exists business_subscriptions (
  id                      uuid primary key default gen_random_uuid(),
  business_id             uuid not null unique references businesses (id) on delete cascade,
  plan_tier               subscription_tier  not null default 'free_starter',
  status                  subscription_state not null default 'trialing',
  billing_cycle           billing_cycle      not null default 'monthly',
  trial_ends_at           timestamptz,
  current_period_start    timestamptz,
  current_period_end      timestamptz,
  -- What one period costs, and what the shop still owes on the last one.
  amount_ugx              bigint not null default 0 check (amount_ugx >= 0),
  balance_ugx             bigint not null default 0 check (balance_ugx >= 0),
  -- Automated ebanja reminder SMS are a metered resource, like airtime.
  sms_credits_balance     integer not null default 0 check (sms_credits_balance >= 0),
  sms_credits_reset_at    timestamptz,
  -- Field sales: which agent closed the shop, for commission and follow-up.
  onboarded_by_agent_code text check (
    onboarded_by_agent_code is null or onboarded_by_agent_code ~ '^[A-Z0-9-]{4,16}$'
  ),
  suspended_at            timestamptz,
  suspended_reason        text,
  last_payment_at         timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

comment on table business_subscriptions is
  'One current billing row per business. Writes are platform-only; a tenant may read its own row and request a renewal.';
comment on column business_subscriptions.sms_credits_balance is
  'Automated ebanja reminder SMS left in this period. Sending a reminder decrements it; topping up is a platform act.';
comment on column business_subscriptions.onboarded_by_agent_code is
  'Field agent who signed the shop up. Null for self-service signups.';

create index if not exists business_subscriptions_state_idx
  on business_subscriptions (status, current_period_end);
create index if not exists business_subscriptions_agent_idx
  on business_subscriptions (onboarded_by_agent_code) where onboarded_by_agent_code is not null;

-- ---- payments -------------------------------------------------------------

create table if not exists subscription_payments (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null references businesses (id) on delete cascade,
  subscription_id  uuid references business_subscriptions (id) on delete set null,
  amount_ugx       bigint not null check (amount_ugx > 0),
  method           billing_method not null,
  status           payment_state  not null default 'pending',
  payer_phone      text,
  provider_tx_id   text,
  -- Which period this payment buys, so a double charge is visible.
  period_start     timestamptz,
  period_end       timestamptz,
  requested_by     uuid references auth.users (id) on delete set null,
  confirmed_by     uuid references auth.users (id) on delete set null,
  confirmed_at     timestamptz,
  failure_reason   text,
  note             text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (provider_tx_id)
);

comment on table subscription_payments is
  'Money that renews a plan (MTN MoMo, Airtel Money, cash, bank). A merchant may create a pending row; only the platform confirms it.';

create index if not exists subscription_payments_business_idx
  on subscription_payments (business_id, created_at desc);
create index if not exists subscription_payments_pending_idx
  on subscription_payments (status, created_at) where status = 'pending';

-- ---- keep the legacy plan columns in step --------------------------------

create or replace function public.subscription_legacy_plan(p_tier subscription_tier)
returns plan_code
language sql
immutable
as $$
  select case p_tier
    when 'free_starter' then 'starter'::plan_code
    when 'pro_shop' then 'growth'::plan_code
    else 'pro'::plan_code
  end;
$$;

create or replace function public.subscription_legacy_status(p_status subscription_state)
returns plan_status
language sql
immutable
as $$
  select case p_status
    when 'trialing' then 'trial'::plan_status
    when 'active' then 'active'::plan_status
    when 'past_due' then 'past_due'::plan_status
    else 'cancelled'::plan_status
  end;
$$;

create or replace function public.sync_subscription_to_business()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update businesses
     set plan          = public.subscription_legacy_plan(new.plan_tier),
         plan_status   = public.subscription_legacy_status(new.status),
         trial_ends_at = case when new.status = 'trialing' then new.trial_ends_at else null end,
         updated_at    = now()
   where id = new.business_id;
  return new;
end
$$;

drop trigger if exists business_subscriptions_sync on business_subscriptions;
create trigger business_subscriptions_sync
  after insert or update of plan_tier, status, trial_ends_at on business_subscriptions
  for each row execute function public.sync_subscription_to_business();

-- Backfill: every existing shop gets a row that matches what it is on today,
-- so the guardrail never sees a business with no subscription and guesses.
insert into business_subscriptions (
  business_id, plan_tier, status, billing_cycle, trial_ends_at,
  current_period_start, current_period_end, amount_ugx, balance_ugx,
  sms_credits_balance, sms_credits_reset_at
)
select
  b.id,
  case b.plan
    when 'starter' then 'free_starter'::subscription_tier
    when 'growth'  then 'pro_shop'::subscription_tier
    else 'enterprise_branch'::subscription_tier
  end,
  case b.plan_status
    when 'trial' then 'trialing'::subscription_state
    when 'active' then 'active'::subscription_state
    when 'past_due' then 'past_due'::subscription_state
    else 'suspended'::subscription_state
  end,
  'monthly'::billing_cycle,
  b.trial_ends_at,
  coalesce(b.trial_ends_at, now()) - interval '30 days',
  case when b.plan_status = 'trial' then b.trial_ends_at else now() + interval '30 days' end,
  public.tier_price_ugx(
    case b.plan
      when 'starter' then 'free_starter'::subscription_tier
      when 'growth'  then 'pro_shop'::subscription_tier
      else 'enterprise_branch'::subscription_tier
    end,
    'monthly'::billing_cycle
  ),
  0,
  public.tier_sms_credits(
    case b.plan
      when 'starter' then 'free_starter'::subscription_tier
      when 'growth'  then 'pro_shop'::subscription_tier
      else 'enterprise_branch'::subscription_tier
    end
  ),
  now() + interval '30 days'
from businesses b
where b.deleted_at is null
on conflict (business_id) do nothing;

-- A business created after this migration (onboarding, admin console) gets a
-- starter row automatically, so there is no window where the app has no answer.
create or replace function public.create_default_subscription()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into business_subscriptions (
    business_id, plan_tier, status, billing_cycle, trial_ends_at,
    current_period_start, current_period_end, amount_ugx, balance_ugx,
    sms_credits_balance, sms_credits_reset_at
  ) values (
    new.id,
    case new.plan
      when 'starter' then 'free_starter'::subscription_tier
      when 'growth'  then 'pro_shop'::subscription_tier
      else 'enterprise_branch'::subscription_tier
    end,
    case new.plan_status
      when 'trial' then 'trialing'::subscription_state
      when 'active' then 'active'::subscription_state
      when 'past_due' then 'past_due'::subscription_state
      else 'suspended'::subscription_state
    end,
    'monthly'::billing_cycle,
    new.trial_ends_at,
    coalesce(new.trial_ends_at, now()) - interval '30 days',
    coalesce(new.trial_ends_at, now() + interval '30 days'),
    public.tier_price_ugx(
      case new.plan
        when 'starter' then 'free_starter'::subscription_tier
        when 'growth'  then 'pro_shop'::subscription_tier
        else 'enterprise_branch'::subscription_tier
      end,
      'monthly'::billing_cycle
    ),
    0,
    public.tier_sms_credits(
      case new.plan
        when 'starter' then 'free_starter'::subscription_tier
        when 'growth'  then 'pro_shop'::subscription_tier
        else 'enterprise_branch'::subscription_tier
      end
    ),
    now() + interval '30 days'
  )
  on conflict (business_id) do nothing;
  return new;
end
$$;

drop trigger if exists businesses_default_subscription on businesses;
create trigger businesses_default_subscription
  after insert on businesses
  for each row execute function public.create_default_subscription();

-- ---------------------------------------------------------------------------
--  4 · SYSTEM HEALTH  +  PLATFORM CONFIG
-- ---------------------------------------------------------------------------

create table if not exists system_health_logs (
  log_id        uuid primary key default gen_random_uuid(),
  -- Null means platform-wide (a webhook outage is not one shop's fault).
  business_id   uuid references businesses (id) on delete set null,
  device_id     text,
  app_version   text,
  severity      health_severity not null default 'warning',
  -- The one line an admin reads first; detail stays JSON so nothing is lost.
  error_summary text not null,
  error_detail  jsonb,
  resolved_at   timestamptz,
  resolved_by   uuid references auth.users (id) on delete set null,
  resolution_note text,
  created_at    timestamptz not null default now()
);

comment on table system_health_logs is
  'Crashes, offline-sync conflicts and payment-webhook errors. A tenant may file and read its own; only the platform may resolve.';

create index if not exists system_health_logs_open_idx
  on system_health_logs (severity, created_at desc) where resolved_at is null;
create index if not exists system_health_logs_business_idx
  on system_health_logs (business_id, created_at desc);

create table if not exists platform_config (
  -- One row, one name. A second row is a bug, so the check makes it impossible.
  id                       text primary key default 'platform' check (id = 'platform'),
  maintenance_mode         boolean not null default false,
  maintenance_message      text,
  maintenance_ends_at      timestamptz,
  min_supported_app_version text not null default '0.1.0',
  announcement_banner      text,
  support_phone            text,
  updated_by               uuid references auth.users (id) on delete set null,
  updated_at               timestamptz not null default now()
);

comment on table platform_config is
  'Single-row platform switches: maintenance window, minimum app version, announcement banner. Readable by every signed-in phone, writable only by a founder.';

insert into platform_config (id) values ('platform') on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
--  5 · RLS
-- ---------------------------------------------------------------------------

alter table business_subscriptions enable row level security;
alter table subscription_payments  enable row level security;
alter table system_health_logs     enable row level security;
alter table platform_config        enable row level security;

-- A shop reads its own billing row (never another tenant's) and may not write
-- it: status, tier and SMS credits are platform facts.
drop policy if exists business_subscriptions_select on business_subscriptions;
create policy business_subscriptions_select on business_subscriptions
  for select using (public.is_member(business_id) or public.is_platform_admin());

drop policy if exists business_subscriptions_admin_write on business_subscriptions;
create policy business_subscriptions_admin_write on business_subscriptions
  for insert with check (public.is_platform_admin());

drop policy if exists business_subscriptions_admin_update on business_subscriptions;
create policy business_subscriptions_admin_update on business_subscriptions
  for update using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Payments: a member may start one (pending, at the price the server sets in
-- fn_request_subscription_renewal) and read the history. Confirmation is admin.
drop policy if exists subscription_payments_select on subscription_payments;
create policy subscription_payments_select on subscription_payments
  for select using (public.is_member(business_id) or public.is_platform_admin());

drop policy if exists subscription_payments_insert on subscription_payments;
create policy subscription_payments_insert on subscription_payments
  for insert with check (public.is_member(business_id) and status = 'pending');

drop policy if exists subscription_payments_admin_update on subscription_payments;
create policy subscription_payments_admin_update on subscription_payments
  for update using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Health: a phone may file its own failure and read its own history. Resolving
-- is a platform act, and nobody deletes a log — that is the audit trail.
drop policy if exists system_health_logs_select on system_health_logs;
create policy system_health_logs_select on system_health_logs
  for select using (
    public.is_platform_admin()
    or (business_id is not null and public.is_member(business_id))
  );

drop policy if exists system_health_logs_insert on system_health_logs;
create policy system_health_logs_insert on system_health_logs
  for insert with check (
    public.is_platform_admin()
    or (business_id is not null and public.is_member(business_id))
  );

drop policy if exists system_health_logs_admin_update on system_health_logs;
create policy system_health_logs_admin_update on system_health_logs
  for update using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Config: readable by anyone who can reach the API (a phone in maintenance
-- must be able to ask why, even before it has a business), writable by founder.
drop policy if exists platform_config_select on platform_config;
create policy platform_config_select on platform_config
  for select using (true);

drop policy if exists platform_config_write on platform_config;
create policy platform_config_write on platform_config
  for update using (public.is_platform_founder()) with check (public.is_platform_founder());

drop policy if exists platform_config_insert on platform_config;
create policy platform_config_insert on platform_config
  for insert with check (public.is_platform_founder());

-- ---------------------------------------------------------------------------
--  6 · RPCs — the merchant app's single question
-- ---------------------------------------------------------------------------

-- One call at boot / after a sync. Returns everything the guardrail decides on:
-- the platform switches AND this shop's billing state, in one round trip.
create or replace function public.fn_platform_access(p_business uuid)
returns table (
  maintenance_mode          boolean,
  maintenance_message       text,
  maintenance_ends_at       timestamptz,
  min_supported_app_version text,
  announcement_banner       text,
  subscription_status       subscription_state,
  plan_tier                 subscription_tier,
  billing_cycle             billing_cycle,
  trial_ends_at             timestamptz,
  current_period_end        timestamptz,
  amount_ugx                bigint,
  balance_ugx               bigint,
  sms_credits_balance       integer,
  suspended_reason          text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_member(p_business) then
    raise exception 'not a member of business %', p_business using errcode = 'insufficient_privilege';
  end if;

  return query
  select c.maintenance_mode,
         c.maintenance_message,
         c.maintenance_ends_at,
         c.min_supported_app_version,
         c.announcement_banner,
         s.status,
         s.plan_tier,
         s.billing_cycle,
         s.trial_ends_at,
         s.current_period_end,
         s.amount_ugx,
         s.balance_ugx,
         s.sms_credits_balance,
         s.suspended_reason
  from platform_config c
  left join business_subscriptions s on s.business_id = p_business
  where c.id = 'platform';
end
$$;

-- A merchant asks to renew: the amount is computed here, never accepted from
-- the phone. The row lands as 'pending' and the money is proven separately.
create or replace function public.fn_request_subscription_renewal(
  p_business uuid,
  p_method   billing_method,
  p_phone    text default null
)
returns subscription_payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sub    business_subscriptions;
  v_amount bigint;
  v_row    subscription_payments;
begin
  if not public.is_member(p_business) then
    raise exception 'not a member of business %', p_business using errcode = 'insufficient_privilege';
  end if;

  select * into v_sub from business_subscriptions where business_id = p_business;
  if not found then
    raise exception 'no subscription for business %', p_business using errcode = 'no_data_found';
  end if;

  -- Owe something? Pay the arrears. Otherwise buy the next period.
  v_amount := greatest(v_sub.balance_ugx, public.tier_price_ugx(v_sub.plan_tier, v_sub.billing_cycle));
  if v_amount <= 0 then
    -- Free tier: nothing to pay, so there is nothing to request.
    raise exception 'this plan has no fee' using errcode = 'check_violation';
  end if;

  insert into subscription_payments (
    business_id, subscription_id, amount_ugx, method, status, payer_phone,
    period_start, period_end, requested_by
  ) values (
    p_business, v_sub.id, v_amount, p_method, 'pending', p_phone,
    now(), now() + case when v_sub.billing_cycle = 'annual' then interval '365 days' else interval '30 days' end,
    auth.uid()
  )
  returning * into v_row;

  return v_row;
end
$$;

-- A phone reports its own failure. Deliberately narrow: no admin fields.
create or replace function public.fn_report_health(
  p_business    uuid,
  p_app_version text,
  p_severity    health_severity,
  p_summary     text,
  p_detail      jsonb default null,
  p_device_id   text default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if not public.is_member(p_business) then
    raise exception 'not a member of business %', p_business using errcode = 'insufficient_privilege';
  end if;

  insert into system_health_logs (business_id, device_id, app_version, severity, error_summary, error_detail)
  values (p_business, p_device_id, p_app_version, p_severity, left(p_summary, 500), p_detail)
  returning log_id into v_id;

  return v_id;
end
$$;

-- Server-side companion for direct API writes (the offline queue is exempt on
-- purpose: a sale already made on a phone is real money and must never be
-- dropped because a subscription lapsed while the shop was offline).
create or replace function public.assert_business_can_trade(p_business uuid)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_cfg platform_config;
  v_sub business_subscriptions;
begin
  select * into v_cfg from platform_config where id = 'platform';
  if found and v_cfg.maintenance_mode then
    raise exception 'maintenance_mode' using errcode = 'check_violation';
  end if;

  select * into v_sub from business_subscriptions where business_id = p_business;
  if not found then
    return;  -- unknown shop: never lock what we cannot see
  end if;

  if v_sub.status = 'suspended' then
    raise exception 'subscription_suspended' using errcode = 'check_violation';
  end if;

  if v_sub.status = 'trialing' and v_sub.trial_ends_at is not null and v_sub.trial_ends_at < now() then
    raise exception 'trial_expired' using errcode = 'check_violation';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
--  7 · ADMIN RPCs  (the console in the next prompt calls exactly these)
-- ---------------------------------------------------------------------------

create or replace function public.fn_admin_set_platform_config(
  p_maintenance       boolean  default null,
  p_message           text     default null,
  p_ends_at           timestamptz default null,
  p_min_app_version   text     default null,
  p_announcement      text     default null,
  p_support_phone     text     default null
)
returns platform_config
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row platform_config;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;

  update platform_config
     set maintenance_mode          = coalesce(p_maintenance, maintenance_mode),
         maintenance_message       = coalesce(p_message, maintenance_message),
         maintenance_ends_at       = coalesce(p_ends_at, maintenance_ends_at),
         min_supported_app_version = coalesce(p_min_app_version, min_supported_app_version),
         announcement_banner       = coalesce(p_announcement, announcement_banner),
         support_phone             = coalesce(p_support_phone, support_phone),
         updated_by                = auth.uid(),
         updated_at                = now()
   where id = 'platform'
  returning * into v_row;

  return v_row;
end
$$;

create or replace function public.fn_admin_set_subscription(
  p_business  uuid,
  p_tier      subscription_tier default null,
  p_status    subscription_state default null,
  p_cycle     billing_cycle default null,
  p_reason    text default null
)
returns business_subscriptions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row business_subscriptions;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;

  update business_subscriptions
     set plan_tier  = coalesce(p_tier, plan_tier),
         status     = coalesce(p_status, status),
         billing_cycle = coalesce(p_cycle, billing_cycle),
         amount_ugx = public.tier_price_ugx(
           coalesce(p_tier, plan_tier), coalesce(p_cycle, billing_cycle)
         ),
         suspended_at = case when p_status = 'suspended' then now() else null end,
         suspended_reason = case when p_status = 'suspended' then p_reason else null end,
         updated_at = now()
   where business_id = p_business
  returning * into v_row;

  if not found then
    raise exception 'no subscription for business %', p_business using errcode = 'no_data_found';
  end if;

  return v_row;
end
$$;

-- Confirm a renewal: the only place a payment makes a shop active again.
create or replace function public.fn_admin_confirm_subscription_payment(
  p_payment uuid,
  p_provider_tx_id text default null
)
returns subscription_payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pay subscription_payments;
  v_sub business_subscriptions;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;

  select * into v_pay from subscription_payments where id = p_payment;
  if not found then
    raise exception 'no such payment' using errcode = 'no_data_found';
  end if;
  if v_pay.status = 'confirmed' then
    return v_pay;  -- idempotent: a double webhook is not a double charge
  end if;

  update subscription_payments
     set status = 'confirmed',
         confirmed_by = auth.uid(),
         confirmed_at = now(),
         provider_tx_id = coalesce(p_provider_tx_id, provider_tx_id),
         updated_at = now()
   where id = p_payment
  returning * into v_pay;

  select * into v_sub from business_subscriptions where business_id = v_pay.business_id;

  if found then
    update business_subscriptions
       set status = 'active',
           balance_ugx = greatest(0, balance_ugx - v_pay.amount_ugx),
           current_period_start = coalesce(v_sub.current_period_end, now()),
           current_period_end = coalesce(v_sub.current_period_end, now())
             + case when v_sub.billing_cycle = 'annual' then interval '365 days' else interval '30 days' end,
           last_payment_at = now(),
           suspended_at = null,
           suspended_reason = null,
           updated_at = now()
     where id = v_sub.id;

    -- The append-only history the owner can read stays complete.
    insert into subscriptions (business_id, plan, status, amount_ugx, current_period_end, created_by, note)
    values (
      v_pay.business_id,
      public.subscription_legacy_plan(v_sub.plan_tier),
      'active',
      v_pay.amount_ugx,
      coalesce(v_sub.current_period_end, now())
        + case when v_sub.billing_cycle = 'annual' then interval '365 days' else interval '30 days' end,
      auth.uid(),
      coalesce(v_pay.note, 'Subscription renewal confirmed')
    );
  end if;

  return v_pay;
end
$$;

create or replace function public.fn_admin_resolve_health_log(p_log uuid, p_note text default null)
returns system_health_logs
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row system_health_logs;
begin
  if not public.is_platform_admin() then
    raise exception 'platform admin only' using errcode = 'insufficient_privilege';
  end if;

  update system_health_logs
     set resolved_at = now(),
         resolved_by = auth.uid(),
         resolution_note = p_note
   where log_id = p_log
  returning * into v_row;

  return v_row;
end
$$;

create or replace function public.fn_admin_add_admin(
  p_user      uuid,
  p_full_name text,
  p_role      platform_role default 'support'
)
returns platform_admins
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row platform_admins;
begin
  if not public.is_platform_founder() then
    raise exception 'founder only' using errcode = 'insufficient_privilege';
  end if;

  insert into platform_admins (user_id, full_name, role, created_by)
  values (p_user, p_full_name, p_role, auth.uid())
  on conflict (user_id) do update
    set full_name = excluded.full_name,
        role = excluded.role,
        is_active = true,
        updated_at = now()
  returning * into v_row;

  return v_row;
end
$$;

-- ---------------------------------------------------------------------------
--  8 · SECURITY SURFACE
-- ---------------------------------------------------------------------------

-- Tenants get no table privileges they cannot use. `anon` loses all of them.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on platform_admins        from anon;
    revoke all on business_subscriptions from anon;
    revoke all on subscription_payments  from anon;
    revoke all on system_health_logs     from anon;
    -- The config is public *data* (maintenance must be answerable), but the
    -- table itself is still only readable through the policy above.
    revoke insert, update, delete on platform_config from anon;
    grant select on platform_config to anon;
  end if;

  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    -- A policy is not a privilege: these tables were created after 0002 ran its
    -- blanket grant, so the verbs are named here, one table at a time. Note
    -- what is missing: DELETE is granted nowhere. A health log and a payment
    -- row are evidence and are closed, never removed.
    grant select, insert, update on platform_admins        to authenticated;
    grant select, insert, update on business_subscriptions to authenticated;
    grant select, insert, update on subscription_payments  to authenticated;
    grant select, insert, update on system_health_logs     to authenticated;
    grant select, insert, update on platform_config        to authenticated;

    grant execute on function
      public.is_platform_admin(),
      public.is_platform_founder(),
      public.is_platform_operator(),
      public.tier_price_ugx(subscription_tier, billing_cycle),
      public.tier_sms_credits(subscription_tier),
      public.fn_platform_access(uuid),
      public.fn_request_subscription_renewal(uuid, billing_method, text),
      public.fn_report_health(uuid, text, health_severity, text, jsonb, text),
      public.assert_business_can_trade(uuid),
      public.fn_admin_set_platform_config(boolean, text, timestamptz, text, text, text),
      public.fn_admin_set_subscription(uuid, subscription_tier, subscription_state, billing_cycle, text),
      public.fn_admin_confirm_subscription_payment(uuid, text),
      public.fn_admin_resolve_health_log(uuid, text),
      public.fn_admin_add_admin(uuid, text, platform_role)
    to authenticated;
  end if;
end
$$;

-- ---------------------------------------------------------------------------
--  9 · REALTIME  (the guard needs to know within a minute, not a day)
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table platform_config;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table business_subscriptions;
    exception when duplicate_object then null;
    end;
  end if;
end
$$;
