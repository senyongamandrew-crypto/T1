-- ============================================================================
--  HAX · 0003_shifts.sql
--  Shift cash-up: the control that catches a short drawer.
--
--  WHY THIS TABLE EXISTS
--  A sale row proves what was billed. It does not prove what reached the
--  drawer. The gap between those two numbers is where retail theft lives, so
--  every shift ends with a count, and every count that disagrees with the
--  recorded payments is written to audit_logs — append-only, with the name of
--  the person who closed the shift.
--
--  The expected figures are RECOMPUTED SERVER-SIDE from payments and petty-cash
--  expenses. A client cannot close a shift with a clean number it invented.
-- ============================================================================

-- ============================================================================
--  1 · ENUM WORK
-- ============================================================================

alter type audit_action add value if not exists 'shift_close';
alter type audit_action add value if not exists 'cash_variance';

do $$
begin
  if not exists (select 1 from pg_type where typname = 'shift_status') then
    create type shift_status as enum ('open', 'closed', 'flagged');
  end if;
end
$$;

-- ============================================================================
--  2 · TABLE
-- ============================================================================

create table if not exists shifts (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references businesses (id) on delete cascade,
  branch_id         uuid not null references branches (id) on delete cascade,

  opened_by         uuid not null references users_roles (id),
  opened_by_name    text not null,
  opened_at         timestamptz not null default now(),

  closed_by         uuid references users_roles (id),
  closed_by_name    text,
  closed_by_role    user_role,
  closed_at         timestamptz,

  opening_float     bigint not null default 0 check (opening_float >= 0),

  -- snapshot at close; recomputed by fn_shift_before_close()
  expected_cash     bigint not null default 0,
  expected_mtn      bigint not null default 0,
  expected_airtel   bigint not null default 0,

  counted_cash      bigint check (counted_cash >= 0),
  counted_mtn       bigint check (counted_mtn >= 0),
  counted_airtel    bigint check (counted_airtel >= 0),

  cash_variance     bigint not null default 0,
  momo_variance     bigint not null default 0,
  variance_reason   text,

  status            shift_status not null default 'open',
  note              text,

  -- sync block (identical to every other mutable table)
  sync_status       sync_status not null default 'pending',
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  last_device_id    text,

  -- an open shift has no count; a closed one always does
  constraint shifts_count_matches_status check (
    (status = 'open'    and closed_at is null     and counted_cash is null)
    or
    (status <> 'open'   and closed_at is not null and counted_cash is not null)
  ),
  -- a material variance must be explained in words, at close
  constraint shifts_variance_needs_reason check (
    abs(cash_variance) < 5000
    or (variance_reason is not null and length(btrim(variance_reason)) >= 5)
  )
);

comment on table shifts is
  'One attendant, one drawer, one trading period. Variance is recomputed from payments, never trusted from the client.';

create index if not exists shifts_branch_opened_idx on shifts (branch_id, opened_at desc);
create index if not exists shifts_business_status_idx on shifts (business_id, status, opened_at desc);
create index if not exists shifts_sync_idx on shifts (sync_status) where sync_status <> 'synced';

-- Only one drawer can be open per branch at a time.
create unique index if not exists shifts_one_open_per_branch
  on shifts (branch_id)
  where status = 'open' and deleted_at is null;

-- ============================================================================
--  3 · EXPECTED CASH, COMPUTED BY THE SERVER
-- ============================================================================

-- Petty cash only. Rent, stock purchases, licensing and tax are paid from the
-- bank or by mobile money; treating them as drawer outflows would let a short
-- count hide behind a rent payment.
create or replace function public.fn_shift_expected(p_shift shifts)
returns table (
  cash_in     bigint,
  cash_out    bigint,
  petty_out   bigint,
  mtn         bigint,
  airtel      bigint,
  expected_cash bigint
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with window as (
    select p_shift.opened_at as from_ts,
           coalesce(p_shift.closed_at, now()) as to_ts
  ),
  pays as (
    select
      coalesce(sum(case when p.direction = 'in'  then p.amount else 0 end), 0) as cash_in,
      coalesce(sum(case when p.direction = 'out' then p.amount else 0 end), 0) as cash_out,
      coalesce(sum(case when p.method = 'mtn_momo'     and p.direction = 'in' then p.amount else 0 end), 0) as mtn,
      coalesce(sum(case when p.method = 'airtel_money' and p.direction = 'in' then p.amount else 0 end), 0) as airtel
    from payments p, window w
    where p.branch_id = p_shift.branch_id
      and p.method = 'cash'
      and p.paid_at >= w.from_ts
      and p.paid_at <= w.to_ts
      and p.deleted_at is null
  ),
  momo as (
    select
      coalesce(sum(case when p.method = 'mtn_momo'     then p.amount else 0 end), 0) as mtn,
      coalesce(sum(case when p.method = 'airtel_money' then p.amount else 0 end), 0) as airtel
    from payments p, window w
    where p.branch_id = p_shift.branch_id
      and p.direction = 'in'
      and p.method in ('mtn_momo', 'airtel_money')
      and p.paid_at >= w.from_ts
      and p.paid_at <= w.to_ts
      and p.deleted_at is null
  ),
  petty as (
    select coalesce(sum(e.amount), 0) as petty_out
    from expenses e, window w
    where e.branch_id = p_shift.branch_id
      and e.payment_method = 'cash'
      and e.category in ('transport', 'utilities', 'airtime_data', 'security', 'other')
      and e.spent_at >= w.from_ts
      and e.spent_at <= w.to_ts
      and e.deleted_at is null
  )
  select
    pays.cash_in,
    pays.cash_out,
    petty.petty_out,
    momo.mtn,
    momo.airtel,
    p_shift.opening_float + pays.cash_in - pays.cash_out - petty.petty_out as expected_cash
  from pays, petty, momo;
$$;

-- ============================================================================
--  4 · CLOSE-TIME GUARD
-- ============================================================================

create or replace function public.fn_shift_before_close()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_exp record;
begin
  -- A closed shift is history: no edits, no reopen, no rewriting the float.
  if old.status <> 'open' and new.status = old.status then
    if new.counted_cash is distinct from old.counted_cash
       or new.cash_variance is distinct from old.cash_variance
       or new.variance_reason is distinct from old.variance_reason then
      raise exception 'A closed shift cannot be edited (shift %)', old.id
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if new.opening_float <> old.opening_float then
    raise exception 'The opening float is fixed when the shift opens'
      using errcode = 'check_violation';
  end if;

  if new.counted_cash is null then
    raise exception 'Counted cash is required to close a shift'
      using errcode = 'check_violation';
  end if;

  new.closed_at := coalesce(new.closed_at, now());
  new.closed_by := coalesce(new.closed_by, auth.uid());
  new.closed_by_role := coalesce(new.closed_by_role, current_user_role(new.business_id));

  select * into v_exp from fn_shift_expected(new);

  new.expected_cash   := v_exp.expected_cash;
  new.expected_mtn    := v_exp.mtn;
  new.expected_airtel := v_exp.airtel;
  new.cash_variance   := new.counted_cash - v_exp.expected_cash;
  new.momo_variance   :=
      (coalesce(new.counted_mtn, v_exp.mtn) - v_exp.mtn)
    + (coalesce(new.counted_airtel, v_exp.airtel) - v_exp.airtel);

  if abs(new.cash_variance) >= 5000 or abs(new.momo_variance) >= 5000 then
    if new.variance_reason is null or length(btrim(new.variance_reason)) < 5 then
      raise exception 'A variance of UGX % must be explained before the shift closes', abs(new.cash_variance)
        using errcode = 'check_violation';
    end if;
    new.status := 'flagged';
  else
    new.status := 'closed';
  end if;

  new.updated_at := now();
  new.version := old.version + 1;
  return new;
end;
$$;

drop trigger if exists trg_shift_before_close on shifts;
create trigger trg_shift_before_close
  before update on shifts
  for each row execute function fn_shift_before_close();

-- ============================================================================
--  5 · AUDIT (append-only)
-- ============================================================================

create or replace function public.fn_shift_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into audit_logs (
    business_id, branch_id, actor_id, actor_name, actor_role,
    action, table_name, record_id, entity_label,
    before, after, reason, device_id, created_at, sync_status
  )
  values (
    new.business_id,
    new.branch_id,
    coalesce(new.closed_by, new.opened_by),
    coalesce(new.closed_by_name, new.opened_by_name),
    coalesce(new.closed_by_role, 'cashier'::user_role),
    case when abs(new.cash_variance) >= 5000 then 'cash_variance'::audit_action
         else 'shift_close'::audit_action end,
    'shifts',
    new.id,
    format('Cash-up %s · short/over UGX %s',
           to_char(new.closed_at at time zone 'Africa/Kampala', 'DD Mon HH24:MI'),
           to_char(abs(new.cash_variance), 'FM999,999,999')),
    jsonb_build_object('expected_cash', new.expected_cash, 'opened_at', new.opened_at),
    jsonb_build_object('counted_cash', new.counted_cash,
                       'variance', new.cash_variance,
                       'status', new.status),
    new.variance_reason,
    new.last_device_id,
    now(),
    'pending'
  );
  return new;
end;
$$;

drop trigger if exists trg_shift_audit on shifts;
create trigger trg_shift_audit
  after update on shifts
  for each row
  when (old.status = 'open' and new.status <> 'open')
  execute function fn_shift_audit();

-- ============================================================================
--  6 · ROW LEVEL SECURITY
-- ============================================================================

alter table shifts enable row level security;

drop policy if exists shifts_select on shifts;
create policy shifts_select on shifts
  for select using (is_member(business_id) and can_access_branch(business_id, branch_id));

drop policy if exists shifts_insert on shifts;
create policy shifts_insert on shifts
  for insert with check (
    is_member(business_id)
    and can_access_branch(business_id, branch_id)
    and status = 'open'
  );

-- A cashier may close the shift they opened; a manager may close any shift in
-- their branch. Nobody may edit a closed shift (also enforced by trigger).
drop policy if exists shifts_update on shifts;
create policy shifts_update on shifts
  for update using (
    is_manager_up(business_id)
    or (
      status = 'open'
      and opened_by in (
        select ur.id from users_roles ur
        where ur.business_id = shifts.business_id and ur.user_id = auth.uid() and ur.is_active
      )
    )
  )
  with check (is_member(business_id) and can_access_branch(business_id, branch_id));

-- No delete policy: a cash-up is evidence.

-- ============================================================================
--  7 · REPORTING VIEW
-- ============================================================================

create or replace view v_shift_variance
with (security_invoker = true)
as
select
  s.business_id,
  s.branch_id,
  s.id                                        as shift_id,
  s.opened_at,
  s.closed_at,
  s.opened_by_name,
  s.closed_by_name,
  s.status,
  s.expected_cash,
  s.counted_cash,
  s.cash_variance,
  s.momo_variance,
  s.variance_reason,
  abs(s.cash_variance) >= 5000                 as is_material,
  case when s.cash_variance < 0 then 'short'
       when s.cash_variance > 0 then 'over'
       else 'balanced' end                     as direction
from shifts s
where s.deleted_at is null;

-- ============================================================================
--  8 · GRANTS
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select, insert, update on shifts to authenticated;
    grant select on v_shift_variance to authenticated;
    grant execute on function public.fn_shift_expected(shifts) to authenticated;
  end if;
end
$$;
