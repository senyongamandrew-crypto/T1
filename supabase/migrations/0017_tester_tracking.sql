-- 0017 · Tester / opened stock, and the two ledger words it needs.
--
-- Every counter that sells something a customer wants to try — a foundation
-- shade, a perfume, a serum, a bottle of oil in a salon — opens one sealed piece
-- and stops being able to sell it. Without a word for that, the piece is simply
-- "missing" at the next stock count, and the cashier carries the blame.
--
-- So a tester is a row, not an adjustment:
--
--   · one sealed base piece leaves sellable stock (never a pack),
--   · its cost is posted to Marketing / Tester Expense, so the money is
--     accounted for rather than written off,
--   · the row says who opened it, which manager approved it, when the seal
--     broke, and when it stopped being fit to use (PAO).
--
-- Additive: two enum values and one table. Nothing existing is rewritten.

/* ------------------------------------------- 1 · two words the ledger lacked */

-- A cost that leaves stock without leaving the till: the money was spent when
-- the goods were bought, and this row says where that value went. Without it,
-- a tester expense has to lie and call itself cash.
alter type payment_method add value if not exists 'internal';

-- Free samples, counter testers and demo stock. `other` would work, and would
-- make the owner's monthly Marketing line unreadable forever.
alter type expense_category add value if not exists 'marketing';

/* ------------------------------------------------------ 2 · the tester rows */

create table if not exists testers (
  id                text primary key,
  business_id       uuid not null references businesses (id) on delete cascade,
  branch_id         uuid not null references branches (id) on delete restrict,
  product_id        text not null references products (id) on delete restrict,
  product_name      text not null,
  -- The shade / scent / size the tester actually is. Free text because the
  -- catalogue has no variant table yet; part of the duplicate test when set.
  sku_variant       text,
  batch_id          text references stock_batches (id) on delete set null,
  opened_at         timestamptz not null default now(),
  -- Period after opening in months, as printed on the label ("12M").
  pao_months        integer check (pao_months is null or pao_months > 0),
  opened_by         text not null,
  opened_by_name    text not null,
  initial_qty_units integer not null default 1 check (initial_qty_units > 0),
  status            text not null default 'ACTIVE'
                      check (status in ('ACTIVE', 'EMPTY', 'DAMAGED')),
  -- What the piece cost, moved to Marketing / Tester Expense. Whole UGX.
  cost_expensed_ugx integer not null default 0 check (cost_expensed_ugx >= 0),
  reason            text not null
                      check (reason in ('COUNTER_TESTER', 'SALON_USE', 'EXPIRED_WRITE_OFF')),
  closed_at         timestamptz,
  closed_by         text,
  closed_by_name    text,
  close_note        text,
  -- The manager whose PIN allowed the conversion. Never empty: taking sellable
  -- stock off the shelf is exactly the kind of act that needs a name on it.
  approved_by       text not null,
  approved_by_name  text not null,
  -- Why a second ACTIVE tester was allowed for the same product + variant.
  override_reason   text,
  sync_status       sync_status not null default 'pending',
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  last_device_id    text,
  -- A closed tester must say how it ended and who said so; an open one must not
  -- pretend to have ended.
  constraint testers_closed_is_signed check (
    (status = 'ACTIVE' and closed_at is null and closed_by is null)
    or (status <> 'ACTIVE' and closed_at is not null and closed_by is not null)
  ),
  constraint testers_override_has_words check (
    override_reason is null or length(trim(override_reason)) >= 5
  )
);

comment on table testers is
  'Sealed stock opened as a counter tester, with the manager who approved it, '
  'the cost moved to Marketing, and the PAO date it stops being fit to use.';

-- One open tester per product and variant, unless a manager wrote a reason.
-- Partial, because a product may be opened again and again over a year.
create unique index if not exists testers_one_active_per_variant
  on testers (branch_id, product_id, coalesce(lower(trim(sku_variant)), ''))
  where status = 'ACTIVE' and deleted_at is null and override_reason is null;

create index if not exists testers_branch_status_idx
  on testers (branch_id, status) where deleted_at is null;
create index if not exists testers_product_idx
  on testers (product_id, opened_at desc);

alter table testers enable row level security;

create policy testers_tenant_read on testers
  for select using (public.is_member(business_id));
create policy testers_tenant_insert on testers
  for insert with check (public.is_member(business_id));
create policy testers_tenant_update on testers
  for update using (public.is_member(business_id));

-- No delete policy: a tester is the explanation for stock that left without a
-- sale. Closing it is an UPDATE; removing it is how the explanation disappears.
