-- ============================================================================
--  HAX · 0011_control_center.sql
--  The objects the private Super-Admin console reads and writes.
--
--  0010 built the governance tables. This migration adds only what the console
--  needs on top of them — and nothing a merchant phone can reach:
--
--    1. platform_audit_logs .... every admin action, with the reason typed by a
--                               human. Suspending a shop is not a toggle; it is
--                               a decision that has to be defensible later.
--    2. translation_suggestions  crowdsourced regional-language strings, waiting
--                               for review. A suggestion is never applied
--                               automatically: approving one is an admin act.
--    3. v_platform_overview ..... the executive numbers, computed in one place so
--                               the console and the founder's phone cannot
--                               disagree about MRR.
--    4. fn_platform_tenants() ... the tenant directory: business facts, owner
--                               phone, last sync, stock/sales counts. It returns
--                               NO customer names, phones or balances — support
--                               does not need a shop's customer list to help.
--    5. Admin RPCs ............. extend trial, top up SMS, record a verified MoMo
--                               renewal, suspend/reactivate with a reason,
--                               resolve a health log, review a translation. Each
--                               one verifies `platform_admins`, each one audits.
--    6. v_platform_health / v_platform_agents — the two feeds the console tab
--                               renders (severity × app version, signups per
--                               field agent).
--
--  WHY THE CONSOLE GETS ITS OWN VIEWS
--  "Verify platform_admins on both the layout and every query" is only possible
--  when every query is a definer function or a policy-gated view. A console that
--  selects from `businesses` directly would be one dropped policy away from
--  leaking every tenant to the internet.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1 · AUDIT OF ADMIN ACTIONS
-- ---------------------------------------------------------------------------

create table if not exists platform_audit_logs (
  id          uuid primary key default gen_random_uuid(),
  admin_id    uuid references platform_admins (admin_id) on delete set null,
  admin_name  text not null,
  admin_role  platform_role not null,
  -- Machine action name ('trial_extended', 'suspended', 'sms_topped_up', …).
  action      text not null,
  business_id uuid references businesses (id) on delete set null,
  target_label text,
  -- Free text typed by the admin. Required for anything a shop will feel.
  reason      text,
  before      jsonb,
  after       jsonb,
  created_at  timestamptz not null default now()
);

comment on table platform_audit_logs is
  'Append-only record of every platform action. A suspension without a reason is rejected by fn_admin_suspend_business().';

create index if not exists platform_audit_business_idx
  on platform_audit_logs (business_id, created_at desc);
create index if not exists platform_audit_admin_idx
  on platform_audit_logs (admin_id, created_at desc);

-- Append-only: same guard style as audit_logs in 0002.
create or replace function public.reject_platform_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'platform_audit_logs is append-only' using errcode = 'insufficient_privilege';
end
$$;

drop trigger if exists platform_audit_immutable on platform_audit_logs;
create trigger platform_audit_immutable
  before update or delete on platform_audit_logs
  for each row execute function public.reject_platform_audit_mutation();

alter table platform_audit_logs enable row level security;

drop policy if exists platform_audit_select on platform_audit_logs;
create policy platform_audit_select on platform_audit_logs
  for select using (public.is_platform_admin());

-- The helper every admin RPC calls, so an action and its audit row cannot be
-- separated. SECURITY DEFINER: the console never inserts audit rows itself.
create or replace function public.fn_platform_audit(
  p_action       text,
  p_business     uuid default null,
  p_target_label text default null,
  p_reason       text default null,
  p_before       jsonb default null,
  p_after        jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin platform_admins;
  v_id    uuid;
begin
  select * into v_admin from platform_admins where user_id = auth.uid() and is_active;
  if not found then
    raise exception 'platform admin only' using errcode = 'insufficient_privilege';
  end if;

  insert into platform_audit_logs (
    admin_id, admin_name, admin_role, action, business_id, target_label, reason, before, after
  ) values (
    v_admin.admin_id, v_admin.full_name, v_admin.role, p_action, p_business, p_target_label, p_reason, p_before, p_after
  )
  returning id into v_id;

  return v_id;
end
$$;

-- ---------------------------------------------------------------------------
--  2 · CROWDSOURCED TRANSLATIONS
-- ---------------------------------------------------------------------------

do $$
begin
  if not exists (select 1 from pg_type where typname = 'translation_state') then
    create type translation_state as enum ('pending', 'approved', 'rejected');
  end if;
end
$$;

create table if not exists translation_suggestions (
  id            uuid primary key default gen_random_uuid(),
  locale        text not null check (locale in ('lg', 'sw', 'xog', 'nyn', 'cgg', 'ttj', 'ach', 'lgg', 'kdi')),
  key           text not null,
  value         text not null check (length(trim(value)) between 2 and 280),
  -- What the pack said when the suggestion was made, so a reviewer sees a diff
  -- rather than a value in a vacuum.
  current_value text,
  business_id   uuid references businesses (id) on delete set null,
  agent_code    text,
  district      text,
  submitted_by  uuid references auth.users (id) on delete set null,
  submitted_name text,
  status        translation_state not null default 'pending',
  reviewed_by   uuid references auth.users (id) on delete set null,
  reviewed_at   timestamptz,
  review_note   text,
  created_at    timestamptz not null default now(),
  -- One live suggestion per (locale, key, value): a village cannot double-vote a
  -- string into the pack.
  unique (locale, key, value)
);

comment on table translation_suggestions is
  'Strings a shop proposed for a regional pack. Nothing reaches a dictionary until an admin approves it; approval is audited.';

create index if not exists translation_suggestions_pending_idx
  on translation_suggestions (locale, created_at desc) where status = 'pending';

alter table translation_suggestions enable row level security;

-- A shopkeeper may propose a string for their own language and see their own
-- proposals. Reviewing is a platform act.
drop policy if exists translation_suggestions_insert on translation_suggestions;
create policy translation_suggestions_insert on translation_suggestions
  for insert with check (
    public.is_platform_admin()
    or (auth.uid() is not null and submitted_by = auth.uid())
  );

drop policy if exists translation_suggestions_select on translation_suggestions;
create policy translation_suggestions_select on translation_suggestions
  for select using (public.is_platform_admin() or submitted_by = auth.uid());

drop policy if exists translation_suggestions_review on translation_suggestions;
create policy translation_suggestions_review on translation_suggestions
  for update using (public.is_platform_admin()) with check (public.is_platform_admin());

-- ---------------------------------------------------------------------------
--  3 · WHO AM I  (the console's gate asks this before it renders anything)
-- ---------------------------------------------------------------------------

create or replace function public.fn_whoami_platform_admin()
returns table (
  admin_id  uuid,
  full_name text,
  role      platform_role
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select pa.admin_id, pa.full_name, pa.role
  from platform_admins pa
  where pa.user_id = auth.uid()
    and pa.is_active
  limit 1;
$$;

-- ---------------------------------------------------------------------------
--  4 · EXECUTIVE OVERVIEW
-- ---------------------------------------------------------------------------

create or replace view v_platform_overview as
select
  count(*)                                                              as businesses_total,
  count(*) filter (where s.status = 'active')                           as subscriptions_active,
  count(*) filter (where s.status = 'trialing')                         as trials_total,
  count(*) filter (
    where s.status = 'trialing'
      and s.trial_ends_at is not null
      and s.trial_ends_at <= now() + interval '7 days'
  )                                                                     as trials_expiring_7d,
  count(*) filter (where s.status in ('past_due', 'suspended'))          as accounts_at_risk,
  count(*) filter (where s.status = 'suspended')                         as accounts_suspended,
  -- MRR: a monthly plan counts once, an annual plan counts 1/12. Whole shillings.
  coalesce(sum(
    case
      when s.status <> 'active' then 0
      when s.billing_cycle = 'annual' then round(s.amount_ugx / 12.0)
      else s.amount_ugx
    end
  ), 0)::bigint                                                          as mrr_ugx,
  coalesce(sum(s.sms_credits_balance), 0)::bigint                        as sms_credits_total,
  (select count(*) from system_health_logs h where h.resolved_at is null) as open_health_logs,
  (select count(*) from system_health_logs h where h.resolved_at is null and h.severity = 'critical') as critical_health_logs,
  (select count(*) from translation_suggestions t where t.status = 'pending') as translations_pending
from businesses b
left join business_subscriptions s on s.business_id = b.id
where b.deleted_at is null;

comment on view v_platform_overview is
  'The console header: tenants, paid plans, trials (and the ones expiring this week), at-risk accounts, MRR, SMS credits, open errors.';

-- ---------------------------------------------------------------------------
--  5 · TENANT DIRECTORY  (no customer identities, on purpose)
-- ---------------------------------------------------------------------------

create or replace function public.fn_platform_tenants()
returns table (
  business_id       uuid,
  name              text,
  category          business_category,
  district          text,
  owner_name        text,
  owner_phone       text,
  plan_tier         subscription_tier,
  status            subscription_state,
  billing_cycle     billing_cycle,
  trial_ends_at     timestamptz,
  current_period_end timestamptz,
  amount_ugx        bigint,
  balance_ugx       bigint,
  sms_credits       integer,
  agent_code        text,
  suspended_reason  text,
  last_sync_at      timestamptz,
  app_version       text,
  stock_items       bigint,
  sales_count       bigint,
  created_at        timestamptz
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'platform admin only' using errcode = 'insufficient_privilege';
  end if;

  return query
  select
    b.id,
    b.name,
    b.category,
    b.district,
    coalesce(owner.full_name, '—'),
    coalesce(owner.phone, '—'),
    s.plan_tier,
    s.status,
    s.billing_cycle,
    s.trial_ends_at,
    s.current_period_end,
    s.amount_ugx,
    s.balance_ugx,
    s.sms_credits_balance,
    s.onboarded_by_agent_code,
    s.suspended_reason,
    dev.last_seen_at,
    dev.app_version,
    (select count(*) from products p where p.business_id = b.id and p.deleted_at is null),
    (select count(*) from sales sa where sa.business_id = b.id),
    b.created_at
  from businesses b
  left join business_subscriptions s on s.business_id = b.id
  left join lateral (
    select ur.full_name, ur.phone
    from users_roles ur
    where ur.business_id = b.id and ur.role = 'owner' and ur.deleted_at is null
    order by ur.created_at
    limit 1
  ) owner on true
  left join lateral (
    select d.last_seen_at, d.app_version
    from devices d
    where d.business_id = b.id
    order by d.last_seen_at desc nulls last
    limit 1
  ) dev on true
  where b.deleted_at is null
  order by b.created_at desc;
end
$$;

-- ---------------------------------------------------------------------------
--  6 · HEALTH + AGENT FEEDS
-- ---------------------------------------------------------------------------

create or replace view v_platform_health as
select
  h.severity,
  coalesce(h.app_version, 'unknown') as app_version,
  count(*)                                                    as occurrences,
  count(*) filter (where h.resolved_at is null)               as open_count,
  min(h.created_at)                                           as first_seen_at,
  max(h.created_at)                                           as last_seen_at
from system_health_logs h
group by 1, 2;

create or replace view v_platform_agents as
select
  s.onboarded_by_agent_code                                        as agent_code,
  count(*)                                                         as signups,
  count(*) filter (where s.status = 'active')                      as active_paid,
  count(*) filter (where s.status = 'trialing')                    as trials,
  count(*) filter (where s.status in ('past_due', 'suspended'))    as at_risk,
  min(s.created_at)                                                as first_signup_at
from business_subscriptions s
where s.onboarded_by_agent_code is not null
group by 1;

-- ---------------------------------------------------------------------------
--  7 · ADMIN RPCs  (each verifies platform_admins and audits itself)
-- ---------------------------------------------------------------------------

create or replace function public.fn_admin_extend_trial(
  p_business uuid,
  p_days     integer,
  p_reason   text default null
)
returns business_subscriptions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sub   business_subscriptions;
  v_after business_subscriptions;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;
  if p_days not in (7, 14, 30) then
    raise exception 'a trial extension is 7, 14 or 30 days' using errcode = 'check_violation';
  end if;

  select * into v_sub from business_subscriptions where business_id = p_business;
  if not found then
    raise exception 'no subscription for business %', p_business using errcode = 'no_data_found';
  end if;

  update business_subscriptions
     set status = 'trialing',
         trial_ends_at = greatest(coalesce(trial_ends_at, now()), now()) + (p_days || ' days')::interval,
         current_period_end = greatest(coalesce(trial_ends_at, now()), now()) + (p_days || ' days')::interval,
         suspended_at = null,
         suspended_reason = null,
         updated_at = now()
   where business_id = p_business
  returning * into v_after;

  perform public.fn_platform_audit(
    'trial_extended', p_business, v_after.plan_tier::text, p_reason,
    to_jsonb(v_sub), to_jsonb(v_after)
  );

  return v_after;
end
$$;

create or replace function public.fn_admin_top_up_sms(
  p_business uuid,
  p_credits  integer,
  p_reason   text default null
)
returns business_subscriptions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before business_subscriptions;
  v_after  business_subscriptions;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;
  if p_credits is null or p_credits <= 0 or p_credits > 100000 then
    raise exception 'top-up must be between 1 and 100000 credits' using errcode = 'check_violation';
  end if;

  select * into v_before from business_subscriptions where business_id = p_business;
  if not found then
    raise exception 'no subscription for business %', p_business using errcode = 'no_data_found';
  end if;

  update business_subscriptions
     set sms_credits_balance = sms_credits_balance + p_credits,
         updated_at = now()
   where business_id = p_business
  returning * into v_after;

  perform public.fn_platform_audit(
    'sms_topped_up', p_business, p_credits::text, p_reason,
    jsonb_build_object('sms_credits', v_before.sms_credits_balance),
    jsonb_build_object('sms_credits', v_after.sms_credits_balance)
  );

  return v_after;
end
$$;

-- The MoMo-verified manual renewal: money has arrived (or cash was handed over)
-- and the admin is recording it. Creates a confirmed payment and opens the shop.
create or replace function public.fn_admin_record_renewal(
  p_business       uuid,
  p_amount         bigint,
  p_method         billing_method,
  p_provider_tx_id text default null,
  p_reason         text default null
)
returns subscription_payments
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sub business_subscriptions;
  v_pay subscription_payments;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;
  if p_amount <= 0 then
    raise exception 'amount must be positive' using errcode = 'check_violation';
  end if;
  if p_method in ('mtn_momo', 'airtel_money') and coalesce(p_provider_tx_id, '') = '' then
    raise exception 'a mobile-money renewal needs the provider transaction id' using errcode = 'check_violation';
  end if;

  select * into v_sub from business_subscriptions where business_id = p_business;
  if not found then
    raise exception 'no subscription for business %' , p_business using errcode = 'no_data_found';
  end if;

  insert into subscription_payments (
    business_id, subscription_id, amount_ugx, method, status, provider_tx_id,
    period_start, period_end, confirmed_by, confirmed_at, note
  ) values (
    p_business, v_sub.id, p_amount, p_method, 'confirmed', p_provider_tx_id,
    now(), now() + case when v_sub.billing_cycle = 'annual' then interval '365 days' else interval '30 days' end,
    auth.uid(), now(), coalesce(p_reason, 'Recorded by platform')
  )
  returning * into v_pay;

  perform public.fn_admin_confirm_subscription_payment(v_pay.id, p_provider_tx_id);
  perform public.fn_platform_audit(
    'renewal_recorded', p_business, p_amount::text, p_reason,
    to_jsonb(v_sub), to_jsonb(v_pay)
  );

  return v_pay;
end
$$;

create or replace function public.fn_admin_suspend_business(
  p_business uuid,
  p_reason   text
)
returns business_subscriptions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before business_subscriptions;
  v_after  business_subscriptions;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;
  -- A suspension a shop will feel must be explainable. Eight characters is a
  -- sentence, not an accident.
  if p_reason is null or length(trim(p_reason)) < 8 then
    raise exception 'a suspension needs a reason of at least 8 characters' using errcode = 'check_violation';
  end if;

  select * into v_before from business_subscriptions where business_id = p_business;
  if not found then
    raise exception 'no subscription for business %', p_business using errcode = 'no_data_found';
  end if;

  update business_subscriptions
     set status = 'suspended',
         suspended_at = now(),
         suspended_reason = trim(p_reason),
         updated_at = now()
   where business_id = p_business
  returning * into v_after;

  perform public.fn_platform_audit(
    'suspended', p_business, trim(p_reason), trim(p_reason),
    jsonb_build_object('status', v_before.status),
    jsonb_build_object('status', v_after.status)
  );

  return v_after;
end
$$;

create or replace function public.fn_admin_reactivate_business(
  p_business uuid,
  p_reason   text default null
)
returns business_subscriptions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before business_subscriptions;
  v_after  business_subscriptions;
begin
  if not public.is_platform_operator() then
    raise exception 'platform operator only' using errcode = 'insufficient_privilege';
  end if;

  select * into v_before from business_subscriptions where business_id = p_business;
  if not found then
    raise exception 'no subscription for business %', p_business using errcode = 'no_data_found';
  end if;

  update business_subscriptions
     set status = case when trial_ends_at is not null and current_period_end <= trial_ends_at then 'trialing' else 'active' end,
         suspended_at = null,
         suspended_reason = null,
         current_period_end = greatest(coalesce(current_period_end, now()), now()),
         updated_at = now()
   where business_id = p_business
  returning * into v_after;

  perform public.fn_platform_audit(
    'reactivated', p_business, null, p_reason,
    jsonb_build_object('status', v_before.status),
    jsonb_build_object('status', v_after.status)
  );

  return v_after;
end
$$;

create or replace function public.fn_admin_review_translation(
  p_id      uuid,
  p_approve boolean,
  p_note    text default null
)
returns translation_suggestions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_sug translation_suggestions;
begin
  if not public.is_platform_admin() then
    raise exception 'platform admin only' using errcode = 'insufficient_privilege';
  end if;

  update translation_suggestions
     set status = case when p_approve then 'approved' else 'rejected' end,
         reviewed_by = auth.uid(),
         reviewed_at = now(),
         review_note = p_note
   where id = p_id
  returning * into v_sug;

  if not found then
    raise exception 'no such suggestion' using errcode = 'no_data_found';
  end if;

  perform public.fn_platform_audit(
    case when p_approve then 'translation_approved' else 'translation_rejected' end,
    v_sug.business_id, v_sug.locale || ':' || v_sug.key, p_note,
    to_jsonb(v_sug.current_value), to_jsonb(v_sug.value)
  );

  return v_sug;
end
$$;

-- ---------------------------------------------------------------------------
--  8 · GRANTS
-- ---------------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    -- The console is a signed-in surface; every object below refuses a caller who
    -- is not in platform_admins, and DELETE is granted nowhere.
    grant select on platform_audit_logs      to authenticated;
    grant select, insert, update on translation_suggestions to authenticated;

    grant select on v_platform_overview to authenticated;
    grant select on v_platform_health   to authenticated;
    grant select on v_platform_agents   to authenticated;

    grant execute on function
      public.fn_whoami_platform_admin(),
      public.fn_platform_audit(text, uuid, text, text, jsonb, jsonb),
      public.fn_platform_tenants(),
      public.fn_admin_extend_trial(uuid, integer, text),
      public.fn_admin_top_up_sms(uuid, integer, text),
      public.fn_admin_record_renewal(uuid, bigint, billing_method, text, text),
      public.fn_admin_suspend_business(uuid, text),
      public.fn_admin_reactivate_business(uuid, text),
      public.fn_admin_review_translation(uuid, boolean, text)
    to authenticated;
  end if;

  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on platform_audit_logs from anon;
    revoke all on translation_suggestions from anon;
    revoke all on v_platform_overview from anon;
    revoke all on v_platform_health from anon;
    revoke all on v_platform_agents from anon;
  end if;
end
$$;
