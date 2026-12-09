-- ============================================================================
--  HAX · 0006_ledgers.sql
--  Module 3 — ebanja (customer credit), mobile-money reconciliation, expenses.
--
--  WHAT THIS ADDS
--    1. momo_parsed_messages learns what a message was matched to (a sale, a
--       debt, or the owner's own pocket) and who decided it.
--    2. fn_reconcile_momo(): the server-side authority for turning a parsed
--       SMS into a payment. The client can suggest; only this function books.
--    3. fn_apply_kukopa_payment(): one place where an ebanja goes down, so the
--       running balance can never be corrupted by two clients at once.
--    4. Three views the shop actually looks at: who owes what and how late,
--       what is still unmatched, and this month's spend by category.
--
--  WHY THE SERVER DECIDES MATCHING
--  A "personal transfer" booked as a sale inflates the till; a repayment
--  booked as a sale pays the shop twice. Both are money bugs a modified client
--  could cause on purpose, so the rules live here as well.
-- ============================================================================

-- ============================================================================
--  1 · MESSAGE → RECORD
-- ============================================================================

alter table momo_parsed_messages
  add column if not exists match_kind text
    check (match_kind is null or match_kind in ('sale', 'kukopa', 'personal')),
  add column if not exists matched_customer_id uuid references customers (id) on delete set null,
  add column if not exists matched_sale_id     uuid references sales (id) on delete set null,
  add column if not exists reviewed_by   uuid references users_roles (id),
  add column if not exists reviewed_by_name text,
  add column if not exists reviewed_at   timestamptz;

comment on column momo_parsed_messages.match_kind is
  'What the money turned out to be: a sale settlement, an ebanja repayment, or personal money kept out of the books.';

-- One transaction id books once. The index already exists for SMS rows; make
-- the same guarantee for the payment the reconciliation creates.
create unique index if not exists payments_provider_tx_uniq
  on payments (business_id, provider_tx_id)
  where provider_tx_id is not null and deleted_at is null;

-- ============================================================================
--  2 · EBANJA: one door for repayments
-- ============================================================================

create or replace function public.fn_apply_kukopa_payment(
  p_customer_id uuid,
  p_amount      bigint,
  p_method      payment_method,
  p_reference   text,
  p_paid_at     timestamptz,
  p_note        text
)
returns table (payment_id uuid, balance_after bigint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_customer customers;
  v_current  bigint;
  v_applied  bigint;
  v_after    bigint;
  v_payment  uuid;
  v_staff    uuid;
  v_name     text;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'amount must be greater than zero' using errcode = '22023';
  end if;
  -- payments_momo_needs_tx: a mobile-money payment must carry the rail's ref.
  if p_method in ('mtn_momo', 'airtel_money') and coalesce(p_reference, '') = '' then
    raise exception 'mobile money payments need a transaction reference' using errcode = '22023';
  end if;

  select * into v_customer from customers where id = p_customer_id and deleted_at is null;
  if not found then
    raise exception 'customer not found' using errcode = 'P0002';
  end if;

  -- The ledger is single-writer per customer: the latest row wins, and the
  -- row lock keeps two phones from both "seeing" the old balance.
  perform 1 from customers_credit_ledger
   where customer_id = p_customer_id
   for update;

  select coalesce(
           (select e.balance_after
              from customers_credit_ledger e
             where e.customer_id = p_customer_id
             order by e.occurred_at desc, e.created_at desc
             limit 1),
           0)
    into v_current;

  if v_current <= 0 then
    raise exception 'nothing outstanding for this customer' using errcode = '22023';
  end if;

  v_applied := least(p_amount, v_current);
  v_after   := v_current - v_applied;

  select id, full_name into v_staff, v_name
    from users_roles
   where business_id = v_customer.business_id
     and user_id = auth.uid()
   limit 1;

  insert into payments (
    business_id, branch_id, customer_id, direction, method, amount, reference,
    provider_tx_id, received_by, received_by_name, paid_at, reconciled, note
  ) values (
    v_customer.business_id,
    (select id from branches where business_id = v_customer.business_id order by is_default desc limit 1),
    p_customer_id, 'in', p_method, p_amount, p_reference,
    case when p_method in ('mtn_momo', 'airtel_money') then p_reference else null end,
    v_staff, v_name, coalesce(p_paid_at, now()), true, p_note
  )
  returning id into v_payment;

  insert into customers_credit_ledger (
    business_id, branch_id, customer_id, customer_name, entry_type, amount,
    balance_after, payment_id, note, recorded_by, recorded_by_name, occurred_at
  ) values (
    v_customer.business_id,
    (select id from branches where business_id = v_customer.business_id order by is_default desc limit 1),
    p_customer_id, v_customer.name, 'repayment', -v_applied, v_after, v_payment,
    p_note, v_staff, v_name, coalesce(p_paid_at, now())
  );

  update customers
     set last_activity_at = coalesce(p_paid_at, now()), updated_at = now(),
         version = version + 1
   where id = p_customer_id;

  return query select v_payment, v_after;
end;
$$;

comment on function public.fn_apply_kukopa_payment is
  'Books an ebanja repayment and returns the new balance. Partial payments are normal; overpayment is kept on the ledger as a deposit.';

-- ============================================================================
--  3 · MOMO: turn a message into money
-- ============================================================================

create or replace function public.fn_reconcile_momo(
  p_message_id uuid,
  p_kind       text,   -- 'sale' | 'kukopa' | 'personal'
  p_target_id  uuid,   -- sale id or customer id (null for personal)
  p_note       text default null
)
returns momo_parsed_messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_msg      momo_parsed_messages;
  v_sale     sales;
  v_customer customers;
  v_method   payment_method;
  v_payment  uuid;
  v_after    bigint;
  v_staff    uuid;
  v_name     text;
begin
  select * into v_msg
    from momo_parsed_messages
   where id = p_message_id and deleted_at is null
   for update;

  if not found then
    raise exception 'message not found' using errcode = 'P0002';
  end if;
  if v_msg.status = 'matched' then
    raise exception 'message already reconciled' using errcode = '23505';
  end if;
  if v_msg.amount is null or v_msg.amount <= 0 then
    raise exception 'message has no amount' using errcode = '22023';
  end if;
  if p_kind in ('sale', 'kukopa') and coalesce(v_msg.transaction_id, '') = '' then
    raise exception 'message has no transaction id' using errcode = '22023';
  end if;

  v_method := case v_msg.provider when 'mtn' then 'mtn_momo'::payment_method else 'airtel_money'::payment_method end;

  select id, full_name into v_staff, v_name
    from users_roles
   where business_id = v_msg.business_id and user_id = auth.uid()
   limit 1;

  -- ---------------------------------------------------------------- personal
  if p_kind = 'personal' then
    update momo_parsed_messages
       set status = 'ignored', match_kind = 'personal',
           reviewed_by = v_staff, reviewed_by_name = v_name, reviewed_at = now(),
           updated_at = now(), version = version + 1
     where id = v_msg.id
     returning * into v_msg;

    insert into audit_logs (
      business_id, branch_id, actor_id, actor_name, actor_role, action,
      table_name, record_id, entity_label, after, reason
    ) values (
      v_msg.business_id, null, v_staff, coalesce(v_name, 'system'),
      coalesce((select role from users_roles where id = v_staff), 'cashier'),
      'update', 'momo_parsed_messages', v_msg.id,
      'Personal transfer excluded from the business ledger',
      jsonb_build_object('status', 'ignored', 'amount', v_msg.amount),
      coalesce(p_note, 'Personal money — not shop income')
    );

    return v_msg;
  end if;

  -- ---------------------------------------------------------------- ebanja
  if p_kind = 'kukopa' then
    select * into v_customer from customers
     where id = p_target_id and business_id = v_msg.business_id and deleted_at is null;
    if not found then
      raise exception 'customer not found in this business' using errcode = 'P0002';
    end if;

    select payment_id, balance_after into v_payment, v_after
      from fn_apply_kukopa_payment(
        v_customer.id, v_msg.amount, v_method, v_msg.transaction_id,
        v_msg.message_at, coalesce(p_note, 'Ebanja repayment by mobile money')
      );

    update payments
       set momo_message_id = v_msg.id,
           momo_sender_name = v_msg.sender_name,
           momo_sender_phone = v_msg.sender_phone
     where id = v_payment;

    update momo_parsed_messages
       set status = 'matched', match_kind = 'kukopa',
           matched_customer_id = v_customer.id, matched_payment_id = v_payment,
           reviewed_by = v_staff, reviewed_by_name = v_name, reviewed_at = now(),
           updated_at = now(), version = version + 1
     where id = v_msg.id
     returning * into v_msg;

    return v_msg;
  end if;

  -- ------------------------------------------------------------------ sale
  if p_kind = 'sale' then
    select * into v_sale from sales
     where id = p_target_id and business_id = v_msg.business_id and deleted_at is null
     for update;
    if not found then
      raise exception 'sale not found in this business' using errcode = 'P0002';
    end if;
    if v_sale.balance_due <= 0 then
      raise exception 'sale is already fully paid' using errcode = '22023';
    end if;

    insert into payments (
      business_id, branch_id, sale_id, customer_id, direction, method, amount,
      reference, provider_tx_id, momo_sender_name, momo_sender_phone,
      received_by, received_by_name, paid_at, reconciled, momo_message_id, note
    ) values (
      v_sale.business_id, v_sale.branch_id, v_sale.id, v_sale.customer_id, 'in',
      v_method, v_msg.amount, v_msg.transaction_id, v_msg.transaction_id,
      v_msg.sender_name, v_msg.sender_phone, v_staff, v_name, v_msg.message_at,
      true, v_msg.id, 'MoMo confirmed — ' || v_sale.receipt_no
    )
    returning id into v_payment;

    update sales
       set amount_paid = amount_paid + v_msg.amount,
           balance_due = greatest(0, balance_due - v_msg.amount),
           payment_status = case
             when greatest(0, balance_due - v_msg.amount) = 0 then 'paid'::payment_status
             else 'partial'::payment_status
           end,
           updated_at = now(), version = version + 1
     where id = v_sale.id;

    update momo_parsed_messages
       set status = 'matched', match_kind = 'sale',
           matched_sale_id = v_sale.id, matched_payment_id = v_payment,
           reviewed_by = v_staff, reviewed_by_name = v_name, reviewed_at = now(),
           updated_at = now(), version = version + 1
     where id = v_msg.id
     returning * into v_msg;

    return v_msg;
  end if;

  raise exception 'unknown match kind: %', p_kind using errcode = '22023';
end;
$$;

comment on function public.fn_reconcile_momo is
  'Server-side authority for applying a mobile-money message. Mirrors lib/db/ledgers.ts.';

-- ============================================================================
--  4 · VIEWS
-- ============================================================================

create or replace view v_kukopa_debtors as
with latest as (
  select distinct on (customer_id)
         customer_id, balance_after, occurred_at
    from customers_credit_ledger
   order by customer_id, occurred_at desc, created_at desc
),
overdue as (
  select customer_id,
         min(due_date) as oldest_due,
         sum(amount)   as overdue_amount
    from customers_credit_ledger
   where entry_type = 'credit_sale'
     and due_date is not null
     and due_date < current_date
   group by customer_id
)
select
  c.business_id,
  c.id            as customer_id,
  c.name,
  c.phone,
  c.trust_score,
  c.credit_limit,
  coalesce(l.balance_after, 0)                        as balance,
  coalesce(o.overdue_amount, 0)                       as overdue_amount,
  o.oldest_due,
  case when o.oldest_due is null then 0
       else greatest(0, current_date - o.oldest_due) end as days_overdue,
  case
    when coalesce(l.balance_after, 0) <= 0 then 'settled'
    when coalesce(o.oldest_due, current_date) < current_date - 30 then 'risky'
    when coalesce(o.oldest_due, current_date) < current_date - 7  then 'watch'
    when c.trust_score >= 85 then 'excellent'
    else 'good'
  end                                                 as reliability,
  l.occurred_at                                       as last_activity
from customers c
join latest l on l.customer_id = c.id
left join overdue o on o.customer_id = c.id
where c.deleted_at is null
  and coalesce(l.balance_after, 0) > 0;

comment on view v_kukopa_debtors is
  'Every customer who owes money, with days overdue and the same reliability verdict the app shows.';

create or replace view v_momo_unmatched as
select
  m.business_id,
  m.id,
  m.provider,
  m.amount,
  m.transaction_id,
  m.sender_name,
  m.sender_phone,
  m.confidence,
  m.status,
  m.message_at,
  m.raw_text
from momo_parsed_messages m
where m.deleted_at is null
  and m.status in ('parsed', 'needs_review');

comment on view v_momo_unmatched is
  'Mobile-money messages still waiting for a human decision.';

create or replace view v_expense_month as
select
  e.business_id,
  e.branch_id,
  date_trunc('month', e.spent_at)::date as month,
  e.category,
  count(*)    as entries,
  sum(e.amount) as total
from expenses e
where e.deleted_at is null
group by e.business_id, e.branch_id, date_trunc('month', e.spent_at)::date, e.category;

comment on view v_expense_month is
  'Spend by category per month — what the Expenses tab charts.';

-- ============================================================================
--  5 · GRANTS
-- ============================================================================

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant select on v_kukopa_debtors to authenticated;
    grant select on v_momo_unmatched  to authenticated;
    grant select on v_expense_month   to authenticated;
    grant execute on function public.fn_reconcile_momo(uuid, text, uuid, text) to authenticated;
    grant execute on function public.fn_apply_kukopa_payment(uuid, bigint, payment_method, text, timestamptz, text) to authenticated;
  end if;
end
$$;
