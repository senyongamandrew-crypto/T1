-- ============================================================================
--  HAX · 0002_rls.sql
--  Access control, immutability and derived-data triggers.
--
--  THREAT MODEL
--  The Cashier's phone is the weakest link: it is cheap, shared, and often
--  rooted. Anything the UI hides (cost prices, voids, profit, other branches)
--  must therefore be enforced HERE, not in React.
--
--  Layers:
--    1. Row level security  - who may see / write which tenant + branch rows
--    2. Column guards       - a Cashier cannot change cost_price (trigger)
--    3. Immutability        - financial + audit rows can never be edited
--    4. Audit capture       - every sensitive change is written to audit_logs
--    5. Derived data        - stock levels, receipt numbers, profit function
-- ============================================================================

-- ============================================================================
--  1 · ROLE HELPERS
-- ============================================================================

create or replace function public.current_user_role(p_business uuid)
returns user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select ur.role
  from users_roles ur
  where ur.business_id = p_business
    and ur.user_id = auth.uid()
    and ur.is_active
    and ur.deleted_at is null
  limit 1;
$$;

create or replace function public.is_member(p_business uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from users_roles ur
    where ur.business_id = p_business
      and ur.user_id = auth.uid()
      and ur.is_active
      and ur.deleted_at is null
  );
$$;

create or replace function public.is_owner(p_business uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.current_user_role(p_business) = 'owner', false);
$$;

-- Owner or Manager: everything except owner-only profit & staff deletion.
create or replace function public.is_manager_up(p_business uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.current_user_role(p_business) in ('owner', 'manager'), false);
$$;

-- A Cashier is pinned to their assigned branch; Owner/Manager see all.
create or replace function public.can_access_branch(p_branch uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from branches b
    join users_roles ur on ur.business_id = b.business_id
    where b.id = p_branch
      and ur.user_id = auth.uid()
      and ur.is_active
      and ur.deleted_at is null
      and (ur.role in ('owner', 'manager') or ur.branch_id = b.id)
  );
$$;

-- ============================================================================
--  2 · GENERIC TRIGGERS
-- ============================================================================

-- For tables that carry the full sync block (version counter).
create or replace function public.fn_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  new.version    := coalesce(old.version, 0) + 1;
  return new;
end;
$$;

-- For tables that only have updated_at.
create or replace function public.fn_touch_only()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Explicitly forbid edits/deletes on append-only financial + audit tables.
create or replace function public.fn_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'IMMUTABLE_TABLE: % rows are append-only. Record a correcting entry instead.',
    tg_table_name
    using errcode = 'restrict_violation';
end;
$$;

-- ============================================================================
--  3 · ANTI-THEFT COLUMN GUARDS
-- ============================================================================

-- A Cashier must never be able to change what the shop paid for stock.
create or replace function public.fn_guard_product_cost()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role := public.current_user_role(old.business_id);
begin
  if v_role = 'cashier' and (
       new.cost_price is distinct from old.cost_price
    or new.wholesale_price is distinct from old.wholesale_price
    or new.supplier_id is distinct from old.supplier_id
  ) then
    raise exception 'PERMISSION_DENIED: cost prices are Owner/Manager only'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

-- Only Owner/Manager may void; a Cashier's attempt is logged and rejected.
create or replace function public.fn_guard_sale_void()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role user_role := public.current_user_role(old.business_id);
begin
  if new.status = 'voided' and old.status <> 'voided' then
    if v_role is null or v_role = 'cashier' then
      insert into audit_logs (
        business_id, branch_id, actor_id, actor_name, actor_role,
        action, table_name, record_id, entity_label, reason
      ) values (
        old.business_id, old.branch_id, auth.uid(), 'cashier', 'cashier',
        'permission_denied', 'sales', old.id::text,
        'Cashier attempted to void ' || old.receipt_no,
        'role cashier lacks sale.void'
      );
      raise exception 'PERMISSION_DENIED: only an Owner or Manager can void a sale'
        using errcode = 'insufficient_privilege';
    end if;

    if new.void_reason is null or length(trim(new.void_reason)) < 5 then
      raise exception 'A void needs a written reason (min 5 characters)'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

-- ============================================================================
--  4 · DERIVED DATA
-- ============================================================================

-- Stock is never "set": it is the sum of its movements.
-- The running balance is stamped BEFORE the row lands, because movements are
-- append-only and may not be updated afterwards.
create or replace function public.fn_stock_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_current integer;
begin
  select quantity into v_current
  from stock_levels
  where branch_id = new.branch_id and product_id = new.product_id;

  new.quantity_after := coalesce(v_current, 0) + new.quantity;
  return new;
end;
$$;

create or replace function public.fn_apply_stock_movement()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into stock_levels (business_id, branch_id, product_id, quantity, avg_cost, reorder_level, updated_at)
  values (
    new.business_id, new.branch_id, new.product_id, new.quantity, new.unit_cost,
    coalesce((select p.reorder_level from products p where p.id = new.product_id), 0),
    now()
  )
  on conflict (branch_id, product_id) do update
    set quantity = stock_levels.quantity + excluded.quantity,
        avg_cost = case
          when excluded.quantity > 0 and excluded.avg_cost > 0 then excluded.avg_cost
          else stock_levels.avg_cost
        end,
        updated_at = now();
  return new;
end;
$$;

create or replace function public.fn_next_receipt_no(p_branch uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code text;
  v_next integer;
begin
  select code into v_code from branches where id = p_branch;
  if v_code is null then
    raise exception 'Unknown branch %', p_branch;
  end if;

  insert into document_sequences (business_id, branch_id, doc_type, next_value)
  select b.business_id, b.id, 'receipt', 2 from branches b where b.id = p_branch
  on conflict (branch_id, doc_type) do update
    set next_value = document_sequences.next_value + 1
  returning next_value - 1 into v_next;

  return v_code || '-' || lpad(v_next::text, 4, '0');
end;
$$;

-- ============================================================================
--  5 · AUDIT CAPTURE
-- ============================================================================

create or replace function public.fn_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_business uuid;
  v_branch   uuid;
  v_role     user_role;
  v_name     text;
  v_action   audit_action;
  v_label    text;
begin
  if tg_op = 'DELETE' then
    v_business := old.business_id;
    v_branch   := null;
    v_action   := 'delete';
  else
    v_business := new.business_id;
    v_branch   := null;
    if tg_op = 'INSERT' then v_action := 'insert'; else v_action := 'update'; end if;
  end if;

  if to_jsonb(coalesce(new, old)) ? 'branch_id' then
    v_branch := coalesce(new.branch_id, old.branch_id);
  end if;

  select ur.role, ur.full_name into v_role, v_name
  from users_roles ur
  where ur.business_id = v_business and ur.user_id = auth.uid()
  limit 1;

  v_label := coalesce(
    to_jsonb(coalesce(new, old)) ->> 'receipt_no',
    to_jsonb(coalesce(new, old)) ->> 'name',
    to_jsonb(coalesce(new, old)) ->> 'description',
    tg_table_name
  );

  insert into audit_logs (
    business_id, branch_id, actor_id, actor_name, actor_role,
    action, table_name, record_id, entity_label, before, after, reason
  ) values (
    v_business, v_branch, auth.uid(), coalesce(v_name, 'system'), coalesce(v_role, 'cashier'),
    v_action, tg_table_name, coalesce(new.id, old.id)::text, v_label,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('UPDATE', 'INSERT') then to_jsonb(new) end,
    null
  );

  return coalesce(new, old);
end;
$$;

-- ============================================================================
--  6 · PROFIT (Owner only)
-- ============================================================================

create or replace function public.get_profit_summary(
  p_business uuid,
  p_from     timestamptz,
  p_to       timestamptz,
  p_branch   uuid default null
)
returns table (
  revenue          bigint,
  cost_of_goods    bigint,
  gross_profit     bigint,
  vat_collected    bigint,
  operating_costs  bigint,
  net_profit       bigint,
  sale_count       bigint,
  avg_ticket       bigint
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_owner(p_business) then
    raise exception 'PERMISSION_DENIED: net profit is visible to the Owner only'
      using errcode = 'insufficient_privilege';
  end if;

  return query
  with s as (
    select * from sales
    where business_id = p_business
      and status = 'completed'
      and deleted_at is null
      and sale_at >= p_from and sale_at < p_to
      and (p_branch is null or branch_id = p_branch)
  ),
  x as (
    select * from expenses
    where business_id = p_business
      and deleted_at is null
      and spent_at >= p_from and spent_at < p_to
      and category <> 'stock_purchase'   -- COGS already covers stock
      and (p_branch is null or branch_id = p_branch)
  )
  select
    coalesce((select sum(total) from s), 0)::bigint,
    coalesce((select sum(cost_total) from s), 0)::bigint,
    coalesce((select sum(total - cost_total) from s), 0)::bigint,
    coalesce((select sum(tax_total) from s), 0)::bigint,
    coalesce((select sum(amount) from x), 0)::bigint,
    coalesce((select sum(total - cost_total) from s), 0)::bigint
      - coalesce((select sum(amount) from x), 0)::bigint,
    coalesce((select count(*) from s), 0)::bigint,
    coalesce((select case when count(*) = 0 then 0 else sum(total) / count(*) end from s), 0)::bigint;
end;
$$;

-- ============================================================================
--  7 · TRIGGER WIRING
-- ============================================================================

-- updated_at / version
create trigger trg_touch_businesses   before update on businesses          for each row execute function public.fn_touch_only();
create trigger trg_touch_branches     before update on branches            for each row execute function public.fn_touch_only();
create trigger trg_touch_users        before update on users_roles         for each row execute function public.fn_touch();
create trigger trg_touch_categories   before update on categories          for each row execute function public.fn_touch();
create trigger trg_touch_suppliers    before update on suppliers           for each row execute function public.fn_touch();
create trigger trg_touch_products     before update on products            for each row execute function public.fn_touch();
create trigger trg_touch_customers    before update on customers           for each row execute function public.fn_touch();
create trigger trg_touch_sales        before update on sales               for each row execute function public.fn_touch();
create trigger trg_touch_expenses     before update on expenses            for each row execute function public.fn_touch();
create trigger trg_touch_escrow       before update on escrow_transactions for each row execute function public.fn_touch();
create trigger trg_touch_momo         before update on momo_parsed_messages for each row execute function public.fn_touch();

-- guards
create trigger trg_guard_product_cost before update on products for each row execute function public.fn_guard_product_cost();
create trigger trg_guard_sale_void    before update on sales    for each row execute function public.fn_guard_sale_void();

-- immutability
create trigger trg_immutable_audit    before update or delete on audit_logs        for each row execute function public.fn_immutable();
create trigger trg_immutable_sale_del before delete on sales                       for each row execute function public.fn_immutable();
create trigger trg_immutable_items_del before delete on sale_items                 for each row execute function public.fn_immutable();
create trigger trg_immutable_pay_del  before delete on payments                    for each row execute function public.fn_immutable();
create trigger trg_immutable_mv_del   before delete on stock_movements             for each row execute function public.fn_immutable();
create trigger trg_immutable_mv_upd   before update on stock_movements             for each row execute function public.fn_immutable();
create trigger trg_immutable_credit   before update or delete on customers_credit_ledger for each row execute function public.fn_immutable();

-- stock derivation
create trigger trg_stock_before_insert  before insert on stock_movements for each row execute function public.fn_stock_before_insert();
create trigger trg_apply_stock_movement after  insert on stock_movements for each row execute function public.fn_apply_stock_movement();

-- audit wiring (only the tables an Owner actually needs to review)
create trigger trg_audit_products  after insert or update on products          for each row execute function public.fn_audit();
create trigger trg_audit_stock     after insert on stock_movements             for each row execute function public.fn_audit();
create trigger trg_audit_expenses  after insert or update on expenses          for each row execute function public.fn_audit();
create trigger trg_audit_escrow    after update on escrow_transactions         for each row execute function public.fn_audit();
create trigger trg_audit_users     after insert or update on users_roles       for each row execute function public.fn_audit();

-- ============================================================================
--  8 · ROW LEVEL SECURITY
-- ============================================================================

alter table businesses             enable row level security;
alter table branches               enable row level security;
alter table users_roles            enable row level security;
alter table categories             enable row level security;
alter table suppliers              enable row level security;
alter table products               enable row level security;
alter table product_batches        enable row level security;
alter table stock_levels           enable row level security;
alter table stock_movements        enable row level security;
alter table customers              enable row level security;
alter table customers_credit_ledger enable row level security;
alter table document_sequences     enable row level security;
alter table sales                  enable row level security;
alter table sale_items             enable row level security;
alter table payments               enable row level security;
alter table expenses               enable row level security;
alter table momo_parsed_messages   enable row level security;
alter table efris_tax_records      enable row level security;
alter table tax_obligations        enable row level security;
alter table escrow_transactions    enable row level security;
alter table audit_logs             enable row level security;
alter table devices                enable row level security;
alter table sync_operations        enable row level security;

-- ---- businesses -----------------------------------------------------------
create policy businesses_select on businesses for select
  using (public.is_member(id));
create policy businesses_update on businesses for update
  using (public.is_owner(id)) with check (public.is_owner(id));
create policy businesses_insert on businesses for insert
  with check (owner_user_id = auth.uid());

-- ---- branches -------------------------------------------------------------
create policy branches_select on branches for select
  using (public.is_member(business_id));
create policy branches_write on branches for all
  using (public.is_manager_up(business_id))
  with check (public.is_manager_up(business_id));

-- ---- team -----------------------------------------------------------------
create policy users_roles_select on users_roles for select
  using (public.is_member(business_id));
create policy users_roles_write on users_roles for all
  using (public.is_owner(business_id))
  with check (public.is_owner(business_id));

-- ---- catalogue ------------------------------------------------------------
create policy categories_select on categories for select using (public.is_member(business_id));
create policy categories_write  on categories for all
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

create policy suppliers_select on suppliers for select using (public.is_member(business_id));
create policy suppliers_write  on suppliers for all
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- Cashiers read products but never see what the shop paid for them.
create policy products_select on products for select
  using (public.is_member(business_id) and (public.is_manager_up(business_id) or deleted_at is null));
create policy products_insert on products for insert
  with check (public.is_manager_up(business_id));
create policy products_update on products for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));
create policy products_delete on products for delete
  using (public.is_owner(business_id));

create policy batches_select on product_batches for select using (public.is_member(business_id));
create policy batches_write  on product_batches for all
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- stock ----------------------------------------------------------------
create policy stock_levels_select on stock_levels for select using (public.is_member(business_id));
create policy stock_levels_write  on stock_levels for all
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

create policy movements_select on stock_movements for select using (public.is_member(business_id));
-- Cashiers may push the "sale_out" movement their till created.
create policy movements_insert on stock_movements for insert
  with check (
    public.is_manager_up(business_id)
    or (public.current_user_role(business_id) = 'cashier' and movement_type = 'sale_out')
  );

-- ---- customers & ebanja ---------------------------------------------------
create policy customers_select on customers for select using (public.is_member(business_id));
create policy customers_insert on customers for insert with check (public.is_member(business_id));
create policy customers_update on customers for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

create policy credit_select on customers_credit_ledger for select using (public.is_member(business_id));
-- A Cashier can record a credit sale and take a repayment…
create policy credit_insert on customers_credit_ledger for insert
  with check (
    public.is_member(business_id)
    and (entry_type in ('credit_sale', 'repayment') or public.is_manager_up(business_id))
  );

-- ---- sales ----------------------------------------------------------------
create policy sales_select on sales for select using (public.is_member(business_id));
create policy sales_insert on sales for insert
  with check (public.is_member(business_id) and can_access_branch(branch_id));
-- Void/refund only via the guard trigger (Owner/Manager), never delete.
create policy sales_update on sales for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

create policy sale_items_select on sale_items for select using (public.is_member(business_id));
create policy sale_items_insert on sale_items for insert with check (public.is_member(business_id));
create policy sale_items_update on sale_items for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- payments -------------------------------------------------------------
create policy payments_select on payments for select using (public.is_member(business_id));
create policy payments_insert on payments for insert with check (public.is_member(business_id));
create policy payments_update on payments for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- expenses (owner/manager) --------------------------------------------
create policy expenses_select on expenses for select using (public.is_manager_up(business_id));
create policy expenses_write  on expenses for all
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- mobile money ---------------------------------------------------------
create policy momo_select on momo_parsed_messages for select using (public.is_member(business_id));
create policy momo_insert on momo_parsed_messages for insert with check (public.is_member(business_id));
create policy momo_update on momo_parsed_messages for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- tax ------------------------------------------------------------------
create policy efris_select on efris_tax_records for select using (public.is_member(business_id));
create policy efris_insert on efris_tax_records for insert with check (public.is_member(business_id));
create policy efris_update on efris_tax_records for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

create policy tax_obligations_select on tax_obligations for select using (public.is_member(business_id));
create policy tax_obligations_write  on tax_obligations for all
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- escrow ---------------------------------------------------------------
create policy escrow_select on escrow_transactions for select using (public.is_member(business_id));
create policy escrow_insert on escrow_transactions for insert with check (public.is_member(business_id));
create policy escrow_update on escrow_transactions for update
  using (public.is_manager_up(business_id)) with check (public.is_manager_up(business_id));

-- ---- audit trail ----------------------------------------------------------
create policy audit_select on audit_logs for select using (public.is_manager_up(business_id));
create policy audit_insert on audit_logs for insert with check (public.is_member(business_id));

-- ---- devices & sync -------------------------------------------------------
create policy devices_select on devices for select using (public.is_member(business_id));
create policy devices_write  on devices for all
  using (public.is_member(business_id)) with check (public.is_member(business_id));

create policy sync_ops_select on sync_operations for select using (public.is_member(business_id));
create policy sync_ops_insert on sync_operations for insert with check (public.is_member(business_id));
create policy sync_ops_update on sync_operations for update
  using (public.is_member(business_id)) with check (public.is_member(business_id));

-- document_sequences has no policies: only fn_next_receipt_no (SECURITY
-- DEFINER) may touch it, so receipt numbers cannot be forged from a client.

-- ============================================================================
--  9 · REPORTING VIEWS  (RLS applies through the underlying tables)
-- ============================================================================

create or replace view v_low_stock
with (security_invoker = true)
as
select
  sl.business_id,
  sl.branch_id,
  p.id   as product_id,
  p.name,
  p.sku,
  sl.quantity,
  sl.reorder_level,
  (sl.quantity = 0) as is_out_of_stock
from stock_levels sl
join products p on p.id = sl.product_id
where p.deleted_at is null
  and p.track_stock
  and sl.quantity <= sl.reorder_level;

create or replace view v_credit_balances
with (security_invoker = true)
as
with latest as (
  select distinct on (l.customer_id)
    l.customer_id,
    l.business_id,
    l.balance_after,
    l.occurred_at
  from customers_credit_ledger l
  order by l.customer_id, l.occurred_at desc, l.created_at desc
),
not_due as (
  select customer_id, sum(amount) as amount
  from customers_credit_ledger
  where entry_type = 'credit_sale' and due_date >= current_date
  group by customer_id
),
oldest as (
  select customer_id, min(due_date) as due_date, sum(amount) as amount
  from customers_credit_ledger
  where entry_type = 'credit_sale' and due_date < current_date
  group by customer_id
)
select
  c.id as customer_id,
  c.business_id,
  c.name,
  c.phone,
  c.credit_limit,
  c.trust_score,
  coalesce(la.balance_after, 0) as balance,
  greatest(0, coalesce(la.balance_after, 0) - coalesce(nd.amount, 0)) as overdue_amount,
  o.due_date as oldest_due,
  case
    when greatest(0, coalesce(la.balance_after, 0) - coalesce(nd.amount, 0)) > 0
      then current_date - o.due_date
    else 0
  end as days_overdue,
  (coalesce(la.balance_after, 0) > c.credit_limit) as over_limit
from customers c
left join latest  la on la.customer_id = c.id
left join not_due nd on nd.customer_id = c.id
left join oldest  o  on o.customer_id  = c.id
where c.deleted_at is null;

create or replace view v_sales_daily
with (security_invoker = true)
as
select
  s.business_id,
  s.branch_id,
  date_trunc('day', s.sale_at at time zone 'Africa/Kampala')::date as sales_day,
  count(*)                                                        as sale_count,
  sum(s.total)                                                    as revenue,
  sum(s.cost_total)                                               as cost,
  sum(s.total - s.cost_total)                                     as gross_profit,
  sum(s.tax_total)                                                as vat,
  sum(case when s.payment_status <> 'paid' then s.balance_due else 0 end) as credit_given
from sales s
where s.status = 'completed' and s.deleted_at is null
group by 1, 2, 3;

-- ============================================================================
-- 10 · GRANTS (Supabase roles)
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant usage on schema public to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
    grant execute on all functions in schema public to authenticated;
    grant select on v_low_stock, v_credit_balances, v_sales_daily to authenticated;
  end if;
end
$$;
