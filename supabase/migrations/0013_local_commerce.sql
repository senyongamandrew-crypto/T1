-- 0013 · the rails and the paperwork of local commerce
--
-- Three things this migration adds, each one a shape the shop already meets at
-- the counter but the database could not yet record:
--
--   · **Bank/Absa transfers.** A contractor pays by bank slip; the money is real
--     and settled, but it is not cash and it is not a wallet. It gets its own
--     rail, and the slip number gets a column that already exists (`reference`).
--   · **Supplier invoices.** A delivery on account is a debt the shop owes, with
--     a due date, a transport cost and a balance that moves down in parts.
--   · **Delivery notes.** A supplier who promises 20 sacks and delivers 12 has
--     delivered 12, and the order is not closed.
--
-- Everything is additive: an existing shop has no rows in the new table and no
-- payment rows on the new rail.

/* ------------------------------------------------------- 1 · the bank rail */

alter type payment_method add value if not exists 'bank_transfer';

comment on column payments.reference is
  'The proof the money moved: a MoMo/Airtel SMS transaction id, a bank slip number, '
  'or the literal "cash". Unique per business among non-cash payments — a replayed '
  'SMS must not be banked twice (checked in the client before the write).';

/* --------------------------------------------------- 2 · supplier invoices */

create table if not exists supplier_invoices (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references businesses (id) on delete cascade,
  branch_id           uuid not null references branches (id) on delete cascade,
  supplier_id         uuid references suppliers (id) on delete set null,
  supplier_name       text not null,
  /** The supplier's own invoice number — what they will quote on the phone. */
  invoice_no          text,
  /** The delivery note the goods actually came with. */
  delivery_note_no    text,
  /** The purchase order this delivery answers, when there was one. */
  po_id               uuid references purchase_orders (id) on delete set null,
  /** Goods value before transport. */
  subtotal            bigint not null default 0 check (subtotal >= 0),
  /** Transport, allocated across the received lines into their landed cost. */
  transport_cost      bigint not null default 0 check (transport_cost >= 0),
  transport_basis     text not null default 'value' check (transport_basis in ('value', 'quantity', 'manual')),
  total               bigint not null default 0 check (total >= 0),
  amount_paid         bigint not null default 0 check (amount_paid >= 0),
  status              text not null default 'open' check (status in ('open', 'part_paid', 'paid', 'void')),
  /** Null when the supplier was paid at the gate. */
  due_date            date,
  received_at         timestamptz not null default now(),
  received_by         uuid not null references users_roles (id),
  received_by_name    text not null,
  note                text,
  constraint paid_never_exceeds_total check (amount_paid <= total),
  sync_status         sync_status not null default 'pending',
  version             integer not null default 1,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  last_device_id      uuid
);

comment on table supplier_invoices is
  'A delivery on account: what the supplier billed, what transport added, what has been paid, and when the rest is due.';

create index if not exists supplier_invoices_business_status_idx
  on supplier_invoices (business_id, status) where deleted_at is null;
create index if not exists supplier_invoices_due_idx
  on supplier_invoices (business_id, due_date) where status in ('open', 'part_paid');

alter table supplier_invoices enable row level security;

create policy supplier_invoices_tenant_read on supplier_invoices
  for select using (public.is_member(business_id));
create policy supplier_invoices_tenant_insert on supplier_invoices
  for insert with check (public.is_member(business_id));
create policy supplier_invoices_tenant_update on supplier_invoices
  for update using (public.is_member(business_id));

/* --------------------------------------------- 3 · deliveries in parts */

-- How much of an ordered line has actually arrived. Null/0 on orders placed
-- before this migration: "nothing recorded yet", which reads as "nothing arrived"
-- only for orders that are still open.
alter table purchase_orders
  add column if not exists receipt_count integer not null default 0;

comment on column purchase_orders.status is
  'draft | sent | partially_received | received | cancelled. A supplier who delivers '
  '12 of 20 sacks leaves the order partially received; the next delivery closes it.';

-- The per-line received quantity lives inside the `items` jsonb, because an
-- order is one row on both sides (Postgres and IndexedDB) and splitting it into
-- an items table would break the offline mirror. Shape:
--   { product_id, name, sku, unit, unit_name, quantity, unit_cost, quantity_received }
comment on column purchase_orders.items is
  'Ordered lines plus quantity_received per line; the client keeps the two in step '
  'as deliveries arrive (lib/db/purchasing.ts).';
