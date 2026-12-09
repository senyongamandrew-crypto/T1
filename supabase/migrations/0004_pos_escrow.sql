-- ============================================================================
--  HAX · 0004_pos_escrow.sql
--  Social-commerce escrow: a pay link, a 6-digit delivery PIN, and a release
--  that only happens when the buyer (or the rider, on the buyer's word) types
--  the PIN.
--
--  WHY A SERVER FUNCTION
--  Release is the moment money becomes the merchant's. It must not be
--  something a modified client can decide. The PIN is compared here, server
--  side, against sha256(order_ref || ':' || pin); the plain PIN never reaches
--  storage and is never returned.
-- ============================================================================

-- ============================================================================
--  1 · COLUMNS
-- ============================================================================

alter table escrow_transactions
  add column if not exists order_ref      text,
  add column if not exists pin_attempts   integer not null default 0,
  add column if not exists confirmed_by   text
    check (confirmed_by is null or confirmed_by in ('buyer', 'rider', 'shop'));

comment on column escrow_transactions.order_ref is
  'Shareable reference (HX-4K7Q2), printed on the receipt and used in the pay link.';
comment on column escrow_transactions.release_code_hash is
  'sha256(order_ref || '':'' || pin). The PIN itself is never stored.';

create unique index if not exists escrow_order_ref_uniq
  on escrow_transactions (business_id, order_ref)
  where order_ref is not null;

create index if not exists escrow_held_idx
  on escrow_transactions (branch_id, held_at desc)
  where status = 'held';

-- ============================================================================
--  2 · RELEASE
-- ============================================================================

create or replace function public.fn_confirm_escrow(p_order_ref text, p_pin text)
returns escrow_transactions
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_esc        escrow_transactions;
  v_hash       text;
  v_staff_id   uuid;
  v_staff_name text;
  v_attempts   integer;
begin
  -- Only a member of the owning business may attempt a release, and the
  -- lookup is scoped to their tenants so an outside caller cannot probe refs.
  select e.* into v_esc
  from escrow_transactions e
  where e.order_ref = p_order_ref
    and e.deleted_at is null
    and exists (
      select 1 from users_roles ur
      where ur.business_id = e.business_id
        and ur.user_id = auth.uid()
        and ur.is_active
    )
  for update;

  if not found then
    raise exception 'Unknown escrow order' using errcode = 'no_data_found';
  end if;

  if v_esc.status <> 'held' then
    raise exception 'Order % is not holding funds', p_order_ref using errcode = 'check_violation';
  end if;

  if v_esc.pin_attempts >= 5 then
    raise exception 'Too many PIN attempts on % — a manager must resolve this order', p_order_ref
      using errcode = 'insufficient_privilege';
  end if;

  select ur.id, ur.full_name into v_staff_id, v_staff_name
  from users_roles ur
  where ur.business_id = v_esc.business_id and ur.user_id = auth.uid() and ur.is_active
  limit 1;

  v_hash := encode(digest(concat(v_esc.order_ref, ':', p_pin), 'sha256'), 'hex');

  if v_esc.release_code_hash is null or v_hash <> v_esc.release_code_hash then
    update escrow_transactions
       set pin_attempts = pin_attempts + 1, updated_at = now()
     where id = v_esc.id
    returning pin_attempts into v_attempts;

    insert into audit_logs (
      business_id, branch_id, actor_id, actor_name, actor_role, action,
      table_name, record_id, entity_label, before, after, reason, created_at
    ) values (
      v_esc.business_id, v_esc.branch_id, v_staff_id, coalesce(v_staff_name, 'unknown'),
      current_user_role(v_esc.business_id), 'permission_denied',
      'escrow_transactions', v_esc.id,
      format('Wrong delivery PIN for %s (attempt %s)', v_esc.order_ref, v_attempts),
      jsonb_build_object('pin_attempts', v_esc.pin_attempts),
      jsonb_build_object('pin_attempts', v_attempts),
      'escrow_pin_mismatch', now()
    );

    raise exception 'PIN mismatch' using errcode = 'invalid_password';
  end if;

  update escrow_transactions
     set status          = 'released',
         released_at     = now(),
         confirmed_by    = 'rider',
         updated_at      = now(),
         version         = version + 1,
         sync_status     = 'pending'
   where id = v_esc.id
  returning * into v_esc;

  -- Money enters the merchant ledger only now.
  insert into payments (
    business_id, branch_id, sale_id, customer_id, direction, method, amount,
    reference, received_by, received_by_name, paid_at, reconciled, escrow_id,
    note, sync_status
  ) values (
    v_esc.business_id, v_esc.branch_id, v_esc.sale_id, null, 'in', 'escrow', v_esc.amount,
    v_esc.order_ref, v_staff_id, coalesce(v_staff_name, 'rider'), now(), true, v_esc.id,
    'Escrow released on delivery PIN', 'pending'
  );

  insert into audit_logs (
    business_id, branch_id, actor_id, actor_name, actor_role, action,
    table_name, record_id, entity_label, before, after, created_at
  ) values (
    v_esc.business_id, v_esc.branch_id, v_staff_id, coalesce(v_staff_name, 'unknown'),
    current_user_role(v_esc.business_id), 'update',
    'escrow_transactions', v_esc.id,
    format('Escrow %s released · %s UGX', v_esc.order_ref, to_char(v_esc.amount, 'FM999,999,999')),
    jsonb_build_object('status', 'held'),
    jsonb_build_object('status', 'released', 'confirmed_by', 'rider', 'amount', v_esc.amount),
    now()
  );

  return v_esc;
end;
$$;

comment on function public.fn_confirm_escrow(text, text) is
  'Releases held escrow funds when the 6-digit delivery PIN matches. Writes the merchant payment and the immutable audit row.';

-- ============================================================================
--  3 · OPEN ORDERS VIEW
-- ============================================================================

create or replace view v_escrow_open
with (security_invoker = true)
as
select
  e.business_id,
  e.branch_id,
  e.id,
  e.order_ref,
  e.buyer_name,
  e.buyer_phone,
  e.amount,
  e.fee,
  e.courier,
  e.held_at,
  now() - e.held_at          as held_for,
  e.release_code_hint,
  e.pin_attempts
from escrow_transactions e
where e.status = 'held' and e.deleted_at is null;

-- ============================================================================
--  4 · GRANTS
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.fn_confirm_escrow(text, text) to authenticated;
    grant select on v_escrow_open to authenticated;
  end if;
end
$$;
