-- ============================================================================
--  HAX · 0007_growth.sql
--  Module 4 — capital readiness, URA compliance, feature-phone companion.
--
--  WHAT THIS ADDS
--    1. products.vat_class — the difference between "0% tax" (exempt) and
--       "0% but still taxable" (zero-rated) becomes an explicit fact, because a
--       VAT return that adds the two together overstates the credit.
--    2. fn_vat_summary() / v_vat_month — the server-side VAT split. The app
--       shows an estimate; this is the number a return would be filed from.
--    3. v_efris_queue + fn_queue_efris() — receipts URA has not accepted yet,
--       and the only write path that pushes one back through the device.
--    4. purchase_orders.receiving_pin_hash + fn_confirm_delivery() — a boda
--       rider confirms a drop from a feature phone with a 6-digit PIN; the
--       hash is all the server ever stores.
--    5. fn_set_vat_registration() — Owner-only, audited, because the VAT status
--       of a shop is a legal fact, not a preference.
--
--  WHY THE VAT CLASS IS NOT DERIVED FROM tax_rate
--  Panadol and an export order both carry 0% on the receipt. Only the export
--  keeps the shop's input VAT credit. Inferring the difference from a rate
--  column is how small traders end up over-claiming.
-- ============================================================================

-- ============================================================================
--  1 · VAT CLASSIFICATION
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_type where typname = 'vat_class') then
    create type vat_class as enum ('standard', 'zero_rated', 'exempt');
  end if;

  -- Add the column and backfill only on the run that creates it, so a later
  -- deliberate 0% standard-rated product is never reclassified behind the
  -- owner's back.
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'products' and column_name = 'vat_class'
  ) then
    alter table products add column vat_class vat_class not null default 'standard';
    update products set vat_class = 'exempt' where tax_rate = 0;
  end if;

  if not exists (select 1 from pg_constraint where conname = 'products_vat_class_sane') then
    alter table products
      add constraint products_vat_class_sane
      check (vat_class <> 'standard' or tax_rate > 0);
  end if;
end
$$;

comment on column products.vat_class is
  'URA treatment: standard (18% inside the price), zero_rated (0% but taxable), exempt (no VAT, no credit).';

create index if not exists products_vat_idx
  on products (business_id, vat_class)
  where deleted_at is null;

-- The two audit actions this module writes. Enum values are added outside any
-- expression in this migration, so it stays safe on PostgreSQL 12+.
alter type audit_action add value if not exists 'vat_registration';
alter type audit_action add value if not exists 'efris_submitted';

-- ============================================================================
--  2 · VAT ARITHMETIC
-- ============================================================================

/*
 * VAT in Uganda is inside the shelf price: a UGX 5,000 bar of soap at 18% is
 * 4,237 net and 763 VAT, never 5,900. Doing that division on the server keeps
 * a modified client from filing a number the shop cannot support.
 */
create or replace function public.fn_vat_of(p_gross bigint, p_rate numeric)
returns bigint
language sql
immutable
as $$
  select case
           when p_gross is null or p_gross <= 0 or coalesce(p_rate, 0) <= 0 then 0
           else round(p_gross * p_rate / (100 + p_rate))::bigint
         end;
$$;

comment on function public.fn_vat_of(bigint, numeric) is
  'VAT contained in a VAT-inclusive amount (18/118, not 18%).';

create or replace function public.fn_vat_summary(
  p_branch uuid,
  p_from   timestamptz,
  p_to     timestamptz
)
returns table (
  bucket text,
  gross  bigint,
  net    bigint,
  vat    bigint,
  units  numeric
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with lines as (
    select
      p.vat_class::text                                as bucket,
      si.line_total                                    as gross,
      si.quantity                                      as units,
      public.fn_vat_of(si.line_total, p.tax_rate)       as vat
    from sale_items si
    join sales s    on s.id = si.sale_id
    join products p on p.id = si.product_id
    where s.branch_id = p_branch
      and s.status = 'completed'
      and s.deleted_at is null
      and not coalesce(si.is_voided, false)
      and s.sale_at >= p_from
      and s.sale_at <  p_to
  )
  select
    l.bucket,
    coalesce(sum(l.gross), 0)::bigint                as gross,
    coalesce(sum(l.gross) - sum(l.vat), 0)::bigint   as net,
    coalesce(sum(l.vat), 0)::bigint                  as vat,
    coalesce(sum(l.units), 0)                        as units
  from lines l
  group by l.bucket
  order by l.bucket;
$$;

comment on function public.fn_vat_summary(uuid, timestamptz, timestamptz) is
  'Turnover split into standard / zero-rated / exempt for one branch and period, with the VAT contained in each.';

create or replace view v_vat_month as
with lines as (
  select
    s.business_id,
    s.branch_id,
    date_trunc('month', s.sale_at)::date             as month,
    p.vat_class::text                                as bucket,
    si.line_total                                    as gross,
    public.fn_vat_of(si.line_total, p.tax_rate)       as vat
  from sale_items si
  join sales s    on s.id = si.sale_id
  join products p on p.id = si.product_id
  where s.status = 'completed'
    and s.deleted_at is null
    and not coalesce(si.is_voided, false)
)
select
  business_id,
  branch_id,
  month,
  sum(gross)::bigint                                                  as turnover,
  sum(vat)::bigint                                                    as output_vat,
  sum(gross) filter (where bucket = 'standard')::bigint               as standard_gross,
  sum(gross) filter (where bucket = 'zero_rated')::bigint             as zero_rated_gross,
  sum(gross) filter (where bucket = 'exempt')::bigint                 as exempt_gross,
  sum(vat)   filter (where bucket = 'standard')::bigint               as standard_vat
from lines
group by business_id, branch_id, month;

comment on view v_vat_month is
  'Monthly turnover and output VAT by branch and VAT class — the tax centre reads this.';

-- Input VAT only exists where a supplier invoice exists; stock purchases are
-- the only expense category that carries it in this schema.
create or replace view v_input_vat_month as
select
  e.business_id,
  e.branch_id,
  date_trunc('month', e.spent_at)::date as month,
  sum(public.fn_vat_of(e.amount, 18))::bigint as input_vat
from expenses e
where e.deleted_at is null
  and e.category = 'stock_purchase'
group by e.business_id, e.branch_id, date_trunc('month', e.spent_at)::date;

comment on view v_input_vat_month is
  'VAT recoverable on stock purchases, where the shop kept a supplier invoice.';

-- ============================================================================
--  3 · EFRIS QUEUE
-- ============================================================================

create or replace view v_efris_queue as
select
  r.business_id,
  r.branch_id,
  r.id,
  r.sale_id,
  r.invoice_no,
  s.receipt_no,
  r.status,
  r.taxable_amount,
  r.vat_amount,
  r.total,
  r.retry_count,
  r.rejection_reason,
  r.submitted_at,
  r.accepted_at
from efris_tax_records r
left join sales s on s.id = r.sale_id
where r.deleted_at is null
  and r.status <> 'accepted'
order by r.submitted_at nulls last, r.created_at desc;

comment on view v_efris_queue is
  'Every receipt URA has not accepted yet — the device queue the shop must clear.';

/*
 * Pushing a receipt back through the device. Manager/Owner only: a cashier
 * cannot move a fiscal document, and every attempt is audited either way.
 */
create or replace function public.fn_queue_efris(p_record uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business uuid;
  v_status   text;
  v_invoice  text;
  v_role     user_role;
  v_name     text;
begin
  select business_id, status, invoice_no
    into v_business, v_status, v_invoice
  from efris_tax_records
  where id = p_record and deleted_at is null;

  if v_business is null then
    raise exception 'efris record not found';
  end if;

  select role, full_name into v_role, v_name
  from users_roles
  where business_id = v_business and user_id = auth.uid() and is_active and deleted_at is null
  limit 1;

  if not public.is_manager_up(v_business) then
    insert into audit_logs (business_id, actor_id, actor_name, actor_role, action, table_name, record_id, entity_label, reason)
    values (v_business, auth.uid(), coalesce(v_name, 'unknown'), coalesce(v_role, 'cashier'),
            'permission_denied', 'efris_tax_records', p_record::text, v_invoice,
            'Attempted to submit an EFRIS receipt without Manager rights');
    raise exception 'EFRIS submissions need a Manager or Owner';
  end if;

  update efris_tax_records
     set status = 'submitted',
         submitted_at = now(),
         rejection_reason = null,
         retry_count = retry_count + 1,
         sync_status = 'pending',
         updated_at = now()
   where id = p_record;

  insert into audit_logs (business_id, branch_id, actor_id, actor_name, actor_role, action, table_name, record_id, entity_label, before, after)
  select v_business, r.branch_id, auth.uid(), coalesce(v_name, 'system'), coalesce(v_role, 'manager'),
         'efris_submitted', 'efris_tax_records', p_record::text, coalesce(r.invoice_no, p_record::text),
         jsonb_build_object('status', v_status),
         jsonb_build_object('status', 'submitted', 'retry_count', r.retry_count)
  from efris_tax_records r where r.id = p_record;

  return p_record;
end;
$$;

comment on function public.fn_queue_efris(uuid) is
  'Queues one receipt to the EFRIS device. Manager/Owner only; refusals are audited.';

-- ============================================================================
--  4 · DELIVERY PIN (feature-phone confirmations)
-- ============================================================================

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'purchase_orders' and column_name = 'receiving_pin_hash'
  ) then
    alter table purchase_orders add column receiving_pin_hash text;
  end if;
end
$$;

comment on column purchase_orders.receiving_pin_hash is
  'bcrypt hash of the 6-digit PIN printed on the delivery note. The PIN itself is never stored.';

create or replace function public.fn_set_delivery_pin(p_po uuid, p_pin text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business uuid;
begin
  select business_id into v_business
  from purchase_orders where id = p_po and deleted_at is null;

  if v_business is null then
    raise exception 'purchase order not found';
  end if;
  if not public.is_manager_up(v_business) then
    raise exception 'only an Owner or Manager can set a delivery PIN';
  end if;
  if p_pin !~ '^[0-9]{6}$' then
    raise exception 'a delivery PIN must be six digits';
  end if;

  update purchase_orders
     set receiving_pin_hash = crypt(p_pin, gen_salt('bf')),
         updated_at = now()
   where id = p_po;
end;
$$;

comment on function public.fn_set_delivery_pin(uuid, text) is
  'Generates the delivery PIN for a purchase order and stores only its bcrypt hash.';

/*
 * The rider path. Anyone holding the signed-in handset can try a PIN — the PIN
 * is the authorisation — but a wrong guess writes an audit row, and a session
 * that guesses three times is refused by the gateway before it gets here.
 */
create or replace function public.fn_confirm_delivery(p_po_no text, p_pin text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_po record;
  v_role user_role;
  v_name text;
begin
  select id, business_id, branch_id, status, receiving_pin_hash, supplier_name, total
    into v_po
  from purchase_orders
  where po_no = p_po_no and deleted_at is null
  order by created_at desc
  limit 1;

  if v_po.id is null then
    raise exception 'delivery % not found', p_po_no;
  end if;

  if v_po.receiving_pin_hash is null then
    raise exception 'delivery % has no PIN — ask the shop to issue one', p_po_no;
  end if;

  if crypt(coalesce(p_pin, ''), v_po.receiving_pin_hash) <> v_po.receiving_pin_hash then
    select role, full_name into v_role, v_name
    from users_roles
    where business_id = v_po.business_id and user_id = auth.uid()
    limit 1;

    insert into audit_logs (business_id, branch_id, actor_id, actor_name, actor_role, action, table_name, record_id, entity_label, reason)
    values (v_po.business_id, v_po.branch_id, auth.uid(), coalesce(v_name, 'unknown'), coalesce(v_role, 'cashier'),
            'permission_denied', 'purchase_orders', v_po.id::text, p_po_no,
            'Wrong delivery PIN entered on a feature phone');
    raise exception 'PIN does not match the delivery note';
  end if;

  -- Idempotent: a rider who presses confirm twice must not double the stock.
  if v_po.status = 'received' then
    return v_po.id;
  end if;

  update purchase_orders
     set status = 'received', received_at = now(), updated_at = now(), sync_status = 'pending'
   where id = v_po.id;

  select role, full_name into v_role, v_name
  from users_roles
  where business_id = v_po.business_id and user_id = auth.uid()
  limit 1;

  insert into audit_logs (business_id, branch_id, actor_id, actor_name, actor_role, action, table_name, record_id, entity_label, before, after, reason)
  values (v_po.business_id, v_po.branch_id, auth.uid(), coalesce(v_name, 'rider'), coalesce(v_role, 'cashier'),
          'update', 'purchase_orders', v_po.id::text, p_po_no,
          jsonb_build_object('status', v_po.status),
          jsonb_build_object('status', 'received'),
          'Delivery note PIN entered on a feature phone');

  return v_po.id;
end;
$$;

comment on function public.fn_confirm_delivery(text, text) is
  'Receives a delivery by matching the 6-digit note PIN. Wrong attempts are audited, repeats are idempotent.';

-- ============================================================================
--  5 · VAT STATUS
-- ============================================================================

create or replace function public.fn_set_vat_registration(p_business uuid, p_registered boolean)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before boolean;
  v_role   user_role;
  v_name   text;
begin
  select coalesce((settings ->> 'vat_registered')::boolean, true)
    into v_before
  from businesses where id = p_business and deleted_at is null;

  if v_before is null then
    raise exception 'business not found';
  end if;

  if not public.is_owner(p_business) then
    raise exception 'only the Owner can change the VAT status of the business';
  end if;

  if v_before = p_registered then
    return v_before;
  end if;

  update businesses
     set settings = settings || jsonb_build_object('vat_registered', p_registered, 'vat_rate', 18),
         updated_at = now()
   where id = p_business;

  select role, full_name into v_role, v_name
  from users_roles
  where business_id = p_business and user_id = auth.uid() and is_active and deleted_at is null
  limit 1;

  insert into audit_logs (business_id, actor_id, actor_name, actor_role, action, table_name, record_id, entity_label, before, after)
  values (p_business, auth.uid(), coalesce(v_name, 'system'), coalesce(v_role, 'owner'),
          'vat_registration', 'businesses', p_business::text,
          case when p_registered then 'VAT registration switched ON' else 'VAT registration switched OFF' end,
          jsonb_build_object('vat_registered', v_before),
          jsonb_build_object('vat_registered', p_registered));

  return p_registered;
end;
$$;

comment on function public.fn_set_vat_registration(uuid, boolean) is
  'Owner-only VAT status change. Both states are written to audit_logs.';

-- ============================================================================
--  6 · GRANTS
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on v_vat_month        to authenticated;
    grant select on v_input_vat_month  to authenticated;
    grant select on v_efris_queue      to authenticated;

    grant execute on function public.fn_vat_summary(uuid, timestamptz, timestamptz)   to authenticated;
    grant execute on function public.fn_queue_efris(uuid)                             to authenticated;
    grant execute on function public.fn_set_delivery_pin(uuid, text)                  to authenticated;
    grant execute on function public.fn_confirm_delivery(text, text)                  to authenticated;
    grant execute on function public.fn_set_vat_registration(uuid, boolean)           to authenticated;
  end if;
end
$$;
